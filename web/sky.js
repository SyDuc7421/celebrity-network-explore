// Pure layout and styling for the graph views. No DOM: everything here
// runs under Node so it can be tested.

const REPULSION = 2400;
const SPRING_LEN = 40; // plus the two circle radii
const SPRING_K = 0.012;
const RING_STEP = 115;
const COLLIDE = 0.4; // strength of the push that keeps circles from overlapping
const GRAVITY = 0.012; // scaled up for well-connected people so hubs gather in the middle
const DAMPING = 0.78;
const MAX_SPEED = 40;
const ALPHA_DECAY = 0.97;
const ALPHA_MIN = 0.01;

// mulberry32: tiny seeded PRNG so a sky always lays out the same way.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// graph: {nodes:[{id,name,desc,hub,depth,context?}], edges:[{from,to,type,label,route?}]}.
// Edge endpoints in the sky are node objects (a, b).
export function buildSky(graph, { seed = 1 } = {}) {
  const rand = rng(seed);
  // A hub can share depth 0 with its first member, but only people are centres.
  const src = ((graph && graph.nodes) || []).map((p) => (p.hub && p.depth < 1 ? { ...p, depth: 1 } : p));
  const centres = src.filter((p) => p.depth === 0).length;
  const nodes = [];
  const index = new Map();
  let centreSeen = 0;
  for (const p of src) {
    if (index.has(p.id)) continue;
    let x;
    let y;
    if (p.depth === 0) {
      // one centre sits on the origin; several (a routes sky) spread left to right
      x = centres === 1 ? 0 : (centreSeen / (centres - 1) - 0.5) * 2 * 220;
      y = 0;
      centreSeen++;
    } else {
      const r = RING_STEP * Math.max(1, p.depth) * (0.8 + 0.4 * rand());
      const th = rand() * Math.PI * 2;
      x = r * Math.cos(th);
      y = r * Math.sin(th);
    }
    const node = { ...p, x, y, vx: 0, vy: 0 };
    nodes.push(node);
    index.set(p.id, node);
  }
  const edges = [];
  for (const ed of (graph && graph.edges) || []) {
    const a = index.get(ed.from);
    const b = index.get(ed.to);
    if (!a || !b || a === b) continue;
    edges.push({ a, b, type: ed.type, label: ed.label, route: ed.route });
  }
  // Brightness of a star = how many different people it connects to.
  const seen = new Map(nodes.map((p) => [p, new Set()]));
  for (const ed of edges) { seen.get(ed.a).add(ed.b); seen.get(ed.b).add(ed.a); }
  for (const p of nodes) p.degree = seen.get(p).size;
  return { nodes, edges, index, alpha: 1, single: centres === 1 };
}

const finite = (v) => (Number.isFinite(v) ? v : 0);

export function tick(sky, steps = 1) {
  const ns = sky.nodes;
  for (let s = 0; s < steps; s++) {
    const alpha = sky.alpha;
    const fx = new Array(ns.length).fill(0);
    const fy = new Array(ns.length).fill(0);
    const rad = ns.map((p) => nodeStyle(p).radius);
    for (let i = 0; i < ns.length; i++) {
      for (let j = i + 1; j < ns.length; j++) {
        let dx = ns[j].x - ns[i].x;
        let dy = ns[j].y - ns[i].y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-6) { // coincident: nudge apart in a fixed, index-based direction
          dx = ((i * 7 + j) % 5) - 2 + 0.5;
          dy = ((i + j * 3) % 5) - 2 + 0.5;
          d2 = dx * dx + dy * dy;
        }
        d2 = Math.max(d2, 25);
        const d = Math.sqrt(d2);
        let f = (REPULSION / d2) * alpha;
        const gap = rad[i] + rad[j] + 3 - d; // circles never overlap: push apart in proportion to the overlap
        if (gap > 0) f += gap * COLLIDE;
        fx[i] -= (dx / d) * f; fy[i] -= (dy / d) * f;
        fx[j] += (dx / d) * f; fy[j] += (dy / d) * f;
      }
    }
    const pos = new Map(ns.map((p, i) => [p, i]));
    for (const e of sky.edges) {
      const i = pos.get(e.a);
      const j = pos.get(e.b);
      const dx = e.b.x - e.a.x;
      const dy = e.b.y - e.a.y;
      const d = Math.max(Math.hypot(dx, dy), 1e-3);
      const len = (e.route !== undefined ? SPRING_LEN * 1.3 : SPRING_LEN) + rad[i] + rad[j];
      const f = (d - len) * SPRING_K * (e.route !== undefined ? 2 : 1) * alpha;
      fx[i] += (dx / d) * f; fy[i] += (dy / d) * f;
      fx[j] -= (dx / d) * f; fy[j] -= (dy / d) * f;
    }
    ns.forEach((p, i) => {
      if (p.pinned) { p.vx = 0; p.vy = 0; return; } // dragged by the user: still pushes others, never moves
      const g = GRAVITY * (0.5 + Math.min(p.degree || 0, 30) / 6) * alpha;
      fx[i] -= p.x * g;
      fy[i] -= p.y * g;
      let vx = (p.vx + fx[i]) * DAMPING;
      let vy = (p.vy + fy[i]) * DAMPING;
      const sp = Math.hypot(vx, vy);
      if (sp > MAX_SPEED) { vx = (vx / sp) * MAX_SPEED; vy = (vy / sp) * MAX_SPEED; }
      p.vx = finite(vx); p.vy = finite(vy);
      p.x = finite(p.x + p.vx); p.y = finite(p.y + p.vy);
      if (sky.single && p.depth === 0) { p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; }
    });
    sky.alpha *= ALPHA_DECAY;
  }
}

// Runs ticks until the sky cools (alpha < 0.01) or maxTicks; returns ticks used.
export function settle(sky, maxTicks = 300) {
  let used = 0;
  while (sky.alpha >= ALPHA_MIN && used < maxTicks) {
    tick(sky, 1);
    used++;
  }
  if (used === 0) { sky.alpha = Math.min(sky.alpha, ALPHA_MIN - 1e-9); used = 1; }
  return used;
}

export function reheat(sky, alpha = 0.5) {
  sky.alpha = alpha;
}

// Node encoding: size and lightness both grow with the number of different people a node is
// linked to, so well-connected people read as big pale circles and the long tail as small
// dim dots. The selected person (or each end of a route) is bright green; hubs (films,
// bands, teams) are neutral diamonds.
const CENTRE_COLOR = '#2ee67a';
const HUB_COLOR = '#c9cfdb';
const DOT_LOW = [0x5d, 0x65, 0x74];
const DOT_HIGH = [0xc4, 0xca, 0xd6];
const degreeT = (node) => Math.min(1, Math.log1p(node.degree || 0) / Math.log(30));
export function nodeColor(node) {
  if (node.hub) return HUB_COLOR;
  if (node.depth === 0) return CENTRE_COLOR;
  const t = degreeT(node);
  return `#${DOT_LOW.map((lo, i) => Math.round(lo + (DOT_HIGH[i] - lo) * t).toString(16).padStart(2, '0')).join('')}`;
}

export function nodeStyle(node) {
  const centre = node.depth === 0 && !node.hub;
  let radius = 3 + 2.4 * Math.sqrt(node.degree || 0);
  if (node.hub) radius = 7; // films, bands and teams are a fixed size: they are connectors, not people
  else if (centre) radius = Math.max(radius, 14);
  radius = Math.min(radius, 28) * (node.context ? 0.8 : 1);
  return {
    radius,
    alpha: (node.context ? 0.55 : 1) * (node.hub ? 0.85 : 1),
    shape: node.hub ? 'diamond' : 'circle',
  };
}

// Greedy label placement: items are {x, y, w, h} (centre and size, any one unit) in priority
// order; returns, for each, whether it fits without overlapping an earlier accepted label.
export function placeLabels(items) {
  const placed = [];
  return items.map((it) => {
    const clash = placed.some((p) => Math.abs(p.x - it.x) * 2 < p.w + it.w && Math.abs(p.y - it.y) * 2 < p.h + it.h);
    if (!clash) placed.push(it);
    return !clash;
  });
}

// The people worth labelling at a glance: every centre plus the `count` best-connected
// others (hubs and context nodes are named only on hover).
export function topPeople(sky, count = 12) {
  const people = sky.nodes.filter((p) => !p.hub && !p.context && p.depth > 0);
  people.sort((a, b) => (b.degree - a.degree) || (a.id - b.id));
  return new Set([...sky.nodes.filter((p) => p.depth === 0 && !p.hub), ...people.slice(0, count)]);
}

// Pairwise-separated hues for the dark surface #0b1020, from the dataviz
// reference palette (dark steps). Validated with:
//   node validate_palette.js "#338ced,#e76624,#00a888,#d28e05,#e24d8b" --mode dark --surface "#0b1020"
//   → ALL CHECKS PASS (worst adjacent CVD ΔE 11.1, normal-vision ΔE 21.1, contrast ≥ 3:1)
// and the three relationship-group colours:
//   node validate_palette.js "#d28e05,#e24d8b,#338ced" --mode dark --surface "#0b1020"
//   → ALL CHECKS PASS (worst adjacent CVD ΔE 10.7 tritan / 14.6 deutan)
export const ROUTE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'];

const FAMILY = { color: '#e0a21a', dash: [] };
const PARTNER = { color: '#ec5f9a', dash: [] };
const WORK = { color: '#27b5ad', dash: [] };
const UNKNOWN = { color: '#8b93a7', dash: [] };
const GROUPS = {
  child: FAMILY, parent: FAMILY, sibling: FAMILY,
  spouse: PARTNER, partner: PARTNER,
  cast: WORK, member: WORK, team: WORK, advisor: WORK, student: WORK,
};

export function edgeStyle(type) {
  return GROUPS[type] || UNKNOWN;
}

// Route 0 (the shortest) is widest and brightest; `active` false dims a route.
export function routeStyle(index, active = true) {
  const i = Math.max(0, index | 0);
  const base = i === 0 ? 1 : 0.8;
  return {
    color: ROUTE_COLORS[i % ROUTE_COLORS.length],
    width: i === 0 ? 3.4 : 2.2,
    alpha: active ? base : base * 0.3,
  };
}

// Nearest node whose radius + slop contains (x, y), or null.
export function hitTest(sky, x, y, slop = 8) {
  let best = null;
  let bestD = Infinity;
  for (const p of sky.nodes) {
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= nodeStyle(p).radius + slop && d < bestD) {
      best = p;
      bestD = d;
    }
  }
  return best;
}

const pairKey = (a, b, type) => `${Math.min(a, b)}|${Math.max(a, b)}|${type}`;

// Combines /api/path routes with optional /api/graph contexts (one per
// endpoint) into one graph: endpoints depth 0, other route nodes depth 1,
// context stars (at most 60 per context) depth 2 and flagged context:true.
export function mergeRoutesGraph(routesResp, contexts = []) {
  const routes = (routesResp && routesResp.routes) || [];
  const nodes = [];
  const byId = new Map();
  const edges = [];
  const seenEdge = new Set();
  const add = (p, depth, extra = {}) => {
    if (byId.has(p.id)) return;
    const node = { id: p.id, qid: p.qid, name: p.name, desc: p.desc, hub: !!p.hub, depth, ...extra };
    byId.set(p.id, node);
    nodes.push(node);
  };
  const addEdge = (ed, route) => {
    const k = pairKey(ed.from, ed.to, ed.type);
    if (seenEdge.has(k)) return;
    seenEdge.add(k);
    const out = { from: ed.from, to: ed.to, type: ed.type, label: ed.label };
    if (route !== undefined) out.route = route;
    edges.push(out);
  };
  if (routes.length) {
    const first = routes[0].nodes;
    add(first[0], 0);
    add(first[first.length - 1], 0);
  }
  routes.forEach((r) => r.nodes.forEach((p) => add(p, 1)));
  routes.forEach((r, i) => r.steps.forEach((st) => addEdge(st, i)));
  for (const ctx of contexts) {
    let taken = 0;
    for (const p of (ctx && ctx.nodes) || []) {
      if (taken >= 60) break;
      if (byId.has(p.id)) continue;
      add(p, 2, { context: true });
      taken++;
    }
  }
  for (const ctx of contexts) {
    for (const ed of (ctx && ctx.edges) || []) {
      if (byId.has(ed.from) && byId.has(ed.to)) addEdge(ed);
    }
  }
  return { nodes, edges };
}

// Relationship groups used by the line key, the group filter and the detail panel.
const TYPE_GROUP = new Map(Object.entries(GROUPS).map(([t, g]) => [t, g === FAMILY ? 'family' : g === PARTNER ? 'partner' : 'work']));
export function edgeGroup(type) {
  return TYPE_GROUP.get(type) || 'other';
}

// Everyone directly linked to `node`: [{other, type, label, group}], best connected first.
export function neighbors(sky, node) {
  const out = [];
  for (const e of sky.edges) {
    if (e.a !== node && e.b !== node) continue;
    out.push({ other: e.a === node ? e.b : e.a, type: e.type, label: e.label, group: edgeGroup(e.type) });
  }
  out.sort((x, y) => (y.other.degree - x.other.degree) || x.other.name.localeCompare(y.other.name));
  return out;
}
