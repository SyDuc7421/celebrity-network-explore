package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
)

type call struct {
	job   string
	page  int
	query string
}

type fakeQ struct {
	mu        sync.Mutex
	calls     []call
	handler   func(job string, page int) ([]map[string]string, error)
	label     func(n int) string // label for people-detail rows; default "Person n"
	noArticle map[int]bool       // people without an English Wikipedia article
}

var wdQIDRe = regexp.MustCompile(`wd:Q(\d+)`)

var headerRe = regexp.MustCompile(`# job=(\S+) page=(\d+)`)

func (f *fakeQ) Query(ctx context.Context, q string) ([]map[string]string, error) {
	m := headerRe.FindStringSubmatch(q)
	if m == nil {
		return nil, fmt.Errorf("query has no job header: %.80s", q)
	}
	page, _ := strconv.Atoi(m[2])
	f.mu.Lock()
	f.calls = append(f.calls, call{m[1], page, q})
	f.mu.Unlock()
	if m[1] == "people-detail" { // answer detail lookups from the VALUES list
		var rows []map[string]string
		for _, mm := range wdQIDRe.FindAllStringSubmatch(q, -1) {
			n, _ := strconv.Atoi(mm[1])
			if f.noArticle[n] {
				continue
			}
			label := fmt.Sprintf("Person %d", n)
			if f.label != nil {
				label = f.label(n)
			}
			rows = append(rows, map[string]string{"p": uri(mm[0][3:]), "pLabel": label, "pDescription": "desc"})
		}
		return rows, nil
	}
	return f.handler(m[1], page)
}

func (f *fakeQ) callsFor(job string) []int {
	var out []int
	for _, c := range f.calls {
		if c.job == job {
			out = append(out, c.page)
		}
	}
	return out
}

// person is a stage-1 "people" row: QID and sitelink count only.
func person(i int) map[string]string {
	return map[string]string{"p": fmt.Sprintf("http://www.wikidata.org/entity/Q%d", i), "sl": strconv.Itoa(100 - i)}
}

func readLines(t *testing.T, path string) []string {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var out []string
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		out = append(out, sc.Text())
	}
	return out
}

func uri(q string) string { return "http://www.wikidata.org/entity/" + q }

var errKill = errors.New("simulated kill")

func TestFetchResumesFromCheckpoint(t *testing.T) {
	dir := t.TempDir()
	killed := false
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		switch {
		case job == "people" && page == 0:
			return []map[string]string{person(1), person(2)}, nil
		case job == "people" && page == 1:
			return []map[string]string{person(3), person(4)}, nil
		case job == "people" && page == 2:
			if !killed {
				killed = true
				return nil, errKill
			}
			return []map[string]string{person(5)}, nil
		case job == "edges:spouse" && page == 0:
			return []map[string]string{{"a": uri("Q1"), "b": uri("Q2")}}, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 2, ChunkSize: 100, LimitPeople: 5}
	if err := f.Run(context.Background()); !errors.Is(err, errKill) {
		t.Fatalf("first run err = %v, want errKill", err)
	}
	q.calls = nil
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := q.callsFor("people"); len(got) != 1 || got[0] != 2 {
		t.Fatalf("second run people pages = %v, want only [2]", got)
	}
	ents := readLines(t, filepath.Join(dir, "entities.jsonl"))
	if len(ents) != 5 {
		t.Fatalf("entities = %d lines, want 5 (no duplicates): %v", len(ents), ents)
	}
	edges := readLines(t, filepath.Join(dir, "edges.jsonl"))
	if len(edges) != 1 || edges[0] != `{"a":"Q1","b":"Q2","t":"spouse"}` {
		t.Fatalf("edges = %v", edges)
	}
	// A third run is a no-op: nothing left to fetch.
	q.calls = nil
	if err := f.Run(context.Background()); err != nil || len(q.calls) != 0 {
		t.Fatalf("third run: err=%v calls=%d, want no calls", err, len(q.calls))
	}
}

func TestFetchEdgeMappingAndFiltering(t *testing.T) {
	dir := t.TempDir()
	pair := func(a, b string) []map[string]string { return []map[string]string{{"a": uri(a), "b": uri(b)}} }
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if page != 0 {
			return nil, nil
		}
		switch job {
		case "people":
			return []map[string]string{person(1), person(2), person(3)}, nil
		case "edges:spouse":
			return append(pair("Q1", "Q2"), pair("Q1", "Q999")...), nil // Q999 not in people → dropped
		case "edges:child":
			return pair("Q1", "Q2"), nil
		case "edges:father":
			return pair("Q2", "Q1"), nil // Q2 has father Q1 → Q1 parent of Q2
		case "edges:advisor":
			return pair("Q3", "Q1"), nil // Q3 has advisor Q1 → Q1 advisor of Q3
		case "edges:student":
			return pair("Q3", "Q1"), nil
		case "edges:cast":
			return []map[string]string{{"p": uri("Q1"), "hub": uri("Q500"), "hubLabel": "Some Film"},
				{"p": uri("Q999"), "hub": uri("Q500"), "hubLabel": "Some Film"}}, nil
		case "edges:member":
			return []map[string]string{{"p": uri("Q2"), "hub": uri("Q600"), "hubLabel": "The Band"}}, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 3}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	edges := strings.Join(readLines(t, filepath.Join(dir, "edges.jsonl")), "\n")
	for _, want := range []string{
		`{"a":"Q1","b":"Q2","t":"spouse"}`,
		`{"a":"Q1","b":"Q2","t":"parent"}`, // child
		`{"a":"Q1","b":"Q2","t":"parent"}`, // father, reversed
		`{"a":"Q1","b":"Q3","t":"advisor"}`,
		`{"a":"Q3","b":"Q1","t":"student"}`,
		`{"a":"Q1","b":"Q500","t":"cast"}`,
		`{"a":"Q2","b":"Q600","t":"member"}`,
	} {
		if !strings.Contains(edges, want) {
			t.Errorf("edges missing %s\n%s", want, edges)
		}
	}
	if strings.Contains(edges, "Q999") {
		t.Errorf("edge with a non-person endpoint was kept:\n%s", edges)
	}
	var hubs []string
	for _, l := range readLines(t, filepath.Join(dir, "entities.jsonl")) {
		var e struct {
			QID, Name string
			Hub       bool
		}
		json.Unmarshal([]byte(strings.NewReplacer(`"qid"`, `"QID"`, `"name"`, `"Name"`, `"hub"`, `"Hub"`).Replace(l)), &e)
		if e.Hub {
			hubs = append(hubs, e.QID+"="+e.Name)
		}
	}
	if strings.Join(hubs, ",") != "Q500=Some Film,Q600=The Band" {
		t.Errorf("hub entities = %v", hubs)
	}
}

func TestFetchQueriesCarryExpectedPatterns(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			return []map[string]string{person(1)}, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 1, MinSitelinks: 40}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	want := map[string][]string{
		"people":        {"wd:Q5", "wikibase:sitelinks", "FILTER(?sl >= 40)", "LIMIT 1 OFFSET 0"},
		"people-detail": {"VALUES", "wd:Q1", "https://en.wikipedia.org/", "wikibase:label"},
		"edges:spouse":  {"wdt:P26", "VALUES", "wd:Q1"},
		"edges:cast":    {"wdt:P161", "VALUES"},
		"edges:member":  {"wdt:P463", "wd:Q215380"},
		"edges:team":    {"wdt:P54"},
		"edges:advisor": {"wdt:P184"},
		"edges:student": {"wdt:P1066"},
		"edges:sibling": {"wdt:P3373"},
		"edges:partner": {"wdt:P451"},
		"edges:child":   {"wdt:P40"},
		"edges:father":  {"wdt:P22"},
		"edges:mother":  {"wdt:P25"},
	}
	for job, pats := range want {
		var found *call
		for i := range q.calls {
			if q.calls[i].job == job {
				found = &q.calls[i]
				break
			}
		}
		if found == nil {
			t.Errorf("no query for job %s", job)
			continue
		}
		for _, p := range pats {
			if !strings.Contains(found.query, p) {
				t.Errorf("job %s query lacks %q:\n%s", job, p, found.query)
			}
		}
	}
}

func TestFetchSkipsPeopleWithoutEnglishLabel(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			return []map[string]string{person(1), person(2)}, nil
		}
		return nil, nil
	}, label: func(n int) string {
		if n == 1 {
			return "Q1" // WDQS returns the QID when there is no English label
		}
		return fmt.Sprintf("Person %d", n)
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 2}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	ents := readLines(t, filepath.Join(dir, "entities.jsonl"))
	if len(ents) != 1 || !strings.Contains(ents[0], `"Q2"`) {
		t.Fatalf("entities = %v", ents)
	}
}

func TestFetchTruncatesOutputWrittenAfterCheckpoint(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			return []map[string]string{person(1)}, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 1}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	// Simulate a crash after appending a page but before saving its checkpoint.
	fh, _ := os.OpenFile(filepath.Join(dir, "entities.jsonl"), os.O_APPEND|os.O_WRONLY, 0o644)
	fh.WriteString("{\"qid\":\"Q777\",\"name\":\"Orphan\"}\n")
	fh.Close()
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	ents := readLines(t, filepath.Join(dir, "entities.jsonl"))
	if len(ents) != 1 || strings.Contains(ents[0], "Q777") {
		t.Fatalf("orphan line survived: %v", ents)
	}
}

func TestFetchRefusesTruncatedOutput(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			return []map[string]string{person(1)}, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 1}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	os.Truncate(filepath.Join(dir, "entities.jsonl"), 3)
	if err := f.Run(context.Background()); err == nil {
		t.Fatal("want error when output is shorter than the checkpoint")
	}
}

func TestFetchSkipsPeopleWithoutEnglishArticle(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			return []map[string]string{person(1), person(2), person(3)}, nil
		}
		return nil, nil
	}, noArticle: map[int]bool{2: true}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 100, LimitPeople: 3}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	ents := strings.Join(readLines(t, filepath.Join(dir, "entities.jsonl")), "\n")
	if strings.Contains(ents, `"Q2"`) || !strings.Contains(ents, `"Q1"`) || !strings.Contains(ents, `"Q3"`) {
		t.Fatalf("entities:\n%s", ents)
	}
	if !strings.Contains(ents, `"sitelinks":99`) {
		t.Fatalf("sitelinks should come from the ranking query:\n%s", ents)
	}
}

func TestFetchDetailQueriesAreChunked(t *testing.T) {
	dir := t.TempDir()
	q := &fakeQ{handler: func(job string, page int) ([]map[string]string, error) {
		if job == "people" {
			var rows []map[string]string
			for i := 1; i <= 7; i++ {
				rows = append(rows, person(i))
			}
			return rows, nil
		}
		return nil, nil
	}}
	f := &Fetcher{Q: q, OutDir: dir, PageSize: 10, ChunkSize: 3, LimitPeople: 7}
	if err := f.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if n := len(q.callsFor("people-detail")); n != 3 { // 3+3+1
		t.Fatalf("detail queries = %d, want 3", n)
	}
	if n := len(readLines(t, filepath.Join(dir, "entities.jsonl"))); n != 7 {
		t.Fatalf("entities = %d, want 7", n)
	}
}
