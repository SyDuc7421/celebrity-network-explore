# Sigma graph Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the hand-written force layout and canvas renderer in `web/` with Sigma.js v4 + graphology (ForceAtlas2 + noverlap), keeping every UI feature around the graph.

**Architecture:** `graph-data.js` (pure, tested under Node) turns API graphs into node/edge attribute objects. `graph-view.js` (browser) builds a graphology graph, lays it out, mounts Sigma and exposes the same methods `app.js` already calls. Libraries are vendored in `web/vendor/` and embedded by Go.

**Tech Stack:** Sigma 4.1.0, graphology 0.26.0, graphology-layout-forceatlas2 0.10.1 and graphology-layout-noverlap 0.4.2 (bundled once with esbuild), plain ES modules, `node --test`, Go `embed`.

**Spec:** `docs/superpowers/specs/2026-12-12-sigma-graph-design.md`

## Global Constraints

- No build step at runtime, no CDN, no framework; every library file lives in `web/vendor/` and is listed in `web/embed.go`.
- Delete, do not keep: force simulation, hit-testing, pan/zoom, label placement (`web/sky.js`, `web/sky-view.js`, `web/sky_test.mjs`).
- Keep working: Network graph (<=300 nodes), Routes graph, side panel, search box, zoom buttons + keys, relationship filter in the key, breadcrumb, Graph | List toggle.
- Visual encoding (from the Kineviz reference): size and lightness grow with degree (size capped at 28), selected person / route ends `#2ee67a`, hubs neutral `#c9cfdb` diamonds, edge colours family `#e0a21a`, partner `#ec5f9a`, work `#27b5ad`; `ROUTE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b']`.
- Node ids from the API are numbers; graphology keys are `String(id)`.
- Verification commands: `cd web && node --test`, `go vet ./... && go test ./... -short`.

## Review Focus

- A person with no relationships (graph of 1 node, 0 edges): no crash, panel hint shown.
- Two edges between the same pair (e.g. `sibling` and `spouse`): both kept in data, graphology must not throw.
- Edge whose endpoint is missing from the node list, or a self-edge: dropped silently.
- WebGL unavailable or Sigma throws on construction: page shows the List view instead of a blank box.
- Graph container hidden (List view) then shown again, or window resized: graph renders at the right size.

---

### Task 1: Commit the current work, vendor the libraries

**Files:**
- Create: `web/vendor/sigma.min.js`, `web/vendor/graphology.umd.min.js`, `web/vendor/layouts.min.js`, `web/vendor/layouts.entry.js`, `web/vendor/README.md`, `web/vendor/LICENSES.md`
- Modify: `web/embed.go`, `web/index.html`

**Interfaces:**
- Produces: browser globals `Sigma`, `graphology` (`graphology.Graph`), `GraphologyLayouts` (`{ forceAtlas2, noverlap }`), loaded by classic `<script>` tags before `app.js`.

- [ ] **Step 1: Commit existing uncommitted 2D rework first** (3D removal, rings, panel, Kineviz style) as its own commit so the replacement diff is clean. Confirm with the user before committing if they have not said how to split it.

- [ ] **Step 2: Vendor the libraries.** In an empty scratch directory: `npm pack sigma@4.1.0 graphology@0.26.0`, copy `dist/sigma.min.js` and `dist/graphology.umd.min.js`. Create `layouts.entry.js` containing `import forceAtlas2 from 'graphology-layout-forceatlas2'; import noverlap from 'graphology-layout-noverlap'; window.GraphologyLayouts = { forceAtlas2, noverlap };`, then `npm i graphology graphology-layout-forceatlas2 graphology-layout-noverlap esbuild && npx esbuild layouts.entry.js --bundle --minify --format=iife --outfile=layouts.min.js` (about 14.5 KB). Copy the three outputs and the entry file into `web/vendor/`.

- [ ] **Step 3: Write `web/vendor/README.md`** with the versions and the exact esbuild command above, and `LICENSES.md` with the MIT text and copyright line from each package's `LICENSE`.

- [ ] **Step 4: Wire them in.** `embed.go`: add `vendor` to the `//go:embed` list. `index.html`: before the `app.js` module tag add three `<script src="vendor/…">` tags in the order graphology, layouts, sigma.

- [ ] **Step 5: Verify.** Restart the dev server (`go run ./cmd/server -data data/sample -addr 127.0.0.1:8080`; embedded files need a restart). `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8080/vendor/sigma.min.js` prints `200`. In the browser, `typeof Sigma`, `typeof graphology.Graph`, `typeof GraphologyLayouts.forceAtlas2` are all not `undefined`.

- [ ] **Step 6: Commit** `chore(web): vendor sigma, graphology and layout bundle`.

### Task 2: `graph-data.js` (pure data, tested)

**Files:**
- Create: `web/graph-data.js`, `web/graph_data_test.mjs`

**Interfaces:**
- Produces (all exported):
  - `nodeColor(node: {hub?, depth?, degree?}) -> '#rrggbb'`, same rules as the Global Constraints (green for `depth === 0 && !hub`, hub grey, else pale-to-dim by `degree`).
  - `nodeSize(node) -> number` (hub 7; centre `max(14, …)`; person `3 + 2.4*sqrt(degree)`; all capped at 28; context nodes x0.8).
  - `edgeGroup(type: string) -> 'family'|'partner'|'work'|'other'`; `edgeStyle(type) -> {color}`.
  - `ROUTE_COLORS`, `routeStyle(index, active) -> {color, size, opacity}`.
  - `mergeRoutesGraph(routesResp, contexts) -> {nodes, edges}` (moved unchanged from `sky.js`).
  - `buildGraphData(graph: {nodes, edges}, {seed = 1}) -> {nodes: NodeAttr[], edges: EdgeAttr[], single: boolean}` where `NodeAttr = {key: string, x, y, size, color, label, desc, hub, depth, context, degree}` and `EdgeAttr = {key: string, source: string, target: string, type, label, group, color, route?}`. `degree` counts distinct neighbours. Initial `x,y` come from a seeded PRNG: centre at the origin when `single`, else others on a circle of radius `115 * depth` at random angle. Edges with a missing endpoint or `source === target` are dropped; duplicate pairs with different types are all kept.
  - `neighborsOf(data, key: string) -> {key, name, type, label, group}[]` sorted by the neighbour's degree desc then name.

- [ ] **Step 1: Write failing tests in `graph_data_test.mjs`** (move and adapt the matching tests from `sky_test.mjs`: `mergeRoutesGraph`, `edgeStyle`, `ROUTE_COLORS`, `routeStyle`, `edgeGroup`, `neighbors`). New tests: sizes grow with degree and never exceed 28; colour lightness grows with degree, `nodeColor({depth: 0}) === '#2ee67a'`; `buildGraphData` is deterministic for a seed, puts the single centre at `(0, 0)`, drops self-edges and edges with unknown endpoints, keeps a `sibling` and a `spouse` edge between the same pair, computes `degree` as distinct neighbours; a 1-node, 0-edge graph returns one node and no edges.

- [ ] **Step 2: Run** `cd web && node --test graph_data_test.mjs`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `graph-data.js`.** Copy the colour/edge/route/merge code from `sky.js`, adapting to the signatures above; use the small mulberry32 PRNG already in `sky.js`.

- [ ] **Step 4: Run** `node --test graph_data_test.mjs`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(web): graph-data module for the Sigma graph`.

### Task 3: `graph-view.js` (Sigma renderer)

**Files:**
- Create: `web/graph-view.js`

**Interfaces:**
- Consumes: Task 1 globals; Task 2 `buildGraphData`, `routeStyle`, `neighborsOf`.
- Produces: `mountGraph(container: HTMLElement, {onSelect(node|null), onHover(node|null), onError(err)}) -> api` with `api = { setGraph(graph), setActiveRoute(i|null), setHiddenGroups(Set<string>), select(id|null), neighbors(node) -> {other, type, label, group}[], zoomBy(factor), fit(), resize(), destroy() }`. `node` objects passed to callbacks and returned in `neighbors` have `{id, name, desc, hub, depth, degree}` where `id` is the original API id (number). This matches what `app.js` calls today, except `setActiveLevel` is gone and `resize` is new.

- [ ] **Step 1: Implement `mountGraph`.** `setGraph`: build the data with `buildGraphData`; create `new graphology.Graph({ multi: true })` and add nodes/edges; run `GraphologyLayouts.forceAtlas2.assign(graph, { iterations: 300, settings: { ...forceAtlas2.inferSettings(graph), barnesHutOptimize: true } })` then `noverlap.assign(graph, { maxIterations: 200, settings: { margin: 2 } })`, scaling node `size` consistently between the layout (graph units) and Sigma (pixels) so circles do not overlap on screen; create `new Sigma(graph, container, …)` with `styles` reading `color`/`size`/edge `color` from attributes, a `whenState: 'isHovered'` rule that shows the label, hubs as `sdfDiamond` if per-node shapes work in v4 (otherwise leave hubs round with their grey), `settings: { labelDensity, labelRenderedSizeThreshold }` tuned so only the biggest circles are labelled until zoomed. Pin the centre at the origin if ForceAtlas2's `fixed` node attribute works, otherwise translate the result so the centre is at `(0, 0)`.

- [ ] **Step 2: Wire interactions.** `clickNode` -> mark selected (custom node state or node attribute + `refresh`), highlight it and its neighbours and fade the rest, call `onSelect(node)`; `clickStage` -> clear selection, `onSelect(null)`; `enterNode`/`leaveNode` -> `onHover`. `select(id)` selects and `camera.animate({x, y, ratio})` to the node. `zoomBy` uses `camera.animatedZoom`/`animate`; `fit` uses `camera.animatedReset` or the bounding-box helper, fitting the connected nodes (ignore degree-0 stragglers). `setHiddenGroups` sets `hidden` on edges of those groups then refreshes; nodes whose edges are all hidden are faded. `setActiveRoute(i)` dims non-route edges/nodes using `routeStyle`. Route edges use `routeStyle` colours and widths.

- [ ] **Step 3: Robustness.** Wrap Sigma construction in `try/catch` and call `onError(err)` (WebGL unavailable) leaving the container empty. `resize()` calls `renderer.resize()` then `refresh()`. `destroy()` calls `renderer.kill()`. Keyboard: container gets `tabindex="0"`, keys `+ - 0 Escape` behave as before.

- [ ] **Step 4: Verify in the browser after Task 4** (no unit test: Sigma needs WebGL). Run `node --check web/graph-view.js` now; expected: no output.

- [ ] **Step 5: Commit** `feat(web): Sigma renderer behind mountGraph`.

### Task 4: Wire `app.js`, delete the old engine, docs

**Files:**
- Modify: `web/app.js`, `web/strings.js`, `web/style.css`, `web/embed.go`, `README.md`
- Delete: `web/sky.js`, `web/sky-view.js`, `web/sky_test.mjs`

**Interfaces:**
- Consumes: Task 2 exports (`mergeRoutesGraph`, `edgeStyle`, `edgeGroup`, `nodeColor`), Task 3 `mountGraph`.

- [ ] **Step 1: `app.js`.** Replace the `mountSky` import with `mountGraph`, the `sky.js` import with `graph-data.js`. `skyStage` creates a `div.graph-canvas` (role `img`, `aria-label`) instead of a `canvas`. In `renderNetwork` and `renderPath`: pass `onError: () => { list.hidden = false; sky.hidden = true; toggle.hidden = true; }` so a WebGL failure shows the List view; the Graph | List toggle's handler also calls `api.resize()` after un-hiding the graph. `panel.show` is fed `onSelect` as before; panel neighbour lists use `api.neighbors(p)` whose items keep the `{other, type, label, group}` shape.

- [ ] **Step 2: Delete** `sky.js`, `sky-view.js`, `sky_test.mjs`; update the `//go:embed` list in `embed.go` (add `graph-data.js graph-view.js vendor`, remove the deleted files). `style.css`: rename `.sky-canvas` rules to `.graph-canvas` (a block element with the same height), remove canvas-only rules. `strings.js`: drop strings only the old canvas used (`skyHint` keeps working but update its wording if the interaction changed).

- [ ] **Step 3: README.** Replace the Views section's description of hand-written canvas with Sigma + graphology; update the `web/` row of the layout table (files, `vendor/` contents and how `layouts.min.js` is built).

- [ ] **Step 4: Verify.** `cd web && node --test` passes. `go vet ./... && go test ./... -short` clean. `grep -rn "sky.js\|sky-view\|mountSky" web README.md` has no hits. Restart the server and in the browser check: Tom Hanks network renders (300 nodes, green centre, big pale hubs, teal edges, no overlapping circles); click a node -> panel + highlight; search "Barack Obama" -> zoom and select; `+`, `-`, `0`, fit button; legend filter hides amber/pink/teal edges; "Show their network" adds a breadcrumb; Routes query (Tom Hanks & Keanu Reeves) draws coloured routes and hovering a route highlights it; Graph | List toggle and back keeps the right size; resize the window.

- [ ] **Step 5: Commit** `feat(web): replace the hand-written graph with Sigma and graphology`.

### Task 5: Pin the Review Focus cases

**Files:**
- Modify: `web/graph_data_test.mjs` (data cases already added in Task 2); manual checks recorded in the commit message.

- [ ] **Step 1: Confirm tests exist** for: 1-node/0-edge graph, same-pair edges with two types, missing endpoint, self-edge (Task 2). Add any missing.

- [ ] **Step 2: Manual checks in the browser:** person with no relationships (pick one from the sample data with an empty network) shows the hint and no error in the console (`read_console_messages`); with WebGL unavailable (simulate it by running `window.Sigma = function () { throw new Error('no webgl') }` in the page console, then run a search) the List view appears; toggle Graph -> List -> Graph and the graph keeps its size.

- [ ] **Step 3: Run** `cd web && node --test`, `go vet ./... && go test ./... -short`. Expected: all pass. Commit any fixes `test(web): pin graph edge cases`.
