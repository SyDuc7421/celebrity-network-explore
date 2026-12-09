package graph

import "errors"

const (
	maxRoutes             = 5
	defaultMaxExtraDegree = 3
)

// RoutesOptions configures AlternativeRoutes.
type RoutesOptions struct {
	PathOptions
	K               int // routes wanted; <=0 means 1, capped at 5
	MaxExtraDegrees int // later routes may be this much longer than the first; <=0 means 3
}

// AlternativeRoutes returns up to K node-disjoint routes from src to dst,
// shortest first. Route 0 is ShortestPath; each later route is found with
// every intermediate node (people and hubs) of earlier routes banned, and the
// direct src–dst link forbidden once a route used it. The list ends at K
// routes, when no further route exists or fits the search budget, or when the
// next route is more than MaxExtraDegrees longer than route 0. Only a failure
// of the first search is returned as an error.
func (g *Graph) AlternativeRoutes(src, dst NodeID, opt RoutesOptions) ([][]Step, error) {
	k := opt.K
	if k <= 0 {
		k = 1
	}
	if k > maxRoutes {
		k = maxRoutes
	}
	maxExtra := opt.MaxExtraDegrees
	if maxExtra <= 0 {
		maxExtra = defaultMaxExtraDegree
	}
	first, err := g.ShortestPath(src, dst, opt.PathOptions)
	if err != nil {
		return nil, err
	}
	routes := [][]Step{first}
	if src == dst {
		return routes, nil
	}
	base := Degrees(first, g)
	po := opt.PathOptions
	po.Banned = map[NodeID]struct{}{}
	for n := range opt.Banned {
		po.Banned[n] = struct{}{}
	}
	ban := func(r []Step) {
		for i := 0; i+1 < len(r); i++ {
			po.Banned[r[i].To] = struct{}{}
		}
		if len(r) == 1 {
			po.NoDirect = true
		}
	}
	ban(first)
	for len(routes) < k {
		r, err := g.ShortestPath(src, dst, po)
		if err != nil {
			if errors.Is(err, ErrNoPath) || errors.Is(err, ErrBudgetExceeded) {
				break
			}
			return routes, err
		}
		if Degrees(r, g)-base > maxExtra {
			break
		}
		routes = append(routes, r)
		ban(r)
	}
	return routes, nil
}
