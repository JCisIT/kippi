import test from 'node:test';
import assert from 'node:assert/strict';
import { BEATS, STAGES, DRUMS, stageBpm, beatForStage, hitsPerBar, feedbackFor } from '../js/lessons.js';

test('six beats with unique ids', () => {
  assert.equal(BEATS.length, 6);
  assert.equal(new Set(BEATS.map((b) => b.id)).size, 6);
});

test('every beat matches the contract shape', () => {
  for (const b of BEATS) {
    assert.ok(b.id && b.name, 'id + name');
    assert.ok(['swing', 'chip'].includes(b.style), `${b.id} style`);
    assert.ok(b.bpm >= 60 && b.bpm <= 130, `${b.id} bpm kid-friendly`);
    assert.ok(b.swing >= 0 && b.swing <= 0.33, `${b.id} swing range`);
    assert.equal(b.steps, 16);
    assert.deepEqual(Object.keys(b.pattern).sort(), [...DRUMS].sort());
    for (const d of DRUMS) {
      const steps = b.pattern[d];
      assert.ok(Array.isArray(steps) && steps.length > 0, `${b.id} ${d} has hits`);
      for (const s of steps) assert.ok(Number.isInteger(s) && s >= 0 && s < 16, `${b.id} ${d} step ${s}`);
      assert.equal(new Set(steps).size, steps.length, `${b.id} ${d} no duplicate steps`);
      assert.deepEqual([...steps], [...steps].sort((x, y) => x - y), `${b.id} ${d} sorted`);
    }
  }
});

test('beats get harder: first is the simplest, swing styles use swing', () => {
  const counts = BEATS.map(hitsPerBar);
  assert.equal(counts[0], Math.min(...counts));
  assert.ok(BEATS.find((b) => b.id === 'shuffle').swing > 0.25, 'shuffle is swung');
  for (const b of BEATS.filter((x) => x.style === 'chip')) assert.equal(b.swing, 0);
});

test('stages: watch, slow, full; slow is 60-70% tempo', () => {
  assert.deepEqual(STAGES.map((s) => s.id), ['watch', 'slow', 'full']);
  const slow = STAGES[1];
  assert.ok(slow.tempo >= 0.6 && slow.tempo <= 0.7);
  assert.equal(STAGES[2].tempo, 1);
  assert.equal(STAGES[2].backing, true);
  assert.equal(STAGES[2].bars, 4);
  assert.equal(slow.bars, 4);
});

test('stageBpm / beatForStage', () => {
  const b = BEATS[0]; // 80 bpm
  assert.equal(stageBpm(b, 'full'), 80);
  assert.equal(stageBpm(b, 'slow'), 52);
  assert.equal(beatForStage(b, 'slow').bpm, 52);
  assert.equal(b.bpm, 80, 'original untouched');
});

test('feedbackFor gives one short line', () => {
  assert.equal(feedbackFor({ hits: 0, tip: 'nice', pass: false }).kind, 'silent');
  assert.equal(feedbackFor(null).kind, 'silent');
  assert.deepEqual(
    (({ kind, text, pass }) => ({ kind, text, pass }))(feedbackFor({ hits: 20, tip: 'early', pass: false })),
    { kind: 'early', text: 'A bit early', pass: false },
  );
  assert.equal(feedbackFor({ hits: 20, tip: 'late', pass: false }).text, 'A bit late');
  assert.equal(feedbackFor({ hits: 20, tip: 'uneven', pass: false }).kind, 'uneven');
  assert.equal(feedbackFor({ hits: 30, tip: 'nice', pass: true }).text, 'Nice!');
  assert.equal(feedbackFor({ hits: 30, tip: 'nice', pass: false }).kind, 'almost');
  for (const tip of ['early', 'late', 'uneven', 'nice']) {
    const fb = feedbackFor({ hits: 10, tip, pass: tip === 'nice' });
    assert.ok(fb.text.length <= 20, 'short');
  }
});
