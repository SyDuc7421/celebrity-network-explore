# Celebrity Network Explorer — Design (rev 2)

## Intent and why
The user got curious about "six degrees of separation" and wants to *see* it: how wide and far a person's
network reaches, and the shortest chain of connections between any two people, and through whom.
Real social-graph data is private, so scope is **famous people only, using public Wikipedia/Wikidata data**.
The app is **hosted publicly** so anyone can use it with a link (not "clone the source and run it").

## Goals
1. **Explore one person's network**: size and reach (people at 1, 2, 3 hops), breakdown by relationship
   type, and "bridge" people who link to other communities.
2. **Shortest path between any two people**, shown as a chain with a **label on every link**
   (e.g. "Tom Hanks —[cast member of]→ Cast Away —[cast member of]→ ...").
3. Both **personal** relationships (family, spouse, partner, teacher/student) and **professional** ones
   (same film, band, team) in one graph; user can filter by relationship type.
4. Reachable by anyone via a public URL, English UI first.

## Non-goals
- No private/real-user data, no accounts, no contact import, no social login.
- No scraping Wikipedia prose; no live queries to Wikidata at request time.
- No claim of "all people in the world". Vietnamese UI is a later step (design strings so it can be added).

## Anti-goals
- Technically-correct but meaningless paths (e.g. strangers linked via a huge cast list that dominates results).
- Stale/wrong data shown as fact without saying where it came from and its date.
- A hosted service that falls over or runs up a bill under modest public traffic.

## Constraints
- Data: Wikidata dump (CC0). Only humans with a Wikipedia article (~1–2M people).
- Path query well under a second on a small, cheap server (target 1 vCPU, 1–2 GB RAM).
- Data refresh = re-run the pipeline manually (e.g. monthly) and redeploy a new graph file.

## Approaches considered (user chose A)
- **A. Offline pipeline + in-memory graph on a small server — CHOSEN.**
- B. Graph database (Neo4j-like): flexible but heavy to host; overkill for shortest-path.
- C. Live Wikidata SPARQL per request: rejected (rate limits/timeouts).

## Decisions by the user
- Server language: **Go**.
- Frontend: basic (plain HTML/CSS/JS), **English first**.
- Must be **hosted** for public use.

## Design (calls marked [my call])
**One language: Go for both pipeline and server** [my call] — streaming-parse the huge dump is a good fit
for Go, and server + pipeline share the graph file format code.

**Graph representation [my call]**: no general graph library. Use a **hand-built CSR (compressed sparse row)
adjacency**: three flat `int32` arrays (offsets, neighbours, edge-type/label IDs). Reason: general Go graph
libraries (gonum, dominikbraun/graph) store graphs in maps and use several times more memory; with ~2M people
+ hub nodes and ~10M edges, CSR is roughly 100–200 MB, loads in seconds from a binary file, and BFS over flat
arrays is very fast. Shortest path = bidirectional BFS. Hub nodes (films, bands, teams) are real nodes so a
50-person cast is 50 edges, not ~1,200. Fallback if this proves too fiddly: gonum/graph on a smaller dataset.

**Pipeline (offline, run on a laptop or one-off machine, NOT on the web server)**
1. Stream the Wikidata dump (JSON, one entity per line); keep humans with a Wikipedia sitelink.
2. Extract labeled edges. Personal (person↔person): spouse, child, parent, sibling, partner, doctoral
   advisor/student, student of. Professional via hubs: film/TV cast, band/group member, sports team member.
3. Write a compact binary graph file + a name/ID/short-description lookup file (for autocomplete).
4. Only these small files (~100–300 MB) go to the server — never the 100+ GB dump.

**Server (Go)**
- Loads graph + name index into memory at startup; serves the static frontend from the same binary
  (embedded), so deployment is **one binary + one data file**.
- Endpoints: `/api/search?q=` (autocomplete), `/api/path?from=&to=&types=`, `/api/network?id=`.
- When shortest paths tie, prefer personal links; penalize very large hubs [my call] (tuning left to builder).
- Network stats: hop 1/2/3 counts, split by relationship type, top bridge people in the 2-hop area.

**Hosting [my call]**
- Package as a small Docker image (Go binary + data file); run on a cheap always-on container/VPS host
  (e.g. Fly.io, or a ~$5/month VPS like Hetzner). 1–2 GB RAM is enough for the in-memory graph.
- Avoid serverless/scale-to-zero platforms: reloading the graph on every cold start is slow.
- Basics for a public service: HTTPS via the host, per-IP rate limiting, request timeouts and
  a cap on BFS work per request, response caching for repeated queries, simple health check.
- Show attribution ("Data from Wikidata, snapshot date") in the footer.
- Deploy a refreshed dataset by uploading a new graph file and restarting.

**Frontend (basic)**: single page, plain HTML/JS. Two search boxes → labeled path chain; "network of X" view
with the hop counts and a simple node-link picture (small library, chosen by builder). English strings
gathered in one place so Vietnamese can be added later.

## Left to the builder
Exact Wikidata property/class IDs, dump parsing details, hub-size penalty tuning, graph-drawing library,
which specific host to use, rate-limit numbers.

## Risks
- Wikidata relationship coverage is uneven; some people connect poorly or not at all. UI says "no path found
  in this dataset", never "not connected".
- Dump is huge (100+ GB compressed): streaming parse, enough disk, run once off-server.
- Public hosting adds abuse risk; handled by rate limits and per-request work caps above.

## Data acquisition plan (added after discussion on processing in Claude cloud)
Decided by the user, in order:
1. **Sample first**: build and validate the app on a small set (a few thousand famous people).
2. **Primary route — Wikidata Query Service (query.wikidata.org)**: fetch edges per property with paged
   queries (people with a Wikipedia article; spouse/child/parent/sibling/partner/advisor; cast/band/team
   membership). Output is a few hundred MB. Must respect rate limits and the per-query timeout:
   small pages, retries with backoff, a descriptive User-Agent, results saved incrementally so a
   reclaimed container can resume. Move the final graph file out of the session (e.g. Google Drive).
3. **Fallback (route 3) — full Wikidata dump** (dumps.wikimedia.org, ~100–150 GB compressed, sizes from
   memory, verify before relying on them): use ONLY if route 2 leaves too much data missing or is
   too slow/unreliable. Stream-parse without storing the file; prefer a machine with a stable connection
   over the ephemeral Claude container (disk allowance ~60 GB, container reclaimed after inactivity,
   dump host currently not allowed on the network and would need approval).
