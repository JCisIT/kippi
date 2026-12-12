// Kippi: scoring. Pure logic, no DOM, no audio.
//
// scoreTake(expected, played, {windowMs = 70, latencyMs = 0, bars = 4, barSec})
//   expected : [{time}] (or plain numbers) in seconds from bar 0
//   played   : [time]   in seconds, same clock as `expected`, as reported by ears.js
//   latencyMs: round-trip latency from ears.calibrate(); subtracted from every played time
//   bars     : number of bars in the take, for the "no more than 1 missed/extra per bar" rule (default 4)
//   barSec   : optional bar length in seconds. If omitted, bars are derived from the expected hits
//              (they are split into `bars` equal groups; played hits go to the nearest group).
//
// Matching is one-to-one: every played hit is used for at most one expected hit and vice versa. Among
// all one-to-one matchings inside the window we take the one with the MOST hits, then the smallest
// total timing error (so a hit is never stolen from a neighbour that needed it).
//
// Offsets are signed: negative = early, positive = late.
//
// Result: {accuracy, hits, misses, extras, meanOffsetMs, pass, tip}
//   plus (extras for the UI, safe to ignore): spreadMs, perBar:[{expected,hits,misses,extras}],
//   matches:[{expectedIndex, playedIndex, offsetMs}] (indexes into the arrays as passed in).
//
// Clean pass (SPEC): at least 85% of expected hits matched inside the window AND, in every bar,
// no more than 1 missed hit and no more than 1 extra hit. (A single badly-timed hit is one miss
// plus one extra, so "1 and 1" is allowed; it is counted separately, not summed.)

export const SCORE = Object.freeze({
  windowMs: 70,
  minAccuracy: 0.85,
  maxMissesPerBar: 1,
  maxExtrasPerBar: 1,
  biasMs: 25, // |mean offset| beyond this => 'early' / 'late'
  spreadMs: 40, // std-dev beyond this => 'uneven'
  minTipAccuracy: 0.5, // below this the take is just ragged => 'uneven'
});

function num(v) {
  return typeof v === 'number' ? v : v && typeof v === 'object' ? v.time : NaN;
}

export function scoreTake(expected, played, options = {}) {
  const windowMs = Number.isFinite(options.windowMs) ? options.windowMs : SCORE.windowMs;
  const latencyMs = Number.isFinite(options.latencyMs) ? options.latencyMs : 0;

  // Sorted working copies that remember their original index.
  const E = [];
  (expected || []).forEach((x, i) => {
    const t = num(x);
    if (Number.isFinite(t)) E.push({ ms: t * 1000, i });
  });
  const P = [];
  (played || []).forEach((x, i) => {
    const t = num(x);
    if (Number.isFinite(t)) P.push({ ms: t * 1000 - latencyMs, i });
  });
  E.sort((a, b) => a.ms - b.ms);
  P.sort((a, b) => a.ms - b.ms);
  const n = E.length;
  const m = P.length;

  // ---- one-to-one matching: max hits, then min total |error| (DP over the two sorted lists) ----
  const W = m + 1;
  const cnt = new Int32Array((n + 1) * W);
  const cost = new Float64Array((n + 1) * W);
  const from = new Uint8Array((n + 1) * W); // 1 skip expected, 2 skip played, 3 match
  const lim = windowMs + 1e-6;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const k = i * W + j;
      // skip expected i
      let bc = cnt[k - W];
      let bk = cost[k - W];
      let bf = 1;
      // skip played j
      const c2 = cnt[k - 1];
      const k2 = cost[k - 1];
      if (c2 > bc || (c2 === bc && k2 < bk - 1e-9)) {
        bc = c2;
        bk = k2;
        bf = 2;
      }
      // match i with j
      const d = Math.abs(E[i - 1].ms - P[j - 1].ms);
      if (d <= lim) {
        const c3 = cnt[k - W - 1] + 1;
        const k3 = cost[k - W - 1] + d;
        if (c3 > bc || (c3 === bc && k3 < bk - 1e-9)) {
          bc = c3;
          bk = k3;
          bf = 3;
        }
      }
      cnt[k] = bc;
      cost[k] = bk;
      from[k] = bf;
    }
  }
  const matchE = new Int32Array(n).fill(-1); // sorted-expected index -> sorted-played index
  const usedP = new Uint8Array(m);
  {
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
      const f = from[i * W + j];
      if (f === 3) {
        matchE[i - 1] = j - 1;
        usedP[j - 1] = 1;
        i--;
        j--;
      } else if (f === 1) i--;
      else j--;
    }
  }

  // ---- bars ----
  const wantBars = Number.isFinite(options.bars) && options.bars >= 1 ? Math.floor(options.bars) : 4;
  const bars = Math.max(1, n > 0 ? Math.min(wantBars, n) : 1);
  const barSec = Number.isFinite(options.barSec) && options.barSec > 0 ? options.barSec : 0;
  const barOfExpected = (k) =>
    barSec
      ? Math.min(bars - 1, Math.max(0, Math.floor(E[k].ms / (barSec * 1000))))
      : Math.min(bars - 1, Math.floor((k * bars) / n));
  // boundaries (ms) between bar b and b+1, for assigning played hits that matched nothing
  const bounds = [];
  for (let b = 1; b < bars; b++) {
    if (barSec) bounds.push(b * barSec * 1000);
    else {
      let last = -1;
      let first = -1;
      for (let k = 0; k < n; k++) {
        const bk = barOfExpected(k);
        if (bk < b) last = k;
        else if (first < 0 && bk >= b) first = k;
      }
      bounds.push(last >= 0 && first >= 0 ? (E[last].ms + E[first].ms) / 2 : Infinity);
    }
  }
  const barOfPlayed = (ms) => {
    let b = 0;
    while (b < bounds.length && ms >= bounds[b]) b++;
    return b;
  };
  const perBar = Array.from({ length: bars }, () => ({ expected: 0, hits: 0, misses: 0, extras: 0 }));

  // ---- tally ----
  const matches = [];
  const offsets = [];
  for (let k = 0; k < n; k++) {
    const bar = perBar[barOfExpected(k)];
    bar.expected++;
    const j = matchE[k];
    if (j >= 0) {
      const off = P[j].ms - E[k].ms;
      offsets.push(off);
      matches.push({ expectedIndex: E[k].i, playedIndex: P[j].i, offsetMs: off });
      bar.hits++;
    } else bar.misses++;
  }
  for (let j = 0; j < m; j++) if (!usedP[j]) perBar[barOfPlayed(P[j].ms)].extras++;

  const hits = offsets.length;
  const misses = n - hits;
  const extras = m - hits;
  const accuracy = n > 0 ? hits / n : 0;
  const meanOffsetMs = hits ? offsets.reduce((a, b) => a + b, 0) / hits : 0;
  const spreadMs = hits
    ? Math.sqrt(offsets.reduce((a, b) => a + (b - meanOffsetMs) * (b - meanOffsetMs), 0) / hits)
    : 0;

  const needed = Math.ceil(SCORE.minAccuracy * n - 1e-9);
  const pass =
    n > 0 &&
    hits >= needed &&
    perBar.every((b) => b.misses <= SCORE.maxMissesPerBar && b.extras <= SCORE.maxExtrasPerBar);

  let tip = 'nice';
  if (hits === 0) tip = 'uneven';
  else if (Math.abs(meanOffsetMs) > SCORE.biasMs && spreadMs <= SCORE.spreadMs) tip = meanOffsetMs < 0 ? 'early' : 'late';
  else if (spreadMs > SCORE.spreadMs || accuracy < SCORE.minTipAccuracy) tip = 'uneven';

  return { accuracy, hits, misses, extras, meanOffsetMs, pass, tip, spreadMs, perBar, matches };
}
