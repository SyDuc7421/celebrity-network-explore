package graph

import (
	"container/heap"
	"errors"
	"sync"
)

var (
	ErrNoPath         = errors.New("graph: no path")
	ErrBudgetExceeded = errors.New("graph: search budget exceeded")
)

const defaultMaxVisited = 5_000_000

// Step is one edge of a path. Hub nodes (films, bands, teams) appear as
// ordinary endpoints of steps.
type Step struct {
	From, To NodeID
	Type     EdgeType
}

type PathOptions struct {
	Types      TypeMask // 0 means AllTypes
	MaxVisited int      // 0 means defaultMaxVisited

	// Banned nodes may not appear on the path (never applies to src or dst).
	Banned map[NodeID]struct{}
	// NoDirect forbids the edge between src and dst, in either direction.
	NoDirect bool
}

// stepDegrees is the number of person-to-person degrees a step adds:
// entering a hub is free, leaving one costs a degree, a plain step costs one.
func stepDegrees(g *Graph, from, to NodeID) int64 {
	if g.Hub[from] {
		return 1
	}
	if g.Hub[to] {
		return 0
	}
	return 1
}

// Degrees counts the person-to-person degrees along steps.
func Degrees(steps []Step, g *Graph) int {
	d := 0
	for _, s := range steps {
		d += int(stepDegrees(g, s.From, s.To))
	}
	return d
}

// Path cost is degrees<<32 | hubPenalty, compared as one integer: fewer
// degrees always wins; among equals, the smaller sum of hub sizes wins
// (personal links cost no penalty).
const penaltyMax = 1<<32 - 1

func addCost(cost, degrees, penalty int64) int64 {
	d := cost>>32 + degrees
	p := cost&penaltyMax + penalty
	if p > penaltyMax {
		p = penaltyMax
	}
	return d<<32 | p
}

type item struct {
	cost int64
	node NodeID
}
type minHeap []item

func (h minHeap) Len() int           { return len(h) }
func (h minHeap) Less(i, j int) bool { return h[i].cost < h[j].cost }
func (h minHeap) Swap(i, j int)      { h[i], h[j] = h[j], h[i] }
func (h *minHeap) Push(x any)        { *h = append(*h, x.(item)) }
func (h *minHeap) Pop() any          { o := *h; x := o[len(o)-1]; *h = o[:len(o)-1]; return x }

// searchState is reused across queries; gen stamps avoid re-zeroing.
type searchState struct {
	gen  []uint32
	dist []int64
	prev []NodeID
	pt   []EdgeType
	done []uint32
	cur  uint32
}

var statePool sync.Pool

func getState(n int) *searchState {
	s, _ := statePool.Get().(*searchState)
	if s == nil || len(s.gen) < n {
		s = &searchState{
			gen: make([]uint32, n), dist: make([]int64, n), prev: make([]NodeID, n),
			pt: make([]EdgeType, n), done: make([]uint32, n),
		}
	}
	s.cur++
	if s.cur == 0 { // wrapped: clear stamps
		for i := range s.gen {
			s.gen[i], s.done[i] = 0, 0
		}
		s.cur = 1
	}
	return s
}

// side is one direction of a bidirectional search.
type side struct {
	s *searchState
	h minHeap
}

func (sd *side) top() int64 {
	if len(sd.h) == 0 {
		return 1<<62 - 1
	}
	return sd.h[0].cost
}

// ShortestPath finds the path with the fewest degrees from src to dst,
// breaking ties toward personal links and smaller hubs. src==dst yields an
// empty path. It runs Dijkstra from both ends on the additive composite cost.
func (g *Graph) ShortestPath(src, dst NodeID, opt PathOptions) ([]Step, error) {
	if src == dst {
		return []Step{}, nil
	}
	mask := opt.Types
	if mask == 0 {
		mask = AllTypes
	}
	budget := opt.MaxVisited
	if budget <= 0 {
		budget = defaultMaxVisited
	}
	n := g.NumNodes()
	f := &side{s: getState(n)}
	b := &side{s: getState(n)}
	defer statePool.Put(f.s)
	defer statePool.Put(b.s)

	f.s.gen[src], f.s.dist[src] = f.s.cur, 0
	heap.Push(&f.h, item{0, src})
	b.s.gen[dst], b.s.dist[dst] = b.s.cur, 0
	heap.Push(&b.h, item{0, dst})

	const inf = int64(1<<62 - 1)
	mu, meet := inf, NodeID(-1)
	visited := 0
	for len(f.h) > 0 && len(b.h) > 0 && f.top()+b.top() < mu {
		forward := f.top() <= b.top()
		cur, other := f, b
		if !forward {
			cur, other = b, f
		}
		it := heap.Pop(&cur.h).(item)
		u := it.node
		if cur.s.done[u] == cur.s.cur || it.cost != cur.s.dist[u] {
			continue
		}
		cur.s.done[u] = cur.s.cur
		visited++
		if visited > budget {
			return nil, ErrBudgetExceeded
		}
		nbrs, types := g.Edges(u)
		for i, v := range nbrs {
			// Original edge direction: x→y. Forward expands u=x; backward expands u=y.
			var x, y NodeID
			var et EdgeType
			if forward {
				x, y, et = u, v, types[i]
			} else {
				x, y, et = v, u, types[i].Inverse()
			}
			if !mask.Has(et) || cur.s.done[v] == cur.s.cur {
				continue
			}
			if v != src && v != dst {
				if _, banned := opt.Banned[v]; banned {
					continue
				}
			}
			if opt.NoDirect && ((x == src && y == dst) || (x == dst && y == src)) {
				continue
			}
			var pen int64
			if g.Hub[y] {
				pen = int64(g.Degree(y))
			}
			c := addCost(it.cost, stepDegrees(g, x, y), pen)
			if cur.s.gen[v] != cur.s.cur || c < cur.s.dist[v] {
				cur.s.gen[v], cur.s.dist[v], cur.s.prev[v], cur.s.pt[v] = cur.s.cur, c, u, et
				heap.Push(&cur.h, item{c, v})
			}
			if other.s.gen[v] == other.s.cur {
				if total := cur.s.dist[v] + other.s.dist[v]; total < mu {
					mu, meet = total, v
				}
			}
		}
	}
	if meet < 0 {
		return nil, ErrNoPath
	}
	var steps []Step
	// src → meet: prev pointers lead backwards from meet.
	for v := meet; v != src; v = f.s.prev[v] {
		steps = append(steps, Step{From: f.s.prev[v], To: v, Type: f.s.pt[v]})
	}
	for i, j := 0, len(steps)-1; i < j; i, j = i+1, j-1 {
		steps[i], steps[j] = steps[j], steps[i]
	}
	// meet → dst: backward prev points toward dst; pt is the type of v→prev.
	for v := meet; v != dst; v = b.s.prev[v] {
		steps = append(steps, Step{From: v, To: b.s.prev[v], Type: b.s.pt[v]})
	}
	return steps, nil
}
