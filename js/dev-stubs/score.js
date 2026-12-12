// DEV STAND-IN for js/score.js (contract in SPEC.md).
export function scoreTake(expected, played, { windowMs = 70, latencyMs = 0 } = {}) {
  const w = windowMs / 1000;
  const p = played.map((t) => t - latencyMs / 1000).sort((a, b) => a - b);
  const used = new Set();
  const offs = [];
  let hits = 0;
  for (const e of expected) {
    let best = -1, bd = Infinity;
    p.forEach((t, i) => { const d = Math.abs(t - e.time); if (!used.has(i) && d < bd) { bd = d; best = i; } });
    if (best >= 0 && bd <= w) { used.add(best); hits++; offs.push((p[best] - e.time) * 1000); }
  }
  const misses = expected.length - hits;
  const extras = p.length - used.size;
  const mean = offs.length ? offs.reduce((a, b) => a + b, 0) / offs.length : 0;
  const sd = offs.length ? Math.sqrt(offs.reduce((a, b) => a + (b - mean) ** 2, 0) / offs.length) : 0;
  const accuracy = expected.length ? hits / expected.length : 0;
  const bars = Math.max(1, Math.round((expected.at(-1)?.time || 1) / 2));
  const pass = accuracy >= 0.85 && misses <= bars && extras <= bars;
  const tip = mean < -15 ? 'early' : mean > 15 ? 'late' : sd > 30 ? 'uneven' : 'nice';
  return { accuracy, hits, misses, extras, meanOffsetMs: mean, pass, tip };
}
