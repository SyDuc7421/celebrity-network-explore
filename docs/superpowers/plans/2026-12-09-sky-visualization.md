# Sky Visualization and Alternative Routes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the text-only results with a night-sky graph view (network sky and multi-route sky) while keeping the text list as a toggle.

**Architecture:** Two new graph algorithms (node-disjoint alternative routes; capped neighbourhood subgraph) feed two API additions (`k` on `/api/path`, new `/api/graph`). The frontend gets a pure, Node-testable layout module (`web/sky.js`) and a browser-only Canvas view (`web/sky-view.js`) wired into the existing page.

**Tech Stack:** Go 1.24 (stdlib only), plain ES modules, Canvas 2D, Node test runner, Playwright (pre-installed) for visual checks.

**Spec:** `docs/superpowers/specs/2026-12-09-sky-visualization-design.md` (addendum to `2026-12-09-celebrity-network-design.md`)

## Global Constraints

- Run every Go command with `GOTOOLCHAIN=local`; Go 1.24, **no new dependencies** (Go or JS).
- All user-facing text in `web/strings.js` (English); build DOM with `textContent`, never `innerHTML`.
- Never draw more than the requested `limit` nodes (client default 300, server max 600).
- Routes: default `k` 1 (old behaviour), max 5; later routes at most 3 degrees longer than the shortest; routes are node-disjoint.
- No-path message stays exactly `No path found in this dataset.`
- Colour is never the only encoding: relationship types and routes also have text labels; respect `prefers-reduced-motion`.
- The text List view remains available as a toggle (accessibility, exact labels).
- Degrees = person-to-person steps; passing through a hub counts as one degree (existing rule).

## Review Focus

1. `from`→`to` directly linked: route 1 is the direct link, the other routes avoid that link (Task 1).
2. `k=0`, `k=9`, `k=abc` → 400 JSON error; `k` omitted → one route (Task 3).
3. Person with no relationships: sky shows only the centre star with a "no recorded relationships" message, no crash (Tasks 2, 3, 5).
4. A hub with ~5,000 members: neighbourhood returns at most `limit` nodes and completes within the request timeout (Tasks 2, 3).
5. Layout never produces NaN/Infinity positions, including 1 node, 2 nodes at identical positions, and reduced-motion (settles without animation) (Task 4).

## File Structure

- `internal/graph/path.go` (modify): `PathOptions` gains `Banned`, `NoDirect`
- `internal/graph/routes.go` (create): `AlternativeRoutes`
- `internal/graph/neighborhood.go` (create): `Neighborhood`
- `internal/api/api.go` (modify): `k` on `/api/path`; `internal/api/graph.go` (create): `/api/graph`
- `web/sky.js` (create): pure layout, hit-testing, styles, routes-graph merge
- `web/sky-view.js` (create): Canvas drawing, interaction, tooltip (browser only)
- `web/app.js`, `web/index.html`, `web/style.css`, `web/strings.js` (modify): Sky/List toggle and wiring

---

### Task 1: Alternative (node-disjoint) routes

**Files:**
- Modify: `internal/graph/path.go`
- Create: `internal/graph/routes.go`
- Test: `internal/graph/routes_test.go`

**Interfaces:**
- Consumes: `Graph.ShortestPath`, `Step`, `Degrees`, `ErrNoPath`, `ErrBudgetExceeded`.
- Produces:
  - `PathOptions` gains `Banned map[NodeID]struct{}` (these nodes may not be used; never applies to `src`/`dst`) and `NoDirect bool` (the edge between `src` and `dst`, either direction, may not be used).
  - `type RoutesOptions struct{ PathOptions; K int; MaxExtraDegrees int }` (`K<=0`→1, capped at 5; `MaxExtraDegrees<=0`→3).
  - `func (g *Graph) AlternativeRoutes(src, dst NodeID, opt RoutesOptions) ([][]Step, error)` — route 0 is `ShortestPath`; each next route repeats the search with all intermediate nodes (people and hubs) of earlier routes banned, plus `NoDirect` once a route was the direct link; stop at `K` routes, at `ErrNoPath`, or when a route has more than `MaxExtraDegrees` extra degrees than route 0. `src==dst` → one empty route. First search failing returns its error (`ErrNoPath`/`ErrBudgetExceeded`); a later search failing with either error just ends the list (routes so far, nil error).

- [ ] **Step 1: Write failing tests** in `routes_test.go`: `TestBannedNodesRespected` (A–X–B and A–Y–B; ban X → path via Y; ban both → `ErrNoPath`); `TestNoDirectSkipsDirectLink` (A–B direct plus A–X–B: `NoDirect` → 2 steps via X); `TestAlternativeRoutesAreDisjoint` (three parallel A–Xi–B routes + one longer: routes share no intermediate node, degrees non-decreasing); `TestDirectLinkThenOthers` (A–B direct, A–X–B, A–Y–B: route 0 is 1 step, routes 1 and 2 have 2 steps and none uses the A–B link); `TestHubRoutesDisjoint` (A–film–B and A–band–B: second route uses the other hub, not the first); `TestMaxExtraDegrees` (shortest 1 degree, only other route 6 degrees: with default MaxExtra only 1 route); `TestKLimit` (7 parallel routes, `K:99` → 5 routes; `K:0` → 1); `TestAlternativeNoPath` (disconnected → `ErrNoPath`); `TestAlternativeSameNode` (one empty route); `TestLaterBudgetErrorTolerated` (first search fits `MaxVisited`, a later one cannot: routes so far returned, nil error).
- [ ] **Step 2:** `GOTOOLCHAIN=local go test ./internal/graph/ -run 'Banned|NoDirect|Alternative|DirectLink|HubRoutes|MaxExtra|KLimit|LaterBudget'` → FAIL (undefined).
- [ ] **Step 3:** Implement the `PathOptions` fields in the existing bidirectional search (skip a neighbour `v` if banned; skip the `src`↔`dst` edge if `NoDirect`) and `AlternativeRoutes` in `routes.go`.
- [ ] **Step 4:** `GOTOOLCHAIN=local go test ./internal/graph/ -short` → PASS (existing path tests still green).
- [ ] **Step 5:** Commit `feat(graph): node-disjoint alternative routes`.

### Task 2: Neighbourhood subgraph

**Files:**
- Create: `internal/graph/neighborhood.go`
- Test: `internal/graph/neighborhood_test.go`

**Interfaces:**
- Consumes: `Graph`, `TypeMask`, `EdgeType`, `stepDegrees` semantics (hub transit = 1 degree).
- Produces:
  - `type Edge struct{ From, To NodeID; Type EdgeType }` (each connection once; `From<To`; `Type` is the type of `From→To`).
  - `type SubNode struct{ ID NodeID; Depth int }`
  - `type Subgraph struct{ Nodes []SubNode; Edges []Edge; Truncated int }`
  - `type NeighborhoodOptions struct{ Depth, Limit int; Types TypeMask }` (`Depth<=0`→2, max 3; `Limit<=0`→300, max 600; `Types==0`→`AllTypes`)
  - `func (g *Graph) Neighborhood(src NodeID, opt NeighborhoodOptions) Subgraph` — `Nodes[0]` is `src` at depth 0. People within `Depth` degrees are ranked by depth, then `Degree` descending, then `NodeID`, and taken until `Limit` (hubs count toward `Limit`). A hub appears only if ≥2 selected people attach to it; its depth is the depth of the first person that reached it. `Edges` are all edges (respecting `Types`) among selected nodes. `Truncated` = people within `Depth` that were not selected.

- [ ] **Step 1: Write failing tests:** `TestNeighborhoodDepth1` (centre, direct people and the shared film hub present; 2-degree people absent; edges only among selected nodes); `TestNeighborhoodLimitRanksByDepthThenDegree` (`Limit:3` keeps centre + the two best-connected direct neighbours; `Truncated` equals the omitted count); `TestNeighborhoodDropsLonelyHub` (hub with one selected member is absent); `TestNeighborhoodTypes` (`PersonalTypes` excludes hub nodes and their edges); `TestNeighborhoodIsolated` (centre only, no edges, `Truncated==0`); `TestNeighborhoodMegaHub` (hub with 5,000 members, centre among them: `len(Nodes) <= Limit`, `Truncated` > 0, finishes < 1 s); `TestNeighborhoodEdgesOrdered` (`From<To`, no duplicates).
- [ ] **Step 2:** run `GOTOOLCHAIN=local go test ./internal/graph/ -run Neighborhood` → FAIL.
- [ ] **Step 3:** Implement with the same degree-layer BFS as `Stats` (hub transit = 1), then rank/cut, prune lonely hubs, collect edges.
- [ ] **Step 4:** `GOTOOLCHAIN=local go test ./internal/graph/ -short` → PASS.
- [ ] **Step 5:** Commit `feat(graph): capped neighbourhood subgraph`.

### Task 3: API — `k` routes and `/api/graph`

**Files:**
- Modify: `internal/api/api.go`
- Create: `internal/api/graph.go`
- Test: `internal/api/routes_test.go`, `internal/api/graph_test.go`

**Interfaces:**
- Consumes: Task 1 `AlternativeRoutes`, `RoutesOptions`; Task 2 `Neighborhood`, `Subgraph`; existing `personID`, `typesParam`, `s.run`, `stepLabel`, `Person`, `stepJSON`.
- Produces (JSON):
  - `GET /api/path?from&to&types&k=` — existing fields describe route 0; new `routes: [{degrees, nodes:[Person], steps:[stepJSON]}]` (route 0 first, always ≥1 on 200). `k` omitted → 1; non-integer or outside 1..5 → 400 `Parameter "k" must be between 1 and 5.`
  - `GET /api/graph?id&depth&limit&types` → `{center: Person, nodes:[{id,qid,name,desc,hub,depth}], edges:[{from,to,type,label}], truncated:n}`; `depth` default 2 (1..3), `limit` default 300 (1..600), out-of-range or non-integer → 400; `label` via `stepLabel(type, fromIsHub)`; empty lists serialise as `[]`.

- [ ] **Step 1: Write failing tests (fixtures built in the test files):** `TestPathRoutesDisjoint` (graph with three parallel routes: `k=3` returns 3 routes, `routes[0]` equals the top-level `degrees/nodes/steps`, intermediate ids disjoint); `TestPathRoutesDefaultK` (no `k` → exactly one route); `TestPathRoutesBadK` (`0`, `6`, `abc`, `-1`, `1.5` → 400 JSON); `TestPathRoutesDirectLink` (direct + alternatives: `routes[0]` has 1 step, no other route contains the direct edge); `TestPathRoutesNoPath` (404 exact message); `TestGraphHappy` (centre first at depth 0, every edge endpoint is in `nodes`, hub flagged, labels like `"spouse of"` and `"has cast member"` for hub→person); `TestGraphIsolatedIsCentreOnly` (`"edges":[]`, `truncated` 0); `TestGraphLimitAndTruncated`; `TestGraphBadParams` (`id=abc`, `id=7` (a hub), `depth=0`, `depth=9`, `limit=0`, `limit=601` → 400/404 JSON, no panic); `TestGraphMegaHubWithinTimeout` (5,000-member hub, `limit=100` → 200 in < 2 s, ≤100 nodes); `TestGraphCached` (repeat → `CacheHits()` increments).
- [ ] **Step 2:** `GOTOOLCHAIN=local go test ./internal/api/` → FAIL.
- [ ] **Step 3:** Implement. Reuse `s.run` for both searches and register `GET /api/graph` through `s.cached`.
- [ ] **Step 4:** `GOTOOLCHAIN=local go vet ./... && go test -race ./internal/api/` → PASS.
- [ ] **Step 5:** Commit `feat(api): alternative routes and neighbourhood graph endpoint`.

### Task 4: Sky layout module (pure JS)

**Files:**
- Create: `web/sky.js`
- Test: `web/sky_test.mjs`

**Interfaces:**
- Consumes: the `/api/graph` shape (Task 3) and the `routes` shape from `/api/path`.
- Produces (all pure, no DOM):
  - `buildSky(graph, {seed = 1, width = 800, height = 600}) -> Sky` where `Sky = {nodes:[{id,name,desc,hub,depth,x,y,vx,vy,context?}], edges:[{a,b,type,label,route?}], index: Map<id,node>, alpha:number}`; nodes start on seeded rings by depth around (0,0).
  - `tick(sky, steps = 1)`, `settle(sky, maxTicks = 300) -> number` (ticks used; stops when `alpha < 0.01`), `reheat(sky, alpha = 0.5)`.
  - `hitTest(sky, x, y, slop = 8) -> node | null` (nearest node whose radius+slop contains the point, in sky coordinates).
  - `nodeStyle(node) -> {radius, alpha, glow}` (depth 0 largest/brightest; hubs use a distinct diamond flag `shape: 'diamond'`).
  - `edgeStyle(type) -> {color, dash}` (family / partner / professional groups); `ROUTE_COLORS` (5 hex strings) and `routeStyle(index, active) -> {color, width, alpha}` (route 0 widest and brightest).
  - `mergeRoutesGraph(routesResp, contexts) -> graph` (deduplicates nodes by id, endpoints depth 0, route nodes depth 1, `contexts` = array of `/api/graph` responses added as faint `context:true` nodes capped at 60 each; edges between consecutive route nodes carry `route: index`).
  - Palette note: validate `ROUTE_COLORS` and the three edge colours against the dark surface `#0b1020` with the dataviz skill's `scripts/validate_palette.js "<hex,…>" --mode dark`; record the command and result in a comment above the constants.

- [ ] **Step 1: Write failing tests** in `sky_test.mjs`: `buildSky is deterministic for a seed`; `settle finishes and keeps every position finite` (including 1 node, 2 nodes with identical start positions, and 300 nodes); `centre node stays near the origin and depth rings are ordered on average`; `hitTest returns the nearest node and null when far away`; `nodeStyle gets dimmer and smaller with depth, hubs are diamonds`; `routeStyle(0) is wider and brighter than routeStyle(1)`; `ROUTE_COLORS has 5 distinct colours`; `edgeStyle groups types and falls back for unknown`; `mergeRoutesGraph dedupes nodes, marks context stars, tags route edges`; `settle with reducedMotion path: settle(sky, 300) runs synchronously and returns > 0`.
- [ ] **Step 2:** `node --test web/sky_test.mjs` → FAIL.
- [ ] **Step 3:** Implement a small force layout (link springs, O(n²) repulsion, centring, damping) with a seeded PRNG; guard divisions against zero distance.
- [ ] **Step 4:** `node --test web/app_test.mjs web/sky_test.mjs` → PASS.
- [ ] **Step 5:** Commit `feat(web): sky layout module`.

### Task 5: Canvas view and page integration

**Files:**
- Create: `web/sky-view.js`
- Modify: `web/app.js`, `web/index.html`, `web/style.css`, `web/strings.js`, `web/embed.go` (add `sky.js`, `sky-view.js` to the `//go:embed` list)
- Test: Playwright script run by hand (not committed) + `go test ./cmd/server/`

**Interfaces:**
- Consumes: Task 4 module; `/api/graph`, `/api/path?k=5`.
- Produces: `mountSky(canvas, {onSelect, onHover}) -> {setGraph(graph), setActiveRoute(i), destroy()}` in `sky-view.js` (browser only): devicePixelRatio-aware drawing, twinkle (static when `prefers-reduced-motion`), drag-to-pan, wheel zoom, hover tooltip (name + description, via `textContent`), click → `onSelect(node)`, resize handling.
  Page: a **Sky | List** toggle on each result panel (default Sky); network panel draws `/api/graph?id=…&depth=2&limit=300` and recentres on click (re-fetch); path panel draws up to 5 routes from `/api/path?…&k=5` plus context stars, with a route list beside the sky (route number, degrees, chain text) whose hover/click highlights that route; List view keeps the current rendering; empty/error states reuse API messages; a person with no relationships shows a "no recorded relationships" line under the lone star.

- [ ] **Step 1:** Add the new strings (`sky`, `list`, `routeN(n,degrees)`, `noRelationships`, `moreStars(n)`, relationship group names) to `strings.js`; extend `//go:embed` in `web/embed.go`; add a `cmd/server` test `TestStaticServesSkyModules` that GETs `/sky.js` and `/sky-view.js` from `web.FS` → 200 (write it first; it fails until the embed list is updated).
- [ ] **Step 2:** Implement `sky-view.js` and the wiring in `app.js`/`index.html`/`style.css` (night surface `#0b1020`; keyboard-focusable toggle; canvas has `role="img"` with an `aria-label` summarising the view, the List view carries the full information).
- [ ] **Step 3:** Build sample data (`go run ./cmd/build -in testdata/sample -out <tmp>`), start the server on `data/sample`, and drive Chromium with Playwright: network sky for Barack Obama (stars rendered, no console errors), recentre by clicking a neighbour, routes sky for two people with ≥2 routes (several coloured routes visible, route list highlights on hover), person with no relationships, `prefers-reduced-motion` emulation (no animation loop running), narrow viewport (390 px wide). Look at the screenshots and fix collisions/overflow.
- [ ] **Step 4:** `GOTOOLCHAIN=local go test ./... && node --test web/app_test.mjs web/sky_test.mjs` → PASS.
- [ ] **Step 5:** Commit `feat(web): night-sky network and multi-route views`.

### Task 6: Docs and handoff

**Files:** Modify `README.md`, `docs/DEPLOY.md`.

- [ ] **Step 1:** README: one paragraph and a screenshot-free description of the Sky/List views and the `k`/`/api/graph` parameters; DEPLOY: note the API additions and that `/api/graph` is cached and capped (max 600 nodes).
- [ ] **Step 2:** Run the full test commands from Task 5 Step 4 once more; push the branch.
- [ ] **Step 3:** Commit `docs: sky views and routes API`.
