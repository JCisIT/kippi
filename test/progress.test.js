import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgress } from '../js/progress.js';
import { BEATS } from '../js/lessons.js';

function fakeStorage(initial = {}) {
  const m = { ...initial };
  return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => void (m[k] = String(v)), removeItem: (k) => void delete m[k], _m: m };
}

test('first beat open, next needs 3 stars on the previous', () => {
  const p = createProgress(fakeStorage());
  assert.equal(p.isUnlocked(0, BEATS), true);
  assert.equal(p.isUnlocked(1, BEATS), false);
  p.setStar(BEATS[0].id, 'watch');
  p.setStar(BEATS[0].id, 'slow');
  assert.equal(p.isUnlocked(1, BEATS), false);
  p.setStar(BEATS[0].id, 'full');
  assert.equal(p.starCount(BEATS[0].id), 3);
  assert.equal(p.isUnlocked(1, BEATS), true);
  assert.equal(p.isUnlocked(2, BEATS), false);
});

test('stages open in order', () => {
  const p = createProgress(fakeStorage());
  const id = BEATS[0].id;
  assert.equal(p.stageUnlocked(id, 'watch'), true);
  assert.equal(p.stageUnlocked(id, 'slow'), false);
  assert.equal(p.nextStage(id), 'watch');
  p.setStar(id, 'watch');
  assert.equal(p.stageUnlocked(id, 'slow'), true);
  assert.equal(p.stageUnlocked(id, 'full'), false);
  assert.equal(p.nextStage(id), 'slow');
  p.setStar(id, 'slow');
  p.setStar(id, 'full');
  assert.equal(p.nextStage(id), 'full');
});

test('persists, survives bad data, reset keeps settings', () => {
  const st = fakeStorage();
  const p = createProgress(st);
  p.setStar('pulse', 'watch');
  p.setSetting('volume', 0.3);
  const p2 = createProgress(st);
  assert.equal(p2.hasStar('pulse', 'watch'), true);
  assert.equal(p2.settings.volume, 0.3);
  assert.equal(p2.settings.mic, true);
  p2.resetProgress();
  assert.equal(p2.starCount('pulse'), 0);
  assert.equal(createProgress(st).settings.volume, 0.3);
  const bad = createProgress(fakeStorage({ 'kippi.v1': '{nope' }));
  assert.equal(bad.starCount('pulse'), 0);
  assert.equal(bad.settings.latencyMs, 0);
});
