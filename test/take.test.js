import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareHits, scoreSteady } from '../js/take.js';
import { scoreTake } from '../js/score.js';
import { expectedOnsets, barSeconds } from '../js/clock.js';
import { BEATS, getStage, beatForStage } from '../js/lessons.js';

const beat = BEATS[0];
const stage = getStage('slow');
const bf = beatForStage(beat, stage);
const barSec = barSeconds(bf.bpm);
const expected = expectedOnsets(bf, stage.bars).map((o) => ({ time: o.time }));
const opts = { windowMs: 90, bars: stage.bars, barSec };
const span = stage.bars * barSec;

// two fingers per beat (hi-hat + kick/snare), 15 ms apart, perfectly in time
const twoPads = expected.flatMap((e) => [{ t: 10 + e.time, src: 'tap' }, { t: 10 + e.time + 0.015, src: 'tap' }]);

test('two pads tapped together on every beat used to fail (extras)', () => {
  const raw = twoPads.map((h) => h.t - 10);
  assert.equal(scoreTake(expected, raw, opts).pass, false);
});

test('two pads tapped together count as one hit and pass', () => {
  const hits = prepareHits(twoPads, { t0: 10, span });
  assert.equal(hits.length, expected.length);
  assert.equal(scoreSteady(scoreTake, expected, hits, opts).pass, true);
});

test('mic hits are ignored when he taps the screen', () => {
  const withMic = twoPads.concat(expected.map((e) => ({ t: 10 + e.time + 0.12, src: 'mic' })));
  const hits = prepareHits(withMic, { t0: 10, span });
  assert.equal(hits.length, expected.length);
});

test('mic-only takes still count, with the calibrated delay removed', () => {
  const mic = expected.map((e) => ({ t: 10 + e.time + 0.08, src: 'mic' }));
  const hits = prepareHits(mic, { t0: 10, span, micLatency: 0.08 });
  assert.ok(Math.abs(hits[0] - expected[0].time) < 1e-9);
});

test('a steady 80 ms device delay still passes', () => {
  const late = expected.map((e) => ({ t: 10 + e.time + 0.08, src: 'tap' }));
  const r = scoreSteady(scoreTake, expected, prepareHits(late, { t0: 10, span }), opts);
  assert.equal(r.pass, true);
});

test('messy timing still fails', () => {
  const messy = expected.map((e, i) => ({ t: 10 + e.time + (i % 2 ? 0.16 : -0.16), src: 'tap' }));
  const r = scoreSteady(scoreTake, expected, prepareHits(messy, { t0: 10, span }), opts);
  assert.equal(r.pass, false);
});

test('skipping half the beats still fails', () => {
  const half = expected.filter((_, i) => i % 2 === 0).map((e) => ({ t: 10 + e.time, src: 'tap' }));
  assert.equal(scoreSteady(scoreTake, expected, prepareHits(half, { t0: 10, span }), opts).pass, false);
});
