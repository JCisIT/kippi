import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreTake, SCORE } from '../js/score.js';

// 4 bars of 8 eighth-notes at 120 bpm: bar = 2 s, eighth = 0.25 s.
const BAR = 2;
const grid = (bars = 4, perBar = 8) => {
  const out = [];
  for (let b = 0; b < bars; b++) for (let k = 0; k < perBar; k++) out.push({ time: b * BAR + (k * BAR) / perBar, drum: 'snare' });
  return out;
};
const times = (exp) => exp.map((e) => e.time);
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

test('perfect take', () => {
  const exp = grid();
  const r = scoreTake(exp, times(exp));
  assert.equal(r.hits, 32);
  assert.equal(r.misses, 0);
  assert.equal(r.extras, 0);
  assert.equal(r.accuracy, 1);
  near(r.meanOffsetMs, 0);
  assert.equal(r.pass, true);
  assert.equal(r.tip, 'nice');
});

test('result has the contract fields', () => {
  const r = scoreTake([{ time: 0 }], [0]);
  for (const k of ['accuracy', 'hits', 'misses', 'extras', 'meanOffsetMs', 'pass', 'tip']) assert.ok(k in r, k);
  assert.ok(['early', 'late', 'uneven', 'nice'].includes(r.tip));
});

test('window is +/-70 ms by default and inclusive', () => {
  const exp = [{ time: 1 }];
  assert.equal(scoreTake(exp, [1.07]).hits, 1);
  assert.equal(scoreTake(exp, [0.93]).hits, 1);
  const out = scoreTake(exp, [1.071]);
  assert.equal(out.hits, 0);
  assert.equal(out.misses, 1);
  assert.equal(out.extras, 1);
});

test('windowMs option', () => {
  assert.equal(scoreTake([{ time: 1 }], [1.1], { windowMs: 120 }).hits, 1);
  assert.equal(scoreTake([{ time: 1 }], [1.1], { windowMs: 50 }).hits, 0);
});

test('no hits at all', () => {
  const exp = grid();
  const r = scoreTake(exp, []);
  assert.equal(r.hits, 0);
  assert.equal(r.misses, 32);
  assert.equal(r.extras, 0);
  assert.equal(r.accuracy, 0);
  assert.equal(r.meanOffsetMs, 0);
  assert.equal(r.pass, false);
  assert.equal(r.tip, 'uneven');
});

test('empty inputs do not throw and never pass', () => {
  for (const [e, p] of [
    [[], []],
    [[], [0.5, 1]],
    [undefined, undefined],
    [null, [1]],
  ]) {
    const r = scoreTake(e, p);
    assert.equal(r.pass, false);
    assert.equal(r.hits, 0);
    assert.equal(r.accuracy, 0);
    assert.ok(Number.isFinite(r.meanOffsetMs));
  }
  assert.equal(scoreTake([], [0.5, 1]).extras, 2);
});

test('one-to-one: one played hit cannot satisfy two expected hits', () => {
  const r = scoreTake([{ time: 0 }, { time: 0.1 }], [0.05]);
  assert.equal(r.hits, 1);
  assert.equal(r.misses, 1);
  assert.equal(r.extras, 0);
});

test('picks the closer expected hit when one played hit could match two', () => {
  const r = scoreTake([{ time: 0 }, { time: 0.1 }], [0.09]);
  assert.equal(r.hits, 1);
  assert.equal(r.matches[0].expectedIndex, 1);
  near(r.meanOffsetMs, -10, 1e-6);
});

test('a hit is not stolen from a neighbour that needed it (max hits wins over nearest)', () => {
  // 0.065 is nearest to expected 0.1 (35 ms) but expected 0 can only use 0.065, and 0.1 can use 0.15.
  const r = scoreTake([{ time: 0 }, { time: 0.1 }], [0.065, 0.15]);
  assert.equal(r.hits, 2);
  assert.equal(r.misses, 0);
  assert.equal(r.extras, 0);
});

test('double hits: the second hit is an extra', () => {
  const exp = grid();
  const played = [];
  for (const e of exp) played.push(e.time, e.time + 0.03);
  const r = scoreTake(exp, played, { bars: 1 });
  assert.equal(r.hits, 32);
  assert.equal(r.extras, 32);
  assert.equal(r.pass, false);
});

test('flam: grace note plus main note counts one hit and one extra, closest wins', () => {
  const r = scoreTake([{ time: 1 }], [0.975, 1.0]);
  assert.equal(r.hits, 1);
  assert.equal(r.extras, 1);
  near(r.meanOffsetMs, 0, 1e-6); // the main note, not the grace note
  // grace note after the main note
  const r2 = scoreTake([{ time: 1 }], [1.0, 1.02]);
  assert.equal(r2.hits, 1);
  assert.equal(r2.extras, 1);
  near(r2.meanOffsetMs, 0, 1e-6);
});

test('a flam on every hit still passes the per-bar rule only if <=1 extra per bar', () => {
  const exp = grid(4, 8);
  const flams = [];
  exp.forEach((e, i) => {
    flams.push(e.time);
    if (i % 8 === 0) flams.push(e.time - 0.02); // one flam per bar
  });
  assert.equal(scoreTake(exp, flams, { bars: 4 }).pass, true);
  const flams2 = [];
  exp.forEach((e, i) => {
    flams2.push(e.time);
    if (i % 8 < 2) flams2.push(e.time - 0.02); // two flams per bar
  });
  assert.equal(scoreTake(exp, flams2, { bars: 4 }).pass, false);
});

test('all early => early tip', () => {
  const exp = grid();
  const r = scoreTake(exp, times(exp).map((t) => t - 0.05));
  assert.equal(r.hits, 32);
  near(r.meanOffsetMs, -50, 1e-6);
  assert.equal(r.tip, 'early');
  assert.equal(r.pass, true); // still inside the window
});

test('all late => late tip', () => {
  const exp = grid();
  const r = scoreTake(exp, times(exp).map((t) => t + 0.04));
  near(r.meanOffsetMs, 40, 1e-6);
  assert.equal(r.tip, 'late');
});

test('small consistent bias is nice', () => {
  const exp = grid();
  assert.equal(scoreTake(exp, times(exp).map((t) => t + 0.02)).tip, 'nice');
  assert.equal(scoreTake(exp, times(exp).map((t) => t - 0.024)).tip, 'nice');
  assert.equal(scoreTake(exp, times(exp).map((t) => t + 0.026)).tip, 'late');
});

test('uneven timing: big spread around zero', () => {
  const exp = grid();
  const played = times(exp).map((t, i) => t + (i % 2 ? 0.055 : -0.055));
  const r = scoreTake(exp, played);
  assert.equal(r.hits, 32);
  near(r.meanOffsetMs, 0, 1e-6);
  assert.ok(r.spreadMs > SCORE.spreadMs);
  assert.equal(r.tip, 'uneven');
});

test('big spread wins over a small bias: uneven, not early', () => {
  const exp = grid();
  // alternating -70 / +18 ms: mean -26 ms (would be "early") but the spread is 44 ms
  const played = times(exp).map((t, i) => t + (i % 2 ? 0.018 : -0.07));
  const r = scoreTake(exp, played);
  assert.equal(r.hits, 32);
  assert.ok(r.meanOffsetMs < -SCORE.biasMs);
  assert.equal(r.tip, 'uneven');
  // same bias, tight spread: early
  const tight = times(exp).map((t, i) => t + (i % 2 ? -0.02 : -0.032));
  assert.equal(scoreTake(exp, tight).tip, 'early');
});

test('latencyMs shifts played times back', () => {
  const exp = grid();
  const played = times(exp).map((t) => t + 0.08);
  const without = scoreTake(exp, played);
  assert.equal(without.hits, 0);
  const withLat = scoreTake(exp, played, { latencyMs: 80 });
  assert.equal(withLat.hits, 32);
  near(withLat.meanOffsetMs, 0, 1e-6);
  assert.equal(withLat.pass, true);
});

test('latency compensation reveals real earliness/lateness', () => {
  const exp = grid();
  const played = times(exp).map((t) => t + 0.06 + 0.04); // 60 ms system latency + 40 ms late
  const r = scoreTake(exp, played, { latencyMs: 60, windowMs: 70 });
  near(r.meanOffsetMs, 40, 1e-6);
  assert.equal(r.tip, 'late');
});

test('85% accuracy threshold', () => {
  // 20 hits over 4 bars (5 per bar). Misses spread over different bars so the per-bar rule is not the limit.
  const exp = grid(4, 5);
  const keep = (dropIdx) => times(exp).filter((_, i) => !dropIdx.includes(i));
  const three = scoreTake(exp, keep([0, 5, 10])); // 17/20 = 0.85
  assert.equal(three.hits, 17);
  assert.equal(three.accuracy, 0.85);
  assert.equal(three.pass, true);
  const four = scoreTake(exp, keep([0, 5, 10, 15])); // 16/20 = 0.8
  assert.equal(four.pass, false);
});

test('per-bar rule: more than 1 miss in a single bar fails even at high accuracy', () => {
  const exp = grid(4, 8); // 32 hits
  const drop = (idx) => times(exp).filter((_, i) => !idx.includes(i));
  const spread = scoreTake(exp, drop([0, 8]), { bars: 4 }); // one miss in bar 0, one in bar 1
  assert.equal(spread.accuracy, 30 / 32);
  assert.equal(spread.pass, true);
  const clustered = scoreTake(exp, drop([0, 1]), { bars: 4 }); // two misses in bar 0
  assert.equal(clustered.accuracy, 30 / 32);
  assert.equal(clustered.pass, false);
  assert.equal(clustered.perBar[0].misses, 2);
});

test('per-bar rule: extras counted in the bar they happen in', () => {
  const exp = grid(4, 8);
  const base = times(exp);
  // two stray hits in bar 2 (between the grid points, outside any window)
  const bad = [...base, 4.0625 + 0.0, 4.3125];
  const r = scoreTake(exp, bad, { bars: 4 });
  assert.equal(r.extras, 2);
  assert.equal(r.perBar[2].extras, 2);
  assert.equal(r.pass, false);
  // one stray in two different bars is fine
  const ok = scoreTake(exp, [...base, 0.0625, 2.0625], { bars: 4 });
  assert.equal(ok.extras, 2);
  assert.equal(ok.pass, true);
});

test('bars option changes the per-bar grouping', () => {
  const exp = grid(4, 8);
  const drop = times(exp).filter((_, i) => i !== 0 && i !== 9);
  assert.equal(scoreTake(exp, drop, { bars: 4 }).pass, true); // different bars
  assert.equal(scoreTake(exp, drop, { bars: 1 }).pass, false); // same (only) bar
});

test('barSec option places hits by time', () => {
  const exp = grid(4, 8);
  const base = times(exp);
  const r = scoreTake(exp, [...base, 6.0625], { bars: 4, barSec: BAR });
  assert.equal(r.perBar[3].extras, 1);
  assert.equal(r.perBar[0].extras, 0);
});

test('fewer expected hits than bars still works', () => {
  const r = scoreTake([{ time: 0 }, { time: 1 }], [0, 1], { bars: 4 });
  assert.equal(r.pass, true);
  assert.equal(r.perBar.length, 2);
});

test('accepts plain numbers or {time} objects; unsorted input; ignores junk', () => {
  const r = scoreTake([2, 0, 1], [1.01, NaN, 0.02, undefined, 1.98, Infinity]);
  assert.equal(r.hits, 3);
  assert.equal(r.extras, 0);
  assert.equal(r.pass, true);
  // matches report indexes into the arrays as passed
  const byExpected = Object.fromEntries(r.matches.map((x) => [x.expectedIndex, x.playedIndex]));
  assert.deepEqual(byExpected, { 0: 4, 1: 2, 2: 0 });
});

test('does not mutate its inputs', () => {
  const exp = [{ time: 1 }, { time: 0 }];
  const played = [1.01, 0.01];
  const e0 = JSON.stringify(exp);
  const p0 = JSON.stringify(played);
  scoreTake(exp, played);
  assert.equal(JSON.stringify(exp), e0);
  assert.equal(JSON.stringify(played), p0);
});

test('hit before bar 0 (early first note) still matches', () => {
  const r = scoreTake([{ time: 0 }, { time: 0.5 }], [-0.04, 0.5]);
  assert.equal(r.hits, 2);
  near(r.matches[0].offsetMs, -40, 1e-6);
});

test('notes played too slowly (everything late by more than the window) all miss', () => {
  const exp = grid();
  const r = scoreTake(exp, times(exp).map((t) => t + 0.125)); // exactly between two grid points
  assert.equal(r.hits, 0);
  assert.equal(r.misses, 32);
  assert.equal(r.extras, 32);
  assert.equal(r.pass, false);
});

test('low accuracy with clean offsets is "uneven", not "nice"', () => {
  const exp = grid(4, 8);
  const half = times(exp).filter((_, i) => i % 3 === 0); // ~34%
  assert.equal(scoreTake(exp, half).tip, 'uneven');
});

test('large takes stay fast', () => {
  const exp = grid(4, 16);
  const played = times(exp).map((t) => t + 0.01);
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) scoreTake(exp, played);
  assert.ok(Date.now() - t0 < 2000);
});
