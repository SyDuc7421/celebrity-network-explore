package graph

import "sort"

const (
	defaultNbDepth = 2
	maxNbDepth     = 3
	defaultNbLimit = 300
	maxNbLimit     = 600
)

// Edge is one connection between two nodes of a Subgraph. From < To and Type
// is the type of the From→To direction.
type Edge struct {
	From, To NodeID
	Type     EdgeType
}

// SubNode is a selected node and its degree distance from the centre.
type SubNode struct {
	ID    NodeID
	Depth int
}

// Subgraph is a capped neighbourhood of one person.
type Subgraph struct {
	Nodes     []SubNode // Nodes[0] is the centre; then people by rank; then hubs
	Edges     []Edge    // ordered by (From, To, Type)
	Truncated int       // people within Depth that were not selected
}

// NeighborhoodOptions configures Neighborhood.
type NeighborhoodOptions struct {
	Depth int      // <=0 means 2, max 3
	Limit int      // <=0 means 300, max 600; hubs count toward it
	Types TypeMask // 0 means AllTypes
}

// Neighborhood extracts the people within Depth degrees of src (a hub transit
// costs one degree, as in ShortestPath), keeps the best Limit nodes ranked by
// depth, then Degree descending, then NodeID, and returns them with all edges
// among the kept nodes. A hub is kept only if at least two kept people attach
// to it; a fifth of Limit is reserved for such hubs.
func (g *Graph) Neighborhood(src NodeID, opt NeighborhoodOptions) Subgraph {
	depth, limit, types := opt.Depth, opt.Limit, opt.Types
	if depth <= 0 {
		depth = defaultNbDepth
	}
	if depth > maxNbDepth {
		depth = maxNbDepth
	}
	if limit <= 0 {
		limit = defaultNbLimit
	}
	if limit > maxNbLimit {
		limit = maxNbLimit
	}
	if types == 0 {
		types = AllTypes
	}

	level := map[NodeID]int{src: 0}
	seenHub := map[NodeID]bool{}
	frontier := []NodeID{src}
	var cands []NodeID
	for d := 0; d < depth; d++ {
		var next []NodeID
		for _, p := range frontier {
			nb, ts := g.Edges(p)
			for i, v := range nb {
				if !types.Has(ts[i]) {
					continue
				}
				if g.Hub[v] {
					if seenHub[v] {
						continue
					}
					seenHub[v] = true
					mb, mt := g.Edges(v)
					for j, m := range mb {
						if _, ok := level[m]; ok || g.Hub[m] || !types.Has(mt[j]) {
							continue
						}
						level[m] = d + 1
						next = append(next, m)
					}
				} else if _, ok := level[v]; !ok {
					level[v] = d + 1
					next = append(next, v)
				}
			}
		}
		cands = append(cands, next...)
		frontier = next
	}

	sort.Slice(cands, func(i, j int) bool {
		a, b := cands[i], cands[j]
		if level[a] != level[b] {
			return level[a] < level[b]
		}
		if da, db := g.Degree(a), g.Degree(b); da != db {
			return da > db
		}
		return a < b
	})
	peopleCap := limit - limit/5
	if len(seenHub) == 0 {
		peopleCap = limit
	}
	keep := peopleCap - 1 // the centre takes one slot
	if keep > len(cands) {
		keep = len(cands)
	}
	sg := Subgraph{Truncated: len(cands) - keep}
	sg.Nodes = append(sg.Nodes, SubNode{src, 0})
	selected := map[NodeID]bool{src: true}
	for _, p := range cands[:keep] {
		sg.Nodes = append(sg.Nodes, SubNode{p, level[p]})
		selected[p] = true
	}

	// Hubs with at least two selected members, best-attached first.
	type hubInfo struct {
		id      NodeID
		members int
		depth   int
	}
	hubs := map[NodeID]*hubInfo{}
	for _, sn := range sg.Nodes {
		nb, ts := g.Edges(sn.ID)
		for i, v := range nb {
			if !g.Hub[v] || !types.Has(ts[i]) {
				continue
			}
			h := hubs[v]
			if h == nil {
				h = &hubInfo{id: v, depth: sn.Depth}
				hubs[v] = h
			}
			h.members++
			if sn.Depth < h.depth {
				h.depth = sn.Depth
			}
		}
	}
	var hl []*hubInfo
	for _, h := range hubs {
		if h.members >= 2 {
			hl = append(hl, h)
		}
	}
	sort.Slice(hl, func(i, j int) bool {
		if hl[i].members != hl[j].members {
			return hl[i].members > hl[j].members
		}
		return hl[i].id < hl[j].id
	})
	for _, h := range hl {
		if len(sg.Nodes) >= limit {
			break
		}
		sg.Nodes = append(sg.Nodes, SubNode{h.id, h.depth})
		selected[h.id] = true
	}

	for _, sn := range sg.Nodes {
		nb, ts := g.Edges(sn.ID)
		for i, v := range nb {
			if sn.ID < v && selected[v] && types.Has(ts[i]) {
				sg.Edges = append(sg.Edges, Edge{sn.ID, v, ts[i]})
			}
		}
	}
	sort.Slice(sg.Edges, func(i, j int) bool {
		a, b := sg.Edges[i], sg.Edges[j]
		if a.From != b.From {
			return a.From < b.From
		}
		if a.To != b.To {
			return a.To < b.To
		}
		return a.Type < b.Type
	})
	return sg
}
