// Package api serves the JSON API: search, shortest path and network stats.
package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"sync/atomic"
	"time"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
)

// Meta is shown by /api/meta and in the page footer.
type Meta struct {
	Snapshot string `json:"snapshot"`
	People   int    `json:"people"`
}

// Config tunes the public-service protections; zero values mean defaults.
type Config struct {
	RatePerSec     float64       // per client IP (default 10)
	Burst          int           // default 20
	Timeout        time.Duration // per request (default 5s)
	MaxVisited     int           // path search work cap (0 = graph default)
	CacheEntries   int           // default 2000
	MaxConcurrent  int           // simultaneous graph searches (default 4)
	ClientIPHeader string        // e.g. "Fly-Client-IP" behind a proxy; empty = socket address
}

type Server struct {
	g    *graph.Graph
	ix   *index.Index
	meta Meta
	cfg  Config
	lim  *limiter
	// cache and sem protect the process; hits counts cache hits (tests).
	cache    *lru
	sem      chan struct{}
	hits     int64
	slowHook func() // test hook: runs inside the search goroutine
}

func New(g *graph.Graph, ix *index.Index, meta Meta, cfg Config) *Server {
	if cfg.RatePerSec <= 0 {
		cfg.RatePerSec = 10
	}
	if cfg.Burst <= 0 {
		cfg.Burst = 20
	}
	if cfg.Timeout <= 0 {
		cfg.Timeout = 5 * time.Second
	}
	if cfg.CacheEntries <= 0 {
		cfg.CacheEntries = 2000
	}
	if cfg.MaxConcurrent <= 0 {
		cfg.MaxConcurrent = 4
	}
	return &Server{g: g, ix: ix, meta: meta, cfg: cfg,
		lim: newLimiter(cfg.RatePerSec, cfg.Burst), cache: newLRU(cfg.CacheEntries),
		sem: make(chan struct{}, cfg.MaxConcurrent)}
}

// CacheHits reports how many responses were served from the cache.
func (s *Server) CacheHits() int64 { return atomic.LoadInt64(&s.hits) }

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("ok\n")) })
	mux.HandleFunc("GET /api/meta", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, s.meta) })
	mux.HandleFunc("GET /api/search", s.handleSearch)
	mux.HandleFunc("GET /api/path", s.cached(s.handlePath))
	mux.HandleFunc("GET /api/network", s.cached(s.handleNetwork))
	mux.HandleFunc("GET /api/graph", s.cached(s.handleGraph))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { writeErr(w, http.StatusNotFound, "Not found.") })
	return recoverMW(s.rateLimitMW(mux))
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// Person is the JSON form of an entity.
type Person struct {
	ID   graph.NodeID `json:"id"`
	QID  string       `json:"qid"`
	Name string       `json:"name"`
	Desc string       `json:"desc"`
	Hub  bool         `json:"hub"`
}

func (s *Server) person(id graph.NodeID) Person {
	e, _ := s.ix.Entity(id)
	return Person{ID: id, QID: e.QID, Name: e.Name, Desc: e.Desc, Hub: e.Hub}
}

func (s *Server) handleSearch(w http.ResponseWriter, r *http.Request) {
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	out := []Person{}
	for _, e := range s.ix.Search(r.URL.Query().Get("q"), limit) {
		out = append(out, Person{ID: e.ID, QID: e.QID, Name: e.Name, Desc: e.Desc, Hub: e.Hub})
	}
	writeJSON(w, 200, out)
}

type apiError struct {
	code int
	msg  string
}

// personID parses and validates a person (not hub) id parameter.
func (s *Server) personID(r *http.Request, name string) (graph.NodeID, *apiError) {
	raw := r.URL.Query().Get(name)
	n, err := strconv.ParseInt(raw, 10, 32)
	if err != nil {
		return 0, &apiError{400, fmt.Sprintf("Parameter %q must be a person id.", name)}
	}
	id := graph.NodeID(n)
	e, ok := s.ix.Entity(id)
	if !ok || e.Hub {
		return 0, &apiError{404, "Person not found."}
	}
	return id, nil
}

func typesParam(r *http.Request) (graph.TypeMask, *apiError) {
	switch r.URL.Query().Get("types") {
	case "", "all":
		return graph.AllTypes, nil
	case "personal":
		return graph.PersonalTypes, nil
	case "professional":
		return graph.ProfessionalTypes, nil
	}
	return 0, &apiError{400, `Parameter "types" must be all, personal or professional.`}
}

// run executes fn on a bounded worker so a slow search cannot hold the
// request past its deadline or exceed the concurrency cap.
func (s *Server) run(ctx context.Context, fn func()) error {
	select {
	case s.sem <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	done := make(chan struct{})
	var perr error
	go func() {
		defer func() {
			if rec := recover(); rec != nil {
				perr = fmt.Errorf("search panicked: %v", rec)
			}
			<-s.sem
			close(done)
		}()
		if s.slowHook != nil {
			s.slowHook()
		}
		fn()
	}()
	select {
	case <-done:
		return perr
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Server) failRun(w http.ResponseWriter, err error) {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		writeErr(w, http.StatusServiceUnavailable, "The request took too long; please try again.")
		return
	}
	writeErr(w, http.StatusInternalServerError, "Internal error.")
}

var reverseLabels = map[graph.EdgeType]string{graph.Cast: "has cast member", graph.Member: "has member", graph.Team: "has player"}

// stepLabel reads a step in its direction of travel. Hub edges are stored
// person→hub, so leaving a hub needs the reverse phrasing.
func stepLabel(t graph.EdgeType, fromHub bool) string {
	if fromHub {
		if l, ok := reverseLabels[t]; ok {
			return l
		}
	}
	return t.Label()
}

type stepJSON struct {
	From  graph.NodeID `json:"from"`
	To    graph.NodeID `json:"to"`
	Type  string       `json:"type"`
	Label string       `json:"label"`
}

func (s *Server) handlePath(w http.ResponseWriter, r *http.Request) {
	from, e := s.personID(r, "from")
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	to, e := s.personID(r, "to")
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	mask, e := typesParam(r)
	if e != nil {
		writeErr(w, e.code, e.msg)
		return
	}
	k := 1
	if raw := r.URL.Query().Get("k"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 5 {
			writeErr(w, http.StatusBadRequest, `Parameter "k" must be between 1 and 5.`)
			return
		}
		k = n
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.Timeout)
	defer cancel()
	var routes [][]graph.Step
	var serr error
	if err := s.run(ctx, func() {
		routes, serr = s.g.AlternativeRoutes(from, to, graph.RoutesOptions{
			PathOptions: graph.PathOptions{Types: mask, MaxVisited: s.cfg.MaxVisited}, K: k})
	}); err != nil {
		s.failRun(w, err)
		return
	}
	switch {
	case errors.Is(serr, graph.ErrNoPath):
		writeErr(w, http.StatusNotFound, "No path found in this dataset.")
		return
	case errors.Is(serr, graph.ErrBudgetExceeded):
		writeErr(w, http.StatusUnprocessableEntity, "Search too large; try narrowing the relationship types.")
		return
	case serr != nil:
		writeErr(w, http.StatusInternalServerError, "Internal error.")
		return
	}
	out := make([]routeJSON, len(routes))
	for i, steps := range routes {
		out[i] = s.route(from, steps)
	}
	writeJSON(w, 200, map[string]any{
		"degrees": out[0].Degrees, "nodes": out[0].Nodes, "steps": out[0].Steps, "routes": out,
	})
}

// routeJSON is one route of /api/path.
type routeJSON struct {
	Degrees int        `json:"degrees"`
	Nodes   []Person   `json:"nodes"`
	Steps   []stepJSON `json:"steps"`
}

func (s *Server) route(from graph.NodeID, steps []graph.Step) routeJSON {
	r := routeJSON{Degrees: graph.Degrees(steps, s.g), Nodes: []Person{s.person(from)}, Steps: []stepJSON{}}
	for _, st := range steps {
		r.Nodes = append(r.Nodes, s.person(st.To))
		r.Steps = append(r.Steps, stepJSON{From: st.From, To: st.To, Type: st.Type.Name(), Label: stepLabel(st.Type, s.g.IsHub(st.From))})
	}
	return r
}

func (s *Server) handleNetwork(w http.ResponseWriter, r *http.Request) {
	id, e := s.personID(r, "id")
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
	var st graph.NetworkStats
	if err := s.run(ctx, func() { st = s.g.Stats(id, mask, 5) }); err != nil {
		s.failRun(w, err)
		return
	}
	byType := map[string]int{}
	for t, n := range st.ByType {
		byType[t.Name()] = n
	}
	bridges := []map[string]any{}
	for _, b := range st.Bridges {
		bridges = append(bridges, map[string]any{"person": s.person(b.Node), "reach": b.Reach})
	}
	writeJSON(w, 200, map[string]any{
		"person": s.person(id), "hop1": st.Hop1, "hop2": st.Hop2, "hop3": st.Hop3,
		"byType": byType, "bridges": bridges,
	})
}
