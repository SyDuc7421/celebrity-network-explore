package graph

import (
	"reflect"
	"testing"
)

// statsFixture: S=0. S–spouse–1, S–sibling–2, S and 3 share film hub 10.
// 1–4, 2–4, 2–5, 3–6 siblings (hop 2); 4–7, 6–7 (hop 3); 7–8 (hop 4).
func statsFixture() *Graph {
	b := NewBuilder(11)
	b.MarkHub(10)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 2, Sibling)
	b.AddEdge(0, 10, Cast)
	b.AddEdge(3, 10, Cast)
	b.AddEdge(1, 4, Sibling)
	b.AddEdge(2, 4, Sibling)
	b.AddEdge(2, 5, Sibling)
	b.AddEdge(3, 6, Sibling)
	b.AddEdge(4, 7, Sibling)
	b.AddEdge(6, 7, Sibling)
	b.AddEdge(7, 8, Sibling)
	return b.Build()
}

func TestStatsHops(t *testing.T) {
	st := statsFixture().Stats(0, AllTypes, 5)
	if st.Hop1 != 3 || st.Hop2 != 3 || st.Hop3 != 1 {
		t.Fatalf("hops = %d,%d,%d want 3,3,1 (hubs excluded, co-star via hub is hop 1)", st.Hop1, st.Hop2, st.Hop3)
	}
}

func TestStatsByType(t *testing.T) {
	st := statsFixture().Stats(0, AllTypes, 5)
	want := map[EdgeType]int{Spouse: 1, Sibling: 1, Cast: 1}
	if !reflect.DeepEqual(st.ByType, want) {
		t.Fatalf("ByType = %v, want %v", st.ByType, want)
	}
}

func TestStatsTypeMask(t *testing.T) {
	st := statsFixture().Stats(0, PersonalTypes, 5)
	if st.Hop1 != 2 || st.Hop2 != 2 || st.Hop3 != 1 {
		t.Fatalf("personal-only hops = %d,%d,%d want 2,2,1", st.Hop1, st.Hop2, st.Hop3)
	}
	if _, ok := st.ByType[Cast]; ok {
		t.Fatal("Cast must not appear when filtered out")
	}
}

func TestStatsBridgesOrder(t *testing.T) {
	st := statsFixture().Stats(0, AllTypes, 2)
	want := []Bridge{{Node: 2, Reach: 2}, {Node: 1, Reach: 1}}
	if !reflect.DeepEqual(st.Bridges, want) {
		t.Fatalf("Bridges = %v, want %v (Reach desc, ties by NodeID, capped at topBridges)", st.Bridges, want)
	}
	if got := statsFixture().Stats(0, AllTypes, 0).Bridges; len(got) != 0 {
		t.Fatalf("topBridges=0 must return no bridges, got %v", got)
	}
}

func TestStatsIsolated(t *testing.T) {
	g := NewBuilder(1).Build()
	st := g.Stats(0, AllTypes, 5)
	if st.Hop1 != 0 || st.Hop2 != 0 || st.Hop3 != 0 || len(st.ByType) != 0 || len(st.Bridges) != 0 {
		t.Fatalf("isolated person should be all zeros, got %+v", st)
	}
	if st.ByType == nil {
		t.Fatal("ByType must be non-nil so it serialises as {}")
	}
}
