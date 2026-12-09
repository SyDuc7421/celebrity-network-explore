# Celebrity Network Explorer

How are two famous people connected? This app shows a person's network (how many people they reach at 1, 2
and 3 degrees, by relationship type, and who bridges to other circles) and finds the shortest labelled chain
between any two people, e.g. *Alice — cast member in → Big Film — has cast member → Carol*.

Data comes from [Wikidata](https://www.wikidata.org) (CC0): people with an English Wikipedia article, linked by
family and partner relationships and by shared films, bands and teams. A film/band/team counts as one degree.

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
| `internal/graph` | CSR graph, bidirectional shortest path, network stats |
| `internal/index` | Name index and search |
| `internal/api` | Handlers, rate limit, cache, timeouts |
| `web/` | Plain HTML/CSS/JS frontend (English strings in `strings.js`) |

Design: `docs/superpowers/specs/`. Plan: `docs/superpowers/plans/`. Hosting and data refresh: `docs/DEPLOY.md`.

## Tests

```bash
go test ./...                     # add -short to skip the 2M-node performance test
node --test web/app_test.mjs
```
