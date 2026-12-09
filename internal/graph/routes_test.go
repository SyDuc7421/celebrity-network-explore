package graph

import (
	"errors"
	"testing"
)

// mids returns the intermediate nodes of a route.
func mids(r []Step) map[NodeID]bool {
	m := map[NodeID]bool{}
	for i := 0; i+1 < len(r); i++ {
		m[r[i].To] = true
	}
	return m
}

func TestBannedNodesRespected(t *testing.T) {
	// 0=A 1=B 2=X 3=Y
	b := NewBuilder(4)
	b.AddEdge(0, 2, Spouse)
	b.AddEdge(2, 1, Spouse)
	b.AddEdge(0, 3, Sibling)
	b.AddEdge(3, 1, Sibling)
	g := b.Build()
	steps, err := g.ShortestPath(0, 1, PathOptions{Banned: map[NodeID]struct{}{2: {}}})
	if err != nil || len(steps) != 2 || steps[0].To != 3 {
		t.Fatalf("steps=%v err=%v, want via Y", steps, err)
	}
	_, err = g.ShortestPath(0, 1, PathOptions{Banned: map[NodeID]struct{}{2: {}, 3: {}}})
	if !errors.Is(err, ErrNoPath) {
		t.Fatalf("err=%v, want ErrNoPath", err)
	}
}

func TestNoDirectSkipsDirectLink(t *testing.T) {
	b := NewBuilder(3)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 2, Sibling)
	b.AddEdge(2, 1, Sibling)
	g := b.Build()
	steps, err := g.ShortestPath(0, 1, PathOptions{NoDirect: true})
	if err != nil || len(steps) != 2 || steps[0].To != 2 {
		t.Fatalf("steps=%v err=%v, want via X", steps, err)
	}
}

func parallel(n int, extra bool) *Graph {
	// 0=A 1=B, 2..n+1 = X_i; optional longer route A-L1-L2-B.
	total := n + 2
	if extra {
		total += 2
	}
	b := NewBuilder(total)
	for i := 0; i < n; i++ {
		b.AddEdge(0, NodeID(2+i), Spouse)
		b.AddEdge(NodeID(2+i), 1, Spouse)
	}
	if extra {
		l1, l2 := NodeID(n+2), NodeID(n+3)
		b.AddEdge(0, l1, Sibling)
		b.AddEdge(l1, l2, Sibling)
		b.AddEdge(l2, 1, Sibling)
	}
	return b.Build()
}

func TestAlternativeRoutesAreDisjoint(t *testing.T) {
	g := parallel(3, true)
	routes, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 5})
	if err != nil {
		t.Fatal(err)
	}
	if len(routes) != 4 {
		t.Fatalf("got %d routes, want 4", len(routes))
	}
	seen := map[NodeID]bool{}
	prev := 0
	for _, r := range routes {
		for n := range mids(r) {
			if seen[n] {
				t.Fatalf("node %d reused across routes", n)
			}
			seen[n] = true
		}
		d := Degrees(r, g)
		if d < prev {
			t.Fatalf("degrees decreased: %d after %d", d, prev)
		}
		prev = d
	}
}

func TestDirectLinkThenOthers(t *testing.T) {
	// 0=A 1=B 2=X 3=Y
	b := NewBuilder(4)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 2, Sibling)
	b.AddEdge(2, 1, Sibling)
	b.AddEdge(0, 3, Partner)
	b.AddEdge(3, 1, Partner)
	g := b.Build()
	routes, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 5})
	if err != nil {
		t.Fatal(err)
	}
	if len(routes) != 3 || len(routes[0]) != 1 {
		t.Fatalf("routes=%v", routes)
	}
	for _, r := range routes[1:] {
		if len(r) != 2 {
			t.Fatalf("route %v, want 2 steps", r)
		}
	}
}

func TestHubRoutesDisjoint(t *testing.T) {
	// 0=A 1=B 2=film 3=band
	b := NewBuilder(4)
	b.MarkHub(2)
	b.MarkHub(3)
	b.AddEdge(0, 2, Cast)
	b.AddEdge(1, 2, Cast)
	b.AddEdge(0, 3, Member)
	b.AddEdge(1, 3, Member)
	g := b.Build()
	routes, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 3})
	if err != nil || len(routes) != 2 {
		t.Fatalf("routes=%v err=%v", routes, err)
	}
	if routes[0][0].To == routes[1][0].To {
		t.Fatalf("both routes use hub %d", routes[0][0].To)
	}
}

func TestMaxExtraDegrees(t *testing.T) {
	// direct link plus a 6-degree chain A-1-2-3-4-5-B.
	b := NewBuilder(7)
	b.AddEdge(0, 1, Spouse)
	for _, p := range [][2]NodeID{{0, 2}, {2, 3}, {3, 4}, {4, 5}, {5, 6}, {6, 1}} {
		b.AddEdge(p[0], p[1], Sibling)
	}
	g := b.Build()
	routes, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 5})
	if err != nil || len(routes) != 1 {
		t.Fatalf("routes=%d err=%v, want 1", len(routes), err)
	}
	routes, _ = g.AlternativeRoutes(0, 1, RoutesOptions{K: 5, MaxExtraDegrees: 9})
	if len(routes) != 2 {
		t.Fatalf("with MaxExtra 9 got %d routes, want 2", len(routes))
	}
}

func TestKLimit(t *testing.T) {
	g := parallel(7, false)
	r, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 99})
	if err != nil || len(r) != 5 {
		t.Fatalf("K=99 got %d routes err=%v, want 5", len(r), err)
	}
	r, _ = g.AlternativeRoutes(0, 1, RoutesOptions{K: 0})
	if len(r) != 1 {
		t.Fatalf("K=0 got %d routes, want 1", len(r))
	}
}

func TestAlternativeNoPath(t *testing.T) {
	g := NewBuilder(2).Build()
	if _, err := g.AlternativeRoutes(0, 1, RoutesOptions{K: 3}); !errors.Is(err, ErrNoPath) {
		t.Fatalf("err=%v, want ErrNoPath", err)
	}
}

func TestAlternativeSameNode(t *testing.T) {
	g := NewBuilder(1).Build()
	r, err := g.AlternativeRoutes(0, 0, RoutesOptions{K: 3})
	if err != nil || len(r) != 1 || len(r[0]) != 0 {
		t.Fatalf("r=%v err=%v", r, err)
	}
}

func TestLaterBudgetErrorTolerated(t *testing.T) {
	// A-B direct; a big blob hanging off A that never reaches B makes the
	// second search exceed a small budget, while the first stops at once.
	const blob = 200
	b := NewBuilder(2 + blob)
	b.AddEdge(0, 1, Spouse)
	for i := 0; i < blob; i++ {
		b.AddEdge(0, NodeID(2+i), Sibling)
	}
	g := b.Build()
	opt := RoutesOptions{K: 3}
	opt.MaxVisited = 20
	r, err := g.AlternativeRoutes(0, 1, opt)
	if err != nil || len(r) != 1 {
		t.Fatalf("r=%d err=%v, want 1 route and nil", len(r), err)
	}
}
