package plugin_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"testing"
	"time"

	"github.com/grafana/grafana-plugin-sdk-go/backend"
	"github.com/mlimarenko/grafana-problem-desk/pkg/models"
	"github.com/mlimarenko/grafana-problem-desk/pkg/plugin"
	"github.com/mlimarenko/grafana-problem-desk/pkg/storage"
)

func TestSuggestionsEndpoint(t *testing.T) {
	ctx := context.Background()
	store, err := storage.Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	alert := func(fp, host, severity, group, team string) storage.SnapshotAlert {
		return storage.SnapshotAlert{Fingerprint: fp, StartsAt: t0.Format(time.RFC3339Nano), Labels: map[string]string{"host": host, "severity": severity, "group": group, "team": team}}
	}
	if err = store.SyncSnapshot(ctx, 1, t0, []storage.SnapshotAlert{
		alert("a", "alpha", "warning", "Team-A", "Ops"),
		alert("b", "Beta", "warning", "Team-B", "ops"),
		alert("c", "Gamma", "critical", "Team-A", "Dev"),
	}); err != nil {
		t.Fatal(err)
	}
	if err = store.SyncSnapshot(ctx, 2, t0, []storage.SnapshotAlert{alert("secret", "secret-host", "critical", "Team-X", "Secret")}); err != nil {
		t.Fatal(err)
	}
	app := plugin.NewAppWithStore(backend.AppInstanceSettings{}, store, nil)
	defer app.Dispose()
	user := &backend.User{Login: "reader", Role: "Viewer"}
	suggest := func(values url.Values) (models.SuggestionResponse, int) {
		t.Helper()
		response := call(app, http.MethodGet, "suggestions?"+values.Encode(), 1, user, nil, nil)
		var r models.SuggestionResponse
		if response.Status == http.StatusOK {
			if err := json.Unmarshal(response.Body, &r); err != nil {
				t.Fatal(err)
			}
		}
		return r, response.Status
	}
	contains := func(values []string, want string) bool {
		for _, value := range values {
			if value == want {
				return true
			}
		}
		return false
	}

	q := url.Values{"field": {"host"}, "q": {"ALPHA"}}
	r, status := suggest(q)
	if status != http.StatusOK || r.Truncated || len(r.Values) != 1 || r.Values[0] != "alpha" {
		t.Fatalf("host: %d %+v", status, r)
	}
	q = url.Values{"field": {"group"}, "q": {"team"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 2 || !contains(r.Values, "Team-A") || !contains(r.Values, "Team-B") {
		t.Fatalf("group: %d %+v", status, r)
	}
	q = url.Values{"field": {"label"}, "key": {"team"}, "q": {"OPS"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 2 || !contains(r.Values, "Ops") || !contains(r.Values, "ops") {
		t.Fatalf("label: %d %+v", status, r)
	}
	q = url.Values{"field": {"label"}, "key": {"team"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 3 {
		t.Fatalf("label without query: %d %+v", status, r)
	}

	// The completed filter is omitted while the remaining filters persist.
	q = url.Values{"field": {"label"}, "key": {"team"}, "labelKey": {"team"}, "labelValue": {"Ops"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 3 {
		t.Fatalf("label filter omitted: %d %+v", status, r)
	}
	q = url.Values{"field": {"group"}, "group": {"Team-A"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 2 || !contains(r.Values, "Team-B") {
		t.Fatalf("group filter omitted: %d %+v", status, r)
	}
	q = url.Values{"field": {"host"}, "host": {"Alpha"}, "severity": {"critical"}}
	if r, status = suggest(q); status != http.StatusOK || len(r.Values) != 1 || r.Values[0] != "Gamma" {
		t.Fatalf("combination: %d %+v", status, r)
	}

	list := func(values url.Values) models.ProblemsResponse {
		t.Helper()
		response := call(app, http.MethodGet, "problems?"+values.Encode(), 1, user, nil, nil)
		if response.Status != http.StatusOK {
			t.Fatalf("listing %s: %d %s", values.Encode(), response.Status, response.Body)
		}
		var listing models.ProblemsResponse
		if err := json.Unmarshal(response.Body, &listing); err != nil {
			t.Fatal(err)
		}
		return listing
	}
	if listing := list(url.Values{"host": {"Bet"}}); listing.Total != 1 {
		t.Fatalf("partial host: %+v", listing)
	}
	if listing := list(url.Values{"host": {"Bet"}, "hostExact": {"1"}}); listing.Total != 0 {
		t.Fatalf("exact host must match the full name: %+v", listing)
	}
	if listing := list(url.Values{"host": {"Beta"}, "hostExact": {"1"}}); listing.Total != 1 {
		t.Fatalf("exact host: %+v", listing)
	}
	if listing := list(url.Values{"group": {"Team-A"}}); listing.Total != 2 {
		t.Fatalf("group filter: %+v", listing)
	}
	if listing := list(url.Values{"group": {"team-a"}}); listing.Total != 0 {
		t.Fatalf("group filter is exact: %+v", listing)
	}
	if listing := list(url.Values{"sort": {"host"}, "order": {"asc"}}); len(listing.Problems) != 3 || listing.Problems[0].Labels["host"] != "alpha" || listing.Problems[2].Labels["host"] != "Gamma" {
		t.Fatalf("host sort asc: %+v", listing.Problems)
	}
	if listing := list(url.Values{"sort": {"host"}, "order": {"desc"}}); len(listing.Problems) != 3 || listing.Problems[0].Labels["host"] != "Gamma" {
		t.Fatalf("host sort desc: %+v", listing.Problems)
	}

	for _, values := range []url.Values{
		{"field": {"owner"}},
		{"field": {"label"}},
		{"field": {"host"}, "key": {"team"}},
		{"field": {"host"}, "hostExact": {"0"}},
		{"field": {"host"}, "hostExact": {"2"}},
		{"field": {"host"}, "view": {"bad"}},
		{"field": {"host"}, "limit": {"0"}},
	} {
		if _, status = suggest(values); status != http.StatusBadRequest {
			t.Errorf("%s status %d", values.Encode(), status)
		}
	}
	if response := call(app, http.MethodPost, "suggestions", 1, user, nil, nil); response.Status != http.StatusMethodNotAllowed {
		t.Fatalf("method: %d", response.Status)
	}
}
