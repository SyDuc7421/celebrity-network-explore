# Sky visualization and alternative routes — Design (addendum)

Addendum to `2026-12-09-celebrity-network-design.md`. Approved by the user in conversation (both views; show
several routes between two people instead of only the shortest).

## Intent
The text list is dull. Show a person's network, and the routes between two people, as a night sky: people are
stars, relationships are lines, so the user can *see* how wide, far and connected a network is.

## Goals
1. **Network sky**: the chosen person is the brightest star at the centre; 1-degree people brighter, 2-degree dimmer,
   3-degree faint dust. Films/bands/teams (hubs) are small diamond nodes. Edges are thin lines coloured by
   relationship type. Hover = name + description; click = recentre on that person; drag and zoom.
2. **Routes sky**: for two people, show **up to 5 different routes** at once. Route 1 is the shortest and drawn
   brightest/thickest; the others are fainter but visible, each with its own colour. A route list beside the sky
   (degrees + chain) highlights its route on hover/click.
3. A **List view** toggle keeps the current text rendering (screen readers, exact labels).
4. English UI strings stay in `web/strings.js`.

## Non-goals
Animation-heavy effects beyond gentle twinkle and settle; 3D; any new data. No new dependencies (own small
force simulation on Canvas 2D).

## Anti-goals
Hairball: never draw more than ~300 nodes. Colour-only encoding: relationship types and routes also carry text
labels. Motion that ignores `prefers-reduced-motion`.

## Decisions
- **Different routes = node-disjoint routes** [my call]: after finding the shortest route, ban its intermediate
  people/hubs (and the direct link if it was direct) and search again; repeat up to `k` times (default 5, max 5)
  while the next route is at most **3 degrees longer** than the shortest [my call]. Disjoint routes read as
  genuinely different ways to connect, unlike near-duplicates from classic k-shortest-paths.
- **API**: `GET /api/path?from&to&types&k=5`. Existing fields (`degrees`, `nodes`, `steps`) stay and describe
  route 1; new field `routes`: array of `{degrees, nodes, steps}` including route 1 first. `k` default 1 keeps old
  behaviour for old callers.
- **API**: new `GET /api/graph?id=&depth=2&limit=300&types=` → `{center, nodes:[{id,qid,name,desc,hub,depth}],
  edges:[{from,to,type,label}]}`; nodes chosen by depth then connectivity, `truncated` count when capped.
  For the routes sky the frontend also calls it for both endpoints with a small limit to draw context stars.
- **Colour**: dark sky surface; categorical colours in fixed order for routes and relationship types, validated
  with the dataviz validator against the dark surface [my call]. Route 1 also uses the brightest weight.
- **Rendering**: Canvas 2D, devicePixelRatio aware, simple force layout run for a bounded number of ticks then
  frozen (re-heated on drag/recentre); hit testing by nearest node; keyboard: Tab to the List view.

## Left to the builder
Exact colours (after validation), force constants, twinkle details, tooltip styling, label collision rules.

## Risks
- Large hubs create dense clusters: cap neighbours drawn per hub and show "+N more".
- Disjoint-route search costs up to k path searches: reuse the existing per-request work cap and timeout.
