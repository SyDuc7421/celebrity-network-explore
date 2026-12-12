import test from 'node:test';
import assert from 'node:assert/strict';
import { metroLayout, hubLabel } from './metro.js';
import { ROUTE_COLORS } from './graph-data.js';

const person = (id, name = `P${id}`) => ({ id, name, desc: '', hub: false });
const hub = (id, name = `Film ${id}`) => ({ id, name, desc: '', hub: true });
const step = (from, to) => ({ from, to, type: 'cast', label: 'cast member in' });
// A -film- B -film- Z (2 degrees) and A -film- C -film- D -film- Z (3 degrees)
const routes = [
  { degrees: 2, nodes: [person(1, 'A'), hub(10), person(2, 'B'), hub(11), person(9, 'Z')], steps: [step(1, 10), step(10, 2), step(2, 11), step(11, 9)] },
  { degrees: 3, nodes: [person(1, 'A'), hub(12), person(3, 'C'), hub(13), person(4, 'D'), hub(14), person(9, 'Z')], steps: [] },
];

test('both routes share the two end stations, which sit level with each other', () => {
  const m = metroLayout(routes, { width: 900 });
  assert.equal(m.start.node.name, 'A');
  assert.equal(m.end.node.name, 'Z');
  assert.equal(m.start.y, m.end.y);
  assert.ok(m.start.x < m.end.x);
  assert.equal(m.lanes.length, 2);
});

test('each lane lists its stops in order, without the shared ends, in its route colour', () => {
  const m = metroLayout(routes, { width: 900 });
  assert.deepEqual(m.lanes[0].stops.map((s) => s.kind), ['hub', 'person', 'hub']);
  assert.deepEqual(m.lanes[1].stops.map((s) => s.kind), ['hub', 'person', 'hub', 'person', 'hub']);
  assert.equal(m.lanes[0].color, ROUTE_COLORS[0]);
  assert.equal(m.lanes[1].color, ROUTE_COLORS[1]);
  for (const lane of m.lanes) {
    const xs = lane.stops.map((s) => s.x);
    assert.deepEqual(xs, [...xs].sort((a, b) => a - b), 'stops run left to right');
    assert.ok(lane.stops.every((s) => s.x > m.start.x && s.x < m.end.x));
    assert.ok(new Set(lane.stops.map((s) => s.y)).size === 1, 'a lane is straight between its bends');
  }
});

test('the shortest route is the first, widest lane and lanes do not overlap', () => {
  const m = metroLayout(routes, { width: 900 });
  assert.ok(m.lanes[0].width > m.lanes[1].width);
  assert.ok(Math.abs(m.lanes[0].stops[0].y - m.lanes[1].stops[0].y) >= 48);
  assert.ok(typeof m.lanes[0].d === 'string' && m.lanes[0].d.startsWith('M'));
});

test('everything fits inside the returned box', () => {
  const m = metroLayout(routes, { width: 720 });
  const pts = [m.start, m.end, ...m.lanes.flatMap((l) => l.stops)];
  assert.ok(pts.every((p) => p.x >= 0 && p.x <= m.width && p.y >= 0 && p.y <= m.height));
  assert.equal(m.width, 720);
});

test('a narrow screen keeps the map at a readable width and scrolls instead', () => {
  const m = metroLayout(routes, { width: 360 });
  assert.equal(m.width, 680);
});

test('a direct link (1 degree) is a lane with no stops', () => {
  const m = metroLayout([{ degrees: 1, nodes: [person(1, 'A'), person(9, 'Z')], steps: [step(1, 9)] }], { width: 600 });
  assert.equal(m.lanes.length, 1);
  assert.deepEqual(m.lanes[0].stops, []);
});

test('no routes gives an empty layout instead of throwing', () => {
  const m = metroLayout([], { width: 600 });
  assert.deepEqual(m.lanes, []);
  assert.equal(m.start, null);
});

test('hubs whose name is only a Wikidata id get a readable label', () => {
  assert.equal(hubLabel(hub(1, 'The Bonfire of the Vanities')), 'The Bonfire of the Vanities');
  assert.equal(hubLabel(hub(2, 'Q208108')), 'an unnamed film, band or team');
});
