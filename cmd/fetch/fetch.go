package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

// Querier runs a SPARQL query (satisfied by *wdqs.Client).
type Querier interface {
	Query(ctx context.Context, sparql string) ([]map[string]string, error)
}

// Fetcher downloads people and relationship edges into JSON-lines files.
// It is resumable: progress is recorded in checkpoint.json after every page.
type Fetcher struct {
	Q            Querier
	OutDir       string
	PageSize     int // rows per query page
	ChunkSize    int // people per VALUES chunk (sample mode)
	LimitPeople  int // >0: the N people with most sitelinks (sample); 0: everyone
	MinSitelinks int // optional FILTER to keep the people query cheap
	Logf         func(format string, args ...any)
}

const (
	entitiesFile   = "entities.jsonl"
	edgesFile      = "edges.jsonl"
	checkpointFile = "checkpoint.json"
)

type checkpoint struct {
	Pages    map[string]int   `json:"pages"`    // next page to fetch per job
	Finished map[string]bool  `json:"finished"` // jobs fully done
	Sizes    map[string]int64 `json:"sizes"`    // output file sizes at the last checkpoint
}

type entityLine struct {
	QID       string `json:"qid"`
	Name      string `json:"name"`
	Desc      string `json:"desc"`
	Sitelinks int    `json:"sitelinks"`
	Hub       bool   `json:"hub"`
}

type edgeLine struct {
	A string `json:"a"`
	B string `json:"b"`
	T string `json:"t"`
}

var noLabelRe = regexp.MustCompile(`^Q\d+$`)

func qid(uri string) string { return uri[strings.LastIndex(uri, "/")+1:] }

func (f *Fetcher) logf(format string, args ...any) {
	if f.Logf != nil {
		f.Logf(format, args...)
	}
}

func (f *Fetcher) loadCheckpoint() (*checkpoint, error) {
	cp := &checkpoint{Pages: map[string]int{}, Finished: map[string]bool{}, Sizes: map[string]int64{}}
	data, err := os.ReadFile(filepath.Join(f.OutDir, checkpointFile))
	if os.IsNotExist(err) {
		return cp, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, cp); err != nil {
		return nil, fmt.Errorf("corrupt %s: %w", checkpointFile, err)
	}
	if cp.Pages == nil {
		cp.Pages = map[string]int{}
	}
	if cp.Finished == nil {
		cp.Finished = map[string]bool{}
	}
	if cp.Sizes == nil {
		cp.Sizes = map[string]int64{}
	}
	return cp, nil
}

func (f *Fetcher) saveCheckpoint(cp *checkpoint) error {
	for _, name := range []string{entitiesFile, edgesFile} {
		if st, err := os.Stat(filepath.Join(f.OutDir, name)); err == nil {
			cp.Sizes[name] = st.Size()
		}
	}
	data, _ := json.Marshal(cp)
	tmp := filepath.Join(f.OutDir, checkpointFile+".tmp")
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(f.OutDir, checkpointFile))
}

// state is what Run keeps in memory.
type state struct {
	cp     *checkpoint
	people map[string]bool
	order  []string // people QIDs in file order (stable chunking)
	hubs   map[string]bool
}

func (f *Fetcher) loadState(cp *checkpoint) (*state, error) {
	st := &state{cp: cp, people: map[string]bool{}, hubs: map[string]bool{}}
	file, err := os.Open(filepath.Join(f.OutDir, entitiesFile))
	if os.IsNotExist(err) {
		return st, nil
	}
	if err != nil {
		return nil, err
	}
	defer file.Close()
	sc := bufio.NewScanner(file)
	sc.Buffer(make([]byte, 1<<20), 1<<20)
	for sc.Scan() {
		var e entityLine
		if json.Unmarshal(sc.Bytes(), &e) != nil {
			continue
		}
		if e.Hub {
			st.hubs[e.QID] = true
		} else if !st.people[e.QID] {
			st.people[e.QID] = true
			st.order = append(st.order, e.QID)
		}
	}
	return st, sc.Err()
}

// Run fetches everything that the checkpoint says is not done yet.
func (f *Fetcher) Run(ctx context.Context) error {
	if f.PageSize <= 0 {
		f.PageSize = 1000
	}
	if f.ChunkSize <= 0 {
		f.ChunkSize = 300
	}
	if err := os.MkdirAll(f.OutDir, 0o755); err != nil {
		return err
	}
	cp, err := f.loadCheckpoint()
	if err != nil {
		return err
	}
	// Drop anything written after the last checkpoint (a crash between
	// appending output and saving progress), so resuming never duplicates.
	for name, size := range cp.Sizes {
		path := filepath.Join(f.OutDir, name)
		st, err := os.Stat(path)
		if err != nil || st.Size() < size {
			return fmt.Errorf("%s is missing or shorter than the checkpoint says; delete %s to start over", name, f.OutDir)
		}
		if st.Size() > size {
			if err := os.Truncate(path, size); err != nil {
				return err
			}
		}
	}
	if err := f.fetchPeople(ctx, cp); err != nil {
		return err
	}
	st, err := f.loadState(cp)
	if err != nil {
		return err
	}
	for _, spec := range edgeSpecs {
		if err := f.fetchEdges(ctx, st, spec); err != nil {
			return err
		}
	}
	return nil
}

func appendLines(path string, lines []any) error {
	if len(lines) == 0 {
		return nil
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	w := bufio.NewWriter(file)
	for _, l := range lines {
		b, _ := json.Marshal(l)
		w.Write(b)
		w.WriteByte('\n')
	}
	if err := w.Flush(); err != nil {
		file.Close()
		return err
	}
	return file.Close()
}

func (f *Fetcher) fetchPeople(ctx context.Context, cp *checkpoint) error {
	const job = "people"
	for page := cp.Pages[job]; !cp.Finished[job]; page++ {
		offset := page * f.PageSize
		limit := f.PageSize
		if f.LimitPeople > 0 && offset+limit > f.LimitPeople {
			limit = f.LimitPeople - offset
		}
		rows, err := f.Q.Query(ctx, peopleQuery(page, offset, limit, f.MinSitelinks, f.LimitPeople > 0))
		if err != nil {
			return err
		}
		lines, err := f.peopleDetails(ctx, page, rows)
		if err != nil {
			return err
		}
		if err := appendLines(filepath.Join(f.OutDir, entitiesFile), lines); err != nil {
			return err
		}
		cp.Pages[job] = page + 1
		if len(rows) < limit || (f.LimitPeople > 0 && offset+limit >= f.LimitPeople) {
			cp.Finished[job] = true
		}
		if err := f.saveCheckpoint(cp); err != nil {
			return err
		}
		f.logf("people page %d: %d rows", page, len(rows))
	}
	return nil
}

// peopleDetails turns stage-1 rows into entity lines: it looks up labels and
// descriptions in chunks and drops people without an English Wikipedia
// article or without an English label (WDQS then returns the bare QID).
func (f *Fetcher) peopleDetails(ctx context.Context, page int, rows []map[string]string) ([]any, error) {
	type detail struct{ name, desc string }
	details := map[string]detail{}
	for start := 0; start < len(rows); start += f.ChunkSize {
		end := min(start+f.ChunkSize, len(rows))
		qids := make([]string, 0, end-start)
		for _, r := range rows[start:end] {
			qids = append(qids, qid(r["p"]))
		}
		drows, err := f.Q.Query(ctx, detailQuery(page, qids))
		if err != nil {
			return nil, err
		}
		for _, d := range drows {
			details[qid(d["p"])] = detail{d["pLabel"], d["pDescription"]}
		}
	}
	var lines []any
	for _, r := range rows {
		id := qid(r["p"])
		d, ok := details[id]
		if !ok || d.name == "" || noLabelRe.MatchString(d.name) {
			continue
		}
		sl, _ := strconv.Atoi(r["sl"])
		lines = append(lines, entityLine{QID: id, Name: d.name, Desc: d.desc, Sitelinks: sl})
	}
	return lines, nil
}

func (f *Fetcher) fetchEdges(ctx context.Context, st *state, s edgeSpec) error {
	job := "edges:" + s.name
	cp := st.cp
	chunked := f.LimitPeople > 0
	nChunks := (len(st.order) + f.ChunkSize - 1) / f.ChunkSize
	for page := cp.Pages[job]; !cp.Finished[job]; page++ {
		var chunk []string
		if chunked {
			if page >= nChunks {
				cp.Finished[job] = true
				break
			}
			end := min((page+1)*f.ChunkSize, len(st.order))
			chunk = st.order[page*f.ChunkSize : end]
		}
		rows, err := f.Q.Query(ctx, edgeQuery(s, page, chunk, f.PageSize))
		if err != nil {
			return err
		}
		var ents, edges []any
		for _, r := range rows {
			if s.hub {
				p, hub := qid(r["p"]), qid(r["hub"])
				if !st.people[p] {
					continue
				}
				if !st.hubs[hub] {
					st.hubs[hub] = true
					ents = append(ents, entityLine{QID: hub, Name: r["hubLabel"], Hub: true})
				}
				edges = append(edges, edgeLine{A: p, B: hub, T: s.typ})
				continue
			}
			a, b := qid(r["a"]), qid(r["b"])
			if !st.people[a] || !st.people[b] || a == b {
				continue
			}
			if s.reverse {
				a, b = b, a
			}
			edges = append(edges, edgeLine{A: a, B: b, T: s.typ})
		}
		if err := appendLines(filepath.Join(f.OutDir, entitiesFile), ents); err != nil {
			return err
		}
		if err := appendLines(filepath.Join(f.OutDir, edgesFile), edges); err != nil {
			return err
		}
		cp.Pages[job] = page + 1
		if !chunked && len(rows) < f.PageSize {
			cp.Finished[job] = true
		}
		if chunked && page+1 >= nChunks {
			cp.Finished[job] = true
		}
		if err := f.saveCheckpoint(cp); err != nil {
			return err
		}
		f.logf("%s page %d: %d rows, %d edges kept", job, page, len(rows), len(edges))
	}
	return f.saveCheckpoint(cp)
}
