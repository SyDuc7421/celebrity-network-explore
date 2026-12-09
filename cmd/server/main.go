// Command server serves the Celebrity Network Explorer: the JSON API plus the
// embedded frontend, from a graph and index loaded into memory at startup.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/syduc7421/celebrity-network-explore/internal/api"
	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
	"github.com/syduc7421/celebrity-network-explore/web"
)

// load reads graph.bin, index.bin and (optionally) meta.json from dir.
func load(dir string) (*graph.Graph, *index.Index, api.Meta, error) {
	meta := api.Meta{Snapshot: "unknown"}
	gf, err := os.Open(filepath.Join(dir, "graph.bin"))
	if err != nil {
		return nil, nil, meta, err
	}
	defer gf.Close()
	g, err := graph.Read(gf)
	if err != nil {
		return nil, nil, meta, fmt.Errorf("graph.bin: %w", err)
	}
	xf, err := os.Open(filepath.Join(dir, "index.bin"))
	if err != nil {
		return nil, nil, meta, err
	}
	defer xf.Close()
	ix, err := index.Read(xf)
	if err != nil {
		return nil, nil, meta, fmt.Errorf("index.bin: %w", err)
	}
	if ix.Len() != g.NumNodes() {
		return nil, nil, meta, fmt.Errorf("graph has %d nodes but index has %d entities: rebuild both from the same data", g.NumNodes(), ix.Len())
	}
	if data, err := os.ReadFile(filepath.Join(dir, "meta.json")); err == nil {
		var m api.Meta
		if json.Unmarshal(data, &m) == nil {
			if m.Snapshot != "" {
				meta.Snapshot = m.Snapshot
			}
			meta.People = m.People
		}
	}
	return g, ix, meta, nil
}

// newHandler routes /api/* and /healthz to the API and everything else to the static files.
func newHandler(apiHandler http.Handler, static fs.FS) http.Handler {
	files := http.FileServerFS(static)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/healthz" {
			apiHandler.ServeHTTP(w, r)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		files.ServeHTTP(w, r)
	})
}

func main() {
	dataDir := flag.String("data", "data", "directory with graph.bin, index.bin, meta.json")
	addr := flag.String("addr", ":8080", "listen address")
	rate := flag.Float64("rate", 10, "requests per second per client IP")
	burst := flag.Int("burst", 20, "rate-limit burst per client IP")
	timeout := flag.Duration("timeout", 5*time.Second, "per-request timeout")
	maxVisited := flag.Int("max-visited", 0, "path search work cap (0 = default)")
	ipHeader := flag.String("client-ip-header", "", "header carrying the client IP behind a proxy, e.g. Fly-Client-IP")
	flag.Parse()

	g, ix, meta, err := load(*dataDir)
	if err != nil {
		log.Fatalf("load data from %s: %v", *dataDir, err)
	}
	log.Printf("loaded %d nodes, %d people, snapshot %s", g.NumNodes(), meta.People, meta.Snapshot)

	s := api.New(g, ix, meta, api.Config{RatePerSec: *rate, Burst: *burst, Timeout: *timeout, MaxVisited: *maxVisited, ClientIPHeader: *ipHeader})
	srv := &http.Server{
		Addr:              *addr,
		Handler:           newHandler(s.Handler(), web.FS),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		srv.Shutdown(shutdown)
	}()
	log.Printf("listening on %s", *addr)
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
