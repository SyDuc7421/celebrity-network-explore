package api

import (
	"context"
	"net/http"
	"strconv"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
)

// intParam reads an optional integer query parameter within [lo, hi].
func intParam(r *http.Request, name string, def, lo, hi int) (int, *apiError) {
	raw := r.URL.Query().Get(name)
	if raw == "" {
		return def, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < lo || n > hi {
		return 0, &apiError{400, "Parameter " + strconv.Quote(name) + " must be between " + strconv.Itoa(lo) + " and " + strconv.Itoa(hi) + "."}
	}
	return n, nil
}

type graphNodeJSON struct {
	ID    graph.NodeID `json:"id"`
	QID   string       `json:"qid"`
	Name  string       `json:"name"`
	Desc  string       `json:"desc"`
	Hub   bool         `json:"hub"`
	Depth int          `json:"depth"`
}

type graphEdgeJSON struct {
	From  graph.NodeID `json:"from"`
	To    graph.NodeID `json:"to"`
	Type  string       `json:"type"`
	Label string       `json:"label"`
}

func (s *Server) handleGraph(w http.ResponseWriter, r *http.Request) {
	id, e := s.personID(r, "id")
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	depth, e := intParam(r, "depth", 2, 1, 3)
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	limit, e := intParam(r, "limit", 300, 1, 600)
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	mask, e := typesParam(r)
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.Timeout)
	defer cancel()
	var sg graph.Subgraph
	if err := s.run(ctx, func() {
		sg = s.g.Neighborhood(id, graph.NeighborhoodOptions{Depth: depth, Limit: limit, Types: mask})
	}); err != nil {
		s.failRun(w, err)
		return
	}
	nodes := make([]graphNodeJSON, 0, len(sg.Nodes))
	for _, n := range sg.Nodes {
		p := s.person(n.ID)
		nodes = append(nodes, graphNodeJSON{ID: p.ID, QID: p.QID, Name: p.Name, Desc: p.Desc, Hub: p.Hub, Depth: n.Depth})
	}
	edges := make([]graphEdgeJSON, 0, len(sg.Edges))
	for _, ed := range sg.Edges {
		edges = append(edges, graphEdgeJSON{From: ed.From, To: ed.To, Type: ed.Type.Name(), Label: stepLabel(ed.Type, s.g.IsHub(ed.From))})
	}
	writeJSON(w, 200, map[string]any{"center": s.person(id), "nodes": nodes, "edges": edges, "truncated": sg.Truncated})
}
