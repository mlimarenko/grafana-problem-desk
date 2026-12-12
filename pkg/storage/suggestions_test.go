package storage

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func suggestionValues(t *testing.T, store *Store, orgID int64, q SuggestionQuery) ([]string, bool) {
	t.Helper()
	r, err := store.GetSuggestions(context.Background(), orgID, q)
	if err != nil {
		t.Fatalf("suggest %s/%s: %v", q.Field, q.Query, err)
	}
	return r.Values, r.Truncated
}

func hasValue(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}

func TestHostAddressSelection(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)
	now := time.Date(2026, 1, 1, 1, 0, 0, 0, time.UTC)
	alerts := []SnapshotAlert{
		{Fingerprint: "named", Labels: map[string]string{
			"hostname": "worker", "instance": "exporter", "group": "ops",
			"address": "192.0.2.1", "ip": "192.0.2.2", "piping_host_address": "192.0.2.3",
			"piping_primary_ip4": "192.0.2.4", "piping_target_address": "192.0.2.5:9100",
		}},
		{Fingerprint: "unnamed", Labels: map[string]string{"address": "192.0.2.3", "group": "edge"}},
		{Fingerprint: "unrelated", Labels: map[string]string{"host": "other", "note": "192.0.2.3", "group": "ops"}},
	}
	for i := range alerts {
		alerts[i].StartsAt = now.Add(-time.Hour).Format(time.RFC3339)
	}
	if err := store.SyncSnapshot(ctx, 1, now, alerts); err != nil {
		t.Fatal(err)
	}
	q := ProblemQuery{View: "problems", Group: "ops", Sort: "host", Order: "asc", Now: now, Limit: 10}
	for _, fragment := range []string{"192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4", "2.5:91"} {
		q.Host = fragment
		values, _ := suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: q, Field: "host", Query: fragment})
		if len(values) != 1 || values[0] != "worker" {
			t.Errorf("suggested hosts for %q: %v", fragment, values)
		}
		listing, err := store.GetProblems(ctx, 1, q)
		if err != nil || len(listing.Problems) != 1 || listing.Problems[0].Fingerprint != "named" {
			t.Errorf("search for %q: %d rows, %v", fragment, listing.Total, err)
		}
	}
	q.Host, q.Group, q.HostExact = "192.0.2.3", "", true
	listing, err := store.GetProblems(ctx, 1, q)
	if err != nil || len(listing.Problems) != 1 || listing.Problems[0].Fingerprint != "unnamed" {
		t.Fatalf("selection by displayed address: %d rows, %v", listing.Total, err)
	}
}

func TestSuggestionsSelection(t *testing.T) {
	ctx := context.Background()
	store := openTestStore(t)
	start := "2026-01-01T00:00:00Z"
	observed := time.Date(2026, 1, 1, 1, 0, 0, 0, time.UTC)
	alerts := make([]SnapshotAlert, 0, 256)
	for i := 0; i < 250; i++ {
		host := fmt.Sprintf("bulk-%03d", i)
		alerts = append(alerts, SnapshotAlert{Fingerprint: "bulk-" + host, StartsAt: start, Labels: map[string]string{"host": host, "severity": "warning"}})
	}
	alerts[0].Labels["group"], alerts[0].Labels["team"] = "Группа-А", "Ops"
	alerts[1].Labels["group"], alerts[1].Labels["team"] = "группа-а", "ops"
	alerts[2].Labels["group"], alerts[2].Labels["team"] = "team-b", "Dev"
	alerts[3].Labels["note"] = "x' OR '1'='1"
	alerts = append(alerts,
		SnapshotAlert{Fingerprint: "crit-one", StartsAt: start, Labels: map[string]string{"host": "crit-one", "severity": "critical"}},
		SnapshotAlert{Fingerprint: "crit-two", StartsAt: start, Labels: map[string]string{"host": "crit-two", "severity": "critical"}},
		SnapshotAlert{Fingerprint: "hostname", StartsAt: start, Labels: map[string]string{"host": " ", "hostname": " hostname-only ", "instance": "instance-only", "severity": "warning"}},
		SnapshotAlert{Fingerprint: "pipe", StartsAt: start, Labels: map[string]string{"piping_host_name": "pipe-only", "severity": "warning"}},
		SnapshotAlert{Fingerprint: "hostwins", StartsAt: start, Labels: map[string]string{"host": "host-wins", "piping_host_name": "pipe-ignored", "severity": "warning"}},
		SnapshotAlert{Fingerprint: "beyond", StartsAt: start, Labels: map[string]string{"host": "zzz-beyond-200", "severity": "warning"}},
	)
	if err := store.SyncSnapshot(ctx, 1, observed, alerts); err != nil {
		t.Fatal(err)
	}
	if err := store.SyncSnapshot(ctx, 2, observed, []SnapshotAlert{{Fingerprint: "org2", StartsAt: start, Labels: map[string]string{"host": "org2-only", "group": "org2-group", "team": "org2-team", "severity": "critical"}}}); err != nil {
		t.Fatal(err)
	}
	base := ProblemQuery{View: "problems", State: "all", Sort: "started", Order: "desc", Now: observed}

	// The cap covers the whole selection: 100 distinct values and a truncation flag.
	values, truncated := suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "host"})
	if !truncated || len(values) != suggestionLimit || values[0] != "bulk-000" || values[suggestionLimit-1] != "bulk-099" {
		t.Fatalf("host cap: truncated=%v values=%v", truncated, values)
	}

	// Matches that live past the first 200 rows are still found; limit/offset are ignored.
	beyond := base
	beyond.Limit, beyond.Offset = 1, 5
	values, truncated = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: beyond, Field: "host", Query: "bulk-24"})
	if truncated || len(values) != 10 || values[0] != "bulk-240" || values[9] != "bulk-249" {
		t.Fatalf("beyond 200: truncated=%v values=%v", truncated, values)
	}

	// host follows targetName priority and is matched case-insensitively.
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "host", Query: "ONLY"})
	if !hasValue(values, "hostname-only") || !hasValue(values, "pipe-only") || len(values) != 2 {
		t.Fatalf("target name: %v", values)
	}
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "host", Query: "instance-only"})
	if len(values) != 1 || values[0] != "hostname-only" {
		t.Fatalf("instance should suggest the displayed host: %v", values)
	}
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "host", Query: "host-wins"})
	if len(values) != 1 || values[0] != "host-wins" {
		t.Fatalf("host label wins over piping_host_name: %v", values)
	}

	// group is the exact labels.group value; search is literal and case-insensitive including Cyrillic.
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "group", Query: "ГРУППА"})
	if len(values) != 2 || !hasValue(values, "Группа-А") || !hasValue(values, "группа-а") {
		t.Fatalf("group search: %v", values)
	}
	grouped := base
	grouped.Group = "Группа-А"
	listing, err := store.GetProblems(ctx, 1, grouped)
	if err != nil || listing.Total != 1 {
		t.Fatalf("group exact: %+v %v", listing.Total, err)
	}
	grouped.Group = "ГРУППА-А"
	if listing, err = store.GetProblems(ctx, 1, grouped); err != nil || listing.Total != 0 {
		t.Fatalf("group is case-sensitive when filtering: %+v %v", listing.Total, err)
	}

	// The suggested field's own filter is skipped; other filters still apply.
	pendingGroup := base
	pendingGroup.Group = "team-b"
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: pendingGroup, Field: "group"})
	if !hasValue(values, "Группа-А") || !hasValue(values, "группа-а") || !hasValue(values, "team-b") {
		t.Fatalf("group filter omitted: %v", values)
	}
	pendingHost := base
	pendingHost.Host = "bulk-000"
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: pendingHost, Field: "host", Query: "crit-one"})
	if len(values) != 1 || values[0] != "crit-one" {
		t.Fatalf("host filter omitted: %v", values)
	}
	pendingLabel := base
	pendingLabel.LabelKey, pendingLabel.LabelValue = "team", "Ops"
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: pendingLabel, Field: "label", Key: "team"})
	if len(values) != 3 || !hasValue(values, "Ops") || !hasValue(values, "ops") || !hasValue(values, "Dev") {
		t.Fatalf("label filter omitted: %v", values)
	}

	// label values are read from the named key without SQL interpolation.
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "label", Key: "team", Query: "OPS"})
	if len(values) != 2 || !hasValue(values, "Ops") || !hasValue(values, "ops") {
		t.Fatalf("label search: %v", values)
	}
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "label", Key: "note"})
	if len(values) != 1 || values[0] != "x' OR '1'='1" {
		t.Fatalf("literal label value: %v", values)
	}
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "label", Key: "' OR 1=1 --"})
	if len(values) != 0 {
		t.Fatalf("label key must be bound: %v", values)
	}

	// Other filters narrow the whole suggestion selection.
	critical := base
	critical.Severity = "critical"
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: critical, Field: "host"})
	if len(values) != 2 || !hasValue(values, "crit-one") || !hasValue(values, "crit-two") {
		t.Fatalf("filtered selection: %v", values)
	}

	// Organization scope holds for every field.
	for _, field := range []string{"host", "group"} {
		values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: field, Query: "org2"})
		if len(values) != 0 {
			t.Fatalf("cross-org %s: %v", field, values)
		}
	}
	values, _ = suggestionValues(t, store, 1, SuggestionQuery{ProblemQuery: base, Field: "label", Key: "team", Query: "org2"})
	if len(values) != 0 {
		t.Fatalf("cross-org label: %v", values)
	}
	values, _ = suggestionValues(t, store, 2, SuggestionQuery{ProblemQuery: base, Field: "host"})
	if len(values) != 1 || values[0] != "org2-only" {
		t.Fatalf("own org suggestions: %v", values)
	}

	// Partial host stays the default; hostExact matches only the displayed name.
	partial := base
	partial.Host, partial.Sort, partial.Order, partial.Limit = "bulk-12", "started", "desc", 50
	if listing, err = store.GetProblems(ctx, 1, partial); err != nil || listing.Total != 10 {
		t.Fatalf("partial host: %+v %v", listing.Total, err)
	}
	partial.Host, partial.HostExact = "bulk-120", true
	if listing, err = store.GetProblems(ctx, 1, partial); err != nil || listing.Total != 1 || len(listing.Problems) != 1 {
		t.Fatalf("exact host: %+v %v", listing.Total, err)
	}
	if listing.Problems[0].Labels["host"] != "bulk-120" {
		t.Fatalf("exact host row: %+v", listing.Problems[0].Labels)
	}
	partial.Host = "bulk-12"
	if listing, err = store.GetProblems(ctx, 1, partial); err != nil || listing.Total != 0 {
		t.Fatalf("exact host requires the full name: %+v %v", listing.Total, err)
	}
}
