package storage

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/mlimarenko/grafana-problem-desk/pkg/models"
	"github.com/mlimarenko/grafana-problem-desk/pkg/policy"
	"modernc.org/sqlite"
)

func init() {
	sqlite.MustRegisterDeterministicScalarFunction("problemdesk_lower", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		text, ok := args[0].(string)
		if !ok {
			return nil, fmt.Errorf("invalid text value")
		}
		return strings.ToLower(text), nil
	})
	sqlite.MustRegisterDeterministicScalarFunction("problemdesk_first_nonblank", -1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		for _, arg := range args {
			text, _ := arg.(string)
			if value := strings.TrimSpace(text); value != "" {
				return value, nil
			}
		}
		return "", nil
	})
	sqlite.MustRegisterDeterministicScalarFunction("problemdesk_duration", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		start, okStart := args[0].(string)
		end, okEnd := args[1].(string)
		if !okStart || !okEnd || start == "" || end == "" {
			return nil, nil
		}
		a, err := time.Parse(time.RFC3339Nano, start)
		if err != nil {
			return nil, err
		}
		b, err := time.Parse(time.RFC3339Nano, end)
		if err != nil {
			return nil, err
		}
		return float64(b.Unix()-a.Unix()) + float64(b.Nanosecond()-a.Nanosecond())/1e9, nil
	})
	sqlite.MustRegisterDeterministicScalarFunction("problemdesk_contains", 2, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		text, okText := args[0].(string)
		query, okQuery := args[1].(string)
		if !okText || !okQuery {
			return nil, fmt.Errorf("invalid search value")
		}
		if strings.Contains(strings.ToLower(text), strings.ToLower(query)) {
			return int64(1), nil
		}
		return int64(0), nil
	})
	sqlite.MustRegisterDeterministicScalarFunction("problemdesk_time_key", 1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		raw, ok := args[0].(string)
		if !ok {
			return nil, fmt.Errorf("invalid timestamp value")
		}
		if raw == "" {
			return nil, nil
		}
		instant, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return nil, err
		}
		instant = instant.UTC()
		if instant.Year() < 0 || instant.Year() > 9999 {
			return nil, fmt.Errorf("timestamp out of range")
		}
		return instant.Format("2006-01-02T15:04:05.000000000Z"), nil
	})
}

// ProblemQuery is validated by the resource handler before use. Severity is the
// configured level-id filter; WorkState and Workflow select tracked rows only.
type ProblemQuery struct {
	View, State, Severity, WorkState, Workflow, Host, Group, Assignee, Assignment, Ack, Search, LabelKey, LabelValue string
	Sort, Order                                                                                                      string
	HostExact                                                                                                        bool
	From, To, Now                                                                                                    time.Time
	Limit, Offset                                                                                                    int
	Title                                                                                                            string
	StartedFrom, StartedTo                                                                                           *time.Time
	MinDuration, MaxDuration                                                                                         *int64
}

// SuggestionQuery is the validated selection for GET /suggestions: the same
// listing filters plus the field to complete.
type SuggestionQuery struct {
	ProblemQuery
	Field, Query, Key string
}

// suggestionLimit caps the distinct values returned by one suggestion request.
const suggestionLimit = 100

var hostExpr, hostContains = hostExpressions()

// Exact selection uses the first nonblank label; typed fragments match any of them.
func hostExpressions() (string, string) {
	keys := []string{"host", "hostname", "piping_host_name", "instance", "address", "ip", "piping_host_address", "piping_primary_ip4", "piping_target_address"}
	fields := make([]string, len(keys))
	for i, key := range keys {
		fields[i] = `json_extract(labels, '$.` + key + `')`
	}
	return `problemdesk_first_nonblank(` + strings.Join(fields, ", ") + `)`,
		`EXISTS (SELECT 1 FROM json_each(problems.labels) AS target WHERE target.key IN ('` + strings.Join(keys, "','") + `') AND problemdesk_contains(target.value, ?))`
}

const groupExpr = `json_extract(labels, '$.group')`
const titleExpr = `problemdesk_first_nonblank(json_extract(annotations, '$.summary'), json_extract(labels, '$.alertname'))`
const durationExpr = `problemdesk_duration(starts_at, CASE WHEN status='active' THEN ? ELSE ends_at END)`

// levelRankCase builds a parameterized rank expression for the active levels.
// Retired level ids fall below every configured level.
func levelRankCase(compiled *policy.Compiled) (string, []any) {
	var builder strings.Builder
	builder.WriteString("CASE level_id")
	args := make([]any, 0, len(compiled.Doc.Levels)*2)
	for _, level := range compiled.Doc.Levels {
		builder.WriteString(" WHEN ? THEN ?")
		args = append(args, level.ID, level.Rank)
	}
	builder.WriteString(" ELSE 0 END")
	return builder.String(), args
}

// selection assembles the organization, view and filter predicate shared by
// listing and suggestions. omit names the filter being completed and is left
// out so suggestions span the whole filtered selection except that field.
func (q ProblemQuery) selection(orgID int64, omit string) (base []string, baseArgs []any, filter string, args []any, err error) {
	base = []string{"org_id = ?"}
	baseArgs = []any{orgID}
	stamp := func(t time.Time) string { return t.UTC().Format(time.RFC3339Nano) }
	switch q.View {
	case "problems":
		base = append(base, "status = 'active'")
	case "recent":
		base = append(base, "(status = 'active' OR (status = 'recovered' AND problemdesk_time_key(ends_at) >= problemdesk_time_key(?) AND problemdesk_time_key(ends_at) <= problemdesk_time_key(?)))")
		baseArgs = append(baseArgs, stamp(q.From), stamp(q.To))
	case "history":
		base = append(base, "problemdesk_time_key(starts_at) <= problemdesk_time_key(?) AND (status = 'active' OR problemdesk_time_key(ends_at) >= problemdesk_time_key(?))")
		baseArgs = append(baseArgs, stamp(q.To), stamp(q.From))
	default:
		return nil, nil, "", nil, fmt.Errorf("invalid view")
	}
	where := append([]string{}, base...)
	args = append([]any{}, baseArgs...)
	add := func(clause string, values ...any) { where = append(where, clause); args = append(args, values...) }
	if q.State == "active" || q.State == "recovered" {
		add("status = ?", q.State)
	}
	if q.Severity != "" {
		add("level_id = ?", q.Severity)
	}
	if q.Workflow != "" {
		add("workflow_id IS NOT NULL AND workflow_id = ?", q.Workflow)
	}
	if q.WorkState != "" {
		add("state_id IS NOT NULL AND state_id = ?", q.WorkState)
	}
	if q.Host != "" && omit != "host" {
		if q.HostExact {
			add(hostExpr+" = ?", q.Host)
		} else {
			add(hostContains, q.Host)
		}
	}
	if q.Group != "" && omit != "group" {
		add(groupExpr+" = ?", q.Group)
	}
	if q.Assignee != "" {
		add("assignee = ?", q.Assignee)
	}
	if q.Assignment == "assigned" {
		add("assignee <> ''")
	}
	if q.Assignment == "unassigned" {
		add("assignee = ''")
	}
	if q.Ack == "acknowledged" {
		add("acknowledged_by <> ''")
	}
	if q.Ack == "unacknowledged" {
		add("acknowledged_by = ''")
	}
	if q.Search != "" {
		add(`(problemdesk_contains(fingerprint, ?) OR EXISTS (SELECT 1 FROM json_each(problems.labels) WHERE problemdesk_contains(COALESCE(key, ''), ?) OR problemdesk_contains(COALESCE(value, ''), ?)) OR EXISTS (SELECT 1 FROM json_each(problems.annotations) WHERE problemdesk_contains(COALESCE(key, ''), ?) OR problemdesk_contains(COALESCE(value, ''), ?)))`, q.Search, q.Search, q.Search, q.Search, q.Search)
	}
	if q.LabelKey != "" && omit != "label" {
		add("EXISTS (SELECT 1 FROM json_each(problems.labels) WHERE key = ? AND value = ?)", q.LabelKey, q.LabelValue)
	}
	if q.Title != "" {
		add("problemdesk_contains("+titleExpr+", ?)", q.Title)
	}
	if q.StartedFrom != nil {
		add("problemdesk_time_key(starts_at) >= problemdesk_time_key(?)", stamp(*q.StartedFrom))
	}
	if q.StartedTo != nil {
		add("problemdesk_time_key(starts_at) <= problemdesk_time_key(?)", stamp(*q.StartedTo))
	}
	if q.MinDuration != nil {
		add(durationExpr+" >= ?", stamp(q.Now), *q.MinDuration)
	}
	if q.MaxDuration != nil {
		add(durationExpr+" <= ?", stamp(q.Now), *q.MaxDuration)
	}
	return base, baseArgs, strings.Join(where, " AND "), args, nil
}

// GetProblems reads the page, counts, level summary and view facets from one SQLite snapshot.
func (s *Store) GetProblems(ctx context.Context, orgID int64, q ProblemQuery) (models.ProblemsResponse, error) {
	snapshot, err := s.ActivePolicy(ctx, orgID)
	if err != nil {
		return models.ProblemsResponse{}, err
	}
	r := models.ProblemsResponse{
		Problems:       []models.Problem{},
		Facets:         models.ProblemFacets{Assignees: []string{}, LabelKeys: []string{}},
		Levels:         snapshot.Doc.Levels,
		SeverityKey:    snapshot.Doc.SeverityKey,
		PolicyRevision: snapshot.Revision,
		Summary:        models.ProblemSummary{ByLevel: map[string]int{}},
	}
	for _, level := range snapshot.Doc.Levels {
		r.Summary.ByLevel[level.ID] = 0
	}

	base, baseArgs, filter, args, err := q.selection(orgID, "")
	if err != nil {
		return r, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return r, err
	}
	defer tx.Rollback()
	countSQL := `SELECT count(*), COALESCE(sum(status='active'),0), COALESCE(sum(status='recovered'),0), COALESCE(sum(acknowledged_by<>''),0), COALESCE(sum(acknowledged_by=''),0), COALESCE(sum(assignee=''),0) FROM problems WHERE ` + filter
	if err = tx.QueryRowContext(ctx, countSQL, args...).Scan(&r.Total, &r.Summary.Active, &r.Summary.Recovered, &r.Summary.Acknowledged, &r.Summary.Unacknowledged, &r.Summary.Unassigned); err != nil {
		return r, err
	}

	// Level summary spans the whole filtered selection, retired ids included.
	byLevelSQL := `SELECT level_id, count(*) FROM problems WHERE ` + filter + ` GROUP BY level_id`
	levelRows, err := tx.QueryContext(ctx, byLevelSQL, args...)
	if err != nil {
		return r, err
	}
	for levelRows.Next() {
		var levelID string
		var count int
		if err = levelRows.Scan(&levelID, &count); err != nil {
			levelRows.Close()
			return r, err
		}
		r.Summary.ByLevel[levelID] += count
	}
	if err = levelRows.Err(); err != nil {
		levelRows.Close()
		return r, err
	}
	if err = levelRows.Close(); err != nil {
		return r, err
	}

	rankExpr, rankArgs := levelRankCase(snapshot.Compiled)
	sorts := map[string]string{"severity": rankExpr, "started": "problemdesk_time_key(starts_at)", "recovered": "problemdesk_time_key(ends_at)", "duration": durationExpr, "name": "problemdesk_lower(" + titleExpr + ")", "host": "problemdesk_lower(" + hostExpr + ")", "status": "status", "assignee": "problemdesk_lower(assignee)", "ack": "(acknowledged_by <> '')"}
	sortExpr, ok := sorts[q.Sort]
	if !ok || (q.Order != "asc" && q.Order != "desc") {
		return r, fmt.Errorf("invalid sort")
	}
	direction := strings.ToUpper(q.Order)
	orderClause := sortExpr + " " + direction + ", id " + direction
	if q.Sort == "assignee" {
		orderClause = "(assignee = '') ASC, " + orderClause
	}
	if q.Sort == "severity" {
		orderClause = rankExpr + " " + direction + ", level_id ASC, id " + direction
	}
	selectArgs := append([]any{}, args...)
	if q.Sort == "duration" {
		selectArgs = append(selectArgs, q.Now.UTC().Format(time.RFC3339Nano))
	}
	if q.Sort == "severity" {
		selectArgs = append(selectArgs, rankArgs...)
	}
	selectArgs = append(selectArgs, q.Limit, q.Offset)
	rows, err := tx.QueryContext(ctx, `SELECT id, fingerprint, starts_at, ends_at, status, labels, annotations, generator_url, acknowledged_by, acknowledged_at, assignee, last_seen_at, level_id, workflow_id, state_id FROM problems WHERE `+filter+` ORDER BY `+orderClause+` LIMIT ? OFFSET ?`, selectArgs...)
	if err != nil {
		return r, err
	}
	for rows.Next() {
		var p models.Problem
		var labels, annotations string
		var workflowID, stateID sql.NullString
		if err = rows.Scan(&p.ID, &p.Fingerprint, &p.StartsAt, &p.EndsAt, &p.Status, &labels, &annotations, &p.GeneratorURL, &p.AcknowledgedBy, &p.AcknowledgedAt, &p.Assignee, &p.LastSeenAt, &p.LevelID, &workflowID, &stateID); err != nil {
			rows.Close()
			return r, err
		}
		if workflowID.Valid {
			value := workflowID.String
			p.WorkflowID = &value
		}
		if stateID.Valid {
			value := stateID.String
			p.StateID = &value
		}
		if err = json.Unmarshal([]byte(labels), &p.Labels); err != nil {
			rows.Close()
			return r, err
		}
		if err = json.Unmarshal([]byte(annotations), &p.Annotations); err != nil {
			rows.Close()
			return r, err
		}
		if p.Labels == nil {
			p.Labels = map[string]string{}
		}
		if p.Annotations == nil {
			p.Annotations = map[string]string{}
		}
		r.Problems = append(r.Problems, p)
	}
	if err = rows.Err(); err != nil {
		rows.Close()
		return r, err
	}
	if err = rows.Close(); err != nil {
		return r, err
	}
	baseSQL := strings.Join(base, " AND ")
	queries := []struct {
		sql  string
		dest *[]string
	}{
		{`SELECT DISTINCT assignee AS value FROM problems WHERE ` + baseSQL + ` AND assignee <> '' ORDER BY value LIMIT 200`, &r.Facets.Assignees},
		{`SELECT DISTINCT json_each.key AS value FROM problems, json_each(problems.labels) WHERE ` + baseSQL + ` AND json_each.key IS NOT NULL ORDER BY value LIMIT 200`, &r.Facets.LabelKeys},
	}
	for _, query := range queries {
		rows, err = tx.QueryContext(ctx, query.sql, baseArgs...)
		if err != nil {
			return r, err
		}
		for rows.Next() {
			var v string
			if err = rows.Scan(&v); err != nil {
				rows.Close()
				return r, err
			}
			*query.dest = append(*query.dest, v)
		}
		if err = rows.Err(); err != nil {
			rows.Close()
			return r, err
		}
		if err = rows.Close(); err != nil {
			return r, err
		}
	}
	if err = tx.Commit(); err != nil {
		return r, err
	}
	return r, nil
}

// GetSuggestions reads distinct field values from the whole filtered selection,
// skipping limit, offset and the filter being completed.
func (s *Store) GetSuggestions(ctx context.Context, orgID int64, q SuggestionQuery) (models.SuggestionResponse, error) {
	r := models.SuggestionResponse{Values: []string{}}
	_, _, filter, args, err := q.selection(orgID, q.Field)
	if err != nil {
		return r, err
	}
	var valueExpr, source, extra string
	switch q.Field {
	case "host":
		valueExpr, source = hostExpr, "problems"
		extra = " AND " + valueExpr + ` <> ''`
	case "group":
		valueExpr, source = groupExpr, "problems"
		extra = " AND " + valueExpr + ` IS NOT NULL AND ` + valueExpr + ` <> ''`
	case "label":
		valueExpr, source = "json_each.value", "problems, json_each(problems.labels)"
		extra = " AND json_each.key = ?"
		args = append(args, q.Key)
	default:
		return r, fmt.Errorf("invalid suggestion field")
	}
	if q.Query != "" && q.Field == "host" {
		extra += " AND " + hostContains
		args = append(args, q.Query)
	} else if q.Query != "" {
		extra += " AND problemdesk_contains(COALESCE(" + valueExpr + ", ''), ?)"
		args = append(args, q.Query)
	}
	rows, err := s.db.QueryContext(ctx, `SELECT DISTINCT `+valueExpr+` AS value FROM `+source+` WHERE `+filter+extra+` ORDER BY value LIMIT ?`, append(args, suggestionLimit+1)...)
	if err != nil {
		return r, err
	}
	defer rows.Close()
	for rows.Next() {
		var value string
		if err = rows.Scan(&value); err != nil {
			return r, err
		}
		r.Values = append(r.Values, value)
	}
	if err = rows.Err(); err != nil {
		return r, err
	}
	if len(r.Values) > suggestionLimit {
		r.Values = r.Values[:suggestionLimit]
		r.Truncated = true
	}
	return r, nil
}
