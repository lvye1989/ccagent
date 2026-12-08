import assert from 'node:assert/strict';
import test from 'node:test';
import { cadPath } from './cad-geometry.js';
import { analyzeNetwork } from './engine.js';

const path = (handle, ...points) => ({ handle, points });
const measures = result => result.results[0].values;
const byHandle = (result, handle) => result.segments.filter(segment => segment.handles.includes(handle));

test('segments at a crossing retain CAD handles, with straight and turning paths measured separately', () => {
  const result = analyzeNetwork({
    paths: [
      path('east-west', [-10, 0], [10, 0]),
      path('north-south', [0, -10], [0, 10]),
    ],
    radii: [10, 9.99],
  });
  assert.equal(result.segments.length, 4);
  assert.equal(byHandle(result, 'east-west').length, 2);
  assert.equal(result.diagnostics.componentCount, 1);
  assert.deepEqual(result.diagnostics.crossings, [[0, 0]]);
  assert.equal(result.diagnostics.deadEnds.length, 4);
  for (const value of measures(result)) {
    assert.equal(value.reachable, 3);
    assert.equal(value.totalDepth, 2);
    assert.equal(value.choice, 0);
    assert.equal(value.nach, 0);
    assert.equal(value.nain, Math.pow(3, 1.2) / 4);
  }
  assert(result.results[1].values.every(value => value.reachable === 0));
});

test('snaps a near T into the middle of the road and leaves a larger gap for review', () => {
  const result = analyzeNetwork({
    paths: [
      path('main', [-2, 0], [2, 0]),
      path('north', [0, 1], [0, 0.02]),
      path('south', [-1, -1], [-1, -0.12]),
    ],
    radii: [null],
    tolerance: 0.05,
  });
  assert.equal(result.diagnostics.junctionCount, 1);
  assert.equal(result.diagnostics.componentCount, 2);
  assert.equal(result.diagnostics.isolatedSegments, 1);
  assert.equal(result.diagnostics.danglingGaps.length, 1);
  assert.deepEqual(result.diagnostics.danglingGaps[0].a, [-1, -0.12]);
  assert.equal(byHandle(result, 'main').length, 2);
});

test('a bridge crossing unlink preserves both roads even when each is drawn as two separate lines', () => {
  const result = analyzeNetwork({
    paths: [
      path('west', [-10, 0], [0, 0]),
      path('east', [0, 0], [10, 0]),
      path('south', [0, -10], [0, 0]),
      path('north', [0, 0], [0, 10]),
    ],
    unlinks: [[0, 0], [20, 20]],
    radii: [null],
  });
  assert.deepEqual(result.diagnostics.appliedUnlinks, [[0, 0]]);
  assert.deepEqual(result.diagnostics.unmatchedUnlinks, [[20, 20]]);
  assert.equal(result.diagnostics.componentCount, 2);
  assert.equal(result.diagnostics.junctionCount, 0);
  assert.equal(result.diagnostics.crossingCount, 0);
  assert(measures(result).every(value => value.reachable === 1 && value.totalDepth === 0));
});

test('overlap resolves to one elementary segment with both source handles', () => {
  const result = analyzeNetwork({
    paths: [
      path('long', [0, 0], [3, 0]),
      path('short', [2, 0], [1, 0]),
    ],
    reviewOnly: true,
  });
  assert.equal(result.segments.length, 3);
  assert.deepEqual(result.segments[1].handles, ['long', 'short']);
  assert.equal(result.diagnostics.duplicateSegments, 1);
  assert.deepEqual(result.results, []);
});

test('a line chain allocates choice to the interior segment without counting the trip twice', () => {
  const result = analyzeNetwork({
    paths: [
      path('start', [0, 0], [10, 0]),
      path('middle', [10, 0], [10, 10]),
      path('end', [10, 10], [20, 10]),
    ],
    radii: [null, 15],
  });
  assert.deepEqual(measures(result).map(value => value.choice), [0, 1, 0]);
  assert.deepEqual(measures(result).map(value => value.totalDepth), [3, 2, 3]);
  assert.deepEqual(result.results[1].values.map(value => value.reachable), [1, 2, 1]);
  assert.deepEqual(result.results[1].values.map(value => value.choice), [0, 0, 0]);
});

test('equal least-angle and equal-length alternatives share choice', () => {
  const result = analyzeNetwork({
    paths: [
      path('left', [-2, 0], [-1, 0]),
      path('upper', [-1, 0], [0, 1], [1, 0]),
      path('lower', [-1, 0], [0, -1], [1, 0]),
      path('right', [1, 0], [2, 0]),
    ],
    // This radius permits a trip from left to right (1 + 2√2), in addition
    // to some local trips. Symmetric alternatives partition each contribution.
    radii: [4],
  });
  const top = byHandle(result, 'upper');
  const bottom = byHandle(result, 'lower');
  for (let i = 0; i < 2; i++) {
    assert(measures(result)[top[i].id].choice > 0);
    assert(Math.abs(measures(result)[top[i].id].choice - measures(result)[bottom[i].id].choice) < 1e-10);
  }
});

test('a smaller metric radius can favor the feasible route with more turns', () => {
  const result = analyzeNetwork({
    paths: [
      path('origin', [-1, 0], [0, 0]),
      path('long', [0, 0], [0, 4], [4, 4], [4, 0]),
      path('zigzag', [0, 0], [1, 0], [1, -1], [2, -1], [2, 0], [3, 0], [3, -1], [4, -1], [4, 0]),
      path('target', [4, 0], [5, 0]),
    ],
    radii: [8.99, 9, 14, null],
  });
  const [before, within, large, global] = result.results.map(radius => radius.values[0]);
  // The target is exactly nine meters away by the zigzag, with eight
  // right-angle turns. The alternative takes thirteen meters and four turns.
  assert.equal(within.reachable - before.reachable, 1);
  assert.equal(within.totalDepth - before.totalDepth, 8);
  assert.equal(large.reachable, global.reachable);
  assert.equal(large.totalDepth, global.totalDepth);
});

test('CAD bulges become connected chords and retain the original handle', () => {
  const arc = cadPath({
    handle: 'curved-road',
    geometry: { type: 'lwPolyline', vertices: [{ p: { x: 0, y: 0 }, bulge: 1 }, { p: { x: 10, y: 0 } }] },
  }, 0.05);
  const result = analyzeNetwork({ paths: [arc], radii: [null], reviewOnly: true });
  assert(result.segments.length > 2);
  assert(result.segments.every(segment => segment.handles.includes('curved-road')));
  assert.equal(result.diagnostics.componentCount, 1);
  assert.equal(result.diagnostics.deadEndCount, 2);
});
