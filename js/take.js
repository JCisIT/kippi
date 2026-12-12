// Kippi take prep: turns the raw hits of one take into the list that gets scored. Pure (no DOM, no audio).
//
// Why this exists: a beat's hi-hat + kick (or snare) land on the same step and count as ONE expected onset,
// so two fingers on two pads, or a tap that the mic also hears, must count as ONE played hit, not hit + extra.

/**
 * played: [{t (audioCtx seconds), src: 'tap' | 'mic'}]
 * Returns sorted times in seconds from bar 0, one per musical moment.
 * - If any pad was tapped, mic hits are dropped for this take (he is playing on the screen).
 * - Taps are heard-relative: subtract the speaker delay. Mic hits: subtract the calibrated round trip.
 * - Hits closer than mergeMs to the previous kept hit are the same moment.
 */
export function prepareHits(played, { t0 = 0, span = Infinity, micLatency = 0, outLatency = 0, mergeMs = 70 } = {}) {
  const list = played || [];
  const hasTap = list.some((h) => h.src === 'tap');
  const xs = list
    .filter((h) => !hasTap || h.src === 'tap')
    .map((h) => (h.src === 'tap' ? h.t - outLatency : h.t - micLatency) - t0)
    .filter((x) => Number.isFinite(x) && x >= -0.15 && x <= span + 0.15)
    .sort((a, b) => a - b);
  const out = [];
  for (const x of xs) {
    if (out.length && x - out[out.length - 1] < mergeMs / 1000) continue;
    out.push(x);
  }
  return out;
}

/**
 * Score a take without punishing a constant device delay (touch, speaker, Bluetooth): find the steady
 * offset with a wide first pass, remove up to maxBiasMs of it, then score for real. Evenness still counts.
 */
export function scoreSteady(scoreTake, expected, played, opts = {}, maxBiasMs = 90) {
  const windowMs = opts.windowMs ?? 70;
  const wide = scoreTake(expected, played, { ...opts, windowMs: windowMs + maxBiasMs, latencyMs: 0 });
  const bias = wide.hits ? Math.max(-maxBiasMs, Math.min(maxBiasMs, wide.meanOffsetMs)) : 0;
  const result = scoreTake(expected, played, { ...opts, windowMs, latencyMs: bias });
  return { ...result, biasMs: bias };
}
