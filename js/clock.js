// Kippi clock: lookahead scheduler on audioCtx.currentTime + pure timing math (swing, expected hits).

/**
 * Position of a step inside its beat, as a fraction of a beat (0..1), with swing.
 * The first half of the beat gets longer by swing/2 and the second half shorter, so beats stay
 * on the grid and the off-beat 8th moves from 0.5 to 0.5 + swing/2 (swing 1/3 = triplet shuffle).
 * 16th steps inside each half sit in the middle of that half.
 */
export function stepBeatFraction(sub, stepsPerBeat, swing = 0) {
  const half = stepsPerBeat / 2;
  const mid = 0.5 + swing / 2; // where the off-beat 8th lands
  if (sub < half) return (sub / half) * mid;
  return mid + ((sub - half) / half) * (1 - mid);
}

/** Seconds from bar 0 to `step` of `bar` (0-based), for a tempo / grid / swing. Pure. */
export function stepOffsetSeconds(step, bar, { bpm, steps = 16, swing = 0 }) {
  const beatSec = 60 / bpm;
  const stepsPerBeat = steps / 4;
  const beatIndex = Math.floor(step / stepsPerBeat);
  const sub = step - beatIndex * stepsPerBeat;
  const beats = bar * 4 + beatIndex + stepBeatFraction(sub, stepsPerBeat, swing);
  return beats * beatSec;
}

/** Length of one bar (4 beats) in seconds. */
export function barSeconds(bpm) {
  return (60 / bpm) * 4;
}

/**
 * Every drum hit of `beat` over `bars` bars, in seconds from bar 0, sorted by time.
 * -> [{time, drum}]
 */
export function expectedHits(beat, bars) {
  const out = [];
  for (let bar = 0; bar < bars; bar++) {
    for (const drum of Object.keys(beat.pattern)) {
      for (const step of beat.pattern[drum]) {
        out.push({
          time: stepOffsetSeconds(step, bar, beat),
          drum,
          step,
          bar,
        });
      }
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/**
 * What the mic can hear: simultaneous drums (e.g. hat + kick) are ONE onset.
 * -> [{time, drums:[...]}] sorted, times in seconds from bar 0.
 */
export function expectedOnsets(beat, bars) {
  const out = [];
  for (const h of expectedHits(beat, bars)) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.time - h.time) < 0.001) last.drums.push(h.drum);
    else out.push({ time: h.time, drums: [h.drum] });
  }
  return out;
}

/**
 * Lookahead scheduler. `start(at)` begins bar 0 at audio time `at` (default: just now).
 * onStep(cb) callbacks get (step, audioTime, bar) a little BEFORE audioTime, so they can schedule sound.
 * stepTime(step, bar) is the absolute audio time of that step.
 */
export function createClock(audioCtx, { bpm, steps = 16, swing = 0 }, { lookahead = 0.12, interval = 25 } = {}) {
  const cbs = [];
  let timer = null;
  let startAt = 0;
  let nextIndex = 0; // global step counter since start

  const cfg = { bpm, steps, swing };

  function stepTime(step, bar = 0) {
    return startAt + stepOffsetSeconds(step, bar, cfg);
  }

  function tick() {
    const horizon = audioCtx.currentTime + lookahead;
    for (;;) {
      const bar = Math.floor(nextIndex / steps);
      const step = nextIndex % steps;
      const t = stepTime(step, bar);
      if (t > horizon) break;
      for (const cb of cbs.slice()) cb(step, t, bar);
      nextIndex++;
    }
  }

  return {
    start(at) {
      this.stop();
      startAt = at == null ? audioCtx.currentTime + 0.1 : at;
      nextIndex = 0;
      timer = setInterval(tick, interval);
      tick();
      return startAt;
    },
    stop() {
      if (timer != null) clearInterval(timer);
      timer = null;
    },
    onStep(cb) {
      cbs.push(cb);
      return () => {
        const i = cbs.indexOf(cb);
        if (i >= 0) cbs.splice(i, 1);
      };
    },
    stepTime,
    get startTime() {
      return startAt;
    },
    get running() {
      return timer != null;
    },
  };
}
