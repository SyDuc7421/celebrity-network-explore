import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSky, tick, settle, reheat, hitTest, nodeStyle, nodeColor, topPeople, placeLabels, edgeStyle,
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

test('nodeStyle gets dimmer and smaller with depth, hubs are diamonds', () => {
  const s0 = nodeStyle(n(0, 0)), s1 = nodeStyle(n(1, 1)), s2 = nodeStyle(n(2, 2)), s3 = nodeStyle(n(3, 3));
  assert.ok(s0.radius > s1.radius && s1.radius > s2.radius && s2.radius >= s3.radius);
  assert.ok(s0.alpha >= s1.alpha && s1.alpha > s2.alpha && s2.alpha > s3.alpha);
  assert.equal(nodeStyle(n(4, 1, { hub: true })).shape, 'diamond');
  assert.notEqual(s1.shape, 'diamond');
  assert.ok(nodeStyle(n(5, 2, { context: true })).alpha < s2.alpha);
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

// ---- 3D layout (dims: 3) ----------------------------------------------------

const radius3 = (p) => Math.hypot(p.x, p.y, p.z);
const avgRadius = (sky, d) => {
  const ns = sky.nodes.filter((p) => p.depth === d);
  return ns.reduce((s, p) => s + radius3(p), 0) / ns.length;
};
const finite3 = (sky) => sky.nodes.every((p) => ['x', 'y', 'z', 'vx', 'vy', 'vz'].every((k) => Number.isFinite(p[k])));

test('2D mode (the default) keeps every node on the z=0 plane', () => {
  const sky = buildSky(star(40), { seed: 2 });
  assert.equal(sky.dims, 2);
  settle(sky);
  assert.ok(sky.nodes.every((p) => p.z === 0 && p.vz === 0));
});

test('3D buildSky is deterministic and spreads nodes through all three axes', () => {
  const a = buildSky(star(40), { seed: 7, dims: 3 });
  const b = buildSky(star(40), { seed: 7, dims: 3 });
  assert.equal(a.dims, 3);
  assert.deepEqual(a.nodes.map((p) => [p.x, p.y, p.z]), b.nodes.map((p) => [p.x, p.y, p.z]));
  settle(a);
  const spread = (k) => {
    const vs = a.nodes.map((p) => p[k]);
    const mean = vs.reduce((s, v) => s + v, 0) / vs.length;
    return Math.sqrt(vs.reduce((s, v) => s + (v - mean) ** 2, 0) / vs.length);
  };
  assert.ok(spread('z') > 20, `z spread ${spread('z')}`);
  assert.ok(Math.abs(spread('z') - spread('x')) < spread('x'), 'z is not squashed relative to x');
});

test('3D settle stays finite for a lone node, coincident nodes and 300 stars', () => {
  const one = buildSky({ nodes: [n(0, 0)], edges: [] }, { dims: 3 });
  assert.ok(settle(one) > 0);
  assert.ok(finite3(one));

  const two = buildSky({ nodes: [n(0, 0), n(1, 1)], edges: [e(0, 1)] }, { dims: 3 });
  for (const p of two.nodes) { p.x = 5; p.y = 5; p.z = 5; }
  settle(two);
  assert.ok(finite3(two));
  assert.ok(radius3({ x: two.nodes[0].x - two.nodes[1].x, y: two.nodes[0].y - two.nodes[1].y, z: two.nodes[0].z - two.nodes[1].z }) > 1, 'coincident nodes separate');

  const big = buildSky(star(300), { dims: 3 });
  const used = settle(big, 300);
  assert.ok(used > 0 && used <= 300);
  assert.ok(finite3(big));
});

test('3D: centre sits at the origin and depth shells are ordered by 3D radius', () => {
  const sky = buildSky(star(60), { seed: 3, dims: 3 });
  settle(sky);
  const c = sky.index.get(0);
  assert.ok(radius3(c) < 1e-6, `centre at ${c.x},${c.y},${c.z}`);
  assert.ok(avgRadius(sky, 1) < avgRadius(sky, 2), `shell1 ${avgRadius(sky, 1)} vs shell2 ${avgRadius(sky, 2)}`);
});

test('3D: no two stars collapse onto each other', () => {
  const sky = buildSky(star(60), { seed: 5, dims: 3 });
  settle(sky);
  let min = Infinity;
  for (let i = 0; i < sky.nodes.length; i++) {
    for (let j = i + 1; j < sky.nodes.length; j++) {
      const a = sky.nodes[i], b = sky.nodes[j];
      min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
    }
  }
  assert.ok(min > 4, `closest pair ${min}`);
});

test('3D routes sky: several centres spread along x on the z=0 plane at build time', () => {
  const g = { nodes: [n(0, 0), n(1, 0), n(2, 1)], edges: [e(0, 2), e(2, 1)] };
  const sky = buildSky(g, { dims: 3 });
  assert.equal(sky.single, false);
  assert.ok(sky.index.get(0).x < sky.index.get(1).x);
  assert.equal(sky.index.get(0).z, 0);
  settle(sky);
  assert.ok(finite3(sky));
});

test('a pinned node stays put while its neighbours keep moving', () => {
  const sky = buildSky(star(20), { seed: 4, dims: 3 });
  settle(sky);
  const pinned = sky.index.get(5);
  pinned.pinned = true;
  const before = [pinned.x, pinned.y, pinned.z];
  const other = sky.index.get(6);
  const otherBefore = [other.x, other.y, other.z];
  pinned.x += 200; // dragged somewhere far; neighbours must react to the new position
  before[0] = pinned.x;
  reheat(sky, 1);
  tick(sky, 30);
  assert.deepEqual([pinned.x, pinned.y, pinned.z], before);
  assert.deepEqual([pinned.vx, pinned.vy, pinned.vz], [0, 0, 0]);
  assert.notDeepEqual([other.x, other.y, other.z], otherBefore);
  assert.ok(finite3(sky));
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

test('nodeColor steps down in lightness with depth and hubs are neutral grey', () => {
  const hex = /^#[0-9a-f]{6}$/i;
  const c = [0, 1, 2, 3, 4].map((d) => nodeColor(n(d, d)));
  assert.ok(c.every((x) => hex.test(x)));
  assert.equal(new Set(c.slice(0, 4)).size, 4, 'one colour per depth');
  assert.equal(c[3], c[4], 'depth 3 and beyond share the coolest colour');
  assert.notEqual(nodeColor(n(9, 1, { hub: true })), nodeColor(n(9, 1)));
  assert.equal(nodeColor(n(9, 2, { context: true })), nodeColor(n(9, 2)));
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const lum = (h) => { const [r, g, b] = rgb(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  assert.ok(lum(c[1]) > lum(c[2]) && lum(c[2]) > lum(c[3]), 'farther nodes are darker');
  assert.ok(lum(c[1]) - lum(c[2]) > 40 && lum(c[2]) - lum(c[3]) > 40, 'each level is clearly lighter than the next');
  const hue = (h) => { const [r, g, b] = rgb(h); const mx = Math.max(r, g, b), mn = Math.min(r, g, b); const d = mx - mn || 1;
    const x = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return (x * 60 + 360) % 360; };
  const gap = (a, b) => { const d = Math.abs(hue(a) - hue(b)); return Math.min(d, 360 - d); };
  assert.ok(gap(c[1], c[2]) > 20 && gap(c[2], c[3]) > 20, 'hue also steps between levels, not just lightness');
  assert.ok(lum(c[3]) > 85, 'the darkest level still stands out from a dark surface');
  const hub = nodeColor(n(9, 1, { hub: true }));
  const ch = [1, 3, 5].map((i) => parseInt(hub.slice(i, i + 2), 16));
  assert.ok(Math.max(...ch) - Math.min(...ch) < 40, 'hub colour is near-grey so it never reads as a level');
});

test('nodeStyle: levels differ clearly in size and stay opaque; context fades', () => {
  const r = [0, 1, 2, 3].map((d) => nodeStyle(n(d, d)).radius);
  assert.ok(r[0] / r[1] >= 1.4 && r[1] / r[2] >= 1.3 && r[2] / r[3] >= 1.2, `radii ${r}`);
  assert.ok(nodeStyle(n(1, 3)).alpha >= 0.8, 'deep levels stay readable');
  assert.ok(nodeStyle(n(2, 1, { context: true })).alpha <= 0.6);
});

test('nodeStyle: better-connected people are bigger, hubs and unknown degree are not scaled', () => {
  const small = nodeStyle(n(1, 1, { degree: 1 })), big = nodeStyle(n(2, 1, { degree: 40 }));
  assert.ok(big.radius > small.radius);
  assert.ok(big.radius > nodeStyle(n(3, 1)).radius && small.radius < nodeStyle(n(3, 1)).radius);
  assert.equal(nodeStyle(n(4, 1, { hub: true, degree: 1 })).radius, nodeStyle(n(5, 1, { hub: true, degree: 90 })).radius);
  assert.ok(nodeStyle(n(6, 2, { degree: 40 })).radius < nodeStyle(n(7, 1, { degree: 1 })).radius + 3, 'degree never outweighs depth by much');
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
