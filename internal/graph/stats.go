package graph

import "sort"

// Bridge is a person directly connected to the subject, ranked by how many
// second-degree people they open up.
type Bridge struct {
	Node  NodeID
	Reach int
}

// NetworkStats summarises one person's neighbourhood.
type NetworkStats struct {
	Hop1, Hop2, Hop3 int
	ByType           map[EdgeType]int
	Bridges          []Bridge
}

const hubSeen = 127

// Stats counts the people at exactly 1, 2 and 3 degrees from src (hubs are
// not people, and passing through a hub costs one degree, the same cost
// model as ShortestPath), the direct edges from src per type, and the top
// bridge people: hop-1 people ranked by the number of hop-2 people reached
// through them (Reach desc, ties by NodeID).
func (g *Graph) Stats(src NodeID, types TypeMask, topBridges int) NetworkStats {
	if types == 0 {
		types = AllTypes
	}
	st := NetworkStats{ByType: map[EdgeType]int{}}
	n := g.NumNodes()
	level := make([]int8, n) // 0 = unseen; degree d is stored as d+1
	level[src] = 1

	nbrs, ts := g.Edges(src)
	for i := range nbrs {
		if types.Has(ts[i]) {
			st.ByType[ts[i]]++
		}
	}

	frontier := []NodeID{src}
	var hop1 []NodeID
	counts := [3]int{}
	for d := 0; d < 3; d++ {
		var next []NodeID
		for _, p := range frontier {
			nb, tt := g.Edges(p)
			for i, v := range nb {
				if !types.Has(tt[i]) {
					continue
				}
				if g.Hub[v] {
					if level[v] != 0 {
						continue
					}
					level[v] = hubSeen
					mb, mt := g.Edges(v)
					for j, m := range mb {
						if types.Has(mt[j]) && level[m] == 0 && !g.Hub[m] {
							level[m] = int8(d + 2)
							next = append(next, m)
						}
					}
				} else if level[v] == 0 {
					level[v] = int8(d + 2)
					next = append(next, v)
				}
			}
		}
		counts[d] = len(next)
		if d == 0 {
			hop1 = next
		}
		frontier = next
	}
	st.Hop1, st.Hop2, st.Hop3 = counts[0], counts[1], counts[2]

	if topBridges > 0 && len(hop1) > 0 {
		stamp := make([]int32, n)
		for xi, x := range hop1 {
			mark := int32(xi + 1)
			reach := 0
			count := func(y NodeID) {
				if level[y] == 3 && stamp[y] != mark {
					stamp[y] = mark
					reach++
				}
			}
			nb, tt := g.Edges(x)
			for i, v := range nb {
				if !types.Has(tt[i]) {
					continue
				}
				if g.Hub[v] {
					mb, mt := g.Edges(v)
					for j, m := range mb {
						if types.Has(mt[j]) {
							count(m)
						}
					}
				} else {
					count(v)
				}
			}
			st.Bridges = append(st.Bridges, Bridge{Node: x, Reach: reach})
		}
		sort.Slice(st.Bridges, func(i, j int) bool {
			if st.Bridges[i].Reach != st.Bridges[j].Reach {
				return st.Bridges[i].Reach > st.Bridges[j].Reach
			}
			return st.Bridges[i].Node < st.Bridges[j].Node
		})
		if len(st.Bridges) > topBridges {
			st.Bridges = st.Bridges[:topBridges]
		}
	}
	return st
}
