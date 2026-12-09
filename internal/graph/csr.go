package graph

import "sort"

// Graph is an immutable CSR adjacency structure. Edges of node n are
// Nbrs[Offsets[n]:Offsets[n+1]] with matching Types.
type Graph struct {
	Offsets []int32
	Nbrs    []NodeID
	Types   []EdgeType
	Hub     []bool
}

func (g *Graph) NumNodes() int { return len(g.Hub) }

// Edges returns the neighbours of n and the type of each edge (n → neighbour).
func (g *Graph) Edges(n NodeID) ([]NodeID, []EdgeType) {
	lo, hi := g.Offsets[n], g.Offsets[n+1]
	return g.Nbrs[lo:hi], g.Types[lo:hi]
}

func (g *Graph) Degree(n NodeID) int { return int(g.Offsets[n+1] - g.Offsets[n]) }

func (g *Graph) IsHub(n NodeID) bool { return g.Hub[n] }

type rawEdge struct {
	from, to NodeID
	t        EdgeType
}

// Builder accumulates edges and produces a Graph.
type Builder struct {
	n     int
	hub   []bool
	edges []rawEdge
}

func NewBuilder(numNodes int) *Builder {
	return &Builder{n: numNodes, hub: make([]bool, numNodes)}
}

func (b *Builder) MarkHub(n NodeID) { b.hub[n] = true }

// AddEdge stores a→c as t and c→a as t.Inverse().
func (b *Builder) AddEdge(a, c NodeID, t EdgeType) {
	b.edges = append(b.edges, rawEdge{a, c, t}, rawEdge{c, a, t.Inverse()})
}

// Build sorts edges, drops exact duplicates and returns the CSR graph.
func (b *Builder) Build() *Graph {
	es := b.edges
	sort.Slice(es, func(i, j int) bool {
		if es[i].from != es[j].from {
			return es[i].from < es[j].from
		}
		if es[i].to != es[j].to {
			return es[i].to < es[j].to
		}
		return es[i].t < es[j].t
	})
	g := &Graph{
		Offsets: make([]int32, b.n+1),
		Nbrs:    make([]NodeID, 0, len(es)),
		Types:   make([]EdgeType, 0, len(es)),
		Hub:     append([]bool(nil), b.hub...),
	}
	if g.Hub == nil {
		g.Hub = []bool{}
	}
	var prev rawEdge
	for i, e := range es {
		if i > 0 && e == prev {
			continue
		}
		prev = e
		g.Nbrs = append(g.Nbrs, e.to)
		g.Types = append(g.Types, e.t)
		g.Offsets[e.from+1]++
	}
	for i := 1; i <= b.n; i++ {
		g.Offsets[i] += g.Offsets[i-1]
	}
	return g
}
