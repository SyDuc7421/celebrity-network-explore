package api

import (
	"fmt"
	"testing"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
)

// serverFor wraps a graph in a Server with generated names ("P0", "P1"...);
// nodes in hubs are flagged as hubs.
func serverFor(g *graph.Graph, cfg Config) *Server {
	ents := make([]index.Entity, g.NumNodes())
	for i := range ents {
		ents[i] = index.Entity{QID: fmt.Sprintf("Q%d", i+1), Name: fmt.Sprintf("P%d", i), Desc: "d", Sitelinks: 50, Hub: g.Hub[i]}
	}
	return New(g, index.New(ents), Meta{}, cfg)
}

// 0=A 1=B; 2,3,4 parallel connectors; 5-6 a longer chain; 7 = A–B direct when direct is true.
func routesGraph(direct bool) *graph.Graph {
	b := graph.NewBuilder(7)
	for _, x := range []graph.NodeID{2, 3, 4} {
		b.AddEdge(0, x, graph.Sibling)
		b.AddEdge(x, 1, graph.Sibling)
	}
	b.AddEdge(0, 5, graph.Spouse)
	b.AddEdge(5, 6, graph.Spouse)
	b.AddEdge(6, 1, graph.Spouse)
	if direct {
		b.AddEdge(0, 1, graph.Spouse)
	}
	return b.Build()
}

func routeMids(r map[string]any) []float64 {
	nodes := r["nodes"].([]any)
	var out []float64
	for _, n := range nodes[1 : len(nodes)-1] {
		out = append(out, n.(map[string]any)["id"].(float64))
	}
	return out
}

func TestPathRoutesDisjoint(t *testing.T) {
	s := serverFor(routesGraph(false), Config{})
	code, body, _ := get(s, "/api/path?from=0&to=1&k=3")
	routes, _ := body["routes"].([]any)
	if code != 200 || len(routes) != 3 {
		t.Fatalf("code=%d routes=%v", code, body["routes"])
	}
	r0 := routes[0].(map[string]any)
	if r0["degrees"] != body["degrees"] || fmt.Sprint(r0["nodes"]) != fmt.Sprint(body["nodes"]) || fmt.Sprint(r0["steps"]) != fmt.Sprint(body["steps"]) {
		t.Fatalf("routes[0] differs from top level: %v vs %v", r0, body)
	}
	seen := map[float64]bool{}
	for _, r := range routes {
		for _, id := range routeMids(r.(map[string]any)) {
			if seen[id] {
				t.Fatalf("node %v reused", id)
			}
			seen[id] = true
		}
	}
}

func TestPathRoutesDefaultK(t *testing.T) {
	s := serverFor(routesGraph(false), Config{})
	_, body, _ := get(s, "/api/path?from=0&to=1")
	if routes := body["routes"].([]any); len(routes) != 1 {
		t.Fatalf("routes = %d, want 1", len(routes))
	}
}

func TestPathRoutesBadK(t *testing.T) {
	s := serverFor(routesGraph(false), Config{})
	for _, k := range []string{"0", "6", "abc", "-1", "1.5"} {
		code, body, _ := get(s, "/api/path?from=0&to=1&k="+k)
		if code != 400 || body["error"] != `Parameter "k" must be between 1 and 5.` {
			t.Fatalf("k=%s → %d %v", k, code, body)
		}
	}
}

func TestPathRoutesDirectLink(t *testing.T) {
	s := serverFor(routesGraph(true), Config{})
	_, body, _ := get(s, "/api/path?from=0&to=1&k=5")
	routes := body["routes"].([]any)
	if len(routes) < 2 {
		t.Fatalf("routes = %d", len(routes))
	}
	if n := len(routes[0].(map[string]any)["steps"].([]any)); n != 1 {
		t.Fatalf("route 0 has %d steps, want direct link", n)
	}
	for _, r := range routes[1:] {
		for _, st := range r.(map[string]any)["steps"].([]any) {
			m := st.(map[string]any)
			if (m["from"] == float64(0) && m["to"] == float64(1)) || (m["from"] == float64(1) && m["to"] == float64(0)) {
				t.Fatalf("later route uses the direct link: %v", r)
			}
		}
	}
}

func TestPathRoutesNoPath(t *testing.T) {
	s := newServer(Config{})
	code, body, _ := get(s, "/api/path?from=0&to=6&k=3")
	if code != 404 || body["error"] != "No path found in this dataset." {
		t.Fatalf("code=%d body=%v", code, body)
	}
}
