package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/syduc7421/celebrity-network-explore/internal/api"
	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
	"github.com/syduc7421/celebrity-network-explore/web"
)

func writeData(t *testing.T, dir string) {
	t.Helper()
	ents := []index.Entity{{QID: "Q1", Name: "Alice Adams"}, {QID: "Q2", Name: "Bob Brown"}}
	b := graph.NewBuilder(2)
	b.AddEdge(0, 1, graph.Spouse)
	gf, _ := os.Create(filepath.Join(dir, "graph.bin"))
	if err := graph.Write(gf, b.Build()); err != nil {
		t.Fatal(err)
	}
	gf.Close()
	xf, _ := os.Create(filepath.Join(dir, "index.bin"))
	if err := index.Write(xf, index.New(ents)); err != nil {
		t.Fatal(err)
	}
	xf.Close()
	os.WriteFile(filepath.Join(dir, "meta.json"), []byte(`{"snapshot":"2026-12-09","people":2}`), 0o644)
}

func TestLoadAndServe(t *testing.T) {
	dir := t.TempDir()
	writeData(t, dir)
	g, ix, meta, err := load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if meta.Snapshot != "2026-12-09" || meta.People != 2 || g.NumNodes() != 2 || ix.Len() != 2 {
		t.Fatalf("meta=%+v nodes=%d index=%d", meta, g.NumNodes(), ix.Len())
	}
	static := fstest.MapFS{"index.html": {Data: []byte("<html>home</html>")}, "app.js": {Data: []byte("//js")}}
	h := newHandler(api.New(g, ix, meta, api.Config{}).Handler(), static)

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "home") {
		t.Fatalf("/ → %d %q", rec.Code, rec.Body.String())
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/path?from=0&to=1", nil))
	var body map[string]any
	json.Unmarshal(rec.Body.Bytes(), &body)
	if rec.Code != 200 || body["degrees"] != float64(1) {
		t.Fatalf("/api/path → %d %v", rec.Code, body)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/healthz", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/healthz → %d", rec.Code)
	}
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("GET", "/missing.js", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("/missing.js → %d, want 404", rec.Code)
	}
}

func TestLoadMissingFiles(t *testing.T) {
	if _, _, _, err := load(t.TempDir()); err == nil {
		t.Fatal("want error when data files are missing")
	}
}

func TestLoadMissingMetaIsTolerated(t *testing.T) {
	dir := t.TempDir()
	writeData(t, dir)
	os.Remove(filepath.Join(dir, "meta.json"))
	_, _, meta, err := load(dir)
	if err != nil || meta.Snapshot != "unknown" {
		t.Fatalf("err=%v meta=%+v, want snapshot \"unknown\"", err, meta)
	}
}

func TestStaticServesGraphModulesAndVendorLibs(t *testing.T) {
	h := newHandler(http.NotFoundHandler(), web.FS)
	for _, p := range []string{"/graph-data.js", "/graph-view.js", "/metro.js", "/metro-view.js", "/vendor/sigma.min.js", "/vendor/graphology.umd.min.js", "/vendor/layouts.min.js"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", p, nil))
		if rec.Code != 200 || rec.Body.Len() == 0 {
			t.Fatalf("GET %s → %d (%d bytes)", p, rec.Code, rec.Body.Len())
		}
	}
}
