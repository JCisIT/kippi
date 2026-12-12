import test from 'node:test';
import assert from 'node:assert/strict';
import { BEATS } from '../js/lessons.js';
import { STAGES, bestStreak, rhythmBeat } from '../js/rhythm.js';
import { expectedOnsets } from '../js/clock.js';
import { scoreTake } from '../js/score.js';

test('each game needs just one hit per target and cannot pass in silence', () => {
  for (const mode of STAGES) for (const beat of BEATS) {
    const b = rhythmBeat(beat, mode);
    const targets = expectedOnsets(b, mode.bars);
    assert.ok(targets.length >= 4);
    assert.ok(targets.every(t => t.drums.length === 1));
    const opts = { bars: mode.bars, barSec: 240 / b.bpm };
    assert.equal(scoreTake(targets, [], opts).pass, false);
    const result = scoreTake(targets, targets.map(t => t.time), opts);
    assert.ok(result.pass);
    assert.equal(bestStreak(result.matches), targets.length);
  }
});

test('a missed or extra hit breaks the streak', () => {
  const matches = [[0,0],[1,1],[3,2],[4,4],[5,5],[6,6]];
  assert.equal(bestStreak(matches.map(([expectedIndex, playedIndex]) => ({expectedIndex, playedIndex}))), 3);
});
