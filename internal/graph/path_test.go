package graph

import (
	"errors"
	"math/rand"
	"testing"
	"time"
)

func TestPathSameNode(t *testing.T) {
	g := NewBuilder(1).Build()
	steps, err := g.ShortestPath(0, 0, PathOptions{})
	if err != nil || len(steps) != 0 {
		t.Fatalf("steps=%v err=%v, want empty,nil", steps, err)
	}
}

func TestPathDirect(t *testing.T) {
	b := NewBuilder(2)
	b.AddEdge(0, 1, Spouse)
	g := b.Build()
	steps, err := g.ShortestPath(0, 1, PathOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 1 || steps[0] != (Step{0, 1, Spouse}) {
		t.Fatalf("steps = %v", steps)
	}
	if Degrees(steps, g) != 1 {
		t.Fatalf("degrees = %d", Degrees(steps, g))
	}
}

func TestHubTransitIsOneDegree(t *testing.T) {
	// 0=A 1=B 2=X 3=film hub
	b := NewBuilder(4)
	b.MarkHub(3)
	b.AddEdge(0, 3, Cast)
	b.AddEdge(1, 3, Cast)
	b.AddEdge(0, 2, Spouse)
	b.AddEdge(2, 1, Spouse)
	g := b.Build()
	steps, err := g.ShortestPath(0, 1, PathOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if len(steps) != 2 || steps[0].To != 3 || steps[1].To != 1 {
		t.Fatalf("want A→film→B, got %v", steps)
	}
	if d := Degrees(steps, g); d != 1 {
		t.Fatalf("degrees = %d, want 1", d)
	}
}

func TestPrefersPersonalOnTie(t *testing.T) {
	b := NewBuilder(3)
	b.MarkHub(2)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 2, Cast)
	b.AddEdge(1, 2, Cast)
	g := b.Build()
	steps, _ := g.ShortestPath(0, 1, PathOptions{})
	if len(steps) != 1 || steps[0].Type != Spouse {
		t.Fatalf("want the spouse step, got %v", steps)
	}
}

func TestPrefersSmallerHub(t *testing.T) {
	// 0=A 1=B 2=small hub (A,B,4) 3=big hub (A,B,5..52)
	b := NewBuilder(53)
	b.MarkHub(2)
	b.MarkHub(3)
	for _, p := range []NodeID{0, 1, 4} {
		b.AddEdge(p, 2, Cast)
	}
	b.AddEdge(0, 3, Cast)
	b.AddEdge(1, 3, Cast)
	for p := NodeID(5); p < 53; p++ {
		b.AddEdge(p, 3, Cast)
	}
	g := b.Build()
	steps, err := g.ShortestPath(0, 1, PathOptions{})
	if err != nil || len(steps) != 2 || steps[0].To != 2 {
		t.Fatalf("want via small hub 2, got %v err=%v", steps, err)
	}
}

func TestTypeFilter(t *testing.T) {
	b := NewBuilder(3)
	b.MarkHub(2)
	b.AddEdge(0, 2, Cast)
	b.AddEdge(1, 2, Cast)
	g := b.Build()
	if _, err := g.ShortestPath(0, 1, PathOptions{Types: PersonalTypes}); !errors.Is(err, ErrNoPath) {
		t.Fatalf("personal-only err = %v, want ErrNoPath", err)
	}
	if _, err := g.ShortestPath(0, 1, PathOptions{Types: AllTypes}); err != nil {
		t.Fatalf("all types err = %v", err)
	}
	if _, err := g.ShortestPath(0, 1, PathOptions{}); err != nil {
		t.Fatalf("zero mask must mean all types, err = %v", err)
	}
}

func TestNoPath(t *testing.T) {
	g := NewBuilder(2).Build()
	if _, err := g.ShortestPath(0, 1, PathOptions{}); !errors.Is(err, ErrNoPath) {
		t.Fatalf("err = %v, want ErrNoPath", err)
	}
}

func TestBudget(t *testing.T) {
	b := NewBuilder(10)
	for i := NodeID(0); i < 9; i++ {
		b.AddEdge(i, i+1, Sibling)
	}
	g := b.Build()
	if _, err := g.ShortestPath(0, 9, PathOptions{MaxVisited: 3}); !errors.Is(err, ErrBudgetExceeded) {
		t.Fatalf("err = %v, want ErrBudgetExceeded", err)
	}
	if steps, err := g.ShortestPath(0, 9, PathOptions{}); err != nil || len(steps) != 9 {
		t.Fatalf("default budget: steps=%d err=%v", len(steps), err)
	}
}

// TestPathPerfLarge guards the "< 1 s on a ~2M-person graph" constraint.
func TestPathPerfLarge(t *testing.T) {
	if testing.Short() {
		t.Skip("large graph; skipped with -short")
	}
	const people, hubs = 1_980_000, 20_000
	rng := rand.New(rand.NewSource(1))
	b := NewBuilder(people + hubs)
	for h := 0; h < hubs; h++ {
		b.MarkHub(NodeID(people + h))
	}
	for p := 0; p < people; p++ {
		for k := 0; k < 3; k++ {
			b.AddEdge(NodeID(p), NodeID(rng.Intn(people)), Sibling)
		}
		for k := 0; k < 2; k++ {
			b.AddEdge(NodeID(p), NodeID(people+rng.Intn(hubs)), Cast)
		}
	}
	g := b.Build()
	var worst time.Duration
	for i := 0; i < 20; i++ {
		a, c := NodeID(rng.Intn(people)), NodeID(rng.Intn(people))
		start := time.Now()
		_, err := g.ShortestPath(a, c, PathOptions{})
		if err != nil && !errors.Is(err, ErrNoPath) {
			t.Fatal(err)
		}
		if d := time.Since(start); d > worst {
			worst = d
		}
	}
	t.Logf("worst of 20 queries: %v", worst)
	if worst > time.Second {
		t.Fatalf("worst query %v exceeds 1s", worst)
	}
}

// pathCost recomputes the composite cost of steps the same way the search does.
func pathCost(g *Graph, steps []Step) int64 {
	var c int64
	for _, s := range steps {
		var pen int64
		if g.Hub[s.To] {
			pen = int64(g.Degree(s.To))
		}
		c = addCost(c, stepDegrees(g, s.From, s.To), pen)
	}
	return c
}

// TestBidirectionalMatchesBellmanFord checks optimality against a brute-force
// reference on many small random graphs, including type filters.
func TestBidirectionalMatchesBellmanFord(t *testing.T) {
	rng := rand.New(rand.NewSource(7))
	types := []EdgeType{Spouse, Sibling, Parent, Cast, Member}
	for iter := 0; iter < 3000; iter++ {
		n := 6 + rng.Intn(40)
		b := NewBuilder(n)
		for i := 0; i < n/4; i++ {
			b.MarkHub(NodeID(rng.Intn(n)))
		}
		for i := 0; i < n*3; i++ {
			a, c := NodeID(rng.Intn(n)), NodeID(rng.Intn(n))
			if a == c || b.hub[a] && b.hub[c] {
				continue
			}
			typ := types[rng.Intn(len(types))]
			// hub edges only between a person and a hub; personal edges only between people
			if typ.Personal() == (b.hub[a] || b.hub[c]) {
				continue
			}
			b.AddEdge(a, c, typ)
		}
		g := b.Build()
		mask := []TypeMask{AllTypes, PersonalTypes, ProfessionalTypes}[rng.Intn(3)]
		src, dst := NodeID(rng.Intn(n)), NodeID(rng.Intn(n))
		if src == dst {
			continue
		}
		const inf = int64(1 << 62)
		dist := make([]int64, n)
		for i := range dist {
			dist[i] = inf
		}
		dist[src] = 0
		for r := 0; r < n+1; r++ {
			for u := 0; u < n; u++ {
				if dist[u] == inf {
					continue
				}
				nb, ts := g.Edges(NodeID(u))
				for i, v := range nb {
					if !mask.Has(ts[i]) {
						continue
					}
					var pen int64
					if g.Hub[v] {
						pen = int64(g.Degree(v))
					}
					if c := addCost(dist[u], stepDegrees(g, NodeID(u), v), pen); c < dist[v] {
						dist[v] = c
					}
				}
			}
		}
		steps, err := g.ShortestPath(src, dst, PathOptions{Types: mask})
		if dist[dst] == inf {
			if !errors.Is(err, ErrNoPath) {
				t.Fatalf("iter %d: want ErrNoPath, got %v", iter, err)
			}
			continue
		}
		if err != nil {
			t.Fatalf("iter %d: %v", iter, err)
		}
		if got := pathCost(g, steps); got != dist[dst] {
			t.Fatalf("iter %d: cost %d, reference %d (steps %v)", iter, got, dist[dst], steps)
		}
		if steps[0].From != src || steps[len(steps)-1].To != dst {
			t.Fatalf("iter %d: path endpoints wrong: %v", iter, steps)
		}
		for i := 1; i < len(steps); i++ {
			if steps[i].From != steps[i-1].To {
				t.Fatalf("iter %d: path not contiguous: %v", iter, steps)
			}
		}
	}
}
