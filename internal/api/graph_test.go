package api

import (
	"testing"
	"time"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
)

func TestGraphHappy(t *testing.T) {
	s := newServer(Config{})
	code, body, _ := get(s, "/api/graph?id=0&depth=2")
	if code != 200 {
		t.Fatalf("code=%d body=%v", code, body)
	}
	if c := body["center"].(map[string]any); c["name"] != "Alice Adams" {
		t.Fatalf("center = %v", c)
	}
	nodes := body["nodes"].([]any)
	first := nodes[0].(map[string]any)
	if first["id"] != float64(0) || first["depth"] != float64(0) {
		t.Fatalf("first node = %v", first)
	}
	ids := map[float64]map[string]any{}
	for _, n := range nodes {
		m := n.(map[string]any)
		ids[m["id"].(float64)] = m
	}
	if ids[7] == nil || ids[7]["hub"] != true {
		t.Fatalf("film hub missing or not flagged: %v", ids)
	}
	labels := map[string]bool{}
	for _, e := range body["edges"].([]any) {
		m := e.(map[string]any)
		if ids[m["from"].(float64)] == nil || ids[m["to"].(float64)] == nil {
			t.Fatalf("edge endpoint missing: %v", m)
		}
		labels[m["label"].(string)] = true
	}
	if !labels["spouse of"] {
		t.Fatalf("labels = %v", labels)
	}
	if !labels["cast member in"] && !labels["has cast member"] {
		t.Fatalf("no cast label: %v", labels)
	}
}

func TestGraphHubToPersonLabel(t *testing.T) {
	s := newServer(Config{})
	_, body, _ := get(s, "/api/graph?id=0&depth=2")
	for _, e := range body["edges"].([]any) {
		m := e.(map[string]any)
		// edges are From<To; hub 7 is the larger id, so person→hub reads "cast member in".
		if m["to"] == float64(7) && m["type"] == "cast" && m["label"] != "cast member in" {
			t.Fatalf("label = %v", m["label"])
		}
	}
	// A hub with the smaller id reads hub→person.
	b := graph.NewBuilder(3)
	b.MarkHub(0)
	b.AddEdge(1, 0, graph.Cast)
	b.AddEdge(2, 0, graph.Cast)
	s2 := serverFor(b.Build(), Config{})
	_, body, _ = get(s2, "/api/graph?id=1&depth=1")
	for _, e := range body["edges"].([]any) {
		m := e.(map[string]any)
		if m["from"] == float64(0) && m["label"] != "has cast member" {
			t.Fatalf("hub→person label = %v", m["label"])
		}
	}
}

func TestGraphIsolatedIsCentreOnly(t *testing.T) {
	s := newServer(Config{})
	code, _, rec := get(s, "/api/graph?id=6")
	if code != 200 {
		t.Fatalf("code=%d", code)
	}
	b := rec.Body.String()
	if !contains(b, `"edges":[]`) || !contains(b, `"truncated":0`) || !contains(b, `"nodes":[{`) {
		t.Fatalf("body = %s", b)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

func TestGraphLimitAndTruncated(t *testing.T) {
	// star: centre 0 with 20 neighbours.
	b := graph.NewBuilder(21)
	for i := 1; i <= 20; i++ {
		b.AddEdge(0, graph.NodeID(i), graph.Sibling)
	}
	s := serverFor(b.Build(), Config{})
	_, body, _ := get(s, "/api/graph?id=0&depth=1&limit=5")
	if n := len(body["nodes"].([]any)); n != 5 {
		t.Fatalf("nodes = %d, want 5", n)
	}
	if body["truncated"] != float64(16) {
		t.Fatalf("truncated = %v, want 16", body["truncated"])
	}
}

func TestGraphBadParams(t *testing.T) {
	s := newServer(Config{})
	for _, q := range []string{"id=abc", "id=7", "id=99", "id=0&depth=0", "id=0&depth=9", "id=0&depth=x",
		"id=0&limit=0", "id=0&limit=601", "id=0&limit=x", "id=0&types=bogus"} {
		code, body, _ := get(s, "/api/graph?"+q)
		if (code != 400 && code != 404) || body["error"] == nil {
			t.Fatalf("%s → %d %v", q, code, body)
		}
	}
}

func TestGraphMegaHubWithinTimeout(t *testing.T) {
	const members = 5000
	b := graph.NewBuilder(members + 1)
	b.MarkHub(members)
	for i := 0; i < members; i++ {
		b.AddEdge(graph.NodeID(i), graph.NodeID(members), graph.Cast)
	}
	s := serverFor(b.Build(), Config{})
	start := time.Now()
	code, body, _ := get(s, "/api/graph?id=0&depth=3&limit=100")
	if code != 200 || time.Since(start) > 2*time.Second {
		t.Fatalf("code=%d took %v", code, time.Since(start))
	}
	if n := len(body["nodes"].([]any)); n > 100 {
		t.Fatalf("nodes = %d", n)
	}
}

func TestGraphCached(t *testing.T) {
	s := newServer(Config{})
	get(s, "/api/graph?id=0")
	before := s.CacheHits()
	get(s, "/api/graph?id=0")
	if s.CacheHits() != before+1 {
		t.Fatalf("hits %d → %d", before, s.CacheHits())
	}
}
