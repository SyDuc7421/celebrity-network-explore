# Celebrity Network Explorer

How are two famous people connected? This app shows a person's network (how many people they reach at 1, 2
and 3 degrees, by relationship type, and who bridges to other circles) and finds the shortest labelled chain
between any two people, e.g. *Alice — cast member in → Big Film — has cast member → Carol*.

Data comes from [Wikidata](https://www.wikidata.org) (CC0): people with an English Wikipedia article, linked by
family and partner relationships and by shared films, bands and teams. A film/band/team counts as one degree.

## Views

A person's network opens as a force-directed graph, drawn with [Sigma.js](https://www.sigmajs.org) (WebGL) on a
[graphology](https://graphology.github.io) graph and laid out with ForceAtlas2 + noverlap. A circle's size and lightness grow with how many different people it
is linked to, so the best-connected people are big pale circles near the middle and the long tail is small dim
dots around them; people with no recorded link to the others drift to the edge. The selected person is green and stays in
the middle; films, bands and teams are grey diamonds, named when you hover them or one of their people. Lines are relationships (amber family, pink
partners, teal work/teams/teachers); click a line style in the key to hide or show that kind of link. Click a
person to see who they are linked to in the side panel; hovering a person previews their links.
A **Graph | List** toggle switches to the plain text version, which has every label and number.

- **Network graph**: up to 300 people within two degrees of the chosen person as a flat 2D picture. Drag to pan,
  scroll or pinch to zoom, find someone with the search box, and open a person's network from the side panel (a trail of
  visited people lets you step back).
- **Routes map**: up to five routes between two people that share no person or film/band/team, drawn as a
  transit map (`web/metro.js`, SVG). The two people are the end stations, each route is a coloured line, the
  people along it are stations (click one to open their network) and the film, band or team linking two
  people is a sign on the line. The shortest route is the top, thickest line; hover a line or a route below
  the map to follow it. Narrow screens scroll the map sideways.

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
| `web/` | Plain HTML/CSS/JS frontend, no build step (English strings in `strings.js`; `graph-data.js` sizes, colours and edge groups, `graph-view.js` Sigma renderer, `vendor/` sigma, graphology and a bundled layout file, see `vendor/README.md`) |

Design: `docs/superpowers/specs/`. Plan: `docs/superpowers/plans/`. Hosting and data refresh: `docs/DEPLOY.md`.

## Tests

```bash
go test ./...                     # add -short to skip the 2M-node performance test
node --test web/app_test.mjs web/graph_data_test.mjs web/metro_test.mjs
```
