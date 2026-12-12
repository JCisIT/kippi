// Kippi lessons: the 6 beats, the 3 stages, and kid-friendly feedback. Pure data + tiny helpers (no DOM, no audio).
//
// A beat is ONE bar of 16 steps (16th notes). Step 0 = beat 1, 4 = beat 2, 8 = beat 3, 12 = beat 4.
// Even steps are 8th notes. `swing` (0..0.33) delays the off-beat 8ths/16ths, see clock.js.

export const DRUMS = ['hihat', 'snare', 'kick']; // grid row order, top to bottom

export const BEATS = [
  {
    id: 'pulse', name: 'Pulse', emoji: '🥁', color: '#ff5d8f', style: 'chip', bpm: 80, swing: 0, steps: 16,
    // quarter-note rock: hat on every beat, kick on 1 + 3, snare on 2 + 4
    pattern: { hihat: [0, 4, 8, 12], snare: [4, 12], kick: [0, 8] },
  },
  {
    id: 'eighths', name: 'Eighths', emoji: '🎸', color: '#ff9f1c', style: 'chip', bpm: 90, swing: 0, steps: 16,
    // 8th-note rock
    pattern: { hihat: [0, 2, 4, 6, 8, 10, 12, 14], snare: [4, 12], kick: [0, 8] },
  },
  {
    id: 'bounce', name: 'Bounce', emoji: '🦘', color: '#2ec4b6', style: 'chip', bpm: 90, swing: 0, steps: 16,
    // kick variation: extra kick on the "and" of 3
    pattern: { hihat: [0, 2, 4, 6, 8, 10, 12, 14], snare: [4, 12], kick: [0, 8, 10] },
  },
  {
    id: 'shuffle', name: 'Shuffle', emoji: '🎷', color: '#7b5cff', style: 'swing', bpm: 96, swing: 0.33, steps: 16,
    // swing shuffle: hat on all 8ths (the off-beat ones are swung), kick + snare backbeat
    pattern: { hihat: [0, 2, 4, 6, 8, 10, 12, 14], snare: [4, 12], kick: [0, 8, 10] },
  },
  {
    id: 'floor', name: 'Four Floor', emoji: '🪩', color: '#3a86ff', style: 'swing', bpm: 104, swing: 0.2, steps: 16,
    // four-on-the-floor: kick on every beat, snare 2 + 4, hat on the off-beats
    pattern: { hihat: [2, 6, 10, 14], snare: [4, 12], kick: [0, 4, 8, 12] },
  },
  {
    id: 'fill', name: 'Fill It', emoji: '🚀', color: '#e63946', style: 'chip', bpm: 88, swing: 0, steps: 16,
    // a simple fill: groove for 2 beats, then snare 8ths run to the end
    pattern: { hihat: [0, 2, 4, 6, 8], snare: [4, 10, 12, 14], kick: [0, 8] },
  },
];

// watch = demo (earns its star by playing through), slow/full = scored takes.
export const STAGES = [
  { id: 'watch', icon: '👀', tempo: 1.0, bars: 2, scored: false, backing: true, click: false },
  { id: 'slow', icon: '🐢', tempo: 0.65, bars: 4, scored: true, backing: false, click: true },
  { id: 'full', icon: '🚀', tempo: 1.0, bars: 4, scored: true, backing: true, click: false },
];

export const COUNT_IN_BEATS = 4;
export const STAGE_IDS = STAGES.map((s) => s.id);

export function getStage(id) {
  return STAGES.find((s) => s.id === id);
}

/** Tempo (bpm) a beat is played at in a stage. */
export function stageBpm(beat, stage) {
  const st = typeof stage === 'string' ? getStage(stage) : stage;
  return Math.round(beat.bpm * st.tempo);
}

/** Copy of a beat at the stage's tempo, ready for createClock / expectedHits. */
export function beatForStage(beat, stage) {
  return { ...beat, bpm: stageBpm(beat, stage) };
}

/** Total number of drum hits in one bar (all drums). */
export function hitsPerBar(beat) {
  return DRUMS.reduce((n, d) => n + (beat.pattern[d] || []).length, 0);
}

/**
 * One line of feedback for a scored take. Result comes from score.js scoreTake().
 * -> { kind: 'nice'|'early'|'late'|'uneven'|'almost'|'silent', emoji, text, pass }
 */
export function feedbackFor(result) {
  if (!result || !result.hits) {
    return { kind: 'silent', emoji: '🥁', text: 'Play along!', pass: false };
  }
  const pass = !!result.pass;
  switch (result.tip) {
    case 'early':
      return { kind: 'early', emoji: '🐇', text: 'A bit early', pass };
    case 'late':
      return { kind: 'late', emoji: '🐌', text: 'A bit late', pass };
    case 'uneven':
      return { kind: 'uneven', emoji: '〰️', text: 'Keep it steady', pass };
    default:
      return pass
        ? { kind: 'nice', emoji: '🌟', text: 'Nice!', pass }
        : { kind: 'almost', emoji: '💪', text: 'Almost! Again!', pass };
  }
}
