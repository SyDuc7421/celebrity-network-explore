import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGraphData, neighborsOf, nodeColor, nodeSize, edgeGroup, edgeStyle, routeStyle, ROUTE_COLORS,
} from './graph-data.js';

const n = (id, depth, extra = {}) => ({ id, name: `P${id}`, desc: '', hub: false, depth, ...extra });
const e = (from, to, type = 'sibling') => ({ from, to, type, label: `${type} of` });
const star = (count) => ({
  nodes: [n(0, 0), ...Array.from({ length: count }, (_, i) => n(i + 1, 1))],
  edges: Array.from({ length: count }, (_, i) => e(0, i + 1)),
});
const lum = (h) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

test('routeStyle(0) is wider than routeStyle(1) and colours wrap', () => {
  assert.ok(routeStyle(0).size > routeStyle(1).size);
  assert.equal(routeStyle(1).color, ROUTE_COLORS[1]);
  assert.ok(routeStyle(9).color); // wraps instead of crashing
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
});

test('size grows with degree and never exceeds 28', () => {
  const few = n(1, 1, { degree: 1 }), many = n(2, 1, { degree: 40 }), huge = n(3, 1, { degree: 5000 });
  assert.ok(nodeSize(many) > nodeSize(few) * 2);
  assert.ok(nodeSize(huge) <= 28);
  assert.ok(nodeSize(n(4, 0, { degree: 1 })) >= 14, 'the selected person is never small');
  assert.equal(nodeSize(n(5, 1, { hub: true, degree: 1 })), nodeSize(n(6, 1, { hub: true, degree: 90 })));
  assert.ok(nodeSize(n(7, 1, { context: true, degree: 9 })) < nodeSize(n(7, 1, { degree: 9 })));
});

test('colour: green for the selected person, hub grey, paler with degree', () => {
  assert.equal(nodeColor(n(0, 0, { degree: 3 })), '#2ee67a');
  assert.equal(nodeColor(n(9, 1, { hub: true })), '#c9cfdb');
  const few = nodeColor(n(1, 1, { degree: 1 })), many = nodeColor(n(2, 1, { degree: 40 }));
  assert.ok(/^#[0-9a-f]{6}$/i.test(few));
  assert.ok(lum(many) > lum(few) + 40);
});

test('edgeGroup maps relationship types to the three groups and other', () => {
  assert.equal(edgeGroup('sibling'), 'family');
  assert.equal(edgeGroup('spouse'), 'partner');
  assert.equal(edgeGroup('cast'), 'work');
  assert.equal(edgeGroup('mystery'), 'other');
});

test('buildGraphData is deterministic, centres the single selected person and counts distinct neighbours', () => {
  const a = buildGraphData(star(20), { seed: 7 }), b = buildGraphData(star(20), { seed: 7 });
  assert.deepEqual(a.nodes.map((p) => [p.x, p.y]), b.nodes.map((p) => [p.x, p.y]));
  assert.equal(a.single, true);
  const c = a.nodes.find((p) => p.key === '0');
  assert.deepEqual([c.x, c.y], [0, 0]);
  assert.equal(c.degree, 20);
  assert.equal(c.color, '#2ee67a');
  assert.equal(a.nodes.find((p) => p.key === '5').degree, 1);
  assert.ok(a.nodes.every((p) => typeof p.key === 'string' && Number.isFinite(p.x) && Number.isFinite(p.y) && p.size > 0));
});

test('buildGraphData drops self-edges and edges with a missing endpoint, keeps two types between one pair', () => {
  const g = { nodes: [n(0, 0), n(1, 1)], edges: [e(0, 0), e(0, 99), e(0, 1, 'sibling'), e(0, 1, 'spouse')] };
  const d = buildGraphData(g, {});
  assert.equal(d.edges.length, 2);
  assert.deepEqual(d.edges.map((x) => x.group).sort(), ['family', 'partner']);
  assert.equal(new Set(d.edges.map((x) => x.key)).size, 2, 'edge keys are unique');
  assert.equal(d.nodes.find((p) => p.key === '1').degree, 1, 'the same neighbour twice counts once');
});

test('buildGraphData copes with a lone person and with nothing at all', () => {
  const one = buildGraphData({ nodes: [n(0, 0)], edges: [] }, {});
  assert.equal(one.nodes.length, 1);
  assert.equal(one.edges.length, 0);
  assert.equal(one.nodes[0].degree, 0);
  assert.deepEqual(buildGraphData({ nodes: [], edges: [] }, {}).nodes, []);
  assert.deepEqual(buildGraphData(null, {}).edges, []);
});

test('several centres are not pinned together', () => {
  const g = { nodes: [n(0, 0), n(1, 0), n(2, 1)], edges: [e(0, 2), e(2, 1)] };
  const d = buildGraphData(g, {});
  assert.equal(d.single, false);
  assert.ok(d.nodes.find((p) => p.key === '0').x < d.nodes.find((p) => p.key === '1').x);
});

test('neighborsOf lists linked people best connected first, with group and label', () => {
  const g = { nodes: [n(0, 0), n(1, 1), n(2, 1), n(3, 2)], edges: [e(0, 1, 'spouse'), e(0, 2, 'cast'), e(2, 3)] };
  const d = buildGraphData(g, {});
  const nb = neighborsOf(d, '0');
  assert.deepEqual(nb.map((x) => x.key), ['2', '1']); // 2 has two links, 1 has one
  assert.deepEqual(nb.map((x) => x.group), ['work', 'partner']);
  assert.equal(nb[0].label, 'cast of');
  assert.equal(neighborsOf(d, '3').length, 1);
  assert.deepEqual(neighborsOf(d, 'nope'), []);
});
