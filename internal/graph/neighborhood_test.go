package graph

import (
	"testing"
	"time"
)

func subIDs(sg Subgraph) map[NodeID]int {
	m := map[NodeID]int{}
	for _, n := range sg.Nodes {
		m[n.ID] = n.Depth
	}
	return m
}

// 0=C(centre) 1=P 2=Q direct; 3=R 2nd degree via P; 4=film hub with C and P.
func nbGraph() *Graph {
	b := NewBuilder(5)
	b.MarkHub(4)
	b.AddEdge(0, 1, Spouse)
	b.AddEdge(0, 2, Sibling)
	b.AddEdge(1, 3, Child)
	b.AddEdge(0, 4, Cast)
	b.AddEdge(1, 4, Cast)
	return b.Build()
}

func TestNeighborhoodDepth1(t *testing.T) {
	sg := nbGraph().Neighborhood(0, NeighborhoodOptions{Depth: 1})
	ids := subIDs(sg)
	for _, want := range []NodeID{0, 1, 2, 4} {
		if _, ok := ids[want]; !ok {
			t.Fatalf("node %d missing: %v", want, ids)
		}
	}
	if _, ok := ids[3]; ok {
		t.Fatalf("2-degree node present: %v", ids)
	}
	if sg.Nodes[0].ID != 0 || sg.Nodes[0].Depth != 0 {
		t.Fatalf("centre not first: %v", sg.Nodes[0])
	}
	for _, e := range sg.Edges {
		if _, ok := ids[e.From]; !ok {
			t.Fatalf("edge endpoint outside nodes: %v", e)
		}
		if _, ok := ids[e.To]; !ok {
			t.Fatalf("edge endpoint outside nodes: %v", e)
		}
	}
	if sg.Truncated != 0 {
		t.Fatalf("truncated = %d", sg.Truncated)
	}
}

func TestNeighborhoodLimitRanksByDepthThenDegree(t *testing.T) {
	// centre 0; neighbours 1 (degree 3), 2 (degree 2), 3 (degree 1).
	b := NewBuilder(7)
	b.AddEdge(0, 1, Sibling)
	b.AddEdge(0, 2, Sibling)
	b.AddEdge(0, 3, Sibling)
	b.AddEdge(1, 4, Child)
	b.AddEdge(1, 5, Child)
	b.AddEdge(2, 6, Child)
	g := b.Build()
	sg := g.Neighborhood(0, NeighborhoodOptions{Depth: 1, Limit: 3})
	ids := subIDs(sg)
	if len(ids) != 3 || ids[1] != 1 || ids[2] != 1 {
		t.Fatalf("want centre,1,2 got %v", ids)
	}
	if _, ok := ids[3]; ok {
		t.Fatalf("worst neighbour kept: %v", ids)
	}
	if sg.Truncated != 1 {
		t.Fatalf("truncated = %d, want 1", sg.Truncated)
	}
}

func TestNeighborhoodDropsLonelyHub(t *testing.T) {
	b := NewBuilder(3)
	b.MarkHub(2)
	b.AddEdge(0, 2, Cast)
	b.AddEdge(0, 1, Spouse)
	g := b.Build()
	sg := g.Neighborhood(0, NeighborhoodOptions{Depth: 2})
	if _, ok := subIDs(sg)[2]; ok {
		t.Fatalf("lonely hub kept: %v", sg.Nodes)
	}
}

func TestNeighborhoodTypes(t *testing.T) {
	sg := nbGraph().Neighborhood(0, NeighborhoodOptions{Depth: 2, Types: PersonalTypes})
	ids := subIDs(sg)
	if _, ok := ids[4]; ok {
		t.Fatalf("hub present with personal types: %v", ids)
	}
	for _, e := range sg.Edges {
		if !e.Type.Personal() {
			t.Fatalf("non-personal edge %v", e)
		}
	}
	if ids[3] != 2 {
		t.Fatalf("depth-2 person missing: %v", ids)
	}
}

func TestNeighborhoodIsolated(t *testing.T) {
	g := NewBuilder(2).Build()
	sg := g.Neighborhood(1, NeighborhoodOptions{})
	if len(sg.Nodes) != 1 || sg.Nodes[0].ID != 1 || len(sg.Edges) != 0 || sg.Truncated != 0 {
		t.Fatalf("sg = %+v", sg)
	}
}

func TestNeighborhoodMegaHub(t *testing.T) {
	const members = 5000
	b := NewBuilder(members + 1)
	hub := NodeID(members)
	b.MarkHub(hub)
	for i := 0; i < members; i++ {
		b.AddEdge(NodeID(i), hub, Cast)
	}
	g := b.Build()
	start := time.Now()
	sg := g.Neighborhood(0, NeighborhoodOptions{Depth: 3, Limit: 100})
	if d := time.Since(start); d > time.Second {
		t.Fatalf("took %v", d)
	}
	if len(sg.Nodes) > 100 || sg.Truncated <= 0 {
		t.Fatalf("nodes=%d truncated=%d", len(sg.Nodes), sg.Truncated)
	}
}

func TestNeighborhoodEdgesOrdered(t *testing.T) {
	sg := nbGraph().Neighborhood(0, NeighborhoodOptions{Depth: 3})
	seen := map[[2]NodeID]bool{}
	for _, e := range sg.Edges {
		if e.From >= e.To {
			t.Fatalf("edge not ordered: %v", e)
		}
		k := [2]NodeID{e.From, e.To}
		if seen[k] {
			t.Fatalf("duplicate edge %v", e)
		}
		seen[k] = true
	}
	if len(sg.Edges) != 5 {
		t.Fatalf("edges = %d, want 5", len(sg.Edges))
	}
}
