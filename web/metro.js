// Routes between two people drawn as a transit map: the two people are the end stations, each route
// is a coloured line between them, people along it are stations and the film, band or team that
// links two people sits on the line between them. Pure geometry, no DOM, tested under Node.
import { routeStyle } from './graph-data.js';

const END_PAD = 84; // room for an end station's name
const CROSS_PAD = 44; // space above the first lane and below the last
const LANE_GAP = 76;
const MIN_WIDTH = 680; // narrower screens scroll the map sideways rather than squeeze the names together

/** Hubs whose Wikidata item has no English label come through as their id ("Q208108"). */
export function hubLabel(node) {
  return /^Q\d+$/.test(node.name || '') ? 'an unnamed film, band or team' : node.name;
}

/**
 * metroLayout(routes, {width}) → {width, height, start, end, lanes}. routes come from /api/path
 * (each {degrees, nodes, steps}, shortest first). start/end are {x, y, node}; each lane is
 * {route, color, width, d (SVG path), stops: [{x, y, node, kind: 'person' | 'hub', label}]}.
 */
export function metroLayout(routes, { width } = {}) {
  const list = routes || [];
  if (!list.length) return { width, height: 0, start: null, end: null, lanes: [] };
  const w = Math.max(MIN_WIDTH, width || 0);
  const first = list[0].nodes;
  const y0 = CROSS_PAD + 14;
  const yMid = y0 + ((list.length - 1) * LANE_GAP) / 2;
  const x0 = END_PAD;
  const x1 = w - END_PAD;
  const bend = Math.min(72, (x1 - x0) * 0.14);
  const p = (x, y) => `${x.toFixed(1)} ${y.toFixed(1)}`;

  const lanes = list.map((r, i) => {
    const y = y0 + i * LANE_GAP;
    const inner = r.nodes.slice(1, -1);
    const from = x0 + bend + 18;
    const to = x1 - bend - 18;
    const stops = inner.map((node, j) => ({
      x: from + ((j + 1) * (to - from)) / (inner.length + 1),
      y,
      node,
      kind: node.hub ? 'hub' : 'person',
      label: node.hub ? hubLabel(node) : node.name,
    }));
    const d = `M${p(x0, yMid)} C${p(x0 + bend * 0.6, yMid)} ${p(x0 + bend * 0.4, y)} ${p(x0 + bend, y)}`
      + ` L${p(x1 - bend, y)} C${p(x1 - bend * 0.4, y)} ${p(x1 - bend * 0.6, yMid)} ${p(x1, yMid)}`;
    const st = routeStyle(i);
    return { route: i, color: st.color, width: st.size * 2, d, stops };
  });

  return {
    width: w,
    height: (list.length - 1) * LANE_GAP + CROSS_PAD * 2 + 28,
    start: { x: x0, y: yMid, node: first[0] },
    end: { x: x1, y: yMid, node: first[first.length - 1] },
    lanes,
  };
}
