import test from 'node:test';
import assert from 'node:assert/strict';
import { stepBeatFraction, stepOffsetSeconds, barSeconds, expectedHits, expectedOnsets, createClock } from '../js/clock.js';
import { BEATS } from '../js/lessons.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

test('no swing: steps are evenly spaced 16ths', () => {
  const cfg = { bpm: 120, steps: 16, swing: 0 };
  near(stepOffsetSeconds(0, 0, cfg), 0);
  near(stepOffsetSeconds(1, 0, cfg), 0.125);
  near(stepOffsetSeconds(4, 0, cfg), 0.5);
  near(stepOffsetSeconds(15, 0, cfg), 1.875);
  near(stepOffsetSeconds(0, 1, cfg), 2); // next bar
  near(barSeconds(120), 2);
});

test('swing 1/3 puts the off-beat 8th on the triplet', () => {
  near(stepBeatFraction(2, 4, 1 / 3), 2 / 3);
  const cfg = { bpm: 90, steps: 16, swing: 1 / 3 };
  const beat = 60 / 90;
  near(stepOffsetSeconds(2, 0, cfg), beat * (2 / 3));
  near(stepOffsetSeconds(6, 0, cfg), beat * (1 + 2 / 3));
});

test('swing never moves the beats themselves, and keeps order', () => {
  for (const swing of [0, 0.1, 0.2, 0.33]) {
    const cfg = { bpm: 100, steps: 16, swing };
    for (const s of [0, 4, 8, 12]) near(stepOffsetSeconds(s, 0, cfg), (s / 4) * 0.6);
    let prev = -1;
    for (let bar = 0; bar < 2; bar++) {
      for (let s = 0; s < 16; s++) {
        const t = stepOffsetSeconds(s, bar, cfg);
        assert.ok(t > prev, `monotonic at bar ${bar} step ${s} swing ${swing}`);
        prev = t;
      }
    }
  }
});

test('swing delays off-beat 8ths by swing/2 of a beat, 16ths follow proportionally', () => {
  const swing = 0.2;
  near(stepBeatFraction(0, 4, swing), 0);
  near(stepBeatFraction(1, 4, swing), 0.25 + swing / 4);
  near(stepBeatFraction(2, 4, swing), 0.5 + swing / 2);
  near(stepBeatFraction(3, 4, swing), 0.75 + swing / 4);
});

test('expectedHits: counts, order, bar offsets', () => {
  const b = BEATS[0]; // pulse: 4 hat + 2 snare + 2 kick per bar
  const hits = expectedHits(b, 4);
  assert.equal(hits.length, 8 * 4);
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i].time >= hits[i - 1].time);
  assert.equal(hits[0].time, 0);
  const bar = barSeconds(b.bpm);
  const bar2 = hits.filter((h) => h.bar === 1);
  assert.equal(bar2.length, 8);
  near(Math.min(...bar2.map((h) => h.time)), bar);
  const lastTime = hits[hits.length - 1].time;
  assert.ok(lastTime < 4 * bar);
  assert.deepEqual([...new Set(hits.map((h) => h.drum))].sort(), ['hihat', 'kick', 'snare']);
});

test('expectedHits uses swing from the beat', () => {
  const shuffle = BEATS.find((b) => b.id === 'shuffle');
  const hats = expectedHits(shuffle, 1).filter((h) => h.drum === 'hihat');
  const beatSec = 60 / shuffle.bpm;
  near(hats[1].time, stepOffsetSeconds(2, 0, shuffle));
  assert.ok(hats[1].time > beatSec * 0.5, 'swung 8th is later than straight');
});

test('expectedOnsets merges simultaneous drums into one onset', () => {
  const b = BEATS[0];
  const on = expectedOnsets(b, 1);
  // steps 0 (hat+kick), 4 (hat+snare), 8 (hat+kick), 12 (hat+snare) -> 4 onsets
  assert.equal(on.length, 4);
  assert.deepEqual(on[0].drums.sort(), ['hihat', 'kick']);
  const eighths = BEATS.find((x) => x.id === 'eighths');
  assert.equal(expectedOnsets(eighths, 1).length, 8);
});

test('createClock schedules steps within the lookahead and stops', () => {
  const ctx = { currentTime: 1.0 };
  const clock = createClock(ctx, { bpm: 120, steps: 16, swing: 0 }, { lookahead: 0.2, interval: 5 });
  const seen = [];
  clock.onStep((step, time, bar) => seen.push({ step, time, bar }));
  const t0 = clock.start(1.0);
  assert.equal(t0, 1.0);
  assert.ok(clock.running);
  // 16th = 0.125s, horizon 1.2 -> steps 0 (1.0) and 1 (1.125)
  assert.deepEqual(seen.map((s) => s.step), [0, 1]);
  near(seen[0].time, 1.0);
  near(seen[1].time, 1.125);
  near(clock.stepTime(4, 0), 1.5);
  near(clock.stepTime(0, 1), 3.0);
  ctx.currentTime = 3.1; // jump ahead; next tick must run through bar boundary in order
  clock.stop();
  assert.equal(clock.running, false);
  const before = seen.length;
  // manual restart from a later time, verify bar rollover numbering
  const seen2 = [];
  const clock2 = createClock({ currentTime: 10 }, { bpm: 120, steps: 16, swing: 0 }, { lookahead: 4.1, interval: 1000 });
  clock2.onStep((step, time, bar) => seen2.push([step, bar]));
  clock2.start(10);
  clock2.stop();
  assert.ok(seen2.length > 32, 'two full bars scheduled');
  assert.deepEqual(seen2[16], [0, 1]);
  assert.deepEqual(seen2[31], [15, 1]);
  assert.equal(seen.length, before, 'stopped clock stays quiet');
});

test('onStep returns an unsubscribe', () => {
  const ctx = { currentTime: 0 };
  const clock = createClock(ctx, { bpm: 60, steps: 16, swing: 0 }, { interval: 1000 });
  let n = 0;
  const off = clock.onStep(() => n++);
  off();
  clock.start(0);
  clock.stop();
  assert.equal(n, 0);
});
