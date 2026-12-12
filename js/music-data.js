// Kippi — original loop data + pure sequencing helpers for js/music.js.
// No WebAudio, no DOM: everything here is testable in node.
//
// Time model
//   * Positions/durations are in BEATS (quarter notes) from the start of the loop. 4 beats per bar.
//   * Swing: the off-beat 8th of every beat (position .5) is delayed by  swing * (one 8th)  =  swing * 0.5 beat.
//     swing 0 = straight, 0.33 = triplet shuffle (off-beat lands exactly at 2/3 of the beat).
//     Positions between the grid points are warped linearly, so 16ths follow the 8ths. Whole beats never move,
//     so loop length (and the beat/bar grid) is identical for every swing value.
//   * Note generation (buildLoop) is tempo-free; bpm only enters in beatTime()/eventsInRange().

const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// ---------------------------------------------------------------- notes & chords

export function midiToFreq(m) { return 440 * Math.pow(2, (m - 69) / 12); }

/** 'C4' -> 60, 'Eb5' -> 75, 'F#5' -> 78. Returns null when the name is not a note. */
export function parseNote(name) {
  const m = /^([A-G])([b#]?)(-?\d)$/.exec(name);
  if (!m) return null;
  const acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  return 12 * (parseInt(m[3], 10) + 1) + PC[m[1]] + acc;
}

/**
 * One bar of melody: 'E5:.5 G5:.5 A5:1 -:.5 ...'  (name:beats, '-' is a rest).
 * Returns {notes:[{b,d,midi}], length, errors:[token...]} — length is the summed beats (a full bar is 4).
 */
export function parseBar(str, startBeat = 0) {
  const notes = [];
  const errors = [];
  let pos = 0;
  for (const tok of String(str).trim().split(/\s+/)) {
    if (!tok) continue;
    const [nm, ds] = tok.split(':');
    const d = parseFloat(ds);
    if (!(d > 0)) { errors.push(tok); continue; }
    if (nm !== '-' && nm !== 'r') {
      const midi = parseNote(nm);
      if (midi === null) { errors.push(tok); continue; }
      notes.push({ b: startBeat + pos, d, midi });
    }
    pos += d;
  }
  return { notes, length: pos, errors };
}

const QUAL = {
  '': [0, 4, 7], 'm': [0, 3, 7], '6': [0, 4, 7, 9], 'm6': [0, 3, 7, 9],
  '7': [0, 4, 7, 10], 'm7': [0, 3, 7, 10], 'maj7': [0, 4, 7, 11],
  'dim7': [0, 3, 6, 9], 'm7b5': [0, 3, 6, 10], 'sus': [0, 5, 7],
};

/** 'Bbmaj7' -> {name, pc, iv:[0,4,7,11]}; null if unknown. */
export function parseChord(name) {
  const m = /^([A-G])([b#]?)(.*)$/.exec(name);
  if (!m) return null;
  const iv = QUAL[m[3]];
  if (!iv) return null;
  const pc = (PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
  return { name, pc, iv };
}

/** Chords of one bar: 'C6' -> one chord, 'Bm7b5 E7' -> two half-bar chords (1, 2 or 4 names). */
export function chordsForBar(barStr) {
  const names = String(barStr).trim().split(/\s+/);
  const len = 4 / names.length;
  return names.map((n, i) => ({ b: i * len, d: len, chord: parseChord(n) }));
}

/** Closed 3-note stab voicing near middle C (3rd/5th/6th-or-7th, or 3rd/5th/root for triads). */
export function chordVoicing(chord) {
  const pcs = chord.iv.length >= 4
    ? chord.iv.slice(1, 4).map(i => (chord.pc + i) % 12)
    : [1, 2, 0].map(k => (chord.pc + chord.iv[k]) % 12);
  let best = null;
  for (let r = 0; r < 3; r++) {
    const rot = pcs.slice(r).concat(pcs.slice(0, r));
    let m = 58; while (m % 12 !== rot[0]) m++;
    const stack = [m];
    for (let i = 1; i < 3; i++) { let n = stack[i - 1] + 1; while (n % 12 !== rot[i]) n++; stack.push(n); }
    const centre = (stack[0] + stack[2]) / 2;
    const score = Math.abs(centre - 64);
    if (!best || score < best.score) best = { stack, score };
  }
  return best.stack;
}

/** Four arpeggio tones (ascending) in the 57..80 range. */
export function arpTones(chord) {
  let base = 57; while (base % 12 !== chord.pc) base++;
  const t = chord.iv.slice(0, 4).map(i => base + i);
  if (t.length < 4) t.push(base + 12);
  return t;
}

function nearestPc(pc, ref, lo, hi) {
  let best = null;
  for (let m = lo; m <= hi; m++) {
    if (m % 12 !== pc) continue;
    if (best === null || Math.abs(m - ref) < Math.abs(best - ref)) best = m;
  }
  return best === null ? lo + ((pc - lo) % 12 + 12) % 12 : best;
}

// ---------------------------------------------------------------- patterns

// bass: [beat, kind, beats]  kind: r root, 3 / 5 / 7 chord tones, o octave root, a chromatic approach to next bar
const BASS_PATTERNS = {
  walk:   [[0, 'r', .9], [1, '3', .9], [2, '5', .9], [3, 'a', .9]],
  bounce: [[0, 'r', 1.8], [2, '5', 1.4], [3.5, 'a', .45]],
  hop:    [[0, 'r', .8], [1.5, 'o', .4], [2, '5', .8], [3.5, 'a', .4]],
  oct:    [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i * .5, i % 2 ? 'o' : 'r', .4]),
  chug:   [[0, 'r', .4], [.5, 'r', .4], [1, 'o', .4], [1.5, 'r', .4], [2, 'r', .4], [2.5, 'r', .4], [3, 'o', .4], [3.5, '5', .4]],
  march:  [[0, 'r', .9], [1, '5', .9], [2, 'r', .9], [3, 'o', .9]],
};

// stabs: [beat, beats, velocity]
const COMP_PATTERNS = {
  charleston: [[0, .45, 1], [1.5, .4, .9]],
  offbeat:    [[.5, .3, .8], [1.5, .3, .95], [2.5, .3, .8], [3.5, .3, .95]],
  brass:      [[1.5, .35, 1], [3.5, .35, 1]],
};

// arpeggio index sequences (into arpTones), repeated across the bar
const ARP_PATTERNS = {
  up:     [0, 1, 2, 3],
  updown: [0, 1, 2, 3, 2, 1, 0, 1],
  bounce: [0, 2, 1, 3],
};

// ---------------------------------------------------------------- original loops

// Every loop: 4 or 8 bars, `chords` has one entry per bar, `lead.line` one melody string per bar (4 beats each).
export const LOOP_DEFS = {
  swing: [
    {
      id: 'swing-stroll', name: 'Sunday Stroll', bars: 8,
      chords: ['C6', 'Ebdim7', 'Dm7', 'G7', 'Am7', 'D7', 'Dm7', 'G7'],
      bass: 'walk', comp: { pattern: 'charleston', inst: 'piano' },
      lead: { inst: 'clarinet', line: [
        'E5:.5 G5:.5 A5:1 G5:.5 E5:.5 C5:1',
        'Eb5:.5 Gb5:.5 A5:1 -:.5 Gb5:.5 Eb5:1',
        'F5:1 A5:.5 C6:.5 A5:1 F5:.5 D5:.5',
        'D5:1.5 F5:.5 B4:1 -:1',
        'C5:.5 E5:.5 G5:1 E5:.5 C5:.5 A4:1',
        'F#5:.5 A5:.5 C6:1 A5:.5 F#5:.5 D5:1',
        'F5:.5 A5:.5 C6:.5 D6:.5 C6:1 A5:1',
        'G5:1.5 F5:.5 D5:.5 B4:.5 G4:1',
      ] },
    },
    {
      id: 'swing-alley', name: 'Alley Cat', bars: 8,
      chords: ['Am7', 'Am6', 'Dm7', 'E7', 'Am7', 'F7', 'Bm7b5 E7', 'Am7'],
      bass: 'bounce', comp: { pattern: 'offbeat', inst: 'piano' },
      lead: { inst: 'mute', line: [
        'A4:.5 C5:.5 E5:1 D5:.5 C5:.5 A4:1',
        'C5:.5 E5:.5 F#5:1 E5:1 -:.5 C5:.5',
        'D5:.5 F5:.5 A5:1 G5:.5 F5:.5 D5:1',
        'E5:1 G#5:1 B5:1.5 -:.5',
        'A5:.5 G5:.5 E5:1 C5:.5 E5:.5 A4:1',
        'A5:1 Eb5:.5 F5:.5 A5:1 C6:1',
        'B4:.5 D5:.5 F5:.5 A5:.5 G#5:.5 B5:.5 D6:1',
        'C6:1 A5:.5 E5:.5 C5:1 -:1',
      ] },
    },
    {
      id: 'swing-rooftop', name: 'Rooftop Rascals', bars: 4,
      chords: ['G6', 'E7', 'Am7', 'D7'],
      bass: 'hop', comp: { pattern: 'brass', inst: 'brass' },
      lead: { inst: 'clarinet', line: [
        'D5:.5 B4:.5 D5:.5 G5:.5 -:.5 E5:.5 D5:1',
        'E5:.5 G#5:.5 B5:1 A5:.5 G#5:.5 E5:1',
        'A5:.5 G5:.5 E5:.5 C5:.5 E5:1 A4:1',
        'C5:.5 D5:.5 F#5:.5 A5:.5 G5:2',
      ] },
    },
  ],
  chip: [
    {
      id: 'chip-meadow', name: 'Pixel Meadow', bars: 8,
      chords: ['C', 'Am', 'Fmaj7', 'G', 'Em', 'Am', 'F', 'G7'],
      bass: 'oct', arp: { pattern: 'up', step: .25 },
      lead: { inst: 'pulse25', line: [
        'E5:.5 G5:.5 C6:.5 G5:.5 E6:1 C6:.5 G5:.5',
        'A5:.5 C6:.5 E6:.5 C6:.5 A5:1 E5:1',
        'F5:.5 A5:.5 C6:.5 E6:.5 D6:.5 C6:.5 A5:1',
        'B5:1 D6:.5 B5:.5 G5:1 -:1',
        'G5:.5 B5:.5 E6:1 D6:.5 B5:.5 G5:1',
        'A5:.5 C6:.5 E6:.5 A6:.5 G6:1 E6:1',
        'A5:.5 C6:.5 F6:1 E6:.5 C6:.5 A5:1',
        'D6:.5 F6:.5 G6:1 F6:.5 D6:.5 B5:.5 G5:.5',
      ] },
    },
    {
      id: 'chip-boss', name: 'Boss Bounce', bars: 8,
      chords: ['Dm', 'Dm', 'Bb', 'C', 'Dm', 'Gm', 'Bb C', 'Dm'],
      bass: 'chug', arp: { pattern: 'updown', step: .25 },
      lead: { inst: 'pulse50', line: [
        'D5:.25 F5:.25 A5:.25 F5:.25 D6:1 A5:.5 F5:.5 D5:1',
        'E5:.5 F5:.5 A5:1 G5:.5 F5:.5 E5:.5 D5:.5',
        'Bb5:.5 D6:.5 F6:1 D6:.5 Bb5:.5 F5:1',
        'C6:.25 E6:.25 G6:.25 E6:.25 C6:.5 G5:.5 E5:1 -:1',
        'D6:.5 A5:.5 F5:.5 A5:.5 D6:1 F6:1',
        'G5:.5 Bb5:.5 D6:1 G6:.5 F6:.5 D6:1',
        'Bb5:.5 D6:.5 F6:.5 D6:.5 G5:.5 C6:.5 E6:1',
        'D6:1 A5:.5 F5:.5 D5:1 -:1',
      ] },
    },
    {
      id: 'chip-shop', name: 'Starlight Shop', bars: 4,
      chords: ['G', 'Bm', 'C', 'D'],
      bass: 'march', arp: { pattern: 'bounce', step: .5 },
      lead: { inst: 'pulse25', line: [
        'G5:.5 B5:.5 D6:.5 B5:.5 G5:.5 D5:.5 G5:1',
        'F#5:.5 B5:.5 D6:.5 F#6:.5 D6:1 B5:1',
        'E5:.5 G5:.5 C6:.5 E6:.5 G6:.5 E6:.5 C6:1',
        'D6:.5 A5:.5 F#5:.5 A5:.5 D6:1 -:1',
      ] },
    },
  ],
};

export const STYLES = Object.keys(LOOP_DEFS);

// ---------------------------------------------------------------- loop builder (pure)

const RANGE = { swing: { lo: 38, hi: 52, anchor: 45 }, chip: { lo: 36, hi: 50, anchor: 43 } };

function chordAtBar(barChords, bar, beat) {
  const list = barChords[bar % barChords.length];
  let hit = list[0];
  for (const c of list) if (c.b <= beat + 1e-9) hit = c;
  return hit.chord;
}

function bassPitch(kind, chord, next, prev, bar, rng) {
  const toneIdx = { '3': 1, '5': 2, '7': 3 };
  switch (kind) {
    case 'r': return nearestPc(chord.pc, rng.anchor, rng.lo, rng.hi);
    case 'o': return nearestPc(chord.pc, rng.anchor, rng.lo, rng.hi) + 12;
    case 'a': {
      const target = nearestPc(next.pc, rng.anchor, rng.lo, rng.hi);
      return bar % 2 === 0 ? target - 1 : target + 1;
    }
    default: {
      const i = Math.min(toneIdx[kind] ?? 2, chord.iv.length - 1);
      return nearestPc((chord.pc + chord.iv[i]) % 12, prev, rng.lo, rng.hi);
    }
  }
}

const cache = new Map();

/** Build the note list of a loop definition. Notes: {b, d, midi, ch, inst, vel} sorted by b. Pure + memoised. */
export function buildLoop(style, def) {
  if (cache.has(def.id)) return cache.get(def.id);
  const bars = def.bars;
  const barChords = def.chords.map(chordsForBar);
  const rng = RANGE[style];
  const notes = [];
  const add = (b, d, midi, ch, inst, vel) => notes.push({ b, d: Math.max(0.05, d), midi, ch, inst, vel });
  const bassInst = style === 'swing' ? 'bass' : 'tri';

  for (let bar = 0; bar < bars; bar++) {
    const base = bar * 4;
    const nextChord = chordAtBar(barChords, bar + 1, 0);
    const split = barChords[bar % barChords.length].length > 1;
    // bass
    let prev = rng.anchor;
    for (const [beat, kind0, dur] of BASS_PATTERNS[def.bass]) {
      const kind = split && beat === 2 && kind0 !== 'o' ? 'r' : kind0;
      const chord = chordAtBar(barChords, bar, beat);
      const m = bassPitch(kind, chord, nextChord, prev, bar, rng);
      add(base + beat, dur, m, 'bass', bassInst, style === 'swing' ? 1 : 0.9);
      prev = kind === 'o' ? m - 12 : m;
    }
    // stabs (swing)
    if (def.comp) {
      for (const [beat, dur, vel] of COMP_PATTERNS[def.comp.pattern]) {
        for (const m of chordVoicing(chordAtBar(barChords, bar, beat))) add(base + beat, dur, m, 'comp', def.comp.inst, vel);
      }
    }
    // arpeggios (chip)
    if (def.arp) {
      const seq = ARP_PATTERNS[def.arp.pattern];
      const step = def.arp.step;
      for (let i = 0, beat = 0; beat < 4 - 1e-9; i++, beat += step) {
        const tones = arpTones(chordAtBar(barChords, bar, beat));
        add(base + beat, step * 0.8, tones[seq[i % seq.length]], 'arp', 'arp', 1);
      }
    }
    // lead melody
    const { notes: lead } = parseBar(def.lead.line[bar % def.lead.line.length], base);
    for (const n of lead) add(n.b, n.d * 0.94, n.midi, 'lead', def.lead.inst, 1);
  }
  notes.sort((a, b) => a.b - b.b || a.midi - b.midi);
  const loop = {
    id: def.id, style, name: def.name, bars, beats: bars * 4, notes,
    chords: barChords.map(l => l.map(c => c.chord.name)),
  };
  cache.set(def.id, loop);
  return loop;
}

/** All loops of a style as built loops. */
export function getLoops(style) {
  const defs = LOOP_DEFS[style];
  return defs ? defs.map(d => buildLoop(style, d)) : [];
}

/** Pick a loop of a style by index (wraps) or by id. Unknown style -> swing. */
export function pickLoop(style, which = 0) {
  const loops = getLoops(LOOP_DEFS[style] ? style : 'swing');
  if (typeof which === 'string') return loops.find(l => l.id === which) || loops[0];
  const n = Number.isFinite(which) ? Math.floor(which) : 0;
  return loops[((n % loops.length) + loops.length) % loops.length];
}

// ---------------------------------------------------------------- timing (pure)

export function clampSwing(s) { return Number.isFinite(s) ? Math.min(0.45, Math.max(0, s)) : 0; }
export function clampBpm(b) { return Number.isFinite(b) ? Math.min(240, Math.max(30, b)) : 90; }

/** Beat position -> swung beat position. Whole beats are fixed; the .5 off-beat moves to .5 + swing*.5. */
export function warpBeat(pos, swing = 0) {
  const k = Math.floor(pos);
  const f = pos - k;
  const mid = 0.5 + clampSwing(swing) * 0.5;
  const w = f < 0.5 ? f * (mid / 0.5) : mid + (f - 0.5) * ((1 - mid) / 0.5);
  return k + w;
}

/** Seconds from the loop start of a beat position at a tempo + swing. */
export function beatTime(pos, { bpm, swing = 0 }) { return warpBeat(pos, swing) * 60 / clampBpm(bpm); }

/**
 * Note events with absolute audio times in [from, to) for a loop that started (music bar 0) at `start`.
 * The loop repeats forever unless `bars` is finite (then nothing at/after start + bars bars is returned).
 * Events: {time, dur, midi, ch, inst, vel, beat (absolute beat since start)}.
 */
export function eventsInRange(loop, { bpm, swing = 0, start, from, to, bars = Infinity }) {
  const bd = 60 / clampBpm(bpm);
  const L = loop.beats * bd;
  const end = start + bars * 4 * bd;
  const lim = Math.min(to, end);
  if (!(lim > from)) return [];
  const n0 = Math.max(0, Math.floor((from - start) / L) - 1);
  const n1 = Math.floor((lim - start) / L);
  const out = [];
  for (let n = n0; n <= n1; n++) {
    const base = start + n * L;
    for (const nt of loop.notes) {
      const t = base + warpBeat(nt.b, swing) * bd;
      if (t < from || t >= lim) continue;
      out.push({
        time: t, dur: (warpBeat(nt.b + nt.d, swing) - warpBeat(nt.b, swing)) * bd,
        midi: nt.midi, ch: nt.ch, inst: nt.inst, vel: nt.vel, beat: n * loop.beats + nt.b,
      });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** Count-in clicks: `beats` clicks one beat apart, accent on each bar's first beat. */
export function countInClicks(start, { bpm, beats = 4 }) {
  const bd = 60 / clampBpm(bpm);
  const out = [];
  for (let i = 0; i < beats; i++) out.push({ time: start + i * bd, accent: i % 4 === 0 });
  return out;
}
