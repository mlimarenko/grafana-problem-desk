package sync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"
)

type configuredRule struct {
	GrafanaAlert *struct {
		UID     string `json:"uid"`
		Paused  *bool  `json:"is_paused"`
		Updated string `json:"updated"`
	} `json:"grafana_alert"`
}

type configuredGroup struct {
	Name  string           `json:"name"`
	Rules []configuredRule `json:"rules"`
}

type runtimeAlert struct {
	State    string            `json:"state"`
	Labels   map[string]string `json:"labels"`
	ActiveAt string            `json:"activeAt"`
}

type instanceState string

const (
	stateNormal     instanceState = "Normal"
	statePending    instanceState = "Pending"
	stateAlerting   instanceState = "Alerting"
	stateRecovering instanceState = "Recovering"
	stateNoData     instanceState = "NoData"
	stateError      instanceState = "Error"
)

// Grafana formats an instance as the base state followed by an optional reason.
func parseInstanceState(raw string) (instanceState, error) {
	base, suffix, hasReason := strings.Cut(raw, " (")
	if hasReason {
		if !strings.HasSuffix(suffix, ")") {
			return "", errors.New("invalid runtime alert state")
		}
		reason := suffix[:len(suffix)-1]
		if strings.TrimSpace(reason) == "" {
			return "", errors.New("invalid runtime alert state")
		}
		depth := 0
		for _, r := range reason {
			if unicode.IsControl(r) {
				return "", errors.New("invalid runtime alert state")
			}
			switch r {
			case '(':
				depth++
			case ')':
				depth--
				if depth < 0 {
					return "", errors.New("invalid runtime alert state")
				}
			}
		}
		if depth != 0 {
			return "", errors.New("invalid runtime alert state")
		}
	}
	state := instanceState(base)
	switch state {
	case stateNormal, statePending, stateAlerting, stateRecovering, stateNoData, stateError:
		return state, nil
	default:
		return "", errors.New("invalid runtime alert state")
	}
}

type runtimeRule struct {
	UID            string          `json:"uid"`
	State          string          `json:"state"`
	Paused         *bool           `json:"isPaused"`
	LastEvaluation string          `json:"lastEvaluation"`
	Alerts         json.RawMessage `json:"alerts"`
}

// maxRuntimeRulesBytes bounds the streamed runtime rules response. It is a
// safety budget, not a decode buffer: rules are decoded one at a time, so the
// memory required depends on the largest single rule, not on the response size.
const maxRuntimeRulesBytes = 128 * 1024 * 1024

type countingReader struct {
	r io.Reader
	n int64
}

func (c *countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

type ruleConfiguration struct {
	paused  bool
	updated time.Time
}

func (s *Syncer) readReadiness(ctx context.Context, base *url.URL, token, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURLPath(base, path), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s returned HTTP %d", path, resp.StatusCode)
	}
	if err := decodeCompleteJSON(resp.Body, maxAlertsResponseBytes, out); err != nil {
		return fmt.Errorf("invalid %s response: %w", path, err)
	}
	return nil
}

// verifyReadiness refuses to infer recoveries from a notification snapshot until
// every configured unpaused rule has been evaluated and its firing instances
// appear in Alertmanager. Paused and deleted rules do not block recovery.
func (s *Syncer) verifyReadiness(ctx context.Context, base *url.URL, token string, alerts []alertmanagerAlert) error {
	var inventory map[string][]configuredGroup
	if err := s.readReadiness(ctx, base, token, "/api/ruler/grafana/api/v1/rules", &inventory); err != nil {
		return err
	}
	if inventory == nil {
		return errors.New("rule inventory must be a non-null object")
	}
	configured := make(map[string]ruleConfiguration)
	for namespace, groups := range inventory {
		if strings.TrimSpace(namespace) == "" || groups == nil {
			return errors.New("invalid rule inventory namespace")
		}
		for _, group := range groups {
			if strings.TrimSpace(group.Name) == "" || group.Rules == nil {
				return errors.New("invalid rule inventory group")
			}
			for _, rule := range group.Rules {
				if rule.GrafanaAlert == nil || strings.TrimSpace(rule.GrafanaAlert.UID) == "" || rule.GrafanaAlert.Paused == nil {
					return errors.New("invalid configured rule")
				}
				uid := rule.GrafanaAlert.UID
				updated, err := time.Parse(time.RFC3339Nano, rule.GrafanaAlert.Updated)
				if err != nil || updated.IsZero() {
					return errors.New("invalid configured rule update time")
				}
				if _, exists := configured[uid]; exists {
					return errors.New("duplicate configured rule")
				}
				configured[uid] = ruleConfiguration{paused: *rule.GrafanaAlert.Paused, updated: updated}
			}
		}
	}
	deliveries := make(deliveryIndex, len(alerts))
	for _, alert := range alerts {
		uid := alert.Labels["__alert_rule_uid__"]
		if uid == "" {
			continue
		}
		labels := make(map[string]string, len(alert.Labels)-1)
		for key, value := range alert.Labels {
			if key != "__alert_rule_uid__" {
				labels[key] = value
			}
		}
		key := deliveryKey(uid, labels)
		if _, exists := deliveries[key]; exists {
			return errors.New("ambiguous Alertmanager delivery")
		}
		deliveries[key] = alert
	}
	if err := s.verifyRuntimeRules(ctx, base, token, configured, deliveries); err != nil {
		return err
	}
	return nil
}

// verifyRuntimeRules streams the Prometheus-compatible runtime rules response.
// Grafana embeds every active instance in this document, so on large
// installations it is far above the alert snapshot limit. Rules are validated
// as they are decoded; memory depends on the largest single rule, not on the
// response size.
func (s *Syncer) verifyRuntimeRules(ctx context.Context, base *url.URL, token string, configured map[string]ruleConfiguration, deliveries deliveryIndex) (err error) {
	const path = "/api/prometheus/grafana/api/v1/rules"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, joinURLPath(base, path), nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("%s returned HTTP %d", path, resp.StatusCode)
	}
	counter := &countingReader{r: resp.Body}
	defer func() {
		if counter.n > maxRuntimeRulesBytes {
			err = errors.New("source response exceeded the size limit")
		}
	}()
	decoder := json.NewDecoder(io.LimitReader(counter, maxRuntimeRulesBytes+1))
	status := ""
	dataSeen, groupsSeen := false, false
	seen := make(map[string]bool)
	if err := expectJSONDelim(decoder, '{'); err != nil {
		return fmt.Errorf("invalid %s response: %w", path, err)
	}
	for decoder.More() {
		tokenValue, err := decoder.Token()
		if err != nil {
			return fmt.Errorf("invalid %s response: %w", path, err)
		}
		key, _ := tokenValue.(string)
		switch key {
		case "status":
			if err := decoder.Decode(&status); err != nil {
				return fmt.Errorf("invalid %s response: %w", path, err)
			}
		case "data":
			if dataSeen {
				return fmt.Errorf("invalid %s response: duplicate data", path)
			}
			dataSeen = true
			if err := readRuntimeData(decoder, configured, seen, deliveries, &groupsSeen); err != nil {
				return fmt.Errorf("invalid %s response: %w", path, err)
			}
		default:
			if err := skipJSONValue(decoder); err != nil {
				return fmt.Errorf("invalid %s response: %w", path, err)
			}
		}
	}
	if _, err := decoder.Token(); err != nil {
		return fmt.Errorf("invalid %s response: %w", path, err)
	}
	if _, err := decoder.Token(); err != io.EOF {
		return errors.New("unexpected trailing content in source response")
	}
	if status != "success" || !dataSeen || !groupsSeen {
		return errors.New("invalid runtime rule response")
	}
	for uid, config := range configured {
		if !config.paused && !seen[uid] {
			return errors.New("configured rule is not loaded in the evaluator")
		}
	}
	return nil
}

func readRuntimeData(decoder *json.Decoder, configured map[string]ruleConfiguration, seen map[string]bool, deliveries deliveryIndex, groupsSeen *bool) error {
	if err := expectJSONDelim(decoder, '{'); err != nil {
		return err
	}
	for decoder.More() {
		tokenValue, err := decoder.Token()
		if err != nil {
			return err
		}
		key, _ := tokenValue.(string)
		if key != "groups" {
			if err := skipJSONValue(decoder); err != nil {
				return err
			}
			continue
		}
		*groupsSeen = true
		if err := expectJSONDelim(decoder, '['); err != nil {
			return err
		}
		for decoder.More() {
			if err := readRuntimeGroup(decoder, configured, seen, deliveries); err != nil {
				return err
			}
		}
		if _, err := decoder.Token(); err != nil {
			return err
		}
	}
	_, err := decoder.Token()
	return err
}

func readRuntimeGroup(decoder *json.Decoder, configured map[string]ruleConfiguration, seen map[string]bool, deliveries deliveryIndex) error {
	if err := expectJSONDelim(decoder, '{'); err != nil {
		return err
	}
	rulesSeen := false
	for decoder.More() {
		tokenValue, err := decoder.Token()
		if err != nil {
			return err
		}
		key, _ := tokenValue.(string)
		if key != "rules" {
			if err := skipJSONValue(decoder); err != nil {
				return err
			}
			continue
		}
		rulesSeen = true
		if err := expectJSONDelim(decoder, '['); err != nil {
			return err
		}
		for decoder.More() {
			var rule runtimeRule
			if err := decoder.Decode(&rule); err != nil {
				return err
			}
			if err := validateRuntimeRule(rule, configured, seen, deliveries); err != nil {
				return err
			}
		}
		if _, err := decoder.Token(); err != nil {
			return err
		}
	}
	if _, err := decoder.Token(); err != nil {
		return err
	}
	if !rulesSeen {
		return errors.New("invalid runtime rule group")
	}
	return nil
}

func validateRuntimeRule(rule runtimeRule, configured map[string]ruleConfiguration, seen map[string]bool, deliveries deliveryIndex) error {
	if strings.TrimSpace(rule.UID) == "" || rule.Paused == nil {
		return errors.New("invalid runtime rule")
	}
	config, exists := configured[rule.UID]
	if !exists || config.paused {
		return nil
	}
	if seen[rule.UID] || *rule.Paused {
		return errors.New("inconsistent runtime rule")
	}
	seen[rule.UID] = true
	evaluation, err := time.Parse(time.RFC3339Nano, rule.LastEvaluation)
	if err != nil || evaluation.IsZero() || evaluation.Before(config.updated) {
		return errors.New("configured rule has not been evaluated")
	}
	switch rule.State {
	case "inactive", "pending", "firing", "recovering":
	default:
		return errors.New("invalid runtime rule state")
	}
	if len(rule.Alerts) == 0 {
		return errors.New("runtime rule is missing alert instances")
	}
	var instances []runtimeAlert
	if err := json.Unmarshal(rule.Alerts, &instances); err != nil {
		return errors.New("invalid runtime alert instances")
	}
	if rule.State == "firing" && len(instances) == 0 {
		return errors.New("firing rule has no runtime instances")
	}
	hasFiring, hasPending := false, false
	for _, instance := range instances {
		if strings.TrimSpace(instance.Labels["alertname"]) == "" {
			return errors.New("runtime alert is missing labels")
		}
		labels := make(map[string]string, len(instance.Labels)+1)
		for key, value := range instance.Labels {
			if key != "" && value != "" {
				labels[key] = value
			}
		}
		state, err := parseInstanceState(instance.State)
		if err != nil {
			return err
		}
		switch state {
		case statePending:
			hasPending = true
			continue
		case stateNormal:
			continue
		case stateNoData, stateError:
			labels["rulename"] = labels["alertname"]
			if state == stateNoData {
				labels["alertname"] = "DatasourceNoData"
			} else {
				labels["alertname"] = "DatasourceError"
			}
		case stateAlerting:
			hasFiring = true
		case stateRecovering:
			// A recovering instance is already leaving the alerting state; Grafana
			// may remove its Alertmanager alert before the instance disappears from
			// the runtime document. Delivery is required only while it still fires.
			hasFiring = true
			continue
		}
		alert, delivered := deliveries[deliveryKey(rule.UID, labels)]
		if !delivered || !alert.covers(instance.ActiveAt, state == stateAlerting, evaluation) {
			return errors.New("firing runtime alert is not present in Alertmanager")
		}
	}
	if rule.State == "firing" && !hasFiring || rule.State == "pending" && !hasPending {
		return errors.New("runtime rule state is inconsistent with its instances")
	}
	return nil
}

func expectJSONDelim(decoder *json.Decoder, want json.Delim) error {
	tokenValue, err := decoder.Token()
	if err != nil {
		return err
	}
	delim, ok := tokenValue.(json.Delim)
	if !ok || delim != want {
		return errors.New("invalid runtime rule response")
	}
	return nil
}

func skipJSONValue(decoder *json.Decoder) error {
	tokenValue, err := decoder.Token()
	if err != nil {
		return err
	}
	delim, ok := tokenValue.(json.Delim)
	if !ok {
		return nil
	}
	switch delim {
	case '{':
		for decoder.More() {
			if _, err := decoder.Token(); err != nil {
				return err
			}
			if err := skipJSONValue(decoder); err != nil {
				return err
			}
		}
		_, err = decoder.Token()
		return err
	case '[':
		for decoder.More() {
			if err := skipJSONValue(decoder); err != nil {
				return err
			}
		}
		_, err = decoder.Token()
		return err
	default:
		return errors.New("invalid runtime rule response")
	}
}

type deliveryIndex map[string]alertmanagerAlert

func (alert alertmanagerAlert) covers(activeAt string, alerting bool, evaluation time.Time) bool {
	active, err := parseTimestamp(activeAt)
	if err != nil || active.IsZero() {
		return false
	}
	start, err := parseTimestamp(alert.StartsAt)
	if err != nil || start.IsZero() || start.After(active) {
		return false
	}
	if start.Equal(active) {
		return true
	}
	// Recovering → Alerting can advance activeAt without closing the delivery.
	// An older start only counts if Alertmanager refreshed it after that transition.
	updated, updateErr := parseTimestamp(alert.UpdatedAt)
	end, endErr := parseTimestamp(alert.EndsAt)
	return alerting && updateErr == nil && endErr == nil && !updated.Before(active) && end.After(updated) && end.After(evaluation)
}

func deliveryKey(uid string, labels map[string]string) string {
	// JSON encoding of strings and string maps cannot fail and sorts map keys.
	key, _ := json.Marshal(struct {
		UID    string
		Labels map[string]string
	}{uid, labels})
	return string(key)
}
