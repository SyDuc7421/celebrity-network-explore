# Celebrity Network Explorer

How are two famous people connected? This app shows a person's network (how many people they reach at 1, 2
and 3 degrees, by relationship type, and who bridges to other circles) and finds the shortest labelled chain
between any two people, e.g. *Alice — cast member in → Big Film — has cast member → Carol*.

Data comes from [Wikidata](https://www.wikidata.org) (CC0): people with an English Wikipedia article, linked by
family and partner relationships and by shared films, bands and teams. A film/band/team counts as one degree.

## Views

Results open as a graph. Nodes are coloured by level, so you can see how far each person is from the one you
picked: white with a target ring for the selected person, then a teal that gets darker and smaller at 1, 2 and
3 degrees. Films, bands and teams are grey diamonds. Lines are relationships (solid family, dashed partners,
dotted work/teams/teachers). Hover or click a level in the key under the graph to highlight just that level.
A **Graph | List** toggle switches to the plain text version, which has every label and number.

- **Network graph**: up to 300 people within two degrees of the chosen person, drawn in 3D with WebGL
  ([three.js](https://threejs.org), vendored in `web/vendor/three/`). Drag empty space to rotate, scroll to zoom,
  right-drag to pan, drag a node to move it (double-click to release it), click a person to centre on them. It
  falls back to a flat 2D canvas when WebGL is unavailable or your system asks for reduced motion; add `?view=2d`
  to the URL to force that.
- **Routes graph** (always 2D, where routes read best): up to five routes between two people that share no
  person or film/band/team. The shortest is drawn thickest; hover a route in the list beside the graph to
  highlight it.

API additions: `GET /api/path?from&to&types&k=` (`k` 1–5, default 1; the response keeps the shortest route in
`degrees/nodes/steps` and adds `routes`) and `GET /api/graph?id&depth&limit&types` (`depth` 1–3, `limit` 1–600).

## Quickstart

A real sample built from Wikidata (about 2,300 people, see `docs/DEPLOY.md`) is committed in `data/sample/`:

```bash
go run ./cmd/server -data data/sample -addr 127.0.0.1:8080   # open http://127.0.0.1:8080
```

To build from the tiny hand-made test data instead:

```bash
go run ./cmd/build -in testdata/sample -out /tmp/cne-data
go run ./cmd/server -data /tmp/cne-data -addr 127.0.0.1:8080   # open http://127.0.0.1:8080
```

## Layout

| Path | What it is |
|---|---|
| `cmd/fetch` | Resumable downloader from the Wikidata Query Service → `entities.jsonl`, `edges.jsonl` |
| `cmd/build` | JSONL → `graph.bin`, `index.bin`, `meta.json` |
| `cmd/server` | HTTP server: JSON API + embedded frontend |
| `internal/graph` | CSR graph, bidirectional shortest path, alternative routes, neighbourhood subgraph, network stats |
| `internal/index` | Name index and search |
| `internal/api` | Handlers, rate limit, cache, timeouts |
| `web/` | Plain HTML/CSS/JS frontend, no build step (English strings in `strings.js`; `sky.js` layout and styling, `sky-3d.js` WebGL view, `sky-view.js` 2D canvas, `vendor/three` three.js 0.187.0) |

Design: `docs/superpowers/specs/`. Plan: `docs/superpowers/plans/`. Hosting and data refresh: `docs/DEPLOY.md`.

## Tests

```bash
go test ./...                     # add -short to skip the 2M-node performance test
node --test web/app_test.mjs web/sky_test.mjs
```
