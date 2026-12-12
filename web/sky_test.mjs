import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSky, tick, settle, reheat, edgeGroup, neighbors, hitTest, nodeStyle, nodeColor, topPeople, placeLabels, edgeStyle,
  ROUTE_COLORS, routeStyle, mergeRoutesGraph,
} from './sky.js';

const n = (id, depth, extra = {}) => ({ id, name: `P${id}`, desc: '', hub: false, depth, ...extra });
const e = (from, to, type = 'sibling') => ({ from, to, type, label: `${type} of` });
const star = (count) => ({
  nodes: [n(0, 0), ...Array.from({ length: count }, (_, i) => n(i + 1, 1 + (i % 2)))],
  edges: Array.from({ length: count }, (_, i) => e(0, i + 1)),
});
const finite = (sky) => sky.nodes.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.vx) && Number.isFinite(p.vy));

test('buildSky is deterministic for a seed', () => {
  const a = buildSky(star(20), { seed: 7 });
  const b = buildSky(star(20), { seed: 7 });
  const c = buildSky(star(20), { seed: 8 });
  assert.deepEqual(a.nodes.map((p) => [p.x, p.y]), b.nodes.map((p) => [p.x, p.y]));
  assert.notDeepEqual(a.nodes.map((p) => [p.x, p.y]), c.nodes.map((p) => [p.x, p.y]));
  assert.equal(a.index.get(3).name, 'P3');
});

test('buildSky drops edges whose endpoints are missing', () => {
  const sky = buildSky({ nodes: [n(0, 0)], edges: [e(0, 99)] }, {});
  assert.equal(sky.edges.length, 0);
});

test('settle finishes and keeps every position finite', () => {
  const one = buildSky({ nodes: [n(0, 0)], edges: [] }, {});
  assert.ok(settle(one) > 0);
  assert.ok(finite(one));

  const two = buildSky({ nodes: [n(0, 0), n(1, 1)], edges: [e(0, 1)] }, {});
  two.nodes[0].x = two.nodes[1].x = 5;
  two.nodes[0].y = two.nodes[1].y = 5; // identical positions
  settle(two);
  assert.ok(finite(two));

  const big = buildSky(star(300), {});
  const used = settle(big, 300);
  assert.ok(used > 0 && used <= 300);
  assert.ok(finite(big));
});

test('centre node stays near the origin and depth rings are ordered on average', () => {
  const sky = buildSky(star(60), { seed: 3 });
  settle(sky);
  const c = sky.index.get(0);
  assert.ok(Math.hypot(c.x, c.y) < 60, `centre at ${c.x},${c.y}`);
  const avg = (d) => {
    const ns = sky.nodes.filter((p) => p.depth === d);
    return ns.reduce((s, p) => s + Math.hypot(p.x, p.y), 0) / ns.length;
  };
  assert.ok(avg(1) < avg(2), `ring1 ${avg(1)} vs ring2 ${avg(2)}`);
});

test('reheat raises alpha so settle runs again', () => {
  const sky = buildSky(star(10), {});
  settle(sky);
  assert.ok(sky.alpha < 0.01);
  reheat(sky, 0.5);
  assert.equal(sky.alpha, 0.5);
  assert.ok(settle(sky) > 0);
});

test('hitTest returns the nearest node and null when far away', () => {
  const sky = buildSky({ nodes: [n(0, 0), n(1, 1), n(2, 1)], edges: [] }, {});
  sky.index.get(0).x = 0; sky.index.get(0).y = 0;
  sky.index.get(1).x = 100; sky.index.get(1).y = 0;
  sky.index.get(2).x = 104; sky.index.get(2).y = 0;
  assert.equal(hitTest(sky, 101, 0).id, 1);
  assert.equal(hitTest(sky, 103, 0).id, 2);
  assert.equal(hitTest(sky, 500, 500), null);
});

test('routeStyle(0) is wider and brighter than routeStyle(1)', () => {
  const a = routeStyle(0, true), b = routeStyle(1, true);
  assert.ok(a.width > b.width && a.alpha > b.alpha);
  assert.ok(routeStyle(1, false).alpha < routeStyle(1, true).alpha);
  assert.ok(routeStyle(9, true).color); // wraps instead of crashing
});

test('ROUTE_COLORS has 5 distinct colours', () => {
  assert.equal(ROUTE_COLORS.length, 5);
  assert.equal(new Set(ROUTE_COLORS).size, 5);
  assert.ok(ROUTE_COLORS.every((c) => /^#[0-9a-f]{6}$/i.test(c)));
});

test('edgeStyle groups types and falls back for unknown', () => {
  assert.equal(edgeStyle('child').color, edgeStyle('sibling').color);
  assert.equal(edgeStyle('spouse').color, edgeStyle('partner').color);
  assert.notEqual(edgeStyle('spouse').color, edgeStyle('sibling').color);
  assert.notEqual(edgeStyle('cast').color, edgeStyle('sibling').color);
  assert.ok(edgeStyle('nonsense').color);
  assert.ok(Array.isArray(edgeStyle('cast').dash));
});

test('mergeRoutesGraph dedupes nodes, marks context stars, tags route edges', () => {
  const p = (id) => ({ id, qid: `Q${id}`, name: `P${id}`, desc: '', hub: false });
  const resp = {
    routes: [
      { degrees: 2, nodes: [p(1), p(2), p(3)], steps: [{ from: 1, to: 2, type: 'spouse', label: 'spouse of' }, { from: 2, to: 3, type: 'child', label: 'child of' }] },
      { degrees: 2, nodes: [p(1), p(4), p(3)], steps: [{ from: 1, to: 4, type: 'sibling', label: 'sibling of' }, { from: 4, to: 3, type: 'sibling', label: 'sibling of' }] },
    ],
  };
  const many = Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, name: `C${i}`, desc: '', hub: false, depth: 1 }));
  const ctx = { center: p(1), nodes: [{ ...p(1), depth: 0 }, { ...p(2), depth: 1 }, ...many], edges: [{ from: 1, to: 2, type: 'spouse', label: 'spouse of' }, { from: 1, to: 100, type: 'sibling', label: 'sibling of' }], truncated: 0 };
  const g = mergeRoutesGraph(resp, [ctx]);
  const ids = g.nodes.map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  const byId = new Map(g.nodes.map((x) => [x.id, x]));
  assert.equal(byId.get(1).depth, 0);
  assert.equal(byId.get(3).depth, 0);
  assert.equal(byId.get(2).depth, 1);
  assert.equal(byId.get(4).depth, 1);
  const contextNodes = g.nodes.filter((x) => x.context);
  assert.equal(contextNodes.length, 60);
  assert.ok(!byId.get(2).context);
  const r0 = g.edges.filter((x) => x.route === 0), r1 = g.edges.filter((x) => x.route === 1);
  assert.equal(r0.length, 2);
  assert.equal(r1.length, 2);
  // the context copy of the 1–2 spouse edge must not duplicate the route edge
  assert.equal(g.edges.filter((x) => x.type === 'spouse').length, 1);
  assert.ok(g.edges.some((x) => x.route === undefined && x.to === 100));
});

test('settle runs synchronously for reduced motion and returns > 0', () => {
  const sky = buildSky(star(30), {});
  assert.ok(settle(sky, 300) > 0);
  assert.ok(finite(sky));
});

test('a hub reached from the centre is a depth-1 star, never a second centre', () => {
  const g = { nodes: [n(0, 0), n(1, 1), n(2, 1), n(9, 0, { hub: true })], edges: [e(0, 9, 'cast'), e(1, 9, 'cast')] };
  const sky = buildSky(g, {});
  assert.equal(sky.single, true);
  assert.equal(sky.index.get(9).depth, 1);
  settle(sky);
  assert.ok(Math.hypot(sky.index.get(9).x, sky.index.get(9).y) > 20, 'hub must not collapse onto the centre');
});

// ---- node design: degree, colour, brightness --------------------------------

test('buildSky counts each node\'s distinct connections as degree', () => {
  const g = { nodes: [n(0, 0), n(1, 1), n(2, 1), n(3, 2)], edges: [e(0, 1), e(0, 2), e(1, 3), e(0, 1, 'spouse')] };
  const sky = buildSky(g, {});
  assert.equal(sky.index.get(0).degree, 2); // two different neighbours, the duplicate pair counts once
  assert.equal(sky.index.get(1).degree, 2);
  assert.equal(sky.index.get(3).degree, 1);
  assert.equal(buildSky({ nodes: [n(0, 0)], edges: [] }, {}).index.get(0).degree, 0);
});

test('topPeople picks the centre plus the best-connected people, never hubs or context', () => {
  const nodes = [n(0, 0), ...Array.from({ length: 20 }, (_, i) => n(i + 1, 1)), n(50, 1, { hub: true }), n(60, 2, { context: true })];
  const edges = [];
  for (let i = 1; i <= 20; i++) edges.push(e(0, i));
  for (let i = 1; i <= 5; i++) for (let j = 21 - i; j <= 20 && j > i; j++) edges.push(e(i, j, 'cast')); // people 1..5 get extra links
  for (let i = 1; i <= 20; i++) edges.push(e(50, i, 'cast'), e(60, i, 'cast')); // hub and context touch everyone
  const sky = buildSky({ nodes, edges }, {});
  const top = topPeople(sky, 12);
  assert.equal(top.size, 13);
  assert.ok(top.has(sky.index.get(0)));
  assert.ok(!top.has(sky.index.get(50)) && !top.has(sky.index.get(60)));
  assert.ok([1, 2, 3, 4, 5].every((id) => top.has(sky.index.get(id))), 'the most connected people are in');
  assert.equal(topPeople(sky, 3).size, 4);
});

test('placeLabels keeps the first of any overlapping labels and drops the rest', () => {
  const box = (x, y, w = 60, h = 16) => ({ x, y, w, h });
  const ok = placeLabels([box(100, 100), box(110, 104), box(100, 130), box(400, 100), box(130, 100)]);
  assert.deepEqual(ok, [true, false, true, true, false]); // #2 and #5 overlap #1 (boxes are 60 wide); #3 is below it, #4 far away
  assert.deepEqual(placeLabels([]), []);
  assert.deepEqual(placeLabels([box(0, 0), box(60, 0)]), [true, true], 'labels that only touch do not overlap');
  assert.deepEqual(placeLabels([box(0, 0), box(59, 0)]), [true, false]);
});


test('edgeGroup and neighbors', () => {
  assert.equal(edgeGroup('sibling'), 'family');
  assert.equal(edgeGroup('spouse'), 'partner');
  assert.equal(edgeGroup('cast'), 'work');
  assert.equal(edgeGroup('mystery'), 'other');
  const g = { nodes: [n(0, 0), n(1, 1), n(2, 1)], edges: [e(0, 1, 'spouse'), e(0, 2, 'cast')] };
  const sky = buildSky(g, {});
  const nb = neighbors(sky, sky.index.get(0));
  assert.deepEqual(nb.map((x) => x.group).sort(), ['partner', 'work']);
  assert.equal(neighbors(sky, sky.index.get(1)).length, 1);
});

// ---- node encoding ------------------------------------------------------------

const lum = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

test('well-connected people are bigger and paler; hubs are diamonds sized by nothing but their kind', () => {
  const few = n(1, 1, { degree: 1 }), many = n(2, 1, { degree: 40 });
  assert.ok(nodeStyle(many).radius > nodeStyle(few).radius * 2, 'size grows clearly with degree');
  assert.ok(nodeStyle(many).radius <= 28, 'size is capped');
  assert.ok(lum(nodeColor(many)) > lum(nodeColor(few)) + 40, 'lightness grows with degree');
  assert.ok(/^#[0-9a-f]{6}$/i.test(nodeColor(few)));
  assert.equal(nodeStyle(n(3, 1, { hub: true })).shape, 'diamond');
  assert.equal(nodeStyle(many).shape, 'circle');
  assert.equal(nodeStyle(n(4, 1, { hub: true, degree: 1 })).radius, nodeStyle(n(5, 1, { hub: true, degree: 90 })).radius);
});

test('the selected person is green, big, and context people are fainter', () => {
  const c = n(0, 0, { degree: 3 });
  assert.equal(nodeColor(c), '#2ee67a');
  assert.ok(nodeStyle(c).radius >= 14);
  assert.notEqual(nodeColor(n(9, 1)), nodeColor(c));
  assert.ok(nodeStyle(n(2, 1, { context: true, degree: 5 })).alpha < nodeStyle(n(2, 1, { degree: 5 })).alpha);
});

test('layout never overlaps circles, even for a crowded hub', () => {
  const sky = buildSky(star(60), { seed: 5 });
  settle(sky, 400);
  let worst = Infinity;
  for (let i = 0; i < sky.nodes.length; i++) {
    for (let j = i + 1; j < sky.nodes.length; j++) {
      const a = sky.nodes[i], b = sky.nodes[j];
      worst = Math.min(worst, Math.hypot(a.x - b.x, a.y - b.y) - nodeStyle(a).radius - nodeStyle(b).radius);
    }
  }
  assert.ok(worst > -3, `closest pair overlaps by ${-worst}`);
});
