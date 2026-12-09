package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"sort"

	"github.com/syduc7421/celebrity-network-explore/internal/graph"
	"github.com/syduc7421/celebrity-network-explore/internal/index"
)

type entityRow struct {
	QID       string `json:"qid"`
	Name      string `json:"name"`
	Desc      string `json:"desc"`
	Sitelinks int    `json:"sitelinks"`
	Hub       bool   `json:"hub"`
}

type edgeRow struct {
	A string `json:"a"`
	B string `json:"b"`
	T string `json:"t"`
}

type pair struct {
	a, b graph.NodeID
	t    graph.EdgeType
}

func scanLines(path string, fn func(line []byte)) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		fn(sc.Bytes())
	}
	return sc.Err()
}

// Build turns the fetched JSON-lines files into graph.bin, index.bin and
// meta.json in outDir. Node IDs follow entity order. Rows that cannot be used
// (bad JSON, unknown QID or type, self edges, wrong endpoint kinds, duplicate
// QIDs) are skipped and counted in the log. Hubs with fewer than two distinct
// members lose their edges but stay as (isolated) hub nodes.
// It returns the number of people, kept hubs, and unique undirected edges.
func Build(entitiesPath, edgesPath, outDir string) (people, hubs, edges int, err error) {
	var ents []index.Entity
	ids := map[string]graph.NodeID{}
	badEnt := 0
	err = scanLines(entitiesPath, func(line []byte) {
		var r entityRow
		if json.Unmarshal(line, &r) != nil || r.QID == "" || r.Name == "" {
			badEnt++
			return
		}
		if _, dup := ids[r.QID]; dup {
			badEnt++
			return
		}
		ids[r.QID] = graph.NodeID(len(ents))
		ents = append(ents, index.Entity{QID: r.QID, Name: r.Name, Desc: r.Desc, Sitelinks: r.Sitelinks, Hub: r.Hub})
	})
	if err != nil {
		return 0, 0, 0, err
	}

	var personal, hubEdges []pair
	badEdge := 0
	err = scanLines(edgesPath, func(line []byte) {
		var r edgeRow
		if json.Unmarshal(line, &r) != nil {
			badEdge++
			return
		}
		t, ok := graph.ParseEdgeType(r.T)
		a, okA := ids[r.A]
		b, okB := ids[r.B]
		if !ok || !okA || !okB || a == b {
			badEdge++
			return
		}
		switch {
		case t.Personal() && !ents[a].Hub && !ents[b].Hub:
			personal = append(personal, pair{a, b, t})
		case !t.Personal() && !ents[a].Hub && ents[b].Hub:
			hubEdges = append(hubEdges, pair{a, b, t})
		default:
			badEdge++
		}
	})
	if err != nil {
		return 0, 0, 0, err
	}

	// Count distinct members per hub; drop hubs with fewer than two.
	sort.Slice(hubEdges, func(i, j int) bool {
		if hubEdges[i].b != hubEdges[j].b {
			return hubEdges[i].b < hubEdges[j].b
		}
		return hubEdges[i].a < hubEdges[j].a
	})
	members := map[graph.NodeID]int{}
	for i, e := range hubEdges {
		if i == 0 || e.b != hubEdges[i-1].b || e.a != hubEdges[i-1].a {
			members[e.b]++
		}
	}

	b := graph.NewBuilder(len(ents))
	for i, e := range ents {
		if e.Hub {
			b.MarkHub(graph.NodeID(i))
		} else {
			people++
		}
	}
	for _, e := range personal {
		b.AddEdge(e.a, e.b, e.t)
	}
	for _, e := range hubEdges {
		if members[e.b] >= 2 {
			b.AddEdge(e.a, e.b, e.t)
		}
	}
	for _, n := range members {
		if n >= 2 {
			hubs++
		}
	}
	g := b.Build()
	edges = len(g.Nbrs) / 2

	if err := os.MkdirAll(outDir, 0o755); err != nil {
		return 0, 0, 0, err
	}
	if err := writeFile(filepath.Join(outDir, "graph.bin"), func(f *os.File) error { return graph.Write(f, g) }); err != nil {
		return 0, 0, 0, err
	}
	if err := writeFile(filepath.Join(outDir, "index.bin"), func(f *os.File) error { return index.Write(f, index.New(ents)) }); err != nil {
		return 0, 0, 0, err
	}
	snapshot := "unknown"
	if st, err := os.Stat(entitiesPath); err == nil {
		snapshot = st.ModTime().UTC().Format("2006-01-02")
	}
	meta, _ := json.Marshal(map[string]any{"snapshot": snapshot, "people": people, "hubs": hubs, "edges": edges})
	if err := os.WriteFile(filepath.Join(outDir, "meta.json"), meta, 0o644); err != nil {
		return 0, 0, 0, err
	}
	log.Printf("skipped %d entity rows and %d edge rows", badEnt, badEdge)
	return people, hubs, edges, nil
}

func writeFile(path string, fn func(*os.File) error) error {
	f, err := os.Create(path)
	if err != nil {
		return fmt.Errorf("create %s: %w", path, err)
	}
	if err := fn(f); err != nil {
		f.Close()
		return err
	}
	return f.Close()
}
