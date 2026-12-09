package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
)

// Fixture ids: 0 A, 1 B, 2 C, 3 D, 4 E, 5 F, 6 I (isolated), 7 film hub, 8 band hub.
func fixture() (*graph.Graph, *index.Index) {
	names := []string{"Alice Adams", "Bob Brown", "Carol Clark", "Dave Davis", "Eve Evans", "Frank Ford", "Ivy Isolated", "Big Film", "The Band"}
	var ents []index.Entity
	for i, n := range names {
		ents = append(ents, index.Entity{QID: fmt.Sprintf("Q%d", i+1), Name: n, Desc: "desc " + n, Sitelinks: 100 - i, Hub: i >= 7})
	}
	b := graph.NewBuilder(len(ents))
	b.MarkHub(7)
	b.MarkHub(8)
	b.AddEdge(0, 1, graph.Spouse)
	b.AddEdge(0, 7, graph.Cast)
	b.AddEdge(2, 7, graph.Cast)
	b.AddEdge(1, 3, graph.Sibling)
	b.AddEdge(3, 5, graph.Sibling)
	b.AddEdge(2, 8, graph.Member)
	b.AddEdge(4, 8, graph.Member)
	return b.Build(), index.New(ents)
}

func newServer(cfg Config) *Server {
	g, ix := fixture()
	return New(g, ix, Meta{Snapshot: "2026-12-09", People: 7}, cfg)
}

func get(s *Server, url string) (int, map[string]any, *httptest.ResponseRecorder) {
	req := httptest.NewRequest("GET", url, nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	var body map[string]any
	json.Unmarshal(rec.Body.Bytes(), &body)
	return rec.Code, body, rec
}

func TestPathHappy(t *testing.T) {
	s := newServer(Config{})
	code, body, _ := get(s, "/api/path?from=0&to=2")
	if code != 200 || body["degrees"] != float64(1) {
		t.Fatalf("code=%d body=%v", code, body)
	}
	steps := body["steps"].([]any)
	if len(steps) != 2 {
		t.Fatalf("steps = %v", steps)
	}
	s0, s1 := steps[0].(map[string]any), steps[1].(map[string]any)
	if s0["type"] != "cast" || s0["label"] != "cast member in" || s0["to"] != float64(7) {
		t.Fatalf("step0 = %v", s0)
	}
	if s1["label"] != "has cast member" { // hub → person reads in the reverse direction
		t.Fatalf("step1 label = %v, want \"has cast member\"", s1["label"])
	}
	nodes := body["nodes"].([]any)
	if len(nodes) != 3 || nodes[0].(map[string]any)["name"] != "Alice Adams" || nodes[1].(map[string]any)["hub"] != true {
		t.Fatalf("nodes = %v", nodes)
	}
	code, body, _ = get(s, "/api/path?from=0&to=5")
	if code != 200 || body["degrees"] != float64(3) {
		t.Fatalf("A→F: code=%d body=%v", code, body)
	}
	if first := body["steps"].([]any)[0].(map[string]any); first["label"] != "spouse of" {
		t.Fatalf("first step = %v", first)
	}
}

func TestPathTypesFilter(t *testing.T) {
	s := newServer(Config{})
	if code, body, _ := get(s, "/api/path?from=0&to=2&types=personal"); code != 404 || body["error"] != "No path found in this dataset." {
		t.Fatalf("personal-only A→C: %d %v", code, body)
	}
	if code, _, _ := get(s, "/api/path?from=0&to=2&types=professional"); code != 200 {
		t.Fatalf("professional A→C: %d", code)
	}
	if code, _, _ := get(s, "/api/path?from=0&to=2&types=bogus"); code != 400 {
		t.Fatalf("bogus types: %d, want 400", code)
	}
}

func TestPathSameNode(t *testing.T) {
	code, body, _ := get(newServer(Config{}), "/api/path?from=3&to=3")
	if code != 200 || body["degrees"] != float64(0) || len(body["nodes"].([]any)) != 1 || len(body["steps"].([]any)) != 0 {
		t.Fatalf("code=%d body=%v", code, body)
	}
}

func TestPathNoPath404Message(t *testing.T) {
	code, body, _ := get(newServer(Config{}), "/api/path?from=0&to=6")
	if code != 404 || body["error"] != "No path found in this dataset." {
		t.Fatalf("code=%d body=%v", code, body)
	}
}

func TestPathBadIDs(t *testing.T) {
	s := newServer(Config{})
	for _, q := range []string{
		"from=&to=1", "from=abc&to=1", "from=-1&to=1", "from=999999999&to=1", "from=1e3&to=1", "from=0",
		"to=1", "from=0&to=99999999999999999999", "from=7&to=0", // 7 is a hub, not a person
	} {
		code, body, rec := get(s, "/api/path?"+q)
		if code != 400 && code != 404 {
			t.Errorf("%q → %d, want 400/404", q, code)
		}
		if _, ok := body["error"].(string); !ok || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%q → not a JSON error: %q", q, rec.Body.String())
		}
	}
}

func TestPathBudget422(t *testing.T) {
	// Two large components that are not connected: both sides expand until the work cap trips.
	const members = 3000
	n := 2*members + 2
	b := graph.NewBuilder(n)
	ents := make([]index.Entity, n)
	for i := range ents {
		ents[i] = index.Entity{Name: fmt.Sprintf("P%d", i)}
	}
	hubA, hubB := graph.NodeID(2*members), graph.NodeID(2*members+1)
	b.MarkHub(hubA)
	b.MarkHub(hubB)
	ents[hubA].Hub, ents[hubB].Hub = true, true
	for i := 0; i < members; i++ {
		b.AddEdge(graph.NodeID(i), hubA, graph.Cast)
		b.AddEdge(graph.NodeID(members+i), hubB, graph.Cast)
	}
	s := New(b.Build(), index.New(ents), Meta{}, Config{MaxVisited: 100})
	start := time.Now()
	code, body, _ := get(s, fmt.Sprintf("/api/path?from=0&to=%d", members))
	if code != 422 || !strings.Contains(body["error"].(string), "Search too large") {
		t.Fatalf("code=%d body=%v", code, body)
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("took %v", time.Since(start))
	}
}

func TestNetworkIsolatedIsZeros(t *testing.T) {
	code, body, rec := get(newServer(Config{}), "/api/network?id=6")
	if code != 200 || body["hop1"] != float64(0) || body["hop2"] != float64(0) || body["hop3"] != float64(0) {
		t.Fatalf("code=%d body=%v", code, body)
	}
	if !strings.Contains(rec.Body.String(), `"bridges":[]`) || !strings.Contains(rec.Body.String(), `"byType":{}`) {
		t.Fatalf("empty collections must serialise as [] and {}: %s", rec.Body.String())
	}
}

func TestNetworkHappy(t *testing.T) {
	code, body, _ := get(newServer(Config{}), "/api/network?id=0")
	// From A: spouse B and film co-star C are hop 1; D (via B) and E (via C's band) are hop 2; F is hop 3.
	if code != 200 || body["hop1"] != float64(2) || body["hop2"] != float64(2) {
		t.Fatalf("code=%d body=%v", code, body)
	}
	if body["hop3"] != float64(1) {
		t.Fatalf("hop3 = %v", body["hop3"])
	}
	by := body["byType"].(map[string]any)
	if by["spouse"] != float64(1) || by["cast"] != float64(1) {
		t.Fatalf("byType = %v", by)
	}
	if body["person"].(map[string]any)["name"] != "Alice Adams" {
		t.Fatalf("person = %v", body["person"])
	}
}

func TestNetworkBadID(t *testing.T) {
	for _, q := range []string{"", "id=x", "id=9999", "id=7"} {
		if code, _, _ := get(newServer(Config{}), "/api/network?"+q); code != 400 && code != 404 {
			t.Errorf("%q → %d", q, code)
		}
	}
}

func TestSearchEndpointBlank(t *testing.T) {
	s := newServer(Config{})
	for _, url := range []string{"/api/search", "/api/search?q=", "/api/search?q=%20%20", "/api/search?q=" + strings.Repeat("a", 5000)} {
		req := httptest.NewRequest("GET", url, nil)
		rec := httptest.NewRecorder()
		s.Handler().ServeHTTP(rec, req)
		if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "[]" {
			t.Errorf("%.40s → %d %q", url, rec.Code, rec.Body.String())
		}
	}
}

func TestSearchEndpointResults(t *testing.T) {
	req := httptest.NewRequest("GET", "/api/search?q=ali", nil)
	rec := httptest.NewRecorder()
	newServer(Config{}).Handler().ServeHTTP(rec, req)
	var out []map[string]any
	json.Unmarshal(rec.Body.Bytes(), &out)
	if len(out) != 1 || out[0]["name"] != "Alice Adams" || out[0]["id"] != float64(0) || out[0]["desc"] == "" {
		t.Fatalf("out = %v", out)
	}
}

func TestMetaAndHealth(t *testing.T) {
	s := newServer(Config{})
	if code, body, _ := get(s, "/api/meta"); code != 200 || body["snapshot"] != "2026-12-09" || body["people"] != float64(7) {
		t.Fatalf("meta: %d %v", code, body)
	}
	req := httptest.NewRequest("GET", "/healthz", nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != 200 || strings.TrimSpace(rec.Body.String()) != "ok" {
		t.Fatalf("healthz: %d %q", rec.Code, rec.Body.String())
	}
}

func TestRateLimit429(t *testing.T) {
	s := newServer(Config{RatePerSec: 1, Burst: 20})
	var last *httptest.ResponseRecorder
	var lastCode int
	for i := 0; i < 21; i++ {
		lastCode, _, last = get(s, "/api/meta")
	}
	if lastCode != 429 || last.Header().Get("Retry-After") == "" {
		t.Fatalf("21st request: %d retry-after=%q", lastCode, last.Header().Get("Retry-After"))
	}
	// health checks are never rate limited
	req := httptest.NewRequest("GET", "/healthz", nil)
	rec := httptest.NewRecorder()
	s.Handler().ServeHTTP(rec, req)
	if rec.Code != 200 {
		t.Fatalf("healthz limited: %d", rec.Code)
	}
}

func TestCacheServesRepeat(t *testing.T) {
	s := newServer(Config{})
	_, b1, _ := get(s, "/api/path?from=0&to=5")
	if s.CacheHits() != 0 {
		t.Fatalf("hits = %d before repeat", s.CacheHits())
	}
	_, b2, _ := get(s, "/api/path?from=0&to=5")
	if s.CacheHits() != 1 || fmt.Sprint(b1) != fmt.Sprint(b2) {
		t.Fatalf("hits = %d, bodies equal = %v", s.CacheHits(), fmt.Sprint(b1) == fmt.Sprint(b2))
	}
	get(s, "/api/path?from=0&to=4")
	if s.CacheHits() != 1 {
		t.Fatalf("different query must miss; hits = %d", s.CacheHits())
	}
}

func TestRecoverMiddleware(t *testing.T) {
	h := recoverMW(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { panic("boom") }))
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/x", nil))
	if rec.Code != 500 || !strings.Contains(rec.Body.String(), `"error"`) || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
		t.Fatalf("code=%d body=%q ct=%q", rec.Code, rec.Body.String(), rec.Header().Get("Content-Type"))
	}
}

func TestSlowSearchTimesOutWith503(t *testing.T) {
	s := newServer(Config{Timeout: 50 * time.Millisecond})
	s.slowHook = func() { time.Sleep(300 * time.Millisecond) }
	start := time.Now()
	code, body, _ := get(s, "/api/path?from=0&to=5")
	if code != 503 || body["error"] == nil {
		t.Fatalf("code=%d body=%v", code, body)
	}
	if time.Since(start) > 250*time.Millisecond {
		t.Fatalf("handler waited for the slow search: %v", time.Since(start))
	}
}
