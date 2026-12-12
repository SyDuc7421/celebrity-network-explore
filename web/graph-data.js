// Pure data for the graph view: turns API graphs into node and edge attribute objects for graphology.
// No DOM, so everything here runs (and is tested) under Node.

const RING_STEP = 115; // starting distance per level from the selected person, before the layout runs

// mulberry32: tiny seeded PRNG so a graph always starts from the same positions.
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

// Node encoding: size and lightness both grow with the number of different people a node is
// linked to. The selected person (or each end of a route) is bright green; hubs (films,
// bands, teams) are neutral.
const CENTRE_COLOR = '#2ee67a';
const HUB_COLOR = '#c9cfdb';
const DOT_LOW = [0x5d, 0x65, 0x74];
const DOT_HIGH = [0xc4, 0xca, 0xd6];
const MAX_SIZE = 28;
const degreeT = (node) => Math.min(1, Math.log1p(node.degree || 0) / Math.log(30));

export function nodeColor(node) {
  if (node.hub) return HUB_COLOR;
  if (node.depth === 0) return CENTRE_COLOR;
  const t = degreeT(node);
  return `#${DOT_LOW.map((lo, i) => Math.round(lo + (DOT_HIGH[i] - lo) * t).toString(16).padStart(2, '0')).join('')}`;
}

export function nodeSize(node) {
  const centre = node.depth === 0 && !node.hub;
  let size = 3 + 2.4 * Math.sqrt(node.degree || 0);
  if (node.hub) size = 7; // films, bands and teams are connectors, not people
  else if (centre) size = Math.max(size, 14);
  return Math.min(size, MAX_SIZE) * (node.context ? 0.8 : 1);
}

const FAMILY = { color: '#e0a21a' };
const PARTNER = { color: '#ec5f9a' };
const WORK = { color: '#27b5ad' };
const UNKNOWN = { color: '#8b93a7' };
const GROUPS = {
  child: FAMILY, parent: FAMILY, sibling: FAMILY,
  spouse: PARTNER, partner: PARTNER,
  cast: WORK, member: WORK, team: WORK, advisor: WORK, student: WORK,
};
const GROUP_NAME = new Map([[FAMILY, 'family'], [PARTNER, 'partner'], [WORK, 'work']]);

export function edgeStyle(type) {
  return GROUPS[type] || UNKNOWN;
}

export function edgeGroup(type) {
  return GROUP_NAME.get(GROUPS[type]) || 'other';
}

// Pairwise-separated hues on the dark surface. Route 0 (the shortest) is widest and brightest;
// `active` false dims a route.
export const ROUTE_COLORS = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b'];
export function routeStyle(index, active = true) {
  const i = Math.max(0, index | 0);
  const base = i === 0 ? 1 : 0.8;
  return {
    color: ROUTE_COLORS[i % ROUTE_COLORS.length],
    size: i === 0 ? 3.4 : 2.2,
    opacity: active ? base : base * 0.3,
  };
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

// graph: {nodes:[{id,name,desc,hub,depth,context?}], edges:[{from,to,type,label,route?}]}.
// Returns {nodes, edges, single}: attribute objects keyed by String(id), ready for graphology.
export function buildGraphData(graph, { seed = 1 } = {}) {
  const rand = rng(seed);
  // A hub can share depth 0 with its first member, but only people are centres.
  const src = ((graph && graph.nodes) || []).map((p) => (p.hub && p.depth < 1 ? { ...p, depth: 1 } : p));
  const centres = src.filter((p) => p.depth === 0).length;
  const byKey = new Map();
  let centreSeen = 0;
  for (const p of src) {
    const key = String(p.id);
    if (byKey.has(key)) continue;
    let x;
    let y;
    if (p.depth === 0) { // one centre sits on the origin; several (a routes graph) spread left to right
      x = centres === 1 ? 0 : (centreSeen / (centres - 1) - 0.5) * 2 * 220;
      y = 0;
      centreSeen++;
    } else {
      const r = RING_STEP * Math.max(1, p.depth) * (0.8 + 0.4 * rand());
      const th = rand() * Math.PI * 2;
      x = r * Math.cos(th);
      y = r * Math.sin(th);
    }
    byKey.set(key, { key, x, y, label: p.name, desc: p.desc, hub: !!p.hub, depth: p.depth, context: !!p.context, degree: 0, id: p.id });
  }
  const edges = [];
  const seenEdge = new Set();
  const neighbours = new Map([...byKey.keys()].map((k) => [k, new Set()]));
  for (const ed of (graph && graph.edges) || []) {
    const source = String(ed.from);
    const target = String(ed.to);
    if (!byKey.has(source) || !byKey.has(target) || source === target) continue;
    const dup = `${Math.min(ed.from, ed.to)}|${Math.max(ed.from, ed.to)}|${ed.type}`;
    if (seenEdge.has(dup)) continue;
    seenEdge.add(dup);
    const out = { key: `e${edges.length}`, source, target, type: ed.type, label: ed.label, group: edgeGroup(ed.type) };
    if (ed.route !== undefined) {
      out.route = ed.route;
      out.color = routeStyle(ed.route).color;
      out.size = routeStyle(ed.route).size;
    } else {
      out.color = edgeStyle(ed.type).color;
      out.size = 1;
    }
    edges.push(out);
    neighbours.get(source).add(target);
    neighbours.get(target).add(source);
  }
  const nodes = [...byKey.values()];
  for (const p of nodes) {
    p.degree = neighbours.get(p.key).size;
    p.color = nodeColor(p);
    p.size = nodeSize(p);
  }
  return { nodes, edges, single: centres === 1 };
}

// Everyone directly linked to `key`: [{key, name, type, label, group}], best connected first.
export function neighborsOf(data, key) {
  const byKey = new Map(data.nodes.map((p) => [p.key, p]));
  const out = [];
  for (const e of data.edges) {
    if (e.source !== key && e.target !== key) continue;
    const other = byKey.get(e.source === key ? e.target : e.source);
    out.push({ key: other.key, name: other.label, type: e.type, label: e.label, group: e.group });
  }
  out.sort((x, y) => (byKey.get(y.key).degree - byKey.get(x.key).degree) || x.name.localeCompare(y.name));
  return out;
}
