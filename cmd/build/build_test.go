package main

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"testing"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
)

const sampleDir = "../../testdata/sample"

type built struct {
	g  *graph.Graph
	ix *index.Index
}

func (b built) id(t *testing.T, qid string) graph.NodeID {
	t.Helper()
	for i := 0; i < b.ix.Len(); i++ {
		if e, _ := b.ix.Entity(graph.NodeID(i)); e.QID == qid {
			return e.ID
		}
	}
	t.Fatalf("QID %s not in index", qid)
	return -1
}

func load(t *testing.T, out string) built {
	t.Helper()
	gf, err := os.Open(filepath.Join(out, "graph.bin"))
	if err != nil {
		t.Fatal(err)
	}
	defer gf.Close()
	g, err := graph.Read(gf)
	if err != nil {
		t.Fatal(err)
	}
	xf, err := os.Open(filepath.Join(out, "index.bin"))
	if err != nil {
		t.Fatal(err)
	}
	defer xf.Close()
	ix, err := index.Read(xf)
	if err != nil {
		t.Fatal(err)
	}
	return built{g, ix}
}

func TestBuildSample(t *testing.T) {
	out := t.TempDir()
	people, hubs, edges, err := Build(filepath.Join(sampleDir, "entities.jsonl"), filepath.Join(sampleDir, "edges.jsonl"), out)
	if err != nil {
		t.Fatal(err)
	}
	if people != 9 || hubs != 2 || edges != 8 {
		t.Fatalf("people=%d hubs=%d edges=%d, want 9,2,8", people, hubs, edges)
	}
	b := load(t, out)
	if b.g.NumNodes() != 12 || b.ix.Len() != 12 {
		t.Fatalf("nodes=%d index=%d, want 12 (one per entity line)", b.g.NumNodes(), b.ix.Len())
	}
	a, bb, c, e, f, i := b.id(t, "Q1"), b.id(t, "Q2"), b.id(t, "Q3"), b.id(t, "Q5"), b.id(t, "Q6"), b.id(t, "Q9")

	steps, err := b.g.ShortestPath(a, bb, graph.PathOptions{})
	if err != nil || len(steps) != 1 || steps[0].Type != graph.Spouse {
		t.Fatalf("A→B: %v %v", steps, err)
	}
	steps, err = b.g.ShortestPath(a, c, graph.PathOptions{})
	if err != nil || len(steps) != 2 || graph.Degrees(steps, b.g) != 1 || !b.g.IsHub(steps[0].To) {
		t.Fatalf("A→C via film: %v %v", steps, err)
	}
	steps, err = b.g.ShortestPath(a, f, graph.PathOptions{})
	if err != nil || graph.Degrees(steps, b.g) != 3 {
		t.Fatalf("A→F want 3 degrees: %v %v", steps, err)
	}
	if steps, err = b.g.ShortestPath(c, e, graph.PathOptions{}); err != nil || graph.Degrees(steps, b.g) != 1 {
		t.Fatalf("C→E via band: %v %v", steps, err)
	}
	if _, err := b.g.ShortestPath(a, i, graph.PathOptions{}); !errors.Is(err, graph.ErrNoPath) {
		t.Fatalf("A→isolated: err=%v, want ErrNoPath", err)
	}
	if got := b.ix.Search("john smith", 5); len(got) != 2 || got[0].Desc != "explorer, colonist of Virginia" {
		t.Fatalf("search: %+v", got)
	}
}

func TestBuildDropsTinyHubs(t *testing.T) {
	out := t.TempDir()
	if _, _, _, err := Build(filepath.Join(sampleDir, "entities.jsonl"), filepath.Join(sampleDir, "edges.jsonl"), out); err != nil {
		t.Fatal(err)
	}
	b := load(t, out)
	lonely := b.id(t, "Q700")
	if b.g.Degree(lonely) != 0 {
		t.Fatalf("hub with one member should lose its edges, degree=%d", b.g.Degree(lonely))
	}
	if !b.g.IsHub(lonely) || !b.g.IsHub(b.id(t, "Q500")) {
		t.Fatal("hub flags wrong")
	}
	if b.g.Degree(b.id(t, "Q500")) != 2 {
		t.Fatalf("kept hub degree = %d, want 2", b.g.Degree(b.id(t, "Q500")))
	}
}

func TestBuildSkipsBadRowsAndDuplicates(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "e.jsonl"), []byte(
		`{"qid":"Q1","name":"One"}`+"\n"+
			`not json at all`+"\n"+
			`{"qid":"Q2","name":"Two"}`+"\n"+
			`{"qid":"Q1","name":"One again"}`+"\n"+ // duplicate QID: first wins
			`{"qid":"Q3","name":""}`+"\n"), 0o644) // no name: skipped
	os.WriteFile(filepath.Join(dir, "x.jsonl"), []byte(
		`{"a":"Q1","b":"Q2","t":"spouse"}`+"\n"+
			`{"a":"Q1","b":"Q2","t":"spouse"}`+"\n"+ // duplicate edge
			`{"a":"Q1","b":"Q1","t":"sibling"}`+"\n"+ // self edge
			`{"a":"Q1","b":"Q3","t":"spouse"}`+"\n"+ // endpoint without entity
			`{broken`+"\n"+
			`{"a":"Q1","b":"Q2","t":"cast"}`+"\n"), 0o644) // hub type but target is not a hub
	out := filepath.Join(dir, "out")
	people, hubs, edges, err := Build(filepath.Join(dir, "e.jsonl"), filepath.Join(dir, "x.jsonl"), out)
	if err != nil {
		t.Fatal(err)
	}
	if people != 2 || hubs != 0 || edges != 1 {
		t.Fatalf("people=%d hubs=%d edges=%d, want 2,0,1", people, hubs, edges)
	}
	b := load(t, out)
	if b.g.NumNodes() != 2 || b.g.Degree(0) != 1 {
		t.Fatalf("nodes=%d degree(0)=%d", b.g.NumNodes(), b.g.Degree(0))
	}
	if e, _ := b.ix.Entity(0); e.Name != "One" {
		t.Fatalf("duplicate QID: got %q, want first occurrence", e.Name)
	}
}

func TestBuildWritesMeta(t *testing.T) {
	out := t.TempDir()
	if _, _, _, err := Build(filepath.Join(sampleDir, "entities.jsonl"), filepath.Join(sampleDir, "edges.jsonl"), out); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(out, "meta.json"))
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`"snapshot":\s*"\d{4}-\d{2}-\d{2}"`).Match(data) || !regexp.MustCompile(`"people":\s*9`).Match(data) {
		t.Fatalf("meta.json = %s", data)
	}
}

func TestBuildMissingInput(t *testing.T) {
	if _, _, _, err := Build("/nonexistent/e.jsonl", "/nonexistent/x.jsonl", t.TempDir()); err == nil {
		t.Fatal("want error for missing input")
	}
}
