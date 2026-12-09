import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPath, debounce } from './app.js';

const node = (id, name, hub = false) => ({ id, qid: `Q${id}`, name, desc: '', hub });

test('formatPath alternates names and labelled arrows, hub in the middle', () => {
  const resp = {
    degrees: 1,
    nodes: [node(0, 'Alice Adams'), node(7, 'Big Film', true), node(2, 'Carol Clark')],
    steps: [
      { from: 0, to: 7, type: 'cast', label: 'cast member in' },
      { from: 7, to: 2, type: 'cast', label: 'has cast member' },
    ],
  };
  assert.deepEqual(formatPath(resp), [
    'Alice Adams', '— cast member in →', 'Big Film', '— has cast member →', 'Carol Clark',
  ]);
});

test('formatPath for a zero-degree path is just the one name', () => {
  assert.deepEqual(formatPath({ degrees: 0, nodes: [node(3, 'Dave Davis')], steps: [] }), ['Dave Davis']);
});

test('formatPath for an error response is the error message', () => {
  assert.deepEqual(formatPath({ error: 'No path found in this dataset.' }), ['No path found in this dataset.']);
});

test('formatPath tolerates garbage without throwing', () => {
  assert.deepEqual(formatPath(null), []);
  assert.deepEqual(formatPath({}), []);
});

test('debounce calls once with the last arguments after rapid calls', async () => {
  const calls = [];
  const d = debounce((x) => calls.push(x), 20);
  d(1); d(2); d(3);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls, [3]);
});
