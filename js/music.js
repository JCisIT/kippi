// Kippi — createBand(audioCtx): original synthesized backing music + demo drums + count-in click.
// All sound is WebAudio oscillators / noise / filters / envelopes. No samples, no network, no dependencies.
//
//   const band = createBand(audioCtx);
//   band.load('swing', beatIndex);                 // style 'swing' | 'chip', optional loop index (wraps) or loop id
//   const run = band.play(startTime, {bpm, swing, bars, countIn});
//        -> {start, end, barDur, beatDur, countInStart, loop}   (audioCtx seconds)
//   band.stop();                                   // silent within ~30 ms, no click
//   band.setVolume(0..1);
//   band.drums.hit('kick'|'snare'|'hihat'|'openhat', time, vel = 1);   // demo drums (never in the backing)
//   band.countIn(startTime, {bpm, beats = 4});     // click track only; returns the time the music should start
//
// `swing`: off-beat 8th is delayed by swing * (one 8th), 0..0.33 (0.33 = triplet shuffle). See music-data.js.
// `bars`: number of MUSIC bars to play (default: loop forever until stop()). Count-in beats come before bar 0.

import {
  pickLoop, getLoops, STYLES, eventsInRange, countInClicks, midiToFreq,
  clampBpm, clampSwing, beatTime, warpBeat,
} from './music-data.js';

export { beatTime, warpBeat, eventsInRange, getLoops, pickLoop, STYLES } from './music-data.js';

const EPS = 0.0001;
const TRIM = 0.9;

// ------------------------------------------------------------------ envelopes
function envSustain(p, t, dur, a, peak, rel) {
  const aa = Math.min(a, dur * 0.5);
  p.setValueAtTime(EPS, t);
  p.linearRampToValueAtTime(peak, t + aa);
  p.setValueAtTime(peak, t + dur);
  p.exponentialRampToValueAtTime(EPS, t + dur + rel);
  return t + dur + rel;
}
function envPluck(p, t, dur, a, peak, endFrac, rel) {
  const aa = Math.min(a, dur * 0.5);
  p.setValueAtTime(EPS, t);
  p.linearRampToValueAtTime(peak, t + aa);
  p.exponentialRampToValueAtTime(Math.max(EPS, peak * endFrac), t + dur);
  p.exponentialRampToValueAtTime(EPS, t + dur + rel);
  return t + dur + rel;
}

// ------------------------------------------------------------------ waves (built once per context)
function makeWaves(ctx) {
  const w = {};
  const wave = (imag) => {
    const re = new Float32Array(imag.length);
    return ctx.createPeriodicWave(re, Float32Array.from(imag));
  };
  // clarinet: odd harmonics only
  w.clar = wave([0, 1, 0, 0.34, 0, 0.2, 0, 0.1, 0, 0.06, 0, 0.03]);
  // electric-piano-ish
  w.ep = wave([0, 1, 0.42, 0.14, 0.07, 0.03]);
  // pulse waves: duty d -> Fourier coefficients
  const pulse = (d) => {
    const N = 24, re = new Float32Array(N + 1), im = new Float32Array(N + 1);
    for (let n = 1; n <= N; n++) {
      re[n] = Math.sin(2 * Math.PI * n * d) / (n * Math.PI);
      im[n] = (1 - Math.cos(2 * Math.PI * n * d)) / (n * Math.PI);
    }
    return ctx.createPeriodicWave(re, im);
  };
  w.pulse125 = pulse(0.125);
  w.pulse25 = pulse(0.25);
  w.pulse50 = pulse(0.5);
  return w;
}

// ------------------------------------------------------------------ instruments
// Each: (S, t, dur, freq, vel) where S = {ctx, out, waves, vibrato(osc)}; every node is short-lived.
function osc(S, type, freq, t, wave) {
  const o = S.ctx.createOscillator();
  if (wave) o.setPeriodicWave(wave); else o.type = type;
  o.frequency.setValueAtTime(freq, t);
  return o;
}

const INST = {
  // upright-ish bass: sawtooth through a closing lowpass, plucked envelope
  bass(S, t, dur, f, v) {
    const o = osc(S, 'sawtooth', f, t), lp = S.ctx.createBiquadFilter(), g = S.ctx.createGain();
    lp.type = 'lowpass'; lp.Q.value = 1;
    lp.frequency.setValueAtTime(Math.min(2400, f * 9), t);
    lp.frequency.exponentialRampToValueAtTime(f * 2.4, t + Math.min(0.14, dur));
    o.connect(lp); lp.connect(g); g.connect(S.out);
    const end = envPluck(g.gain, t, dur, 0.006, 0.34 * v, 0.35, 0.06);
    o.start(t); o.stop(end + 0.02);
  },
  // chip triangle bass
  tri(S, t, dur, f, v) {
    const o = osc(S, 'triangle', f, t), g = S.ctx.createGain();
    o.connect(g); g.connect(S.out);
    const end = envSustain(g.gain, t, dur, 0.004, 0.42 * v, 0.02);
    o.start(t); o.stop(end + 0.02);
  },
  // electric-piano stab
  piano(S, t, dur, f, v) {
    const o = osc(S, null, f, t, S.waves.ep), g = S.ctx.createGain();
    o.connect(g); g.connect(S.out);
    const end = envPluck(g.gain, t, Math.max(dur, 0.2), 0.003, 0.12 * v, 0.08, 0.1);
    o.start(t); o.stop(end + 0.02);
  },
  // brass stab: saw + lowpass that opens then closes
  brass(S, t, dur, f, v) {
    const o = osc(S, 'sawtooth', f, t), lp = S.ctx.createBiquadFilter(), g = S.ctx.createGain();
    lp.type = 'lowpass'; lp.Q.value = 2;
    lp.frequency.setValueAtTime(700, t);
    lp.frequency.exponentialRampToValueAtTime(2600, t + 0.025);
    lp.frequency.exponentialRampToValueAtTime(1100, t + Math.max(0.06, dur));
    o.connect(lp); lp.connect(g); g.connect(S.out);
    const end = envSustain(g.gain, t, dur, 0.012, 0.085 * v, 0.05);
    o.start(t); o.stop(end + 0.02);
  },
  // clarinet-ish: odd-harmonic wave, soft attack, gentle scoop + vibrato
  clarinet(S, t, dur, f, v) {
    const o = osc(S, null, f, t, S.waves.clar), lp = S.ctx.createBiquadFilter(), g = S.ctx.createGain();
    o.frequency.setValueAtTime(f * 0.975, t);
    o.frequency.linearRampToValueAtTime(f, t + 0.045);
    lp.type = 'lowpass'; lp.frequency.value = 3400; lp.Q.value = 0.7;
    o.connect(lp); lp.connect(g); g.connect(S.out);
    S.vibrato(o);
    const end = envSustain(g.gain, t, dur, 0.03, 0.2 * v, 0.07);
    o.start(t); o.stop(end + 0.02);
  },
  // muted trumpet: bright saw, nasal peak around 1.2 kHz
  mute(S, t, dur, f, v) {
    const o = osc(S, 'sawtooth', f, t), lp = S.ctx.createBiquadFilter(), pk = S.ctx.createBiquadFilter(), g = S.ctx.createGain();
    o.frequency.setValueAtTime(f * 0.985, t);
    o.frequency.linearRampToValueAtTime(f, t + 0.03);
    lp.type = 'lowpass'; lp.Q.value = 0.8;
    lp.frequency.setValueAtTime(1500, t);
    lp.frequency.exponentialRampToValueAtTime(3000, t + 0.05);
    pk.type = 'peaking'; pk.frequency.value = 1250; pk.Q.value = 2.5; pk.gain.value = 7;
    o.connect(lp); lp.connect(pk); pk.connect(g); g.connect(S.out);
    S.vibrato(o);
    const end = envSustain(g.gain, t, dur, 0.014, 0.1 * v, 0.06);
    o.start(t); o.stop(end + 0.02);
  },
  pulse25(S, t, dur, f, v) { pulseNote(S, S.waves.pulse25, t, dur, f, 0.17 * v); },
  pulse50(S, t, dur, f, v) { pulseNote(S, S.waves.pulse50, t, dur, f, 0.13 * v); },
  arp(S, t, dur, f, v) { pulseNote(S, S.waves.pulse125, t, dur, f, 0.07 * v); },
};

function pulseNote(S, wave, t, dur, f, peak) {
  const o = osc(S, null, f, t, wave), g = S.ctx.createGain();
  o.connect(g); g.connect(S.out);
  const end = envSustain(g.gain, t, dur, 0.002, peak, 0.012);
  o.start(t); o.stop(end + 0.02);
}

// ------------------------------------------------------------------ drums + click
function noiseBuffer(ctx) {
  const n = Math.floor(ctx.sampleRate);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 22222; // deterministic white noise
  for (let i = 0; i < n; i++) { seed = (seed * 1664525 + 1013904223) >>> 0; d[i] = seed / 2147483648 - 1; }
  return buf;
}

function drumVoices(S) {
  const { ctx } = S;
  const noise = (t, dur, filterType, freq, q, peak, decayEnd) => {
    const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    src.buffer = S.noise();
    f.type = filterType; f.frequency.value = freq; f.Q.value = q;
    src.connect(f); f.connect(g); g.connect(S.out);
    g.gain.setValueAtTime(peak, t);
    g.gain.exponentialRampToValueAtTime(EPS, t + decayEnd);
    src.start(t, (t * 7.31) % 0.5);
    src.stop(t + dur);
  };
  return {
    kick(t, v) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(165, t);
      o.frequency.exponentialRampToValueAtTime(46, t + 0.12);
      o.connect(g); g.connect(S.out);
      g.gain.setValueAtTime(0.9 * v, t);
      g.gain.exponentialRampToValueAtTime(EPS, t + 0.4);
      o.start(t); o.stop(t + 0.42);
      noise(t, 0.03, 'lowpass', 2500, 0.7, 0.22 * v, 0.02); // beater click
    },
    snare(t, v) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'triangle';
      o.frequency.setValueAtTime(210, t);
      o.frequency.exponentialRampToValueAtTime(140, t + 0.1);
      o.connect(g); g.connect(S.out);
      g.gain.setValueAtTime(0.42 * v, t);
      g.gain.exponentialRampToValueAtTime(EPS, t + 0.12);
      o.start(t); o.stop(t + 0.14);
      noise(t, 0.2, 'bandpass', 2600, 0.6, 0.62 * v, 0.17);
    },
    hihat(t, v) { noise(t, 0.07, 'highpass', 7500, 0.7, 0.3 * v, 0.05); },
    openhat(t, v) { noise(t, 0.3, 'highpass', 6500, 0.7, 0.26 * v, 0.24); },
  };
}

const DRUM_ALIAS = { hat: 'hihat', hh: 'hihat', hihat: 'hihat', closedhat: 'hihat', openhat: 'openhat', ohat: 'openhat', kick: 'kick', bass: 'kick', snare: 'snare' };

// ------------------------------------------------------------------ band
export function createBand(audioCtx, opts = {}) {
  const ctx = audioCtx;
  const LOOKAHEAD = opts.lookahead ?? 0.25; // seconds scheduled ahead of ctx.currentTime
  const TICK_MS = opts.tickMs ?? 30;

  // master chain: session buses -> compressor -> soft clip -> volume -> destination
  const comp = ctx.createDynamicsCompressor();
  try {
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 6;
    comp.attack.value = 0.004; comp.release.value = 0.14;
  } catch (e) { /* older engines */ }
  const clip = ctx.createWaveShaper();
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / 1024) - 1, a = Math.abs(x);
    curve[i] = Math.sign(x) * (a < 0.6 ? a : 0.6 + 0.4 * Math.tanh((a - 0.6) / 0.4));
  }
  clip.curve = curve;
  const master = ctx.createGain();
  let volume = 0.8;
  master.gain.value = volume * TRIM;
  comp.connect(clip); clip.connect(master); master.connect(ctx.destination);

  const waves = makeWaves(ctx);
  let noiseBuf = null;
  const getNoise = () => noiseBuf || (noiseBuf = noiseBuffer(ctx));

  // A "session" is the gain every voice of one play() hangs on; stop() fades it out and drops it, so
  // anything already scheduled ahead is silenced instantly while the next play() starts clean.
  let session = null;
  function getSession() {
    if (session) return session;
    const out = ctx.createGain();
    out.connect(comp);
    const s = { out, lfo: null, lfoGain: null };
    s.S = {
      ctx, out, waves, noise: getNoise,
      vibrato(o) { // shared vibrato LFO -> this note's detune
        if (!s.lfo) {
          s.lfo = ctx.createOscillator(); s.lfoGain = ctx.createGain();
          s.lfo.frequency.value = 5.3; s.lfoGain.gain.value = 9; // cents
          s.lfo.connect(s.lfoGain); s.lfo.start();
        }
        s.lfoGain.connect(o.detune);
        o.onended = () => { try { s.lfoGain.disconnect(o.detune); } catch (e) { /* already gone */ } };
      },
    };
    s.drums = drumVoices(s.S);
    session = s;
    return s;
  }

  let loop = pickLoop('swing', 0);
  let timer = null;
  let run = null;

  function clearTimer() { if (timer !== null) { clearInterval(timer); timer = null; } }

  function startEvent(s, ev, now) {
    const t = Math.max(ev.time, now);
    const fn = INST[ev.inst];
    if (!fn) return;
    fn(s.S, t, Math.max(0.04, ev.dur), midiToFreq(ev.midi), ev.vel);
  }

  function pump() {
    if (!run) return;
    const now = ctx.currentTime;
    const horizon = now + LOOKAHEAD;
    if (horizon > run.cursor) {
      const evs = eventsInRange(run.loop, {
        bpm: run.bpm, swing: run.swing, start: run.start, from: run.cursor, to: horizon, bars: run.bars,
      });
      const s = getSession();
      for (const ev of evs) {
        if (ev.time < now - 0.04) continue; // missed (tab was throttled): skip rather than smear
        startEvent(s, ev, now);
      }
      run.cursor = horizon;
    }
    if (run.cursor >= run.end) { clearTimer(); run = null; }
  }

  function fadeOut(s) {
    const now = ctx.currentTime;
    const p = s.out.gain;
    try {
      p.cancelScheduledValues(now);
      p.setValueAtTime(p.value, now);
      p.linearRampToValueAtTime(0, now + 0.03);
    } catch (e) { p.value = 0; }
    setTimeout(() => {
      try { if (s.lfo) s.lfo.stop(); } catch (e) { /* not started */ }
      try { s.out.disconnect(); } catch (e) { /* already gone */ }
    }, 150);
  }

  const band = {
    /** Choose a style and (optionally) one of its loops by index (wraps) or id. Returns {id,name,style,bars}. */
    load(style, which = 0) {
      loop = pickLoop(style, which);
      return { id: loop.id, name: loop.name, style: loop.style, bars: loop.bars };
    },

    /** List loops of a style: [{id,name,style,bars}]. */
    loops(style) { return getLoops(style).map(l => ({ id: l.id, name: l.name, style: l.style, bars: l.bars })); },

    play(startTime, o = {}) {
      band.stop();
      const bpm = clampBpm(o.bpm);
      const swing = clampSwing(o.swing);
      const bars = o.bars > 0 ? o.bars : Infinity;
      const beatDur = 60 / bpm;
      const now = ctx.currentTime;
      if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume().catch(() => {}); } catch (e) { /* ignore */ } }
      const t0 = Number.isFinite(startTime) ? startTime : now + 0.1;
      const ci = o.countIn > 0 ? Math.round(o.countIn) : 0;
      const start = t0 + ci * beatDur;
      const s = getSession();
      if (ci) for (const c of countInClicks(t0, { bpm, beats: ci })) clickAt(s, c.time, c.accent);
      // cursor starts at the music start: nothing is ever scheduled before bar 0
      run = { loop, bpm, swing, bars, start, cursor: start, end: start + bars * 4 * beatDur };
      pump();
      if (run) timer = setInterval(pump, TICK_MS);
      return {
        start, end: run ? run.end : start + bars * 4 * beatDur, countInStart: t0, barDur: 4 * beatDur, beatDur,
        loop: { id: loop.id, name: loop.name, style: loop.style, bars: loop.bars },
      };
    },

    /** Silence everything (backing, scheduled-ahead notes, drums, clicks) within ~30 ms, no click. */
    stop() {
      clearTimer();
      run = null;
      if (session) { const s = session; session = null; fadeOut(s); }
    },

    isPlaying() { return run !== null; },

    setVolume(v) {
      volume = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
      try { master.gain.setTargetAtTime(volume * TRIM, ctx.currentTime, 0.015); } catch (e) { master.gain.value = volume * TRIM; }
    },

    /** Count-in click only. Returns the time the music should start (startTime + beats * beat). */
    countIn(startTime, o = {}) {
      const bpm = clampBpm(o.bpm);
      const beats = o.beats > 0 ? Math.round(o.beats) : 4;
      const t0 = Number.isFinite(startTime) ? startTime : ctx.currentTime + 0.1;
      const s = getSession();
      for (const c of countInClicks(t0, { bpm, beats })) clickAt(s, c.time, c.accent);
      return t0 + beats * 60 / bpm;
    },

    drums: {
      hit(drum, time, vel = 1) {
        const name = DRUM_ALIAS[String(drum).toLowerCase()];
        if (!name) return;
        const t = Math.max(Number.isFinite(time) ? time : 0, ctx.currentTime);
        getSession().drums[name](t, Math.min(1.2, Math.max(0, vel)));
      },
    },
  };

  function clickAt(s, t, accent) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(accent ? 1760 : 1175, t);
    o.connect(g); g.connect(s.S.out);
    g.gain.setValueAtTime(EPS, t);
    g.gain.linearRampToValueAtTime(accent ? 0.55 : 0.4, t + 0.002);
    g.gain.exponentialRampToValueAtTime(EPS, t + 0.06);
    o.start(t); o.stop(t + 0.08);
  }

  return band;
}
