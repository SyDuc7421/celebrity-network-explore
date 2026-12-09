# Celebrity Network Explorer Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A publicly hosted web app that shows a famous person's network (reach by hops, by relationship type, bridge people) and the shortest labeled chain between any two famous people, from Wikidata.

**Architecture:** Offline pipeline (`cmd/fetch` → JSONL → `cmd/build` → `graph.bin` + `index.bin`) and one Go server binary that loads both into memory, serves a JSON API and an embedded plain-HTML frontend. Graph is a hand-built CSR; hubs (film/band/team) are nodes.

**Tech Stack:** Go 1.24 (stdlib `net/http`, `embed`, `encoding/gob`), `golang.org/x/time/rate`, plain HTML/CSS/JS, Docker.

**Spec:** `docs/superpowers/specs/2026-12-09-celebrity-network-design.md`

## Global Constraints

- Language: Go for pipeline and server; module path `github.com/syduc7421/celebrity-network-explore`.
- People = Wikidata humans (`wd:Q5`) with an **English Wikipedia** article [my call, English UI first].
- Path query < 1 s on 1 vCPU / 1–2 GB RAM at ~2M people (benchmark-gated, Task 2).
- Deploy = one binary (frontend embedded via `embed`) + one data directory; graph file only, never the dump.
- Query Wikidata only via `query.wikidata.org`; descriptive `User-Agent`; small pages, backoff, resumable.
- UI strings in English, all in `web/strings.js`; footer shows "Data from Wikidata (CC0), snapshot <date>".
- No-path message is exactly: `No path found in this dataset.` (never "not connected").
- Public service: per-IP rate limit, per-request timeout, per-request work cap, response cache, `/healthz`.
- **Degrees** = person-to-person steps; passing through a hub node counts as **one** degree [my call; spec silent]. Plan deviation from spec: shortest path uses Dijkstra on a composite cost instead of bidirectional BFS (needed for hub-transit and tie-break); add bidirectional search only if the Task 2 benchmark fails.

## Review Focus

Each line has a test in the task named.

1. Search with empty/blank/very long/diacritic query ("Beyonce" finds "Beyoncé"); no error (Task 4).
2. `from == to` returns a 0-degree path, not an error (Task 2, Task 7).
3. Unknown, negative, out-of-range or non-numeric IDs return 4xx JSON error, never panic (Task 7).
4. Disconnected pair returns 404 `No path found in this dataset.` (Task 7).
5. A hub with ~10k members / isolated person: path hits the work cap and returns 422 within the timeout instead of hanging; stats on a person with 0 edges returns zeros (Tasks 2, 3, 7).
6. Two people with the same name are distinguishable (description shown, ranked by sitelinks) (Task 4).

## File Structure

- `go.mod`, `.gitignore` (ignores `data/`)
- `internal/graph/` — `types.go` (EdgeType, NodeID, masks), `csr.go` (Builder, Graph), `io.go` (binary format), `path.go` (ShortestPath), `stats.go` (Stats)
- `internal/index/index.go` — Entity, Index, Search, gob IO
- `internal/wdqs/client.go` — rate-limited, retrying SPARQL client
- `cmd/fetch/` — queries → `data/entities.jsonl`, `data/edges.jsonl` (+ checkpoint)
- `cmd/build/` — JSONL → `data/graph.bin`, `data/index.bin`
- `internal/api/` — handlers, middleware; `cmd/server/main.go`
- `web/` — `index.html`, `app.js`, `strings.js`, `style.css`
- `testdata/sample/` — tiny hand-made `entities.jsonl`/`edges.jsonl` with known answers
- `Dockerfile`, `docs/DEPLOY.md`

---

### Task 1: Graph core (types, CSR builder, binary IO)

**Files:**
- Create: `go.mod`, `.gitignore`, `internal/graph/types.go`, `internal/graph/csr.go`, `internal/graph/io.go`
- Test: `internal/graph/csr_test.go`

**Interfaces:**
- Produces:
  - `type NodeID int32`, `type EdgeType uint8` with consts `Spouse, Child, Parent, Sibling, Partner, Advisor, Student, Cast, Member, Team` (start at 1; 0 invalid).
  - `func (t EdgeType) Inverse() EdgeType` (Child↔Parent, Advisor↔Student; Cast/Member/Team invert to themselves; others symmetric), `func (t EdgeType) Label() string` (e.g. "spouse of", "parent of", "cast member in"), `func (t EdgeType) Personal() bool`.
  - `type TypeMask uint16`; `func MaskOf(ts ...EdgeType) TypeMask`; `AllTypes`, `PersonalTypes`, `ProfessionalTypes TypeMask`; `func (m TypeMask) Has(t EdgeType) bool`.
  - `type Builder`; `func NewBuilder(numNodes int) *Builder`; `func (b *Builder) MarkHub(n NodeID)`; `func (b *Builder) AddEdge(a, c NodeID, t EdgeType)` (stores `a→c` as `t` and `c→a` as `t.Inverse()`); `func (b *Builder) Build() *Graph` (sorts, drops duplicate `(a,c,t)`).
  - `type Graph struct{ Offsets []int32; Nbrs []NodeID; Types []EdgeType; Hub []bool }`; `func (g *Graph) NumNodes() int`; `func (g *Graph) Edges(n NodeID) ([]NodeID, []EdgeType)`; `func (g *Graph) Degree(n NodeID) int`; `func (g *Graph) IsHub(n NodeID) bool`.
  - `func Write(w io.Writer, g *Graph) error`, `func Read(r io.Reader) (*Graph, error)` (magic header + version; `Read` rejects bad magic/truncated data with an error).

- [ ] **Step 1: Write failing tests** in `csr_test.go`: `TestBuildStoresBothDirections` (AddEdge(0,1,Parent) → `Edges(0)` has `(1,Parent)`, `Edges(1)` has `(0,Child)`); `TestBuildDedupes` (same edge added twice → `Degree(0)==1`); `TestWriteReadRoundTrip` (Graph equal after Write/Read incl. Hub flags); `TestReadRejectsGarbage` (`Read(bytes.NewReader([]byte("nope")))` returns error); `TestLabelAndInverse` (`Parent.Inverse()==Child`, `Spouse.Inverse()==Spouse`).
- [ ] **Step 2:** `go mod init github.com/syduc7421/celebrity-network-explore`; run `go test ./internal/graph/...` → FAIL (undefined).
- [ ] **Step 3:** Implement the above. CSR built by counting degrees then filling arrays; node IDs are dense `0..numNodes-1`.
- [ ] **Step 4:** `go test ./internal/graph/...` → PASS.
- [ ] **Step 5:** Commit `feat(graph): CSR graph with typed edges and binary IO`.

### Task 2: Shortest path

**Files:**
- Create: `internal/graph/path.go`
- Test: `internal/graph/path_test.go`

**Interfaces:**
- Consumes: Task 1 `Graph`, `TypeMask`, `EdgeType`.
- Produces:
  - `type Step struct{ From, To NodeID; Type EdgeType }` (hub nodes appear as ordinary endpoints of steps).
  - `type PathOptions struct{ Types TypeMask; MaxVisited int }` (`Types==0` means `AllTypes`; `MaxVisited==0` means 5_000_000).
  - `var ErrNoPath, ErrBudgetExceeded error`
  - `func (g *Graph) ShortestPath(src, dst NodeID, opt PathOptions) ([]Step, error)` — `src==dst` returns empty slice, nil.
  - `func Degrees(steps []Step, g *Graph) int` — count of person-to-person degrees (a hub node on the path counts the transit once).

- [ ] **Step 1: Write failing tests:** `TestPathSameNode` (empty steps, nil err); `TestPathDirect` (spouses → 1 step, `Type==Spouse`); `TestHubTransitIsOneDegree` (A and B share a film hub, and are also linked by the chain A–spouse–X–spouse–B: hub route chosen, `Degrees==1`); `TestPrefersPersonalOnTie` (A–spouse–B and A–film–B are both 1 degree: the spouse step is chosen); `TestPrefersSmallerHub` (A and B share two hubs, one with 3 members and one with 50: the 3-member hub is chosen); `TestTypeFilter` (`PersonalTypes` excludes a film-only connection → `ErrNoPath`); `TestNoPath` (disconnected → `ErrNoPath`); `TestBudget` (`MaxVisited:3` on a long chain → `ErrBudgetExceeded`); `BenchmarkPath2M` (synthetic random graph ~2M nodes/10M edges; skipped with `-short`; fails if a typical query exceeds 1 s).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement Dijkstra with a composite cost `degrees<<32 | hubPenalty` (entering a hub adds 0 degrees, leaving it adds 1; penalty = sum of degrees of hub nodes used, personal edges 0), early exit when `dst` settled, count visited against `MaxVisited`.
- [ ] **Step 4:** `go test ./internal/graph/...` → PASS; `go test -bench Path2M ./internal/graph/` → record time in commit message.
- [ ] **Step 5:** Commit `feat(graph): shortest path with hub-aware cost`.

### Task 3: Network stats

**Files:**
- Create: `internal/graph/stats.go`
- Test: `internal/graph/stats_test.go`

**Interfaces:**
- Consumes: Task 1/2 types.
- Produces: `type Bridge struct{ Node NodeID; Reach int }`; `type NetworkStats struct{ Hop1, Hop2, Hop3 int; ByType map[EdgeType]int; Bridges []Bridge }`; `func (g *Graph) Stats(src NodeID, types TypeMask, topBridges int) NetworkStats`.
  Counts people only (hubs excluded) at exactly 1/2/3 degrees; `ByType` = direct edges from `src` per type, hub edges counted once per hub; `Reach` of a hop-1 person = number of hop-2 people reached through them [my call]; bridges sorted by `Reach` desc, ties by `NodeID`.

- [ ] **Step 1: Failing tests:** `TestStatsHops` (hand-built graph with known 1/2/3-hop counts, co-star via hub counts as hop 1); `TestStatsByType`; `TestStatsBridgesOrder`; `TestStatsIsolated` (0 edges → all zeros, empty bridges, no panic).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement (reuse the same cost model as Task 2, limited to 3 degrees). **Step 4:** PASS. **Step 5:** Commit `feat(graph): network stats`.

### Task 4: Name index and search

**Files:**
- Create: `internal/index/index.go`
- Test: `internal/index/index_test.go`

**Interfaces:**
- Produces: `type Entity struct{ ID graph.NodeID; QID, Name, Desc string; Sitelinks int; Hub bool }`; `type Index struct{...}`; `func New(ents []Entity) *Index` (entity `i` has `ID==i`); `func (ix *Index) Entity(id graph.NodeID) (Entity, bool)`; `func (ix *Index) Search(q string, limit int) []Entity` (people only, not hubs); `func Write(w io.Writer, ix *Index) error`; `func Read(r io.Reader) (*Index, error)` (gob).
  Matching: case- and diacritic-insensitive (fold `é→e`) prefix match on the full name or on any word; ranked by `Sitelinks` desc, then name; `limit<=0` → 10, capped at 50.

- [ ] **Step 1: Failing tests:** `TestSearchDiacritics` ("beyonce" finds "Beyoncé"); `TestSearchWordPrefix` ("hanks" finds "Tom Hanks"); `TestSearchRanking` (two "John Smith", higher `Sitelinks` first, both keep `Desc`); `TestSearchBlankAndLong` (`""`, `"   "` → empty; 10k-char query → empty, no panic); `TestSearchSkipsHubs`; `TestRoundTrip`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with a sorted slice of folded keys (binary search per prefix), no external deps. **Step 4:** PASS. **Step 5:** Commit `feat(index): searchable name index`.

### Task 5: Wikidata fetcher (resumable)

**Files:**
- Create: `internal/wdqs/client.go`, `cmd/fetch/main.go`, `cmd/fetch/queries.go`
- Test: `internal/wdqs/client_test.go`, `cmd/fetch/fetch_test.go`

**Interfaces:**
- Produces:
  - `type Client struct{ Endpoint, UserAgent string; HTTP *http.Client; MinInterval time.Duration; MaxRetries int }`; `func (c *Client) Query(ctx context.Context, sparql string) ([]map[string]string, error)` (rows of variable→value; retries 429/5xx/timeout with exponential backoff, honors `Retry-After`; never sends faster than `MinInterval`).
  - Output file formats (JSON lines): entities `{"qid":"Q42","name":"…","desc":"…","sitelinks":123,"hub":false}`; edges `{"a":"Q1","b":"Q2","t":"spouse"}` where `t` ∈ `spouse,child,parent,sibling,partner,advisor,student,cast,member,team` and for hub edges `a` is the person, `b` the hub.
  - CLI: `fetch -out data -limit-people N` (`N>0` = the N people with most sitelinks, for the sample; `0` = all). Writes a `checkpoint.json`; re-running resumes after the last completed page.

- [ ] **Step 1: Failing tests (use `httptest.Server`):** `TestQueryParsesBindings`; `TestQueryRetriesOn429ThenSucceeds` (server returns 429 with `Retry-After: 0` twice); `TestQueryGivesUpAfterMaxRetries`; `TestQuerySetsUserAgent`; `TestFetchResumesFromCheckpoint` (kill after page 2 of a fake endpoint; second run requests only page 3+, output has no duplicates).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement. Queries in `queries.go`: people = `wdt:P31 wd:Q5` with an `schema:about` sitelink to `https://en.wikipedia.org/`, label/description in `en`, `wikibase:sitelinks`; personal edges from P26 (spouse), P40 (child), P22/P25 (father/mother → parent), P3373 (sibling), P451 (partner), P184 (doctoral advisor), P1066 (student of); hubs from P161 (cast member; hub = film/TV item), P463 restricted to musical groups (Q215380) (member), P54 (team). Paging must be deterministic (`ORDER BY` a stable key) and sized so each query stays well under the WDQS 60 s limit; if `OFFSET` gets slow, partition by QID numeric range instead (builder's call). Only keep edges whose person endpoints are in the people set; keep hubs with ≥2 distinct people.
- [ ] **Step 4:** `go test ./internal/wdqs/... ./cmd/fetch/...` → PASS.
- [ ] **Step 5:** Run `go run ./cmd/fetch -out data -limit-people 3000` for real once; confirm files are non-empty and edges reference known QIDs (`go run ./cmd/build` in Task 6 will also verify). Commit code only (`data/` is gitignored): `feat(fetch): resumable WDQS fetcher`.

### Task 6: Build command and sample data

**Files:**
- Create: `cmd/build/main.go`, `testdata/sample/entities.jsonl`, `testdata/sample/edges.jsonl`
- Test: `cmd/build/build_test.go`

**Interfaces:**
- Consumes: Task 1 Builder/Write, Task 4 Entity/New/Write, Task 5 file formats.
- Produces: `func Build(entitiesPath, edgesPath, outDir string) (people, hubs, edges int, err error)` writing `graph.bin` and `index.bin`; CLI `build -in data -out data`. Node IDs follow entity file order; edges with an unknown QID or an unknown `t` are skipped and counted/logged; hubs with <2 members are dropped.

- [ ] **Step 1:** Hand-write the sample (~12 entities: people A–H, a film hub, a band hub, one isolated person, two people named "John Smith") with a known answer table in the test: A→B spouse (1 degree); A→C via film (1 degree); A→F personal chain (3 degrees); isolated → no path.
- [ ] **Step 2:** Failing tests: `TestBuildSample` (counts match; reading back `graph.bin` + `index.bin` gives `NumNodes()==len(entities)` and the answer table via `ShortestPath`); `TestBuildSkipsBadRows`; `TestBuildDropsTinyHubs`.
- [ ] **Step 3:** Run → FAIL; implement; **Step 4:** PASS; **Step 5:** Commit `feat(build): JSONL to graph and index`.

### Task 7: HTTP API and middleware

**Files:**
- Create: `internal/api/api.go`, `internal/api/middleware.go`, `cmd/server/main.go`
- Test: `internal/api/api_test.go`, `internal/api/middleware_test.go`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: `type Server struct{...}`; `func New(g *graph.Graph, ix *index.Index, meta Meta) *Server`; `func (s *Server) Handler() http.Handler`; `type Meta struct{ Snapshot string }`.
  - `GET /api/search?q=&limit=` → `[{"id":1,"qid":"Q1","name":"…","desc":"…"}]`
  - `GET /api/path?from=<id>&to=<id>&types=personal|professional|all` → 200 `{"degrees":n,"nodes":[Person],"steps":[{"from":id,"to":id,"type":"spouse","label":"spouse of"}]}`; 404 `{"error":"No path found in this dataset."}`; 422 `{"error":"Search too large; try narrowing the relationship types."}`; 400 for bad params; `from==to` → 200 with `degrees:0`, one node, no steps.
  - `GET /api/network?id=&types=` → `{"person":Person,"hop1":n,"hop2":n,"hop3":n,"byType":{"spouse":n,…},"bridges":[{"person":Person,"reach":n}]}`
  - `GET /api/meta` → `{"snapshot":"…","people":n}`; `GET /healthz` → `ok`.
  - Middleware: per-IP rate limit (`golang.org/x/time/rate`, default 10 req/s burst 20, flags/env), 5 s request timeout, LRU-ish response cache for `/api/path` and `/api/network` (bounded entries), JSON errors always (no HTML, no panics: recover middleware).
  - `cmd/server`: flags `-data` (dir with `graph.bin`, `index.bin`, `meta.json` with `snapshot`), `-addr` (default `:8080`); serves `web/` via `embed` at `/`.

- [ ] **Step 1: Failing tests (against the sample data):** `TestPathHappy` (assert sample answer table incl. labels); `TestPathSameNode`; `TestPathNoPath404Message` (exact string); `TestPathBadIDs` (table: `""`, `abc`, `-1`, `999999999`, `1e3` → 400/404 JSON with `error`, no panic); `TestPathBudget422` (server built with a tiny work cap on a synthetic 10k-member hub graph → 422 within 2 s); `TestNetworkIsolatedIsZeros`; `TestSearchEndpointBlank` (200, `[]`); `TestRateLimit429` (21 rapid requests, last is 429 with `Retry-After`); `TestCacheServesRepeat` (second identical request hits the cache; assert via an exposed counter); `TestRecoverMiddleware`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** PASS; run `go vet ./...`. **Step 5:** Commit `feat(api): search, path, network endpoints with limits`.

### Task 8: Frontend

**Files:**
- Create: `web/index.html`, `web/app.js`, `web/strings.js`, `web/style.css`
- Test: `web/app_test.mjs` (Node built-in test runner, pure-function tests only)

**Interfaces:**
- Consumes: Task 7 API shapes.
- Produces: `web/strings.js` exporting `S` (all UI text, English); `web/app.js` exporting pure helpers `formatPath(resp) -> string[]` (e.g. `["Tom Hanks","— cast member in →","Cast Away", …]`) and `debounce(fn, ms)`.
  Page: two autocomplete inputs (person A, person B) + relationship filter (All / Personal / Professional) + "Find path" → renders the labeled chain, degrees count, and the no-path / too-large messages verbatim from the API; second panel "Network of X" showing hop1/2/3 numbers, by-type counts, bridge list; each name in a result is clickable to open that person's network; footer with attribution and snapshot date from `/api/meta`. No framework; node-link picture is optional and may be a simple SVG (builder's call).

- [ ] **Step 1:** Failing tests: `formatPath` for a 2-step sample response (hub in the middle), for `degrees:0`, and for an error response; `debounce` calls once for 3 rapid calls.
- [ ] **Step 2:** `node --test web/` → FAIL. **Step 3:** Implement. **Step 4:** PASS; then start the server on the sample data and screenshot the page with the pre-installed Playwright (path query A→C and a network view), confirm no console errors. **Step 5:** Commit `feat(web): search, path and network pages`.

### Task 9: Packaging, hosting docs, real data

**Files:**
- Create: `Dockerfile`, `docs/DEPLOY.md`, `.dockerignore`
- Modify: `README.md`

- [ ] **Step 1:** `Dockerfile`: multi-stage Go build → minimal runtime image; copies binary only; data directory mounted/copied at `/data`; `CMD ["/server","-data","/data"]`; `HEALTHCHECK` on `/healthz`.
- [ ] **Step 2:** Verify: `docker build` if Docker is available; otherwise build the binary and run it against `testdata`-built data with `curl localhost:8080/healthz` → `ok` (state in the commit which one was run).
- [ ] **Step 3:** `docs/DEPLOY.md`: how to run the pipeline, the monthly refresh (fetch → build → upload `graph.bin`/`index.bin`/`meta.json` → restart), recommended host (always-on container or ~$5 VPS, 1–2 GB RAM, avoid scale-to-zero), env/flags for rate limits. Include the **fallback route 3**: full dump from `dumps.wikimedia.org` if WDQS coverage is too thin (stream-parse, run off the ephemeral container; host currently not allowed on the session network). README gets the one-paragraph project description and quickstart.
- [ ] **Step 4:** Real data run: `go run ./cmd/fetch -out data` (resumable; may take hours; run in background, save checkpoints), then `go run ./cmd/build`; record people/hub/edge counts and file sizes in `docs/DEPLOY.md`; move `graph.bin`/`index.bin` out of the session (e.g. Google Drive) before the container ends.
- [ ] **Step 5:** Commit `docs: deployment and data refresh`.
