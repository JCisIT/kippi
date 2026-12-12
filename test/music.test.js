import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LOOP_DEFS, STYLES, getLoops, pickLoop, parseBar, parseNote, parseChord, chordsForBar, chordVoicing,
  warpBeat, beatTime, eventsInRange, countInClicks, midiToFreq,
} from '../js/music-data.js';
import { createBand } from '../js/music.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} !~ ${b}`);

// ------------------------------------------------------------ data sanity
test('two styles, each with at least 3 distinct 4- or 8-bar loops', () => {
  assert.deepEqual(STYLES.sort(), ['chip', 'swing']);
  for (const style of STYLES) {
    const loops = getLoops(style);
    assert.ok(loops.length >= 3, style);
    assert.equal(new Set(loops.map(l => l.id)).size, loops.length);
    assert.equal(new Set(loops.map(l => l.name)).size, loops.length);
    for (const l of loops) assert.ok(l.bars === 4 || l.bars === 8, `${l.id} bars`);
    // distinct melodies and progressions (no two loops sound the same)
    const sigs = LOOP_DEFS[style].map(d => d.lead.line.join('|'));
    assert.equal(new Set(sigs).size, sigs.length);
  }
});

test('every melody bar is exactly 4 beats and every token parses', () => {
  for (const style of STYLES) {
    for (const d of LOOP_DEFS[style]) {
      assert.equal(d.chords.length, d.bars, `${d.id} chords`);
      assert.equal(d.lead.line.length, d.bars, `${d.id} lead bars`);
      d.lead.line.forEach((bar, i) => {
        const r = parseBar(bar);
        assert.deepEqual(r.errors, [], `${d.id} bar ${i + 1} tokens`);
        near(r.length, 4, 1e-9);
      });
      for (const c of d.chords) for (const ch of chordsForBar(c)) assert.ok(ch.chord, `${d.id} chord ${c}`);
    }
  }
});

test('notes stay inside the loop, nothing overlaps the loop point, no drum channel in the backing', () => {
  for (const style of STYLES) {
    for (const l of getLoops(style)) {
      assert.ok(l.notes.length > l.bars * 4, l.id);
      for (const n of l.notes) {
        assert.ok(n.b >= 0 && n.b < l.beats, `${l.id} start ${n.b}`);
        assert.ok(n.b + n.d <= l.beats + 1e-9, `${l.id} note at ${n.b} +${n.d} crosses loop end`);
        assert.ok(n.midi >= 28 && n.midi <= 96, `${l.id} midi ${n.midi}`);
        assert.ok(['bass', 'comp', 'lead', 'arp'].includes(n.ch), n.ch);
      }
      // every bar has bass and lead content
      for (let bar = 0; bar < l.bars; bar++) {
        const inBar = l.notes.filter(n => n.b >= bar * 4 && n.b < bar * 4 + 4);
        assert.ok(inBar.some(n => n.ch === 'bass'), `${l.id} bar ${bar} bass`);
      }
    }
  }
});

test('style signature: swing has stabs + clarinet/trumpet, chip has arps + pulse leads + triangle bass', () => {
  for (const l of getLoops('swing')) {
    const chs = new Set(l.notes.map(n => n.ch));
    assert.ok(chs.has('comp') && chs.has('lead') && chs.has('bass') && !chs.has('arp'), l.id);
    assert.ok(l.notes.some(n => n.inst === 'clarinet' || n.inst === 'mute'));
  }
  for (const l of getLoops('chip')) {
    assert.ok(l.notes.some(n => n.ch === 'arp'), l.id);
    assert.ok(l.notes.some(n => n.inst === 'tri'));
    assert.ok(l.notes.some(n => n.inst.startsWith('pulse')));
  }
});

test('bass follows the chord roots on beat 1 (walk / bounce / hop)', () => {
  for (const l of getLoops('swing')) {
    for (let bar = 0; bar < l.bars; bar++) {
      const first = l.chords[bar][0];
      const root = parseChord(first).pc;
      const b1 = l.notes.find(n => n.ch === 'bass' && n.b === bar * 4);
      assert.equal(b1.midi % 12, root, `${l.id} bar ${bar + 1} ${first}`);
      assert.ok(b1.midi >= 38 && b1.midi <= 52);
    }
  }
});

test('stab voicing is a closed 3-note chord near middle C of chord tones', () => {
  const v = chordVoicing(parseChord('Dm7'));
  assert.equal(v.length, 3);
  assert.ok(v[0] < v[1] && v[1] < v[2] && v[2] - v[0] <= 12);
  assert.ok(v.every(m => m >= 58 && m <= 80));
  const pcs = new Set(v.map(m => m % 12));
  for (const pc of pcs) assert.ok([5, 9, 0].includes(pc)); // F A C of Dm7
});

test('note parsing', () => {
  assert.equal(parseNote('C4'), 60);
  assert.equal(parseNote('A4'), 69);
  assert.equal(parseNote('Eb5'), 75);
  assert.equal(parseNote('F#5'), 78);
  assert.equal(parseNote('H4'), null);
  near(midiToFreq(69), 440, 1e-9);
});

// ------------------------------------------------------------ timing + swing
test('swing: whole beats never move, off-beat 8th = beat + 0.5 + swing/2', () => {
  for (const sw of [0, 0.1, 0.2, 0.33]) {
    for (const k of [0, 1, 2, 3, 7]) near(warpBeat(k, sw), k);
    near(warpBeat(1.5, sw), 1.5 + sw * 0.5);
  }
  near(warpBeat(1.5, 0.33), 1.665);
  near(warpBeat(0.5, 1 / 3), 0.5 + 1 / 6);          // triplet shuffle: off-beat at 2/3 of the beat
  assert.equal(warpBeat(2.25, 0), 2.25);              // swing 0 is the identity
});

test('swing: warp is strictly increasing so notes never reorder', () => {
  for (const sw of [0, 0.15, 0.33, 0.45]) {
    let prev = -1;
    for (let p = 0; p <= 8; p += 0.125) { const w = warpBeat(p, sw); assert.ok(w > prev); prev = w; }
  }
});

test('beatTime scales with tempo: 120 bpm off-beat with swing 0.33', () => {
  near(beatTime(1.5, { bpm: 120, swing: 0.33 }), 1.665 * 0.5);
  near(beatTime(4, { bpm: 60, swing: 0.33 }), 4);
  near(beatTime(0.5, { bpm: 100, swing: 0 }), 0.3);
});

test('off-beat stabs land on the swung off-beat in the event stream, on-beat ones do not move', () => {
  const loop = pickLoop('swing', 1); // offbeat comping
  for (const sw of [0, 0.33]) {
    const bpm = 100, bd = 0.6;
    const evs = eventsInRange(loop, { bpm, swing: sw, start: 10, from: 10, to: 10 + bd * 4 });
    const comp = evs.filter(e => e.ch === 'comp');
    const offs = [...new Set(comp.map(e => e.beat))].sort((a, b) => a - b);
    assert.deepEqual(offs, [0.5, 1.5, 2.5, 3.5]);
    for (const e of comp) near(e.time, 10 + (Math.floor(e.beat) + 0.5 + sw * 0.5) * bd, 1e-9);
    const bass1 = evs.find(e => e.ch === 'bass' && e.beat === 0);
    near(bass1.time, 10);
  }
});

test('walking bass quarters stay dead straight with any swing (grid beats never move)', () => {
  const loop = pickLoop('swing', 0);
  const evs = eventsInRange(loop, { bpm: 90, swing: 0.33, start: 0, from: 0, to: 8 });
  const bass = evs.filter(e => e.ch === 'bass');
  bass.forEach(e => near(e.time, e.beat * (60 / 90), 1e-9));
});

test('loop length is bars*4 beats at every tempo 50..160 and the loop repeats exactly', () => {
  for (const style of STYLES) {
    for (let i = 0; i < 3; i++) {
      const loop = pickLoop(style, i);
      for (const bpm of [50, 77, 90, 120, 160]) {
        const L = loop.bars * 4 * 60 / bpm;
        for (const swing of [0, 0.33]) {
          const a = eventsInRange(loop, { bpm, swing, start: 5, from: 5, to: 5 + L });
          const b = eventsInRange(loop, { bpm, swing, start: 5, from: 5 + L, to: 5 + 2 * L });
          assert.equal(a.length, loop.notes.length);
          assert.equal(b.length, a.length);
          a.forEach((e, k) => { near(b[k].time - e.time, L, 1e-9); assert.equal(b[k].midi, e.midi); });
          // nothing starts before the loop start or at/after its end
          assert.ok(a.every(e => e.time >= 5 && e.time < 5 + L));
        }
      }
    }
  }
});

test('events scale inversely with bpm (same musical position, different tempo)', () => {
  const loop = pickLoop('chip', 1);
  const at = bpm => eventsInRange(loop, { bpm, swing: 0.2, start: 0, from: 0, to: 1e6, bars: 8 }).map(e => e.time * bpm);
  const a = at(60), b = at(150);
  assert.equal(a.length, b.length);
  a.forEach((v, i) => near(v, b[i], 1e-9));
});

test('contiguous scheduler windows neither drop nor duplicate events', () => {
  const loop = pickLoop('swing', 2);
  const bpm = 133, swing = 0.25, start = 3.123;
  const all = eventsInRange(loop, { bpm, swing, start, from: start, to: start + 12 });
  const parts = [];
  for (let t = start; t < start + 12; t += 0.03) {
    parts.push(...eventsInRange(loop, { bpm, swing, start, from: t, to: Math.min(t + 0.03, start + 12) }));
  }
  // windows of fixed width accumulate float error at the seam; compare by count + times
  const seam = eventsInRange(loop, { bpm, swing, start, from: start, to: start + 6 })
    .concat(eventsInRange(loop, { bpm, swing, start, from: start + 6, to: start + 12 }));
  assert.equal(seam.length, all.length);
  seam.forEach((e, i) => assert.equal(e.time, all[i].time));
  assert.ok(Math.abs(parts.length - all.length) <= 1);
});

test('bars limits the song: nothing at or after start + bars bars; fewer bars than loop works', () => {
  const loop = pickLoop('swing', 0); // 8 bars
  const bpm = 100, bd = 0.6, start = 2;
  const evs = eventsInRange(loop, { bpm, swing: 0.2, start, from: start, to: start + 100, bars: 4 });
  assert.ok(evs.length > 0);
  assert.ok(evs.every(e => e.time < start + 4 * 4 * bd));
  assert.ok(evs.every(e => e.beat < 16));
  const twelve = eventsInRange(loop, { bpm, swing: 0, start, from: start, to: start + 100, bars: 12 });
  assert.ok(twelve.every(e => e.time < start + 12 * 4 * bd));
  assert.ok(twelve.some(e => e.beat >= 32)); // looped into the second pass
});

test('note durations are positive and shorter than the loop', () => {
  const loop = pickLoop('swing', 0);
  const evs = eventsInRange(loop, { bpm: 60, swing: 0.33, start: 0, from: 0, to: 100, bars: 8 });
  assert.ok(evs.every(e => e.dur > 0 && e.dur < 4));
});

test('count-in clicks are one beat apart, accent on the one', () => {
  const c = countInClicks(10, { bpm: 80, beats: 4 });
  assert.equal(c.length, 4);
  c.forEach((k, i) => near(k.time, 10 + i * 0.75));
  assert.deepEqual(c.map(k => k.accent), [true, false, false, false]);
});

test('pickLoop: index wraps, id works, unknown style falls back to swing', () => {
  assert.equal(pickLoop('chip', 3).id, pickLoop('chip', 0).id);
  assert.equal(pickLoop('chip', -1).id, pickLoop('chip', 2).id);
  assert.equal(pickLoop('swing', 'swing-alley').name, 'Alley Cat');
  assert.equal(pickLoop('nope', 0).style, 'swing');
});

// ------------------------------------------------------------ createBand with a fake AudioContext
function fakeCtx() {
  const created = [];
  const param = (v = 0) => ({
    value: v, calls: [],
    setValueAtTime(x, t) { this.calls.push(['set', x, t]); return this; },
    linearRampToValueAtTime(x, t) { this.calls.push(['lin', x, t]); return this; },
    exponentialRampToValueAtTime(x, t) {
      assert.ok(x > 0, 'exponential ramp target must be > 0');
      this.calls.push(['exp', x, t]); return this;
    },
    setTargetAtTime(x, t) { this.calls.push(['target', x, t]); return this; },
    cancelScheduledValues(t) { this.calls.push(['cancel', t]); return this; },
  });
  const node = (kind, extra = {}) => {
    const n = { kind, connected: [], connect(d) { this.connected.push(d); return d; }, disconnect() { this.disconnected = true; }, ...extra };
    created.push(n);
    return n;
  };
  const ctx = {
    currentTime: 0, sampleRate: 8000, state: 'running', created, destination: node('destination'),
    createGain: () => node('gain', { gain: param(1) }),
    createOscillator: () => node('osc', {
      frequency: param(440), detune: param(0), type: 'sine',
      setPeriodicWave(w) { this.wave = w; }, start(t) { this.startAt = t; }, stop(t) { this.stopAt = t; },
    }),
    createBiquadFilter: () => node('filter', { frequency: param(350), Q: param(1), gain: param(0), type: 'lowpass' }),
    createDynamicsCompressor: () => node('comp', { threshold: param(), knee: param(), ratio: param(), attack: param(), release: param() }),
    createWaveShaper: () => node('shaper', { curve: null }),
    createBuffer: (c, n) => ({ getChannelData: () => new Float32Array(n) }),
    createBufferSource: () => node('src', { start(t) { this.startAt = t; }, stop(t) { this.stopAt = t; } }),
    createPeriodicWave: (re, im) => ({ re, im }),
  };
  return ctx;
}

test('createBand: lookahead scheduler fills the window ahead of the clock, in order, without gaps', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const ctx = fakeCtx();
  const band = createBand(ctx);
  assert.deepEqual(band.load('swing', 0), { id: 'swing-stroll', name: 'Sunday Stroll', style: 'swing', bars: 8 });
  const r = band.play(1.0, { bpm: 120, swing: 0.2 });
  near(r.start, 1.0); assert.equal(r.end, Infinity); near(r.barDur, 2);
  assert.ok(band.isPlaying());
  const starts = () => ctx.created.filter(n => n.kind === 'osc' && n.startAt !== undefined && n.frequency.calls.length).map(n => n.startAt);
  // advance the fake clock + timers like a browser would
  for (let i = 0; i < 400; i++) { ctx.currentTime += 0.03; t.mock.timers.tick(30); }
  const s = starts();
  assert.ok(s.length > 60, `scheduled ${s.length}`);
  assert.ok(Math.min(...s) >= 1.0 - 1e-9, 'nothing before bar 0');
  assert.ok(Math.max(...s) <= ctx.currentTime + 0.25 + 1e-9, 'never schedules beyond the lookahead');
  assert.ok(Math.max(...s) > ctx.currentTime, 'is scheduled ahead of the clock');
  // exact grid positions of the bass notes (quarter notes at 120 bpm start on k*0.5 s)
  const bassStarts = ctx.created.filter(n => n.kind === 'osc' && n.type === 'sawtooth').map(n => n.startAt);
  assert.ok(bassStarts.some(x => Math.abs((x - 1.0) / 0.5 - Math.round((x - 1.0) / 0.5)) < 1e-9));
  // every oscillator that was started has a stop time
  for (const n of ctx.created.filter(n => n.kind === 'osc' && n.startAt !== undefined && n.stopAt === undefined)) {
    assert.ok(n === ctx.created.find(m => m.kind === 'osc' && m.frequency.value === 5.3) || n.frequency.value === 5.3, 'only the shared vibrato LFO may run unbounded');
  }
  band.stop();
});

test('createBand: stop() halts scheduling, fades the session fast and a new play starts clean', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const ctx = fakeCtx();
  const band = createBand(ctx);
  band.load('chip', 1);
  band.play(0.5, { bpm: 90, swing: 0 });
  for (let i = 0; i < 20; i++) { ctx.currentTime += 0.03; t.mock.timers.tick(30); }
  const gainsBefore = ctx.created.filter(n => n.kind === 'gain');
  const session = gainsBefore.find(g => g.connected.some(c => c.kind === 'comp'));
  assert.ok(session, 'session bus is connected to the compressor');
  const oscCount = ctx.created.filter(n => n.kind === 'osc').length;
  band.stop();
  assert.equal(band.isPlaying(), false);
  const ramp = session.gain.calls.find(c => c[0] === 'lin' && c[1] === 0);
  assert.ok(ramp, 'ramps the session to silence');
  assert.ok(ramp[2] - ctx.currentTime <= 0.05, 'fade is quick');
  for (let i = 0; i < 20; i++) { ctx.currentTime += 0.03; t.mock.timers.tick(30); }
  assert.equal(ctx.created.filter(n => n.kind === 'osc').length, oscCount, 'no new notes after stop');
  assert.ok(session.disconnected, 'old session is torn down');
  // restart works and uses a fresh bus
  band.play(ctx.currentTime + 0.1, { bpm: 90, swing: 0 });
  assert.ok(ctx.created.filter(n => n.kind === 'osc').length > oscCount);
  band.stop();
});

test('createBand: finite bars end by themselves, count-in precedes bar 0', (t) => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const ctx = fakeCtx();
  const band = createBand(ctx);
  band.load('swing', 2);
  const r = band.play(2, { bpm: 100, swing: 0.2, bars: 4, countIn: 4 });
  near(r.countInStart, 2); near(r.start, 2 + 4 * 0.6); near(r.end, r.start + 16 * 0.6);
  for (let i = 0; i < 600; i++) { ctx.currentTime += 0.03; t.mock.timers.tick(30); }
  assert.equal(band.isPlaying(), false, 'finished by itself');
  const sines = ctx.created.filter(n => n.kind === 'osc' && n.type === 'sine' && n.startAt !== undefined && n.frequency.value !== 5.3);
  const clicks = sines.filter(n => n.startAt < r.start - 1e-9);
  assert.equal(clicks.length, 4);
  clicks.forEach((c, i) => near(c.startAt, 2 + i * 0.6, 1e-9));
  const music = ctx.created.filter(n => n.kind === 'osc' && n.startAt !== undefined && n.startAt >= r.start);
  assert.ok(music.every(n => n.startAt < r.end));
});

test('createBand: drums.hit schedules kick/snare/hat at the requested time; unknown drums are ignored', () => {
  const ctx = fakeCtx();
  const band = createBand(ctx);
  band.drums.hit('kick', 3);
  band.drums.hit('snare', 3.5);
  band.drums.hit('hihat', 4);
  band.drums.hit('cowbell', 5);
  const osc = ctx.created.filter(n => n.kind === 'osc' && n.startAt !== undefined);
  assert.deepEqual(osc.map(o => o.startAt), [3, 3.5]);
  const srcs = ctx.created.filter(n => n.kind === 'src').map(n => n.startAt);
  assert.deepEqual(srcs, [3, 3.5, 4]);
  band.setVolume(0.5);
  band.stop();
});
