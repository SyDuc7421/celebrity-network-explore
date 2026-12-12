# Replace the hand-written graph with Sigma.js v4 + graphology

Status: draft, waiting for approval. Nothing is built yet.

## Intent
The graph view (`web/sky.js` force layout + `web/sky-view.js` canvas) is hand-written and the owner does
not trust it ("tự implement như này không ổn"). Replace the layout engine and the renderer with maintained
libraries: **Sigma.js v4** (WebGL renderer) and **graphology** (graph data + ForceAtlas2/noverlap layout).
Target look: the Kineviz node-link picture the owner shared (force-directed, big pale circles for
well-connected people, small dim dots for the rest, thin translucent teal edges, one bright green node).

## Goals
- No hand-written force simulation, hit-testing, pan/zoom or label placement left in `web/`.
- Same product behaviour as today: Network graph (<=300 nodes) and Routes graph; click a person -> side
  panel; search box; zoom buttons and keys; relationship filter in the key; breadcrumb; Graph | List toggle.
- Still plain HTML/CSS/JS, no build step at runtime, one Go binary (`go:embed`).

## Non-goals
- No framework, no bundler in the project, no CDN at runtime.
- No new features (no images in nodes, no 3D, no clustering).
- No change to the Go API or data.

## Anti-goals
- Do not keep dead code "just in case" from the old engine.
- Do not make the page depend on the network.

## Constraints
- `web/` is served from `go:embed`, so every library file lives in `web/vendor/` and is listed in
  `embed.go`.
- ~300 nodes per graph, two graphs on a page at most (Routes shows one at a time).
- Existing tests (`node --test`, `go test`) must pass; tests for deleted code go with it.

## Approaches considered
1. **Keep our own `sky.js` layout, let Sigma only draw.** Least new code, but keeps the part the owner
   does not trust. Rejected by the owner ("bỏ hết đi").
2. **Sigma + graphology + ForceAtlas2 and noverlap (chosen).** Standard Sigma stack. The two layout
   packages are CommonJS only, so they are bundled once with esbuild into a single 14.5 KB file that is
   committed; nothing is built at runtime or in CI.
3. **`@sigma/layout-fa2-gpu`.** Not verified to work without a bundler; skipped.
Other libraries looked at: force-graph (canvas, d3-force) and Cytoscape.js. Sigma was picked by the owner.

## Design
Files in `web/vendor/` (all MIT, each with its licence text):
- `sigma.min.js` 4.1.0 (392 KB, global `Sigma`), `graphology.umd.min.js` 0.26.0 (72 KB, global
  `graphology`), `layouts.min.js` (global `GraphologyLayouts = { forceAtlas2, noverlap }`, built once from
  `vendor/layouts.entry.js`; the exact esbuild command is in `vendor/README.md`).

New `web/graph-data.js` (pure, runs under Node, tested): takes the API graph (`{nodes, edges}` or the merged
routes graph) and returns plain node/edge attribute objects: degree, `size` (grows with degree, capped),
`color` (pale -> dim by degree, green for the selected person / route ends, neutral for hubs), edge colour
and group (family amber, partner pink, work teal). It keeps `edgeGroup`, `mergeRoutesGraph`, and the
neighbour listing used by the side panel, moved out of `sky.js`.

New `web/graph-view.js` (browser only, thin): `mountGraph(container, {onSelect, onHover})` returns the
same methods `app.js` already calls (`setGraph`, `setActiveRoute`, `setHiddenGroups`, `select`,
`neighbors`, `zoomBy`, `fit`, `destroy`), so `app.js` changes are small. It builds a graphology graph, runs
ForceAtlas2 (inferred settings, Barnes-Hut) for a fixed number of iterations then noverlap, creates the
Sigma instance with declarative styles (size/colour from attributes, hover and selection via states,
hidden edges for the relationship filter, label density/threshold instead of our label placement), and
maps clicks to `onSelect`. Camera moves use `camera.animate`; "fit" uses the bounding-box helper.

Deleted: `web/sky.js`, `web/sky-view.js`, `web/sky_test.mjs` (the parts that test removed code), their
README text. `index.html`, `strings.js`, `style.css` change only where wording/CSS referred to the old
canvas.

## Testing
- `graph-data.js` unit tests: sizes grow with degree and are capped, colour rules, edge groups, routes
  merge, neighbour list.
- Manual browser check with the sample data: Tom Hanks network, a Routes query, hover/click/search/zoom,
  filter chips, breadcrumb, 400 px wide window if the browser lets it resize.
- `go vet`, `go test ./... -short`, `node --test`.

## Left to the builder (my calls, change if you disagree)
- Hubs as diamonds only if Sigma v4 can pick a shape per node attribute; otherwise a distinct colour.
- Whether the centre can be pinned in ForceAtlas2 (`fixed` attribute) or the layout is just translated so
  the centre sits at the origin.
- Number of layout iterations and noverlap settings, tuned by eye on the sample data.
- Highlighting the selected person and neighbours with a custom node state, as in the Sigma docs example.

## Open assumptions to confirm
- "Bỏ hết" means: remove our force layout and canvas code, not the UI features built around them. If you
  also want the side panel, search, breadcrumb or filter removed, say so.
