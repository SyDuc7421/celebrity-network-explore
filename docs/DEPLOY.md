# Deployment and data refresh

## What gets deployed

One static Go binary (the frontend is embedded) plus a data directory with three small files:
`graph.bin`, `index.bin`, `meta.json`. The Wikidata dump or raw JSONL files never go to the server.

## Building the data

```bash
# 1. Fetch (resumable: re-run the same command after an interruption)
go run ./cmd/fetch -out data -limit-people 3000 -min-sitelinks 40 -page-size 1000 -chunk-size 150 -interval 1s
# 2. Build the graph and index
go run ./cmd/build -in data -out data
```

### Important limit: Wikidata Query Service gives a sample, not the full dataset

Measured against the live service (2026-12): the WDQS 60 s limit makes it impossible to rank, sort or deeply
page *all* humans. Sorting by sitelinks, joining to English Wikipedia and offsets beyond a few thousand all time
out. `cmd/fetch` therefore works in two stages (ids and sitelink counts via shallow pages with `-min-sitelinks 40`,
then labels, descriptions and the English-Wikipedia check in `VALUES` chunks) and yields **the first N matching
people, not the N most famous**. That is fine for development and for a small public demo.

Detail queries cost roughly 0.15 s per person, so 3,000 people take about 10 minutes plus the edge queries.
Treat the sample numbers below as what one run produced, not as a guarantee.

**Sample run results (2026-12-09, `-limit-people 3000 -min-sitelinks 40`):** about 30 minutes of fetching produced
2,332 unique people (3,000 stage-1 rows; unordered paging returned ~22% duplicates, which `cmd/build` drops),
2,009 hubs with ≥2 members and 6,071 relationship edges; `graph.bin` 136 KB, `index.bin` 635 KB.
Connectivity of that sample: 1,290 people (55%) have no relationships inside the sample, the largest connected
group holds 747 people (32%), and random pairs inside it are typically 3–4 degrees apart (histogram of 300 pairs:
1→8, 2→68, 3→116, 4→73, 5→33, 6→2). Well-known people are present (Barack Obama, Tom Hanks, Albert Einstein) because
early Wikidata items tend to be famous, but the sample is sparse: most of a person's relatives and co-stars are
not in it. Growing the sample by also fetching the *neighbours* of the people already fetched would improve
connectivity and is not implemented.

### Full dataset (route 3: the Wikidata dump)

For ~1–2M people the data must come from the dump, `https://dumps.wikimedia.org/wikidatawiki/entities/`
(`latest-all.json.bz2` or `.gz`; roughly 100–150 GB compressed, figure from memory: check the listing first).

- Stream-parse it without storing the file (`curl … | bzip2 -dc | <parser>`); keep humans with an English
  Wikipedia sitelink, emit the same two JSONL formats `cmd/fetch` writes, then run `cmd/build` unchanged.
- **This parser is not written yet**: `cmd/fetch` only speaks WDQS. Formats are fixed in `cmd/fetch/fetch.go`
  (`entityLine`, `edgeLine`) and the property → edge-type table is `edgeSpecs` in `cmd/fetch/queries.go`.
- Run it on a machine with a stable connection and enough disk and time (hours), not on an ephemeral
  container. The Claude cloud session this was built in blocks `dumps.wikimedia.org` by default and has about
  60 GB of disk.

## Hosting

- Run the image/binary on an **always-on** host with 1–2 GB RAM (a Fly.io machine with a volume, or a ~$5/month VPS).
  Avoid scale-to-zero platforms: every cold start reloads the graph.
- Graph memory is roughly 100–200 MB at 2M people; the index adds some more and is rebuilt from `index.bin` at
  startup (seconds at that size).
- Container: `docker build -t cne .` then
  `docker run -p 8080:8080 -v /path/to/data:/data cne`. Health check: `GET /healthz`.
  *(The Dockerfile was written but not built in the authoring environment: Docker had no reachable daemon
  there; the equivalent static `CGO_ENABLED=0` build and smoke test were run instead.)*
- Behind a proxy set `-client-ip-header` (e.g. `Fly-Client-IP`) so rate limits apply per real client.

### API surface

Besides search, path and network, the server exposes `/api/graph` (neighbourhood for the sky view) and `k` on
`/api/path` (alternative routes). Both go through the same protections as the rest: per-IP rate limit, response
cache, concurrency cap and request timeout. `/api/graph` is capped at 600 nodes per response and `k` at 5, so
a request for a very popular film or band cannot return an unbounded payload.

### Server flags

| Flag | Default | Meaning |
|---|---|---|
| `-data` | `data` | directory with `graph.bin`, `index.bin`, `meta.json` |
| `-addr` | `:8080` | listen address |
| `-rate` / `-burst` | `10` / `20` | per-client requests per second / burst |
| `-timeout` | `5s` | per-request timeout (search answers 503 beyond it) |
| `-max-visited` | graph default (5M) | work cap per path search (422 beyond it) |
| `-client-ip-header` | empty | header carrying the client IP behind a proxy |

## Refreshing the data (monthly)

1. Re-run fetch (delete `data/` first for a clean snapshot) and `cmd/build`.
2. Upload `graph.bin`, `index.bin`, `meta.json` to the host's data volume.
3. Restart the server. `meta.json` carries the snapshot date shown in the page footer.

## Known data caveats

- Wikidata records relationships unevenly: some people connect poorly or not at all. The app says
  "No path found in this dataset." rather than claiming two people are unconnected.
- Only relationships stored in Wikidata exist here; film casts are one degree through the film, so very large
  casts connect many people at once. Path ties are broken toward personal links and smaller films/bands/teams.
