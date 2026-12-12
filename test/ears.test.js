import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  createOnsetDetector,
  createClockMap,
  isSuppressed,
  estimateLatency,
  workletSource,
  createEars,
  WORKLET_NAME,
} from '../js/ears.js';

const SR = 44100;

// ---------- synthetic signals ----------
function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
// roughly gaussian noise with the given RMS
function noise(len, rms, seed = 1) {
  const r = rng(seed);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) out[i] = (r() + r() + r() + r() - 2) * Math.sqrt(3) * rms; // sum of 4 uniforms: var 1/3
  return out;
}
// add a drum-ish hit: decaying noise + 900 Hz tone, starting at `at` seconds
function addClick(sig, at, amp = 0.4, decay = 0.012, sr = SR) {
  const start = Math.round(at * sr);
  const r = rng(Math.round(at * 1000) + 7);
  for (let i = 0; i < sr * 0.15 && start + i < sig.length; i++) {
    const t = i / sr;
    const env = Math.exp(-t / decay);
    sig[start + i] += amp * env * (0.6 * Math.sin(2 * Math.PI * 900 * t) + 0.8 * (r() * 2 - 1));
  }
  return sig;
}
function detectAll(sig, chunk, opts = {}, startTime) {
  const det = createOnsetDetector({ sampleRate: SR, ...opts });
  const out = [];
  for (let i = 0; i < sig.length; i += chunk) out.push(...det.push(sig.subarray(i, Math.min(sig.length, i + chunk)), startTime === undefined ? undefined : startTime + i / SR));
  out.push(...det.flush());
  return out;
}
const near = (a, b, tolMs, msg) => assert.ok(Math.abs(a - b) * 1000 <= tolMs, `${msg || ''} ${a} vs ${b} (${((a - b) * 1000).toFixed(2)} ms)`);

// ---------- onset detector ----------
test('finds every click in room noise, with accurate times', () => {
  const sig = noise(SR * 6, 0.01, 3);
  const at = [0.5, 0.95, 1.4, 1.9, 2.3, 3.0, 3.25, 4.1, 5.0];
  for (const t of at) addClick(sig, t);
  const on = detectAll(sig, 128);
  assert.equal(on.length, at.length, JSON.stringify(on.map((o) => o.time.toFixed(3))));
  on.forEach((o, i) => near(o.time, at[i], 5, 'click ' + i));
});

test('quiet room noise alone gives no onsets (10 s, slow swell, many seeds)', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const sig = noise(SR * 10, 0.01, seed);
    for (let i = 0; i < sig.length; i++) sig[i] *= 1 + 0.5 * Math.sin((2 * Math.PI * 0.3 * i) / SR); // breathing 0.5x-1.5x
    assert.equal(detectAll(sig, 128).length, 0, 'seed ' + seed);
  }
});

test('steady loud background (e.g. music) is not a hit; a hit on top of it is', () => {
  const sig = noise(SR * 4, 0.08, 9);
  for (let i = 0; i < sig.length; i++) sig[i] += 0.05 * Math.sin((2 * Math.PI * 220 * i) / SR);
  addClick(sig, 2.0, 0.9, 0.02);
  const on = detectAll(sig, 128);
  assert.equal(on.length, 1, JSON.stringify(on));
  near(on[0].time, 2.0, 6);
});

test('refractory: second click 40 ms later is swallowed, 120 ms later is found', () => {
  const sig = noise(SR * 3, 0.005, 2);
  addClick(sig, 0.5);
  addClick(sig, 0.54);
  addClick(sig, 1.5);
  addClick(sig, 1.62);
  const on = detectAll(sig, 128);
  assert.equal(on.length, 3, JSON.stringify(on.map((o) => o.time.toFixed(3))));
  near(on[0].time, 0.5, 5);
  near(on[1].time, 1.5, 5);
  near(on[2].time, 1.62, 6);
});

test('16th notes at 130 bpm (115 ms apart) are all found', () => {
  const sig = noise(SR * 3, 0.006, 4);
  const step = 60 / 130 / 4;
  const at = [];
  for (let i = 0; i < 16; i++) at.push(0.4 + i * step);
  at.forEach((t) => addClick(sig, t, 0.35, 0.01));
  const on = detectAll(sig, 128);
  assert.equal(on.length, 16);
  on.forEach((o, i) => near(o.time, at[i], 6, 'hit ' + i));
});

test('result does not depend on how the audio is chunked', () => {
  const sig = noise(SR * 4, 0.01, 11);
  [0.6, 1.3, 1.31 + 0.2, 2.9].forEach((t) => addClick(sig, t));
  const ref = detectAll(sig, 128).map((o) => o.time);
  assert.equal(ref.length, 4);
  for (const chunk of [1, 37, 100, 512, 1000, 4096]) {
    const got = detectAll(sig, chunk).map((o) => o.time);
    assert.equal(got.length, ref.length, 'chunk ' + chunk);
    got.forEach((t, i) => assert.ok(Math.abs(t - ref[i]) < 1e-9, 'chunk ' + chunk + ' hit ' + i)); // same hop, same sample
  }
});

test('startTime maps the stream into audioCtx time', () => {
  const sig = noise(SR * 2, 0.005, 5);
  addClick(sig, 1.0);
  const on = detectAll(sig, 512, {}, 100.0);
  assert.equal(on.length, 1);
  near(on[0].time, 101.0, 6);
});

test('very quiet taps are ignored, sensitivity brings them in', () => {
  const quiet = () => {
    const s = noise(SR * 2, 0.0003, 6);
    addClick(s, 1.0, 0.004, 0.01);
    return s;
  };
  assert.equal(detectAll(quiet(), 128).length, 0);
  assert.equal(detectAll(quiet(), 128, { sensitivity: 4 }).length, 1);
});

test('low rumble (a footstep thump at 30 Hz) is mostly filtered out', () => {
  const sig = noise(SR * 3, 0.004, 8);
  for (let i = 0; i < SR * 0.2; i++) sig[Math.round(1.0 * SR) + i] += 0.03 * Math.sin((2 * Math.PI * 30 * i) / SR) * Math.exp(-i / (SR * 0.05));
  assert.equal(detectAll(sig, 128).length, 0);
});

test('level and ratio reflect hit strength', () => {
  const sig = noise(SR * 3, 0.004, 12);
  addClick(sig, 0.5, 0.05, 0.01);
  addClick(sig, 1.5, 0.6, 0.01);
  const on = detectAll(sig, 128);
  assert.equal(on.length, 2);
  assert.ok(on[1].level > on[0].level * 4);
  assert.ok(on[1].ratio > on[0].ratio * 4);
  assert.ok(on[0].ratio >= 1);
});

test('digital silence then a click', () => {
  const sig = new Float32Array(SR * 2);
  addClick(sig, 1.0, 0.3);
  const on = detectAll(sig, 256);
  assert.equal(on.length, 1);
  near(on[0].time, 1.0, 5);
});

test('works at 48 kHz too', () => {
  const sr = 48000;
  const sig = noise(sr * 2, 0.008, 13);
  addClick(sig, 0.7, 0.4, 0.012, sr);
  const det = createOnsetDetector({ sampleRate: sr });
  const on = [...det.push(sig), ...det.flush()];
  assert.equal(on.length, 1);
  near(on[0].time, 0.7, 5);
});

// ---------- clock map ----------
test('clock map: constant callback delay is recovered, jitter is ignored', () => {
  const cm = createClockMap(SR);
  const N = 512;
  let worst = 0;
  for (let k = 0; k < 200; k++) {
    const trueStart = (k * N) / SR;
    const jitter = k % 7 === 3 ? 0.012 : 0; // an occasionally late callback
    const now = trueStart + N / SR + 0.002 + jitter; // callback fires 2 ms after buffer end
    const t = cm.observe(now, N);
    if (k > 10) worst = Math.max(worst, Math.abs(t - (trueStart + 0.002)));
  }
  assert.ok(worst < 1e-9, 'worst error ' + worst);
});

// ---------- playback suppression ----------
test('isSuppressed: hard ignore, soft down-weight, latency shift, outside windows', () => {
  const hard = [{ time: 10, preMs: 15, postMs: 100, factor: Infinity }];
  assert.equal(isSuppressed({ time: 10.05, ratio: 99 }, hard), true);
  assert.equal(isSuppressed({ time: 9.99, ratio: 99 }, hard), true); // inside the 15 ms pre-window
  assert.equal(isSuppressed({ time: 9.97, ratio: 99 }, hard), false);
  assert.equal(isSuppressed({ time: 10.2, ratio: 99 }, hard), false);
  const soft = [{ time: 10, preMs: 15, postMs: 100, factor: 4 }];
  assert.equal(isSuppressed({ time: 10.03, ratio: 2 }, soft), true);
  assert.equal(isSuppressed({ time: 10.03, ratio: 5 }, soft), false);
  // sound arrives 40 ms late at the mic
  assert.equal(isSuppressed({ time: 10.2, ratio: 1 }, hard, 150), true);
  assert.equal(isSuppressed({ time: 10.03, ratio: 1 }, hard, 150), false); // too early to be this event's sound
  assert.equal(isSuppressed({ time: 10.2, ratio: 1 }, hard, 0), false);
  assert.equal(isSuppressed({ time: 10.03, ratio: 1 }, []), false);
  // taps have ratio Infinity and are never suppressed by soft windows
  assert.equal(isSuppressed({ time: 10.03, ratio: Infinity }, soft), false);
});

// ---------- latency estimation ----------
test('estimateLatency: median of the first onset after each click', () => {
  const clicks = [1, 1.5, 2, 2.5, 3, 3.5];
  const heard = clicks.map((c, i) => c + 0.045 + (i % 2 ? 0.002 : -0.002));
  const r = estimateLatency(clicks, heard);
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.latencyMs - 45) <= 2.1, String(r.latencyMs));
  assert.equal(r.matched, 6);
});

test('estimateLatency: stray hits are rejected, too few matches fail', () => {
  const clicks = [1, 1.5, 2, 2.5, 3, 3.5];
  const heard = clicks.map((c) => c + 0.05);
  heard.push(1.51); // a stray hit just after click 2's start (click 2 echo is later)
  const r = estimateLatency(clicks, heard);
  assert.equal(r.ok, true);
  assert.ok(Math.abs(r.latencyMs - 50) <= 12, String(r.latencyMs));
  const few = estimateLatency(clicks, [1.05, 1.55]);
  assert.equal(few.ok, false);
  assert.equal(few.latencyMs, null);
  assert.equal(estimateLatency(clicks, []).ok, false);
  // onset before any click (nothing to do with the clicks)
  assert.equal(estimateLatency(clicks, [0.2, 0.3, 0.4]).ok, false);
});

// ---------- the worklet source, run in a node VM with the worklet globals ----------
function runWorklet(extra = {}) {
  const posted = [];
  const registry = {};
  class AudioWorkletProcessor {
    constructor() {
      this.port = { postMessage: (m) => posted.push(m), onmessage: null };
    }
  }
  const ctx = vm.createContext({
    AudioWorkletProcessor,
    registerProcessor: (name, cls) => (registry[name] = cls),
    sampleRate: SR,
    currentFrame: 0,
    Object,
    Math,
    Float32Array,
    ...extra,
  });
  vm.runInContext(workletSource(), ctx);
  return { ctx, posted, registry };
}

test('worklet source registers a processor and finds clicks using currentFrame for time', () => {
  const { ctx, posted, registry } = runWorklet();
  const Proc = registry[WORKLET_NAME];
  assert.ok(Proc, 'processor registered');
  const p = new Proc({ processorOptions: { sensitivity: 1 } });
  const sig = noise(SR * 3, 0.008, 21);
  const startFrame = 100000; // the context has been running a while
  [0.8, 1.6, 2.2].forEach((t) => addClick(sig, t));
  for (let i = 0; i + 128 <= sig.length; i += 128) {
    ctx.currentFrame = startFrame + i;
    assert.equal(p.process([[sig.subarray(i, i + 128)]], [[new Float32Array(128)]], {}), true);
  }
  const onsets = posted.filter((m) => m.type === 'onset');
  assert.equal(onsets.length, 3);
  [0.8, 1.6, 2.2].forEach((t, i) => near(onsets[i].time, startFrame / SR + t, 6, 'onset ' + i));
  assert.ok(posted.some((m) => m.type === 'level'));
  // a no-input call must not throw and must keep the node alive
  assert.equal(p.process([[]], [[]], {}), true);
  assert.equal(p.process([], [], {}), true);
  // configure over the port
  p.port.onmessage({ data: { sensitivity: 3 } });
});

// ---------- createEars with a fake audio context (ScriptProcessor path) ----------
function makeFakeCtx() {
  const ctx = {
    sampleRate: SR,
    currentTime: 0,
    state: 'running',
    destination: { name: 'dest' },
    started: [], // times the app scheduled buffer sources
    resume: () => Promise.resolve(),
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createScriptProcessor(size) {
      const n = { size, onaudioprocess: null, connect() {}, disconnect() {} };
      ctx.sp = n;
      return n;
    },
    createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
    createBuffer: (ch, len, sr) => {
      const data = new Float32Array(len);
      return { length: len, sampleRate: sr, getChannelData: () => data };
    },
    createBufferSource() {
      const s = {
        buffer: null,
        connect() {},
        start(t) {
          ctx.started.push(t);
        },
      };
      return s;
    },
  };
  return ctx;
}
// Pumps `seconds` of microphone audio into the ears' ScriptProcessor and advances the clock.
function makePump(ctx, sigFn) {
  let pos = 0; // samples delivered
  return (seconds) => {
    const N = 512;
    const blocks = Math.round((seconds * SR) / N);
    for (let b = 0; b < blocks; b++) {
      const data = new Float32Array(N);
      for (let i = 0; i < N; i++) data[i] = sigFn((pos + i) / SR);
      pos += N;
      ctx.currentTime = pos / SR; // callback fires right when the buffer is complete
      ctx.sp.onaudioprocess({ inputBuffer: { getChannelData: () => data } });
    }
  };
}
function fakeStream() {
  const s = { stopped: 0, getTracks: () => [{ stop: () => s.stopped++ }] };
  return s;
}

test('start(): mic constraints, script-processor path, hits arrive with the right times, stop() releases the mic', async () => {
  const ctx = makeFakeCtx();
  const stream = fakeStream();
  let asked = null;
  const ears = createEars(ctx, {
    forceScriptProcessor: true,
    getUserMedia: async (c) => {
      asked = c;
      return stream;
    },
  });
  await ears.start();
  assert.equal(ears.running, true);
  assert.equal(ears.mode, 'script');
  assert.equal(asked.audio.echoCancellation, false);
  assert.equal(asked.audio.noiseSuppression, false);
  assert.equal(asked.audio.autoGainControl, false);
  await ears.start(); // idempotent

  const sigNoise = noise(SR * 20, 0.006, 31);
  const clicks = new Float32Array(SR * 20);
  const at = [1.0, 1.5, 2.0, 2.2];
  at.forEach((t) => addClick(clicks, t));
  const pump = makePump(ctx, (t) => {
    const i = Math.round(t * SR);
    return sigNoise[i] + clicks[i];
  });
  const got = [];
  const off = ears.onHit((t, info) => got.push({ t, info }));
  pump(3);
  assert.equal(got.length, 4);
  got.forEach((g, i) => {
    near(g.t, at[i], 8, 'hit ' + i);
    assert.equal(g.info.source, 'mic');
  });
  off();
  pump(0.5);
  assert.equal(got.length, 4);
  assert.ok(ears.getLevel() >= 0);

  ears.stop();
  assert.equal(ears.running, false);
  assert.equal(stream.stopped, 1);
});

test('start(): rejects cleanly when the mic is refused, and can be retried', async () => {
  const ctx = makeFakeCtx();
  let calls = 0;
  const ears = createEars(ctx, {
    forceScriptProcessor: true,
    getUserMedia: async () => {
      if (calls++ === 0) throw new Error('NotAllowedError');
      return fakeStream();
    },
  });
  await assert.rejects(ears.start(), /NotAllowedError/);
  assert.equal(ears.running, false);
  await ears.start();
  assert.equal(ears.running, true);
  ears.stop();
});

test('start(): no getUserMedia at all rejects with a readable error', async () => {
  const ctx = makeFakeCtx();
  const saved = globalThis.navigator;
  try {
    Object.defineProperty(globalThis, 'navigator', { value: undefined, configurable: true });
  } catch (e) {
    /* some node versions make navigator read-only; the check below still holds */
  }
  const ears = createEars(ctx, { forceScriptProcessor: true });
  await assert.rejects(ears.start(), /Microphone/);
  if (saved !== undefined) Object.defineProperty(globalThis, 'navigator', { value: saved, configurable: true });
});

test('tapHit feeds the same onHit path', async () => {
  const ctx = makeFakeCtx();
  ctx.currentTime = 12.5;
  const ears = createEars(ctx, { forceScriptProcessor: true, getUserMedia: async () => fakeStream() });
  const got = [];
  ears.onHit((t, info) => got.push([t, info.source]));
  ears.tapHit(3.25);
  ears.tapHit(); // defaults to now
  assert.deepEqual(got, [
    [3.25, 'tap'],
    [12.5, 'tap'],
  ]);
  // a throwing listener does not break the others
  const origErr = console.error;
  console.error = () => {};
  ears.onHit(() => {
    throw new Error('boom');
  });
  ears.onHit((t) => got.push([t, 'after']));
  ears.tapHit(4);
  console.error = origErr;
  assert.deepEqual(got[got.length - 1], [4, 'after']);
});

test('markPlayback: hard ignore drops the speaker click, soft window lets a real hit through', async () => {
  const ctx = makeFakeCtx();
  const ears = createEars(ctx, { forceScriptProcessor: true, getUserMedia: async () => fakeStream() });
  await ears.start();
  const sigNoise = noise(SR * 12, 0.004, 41);
  const clicks = new Float32Array(SR * 12);
  addClick(clicks, 1.0, 0.04); // weak: speaker bleed, ignored
  addClick(clicks, 2.0, 0.04); // weak but NOT marked: counted
  addClick(clicks, 3.0, 0.7); // strong stick hit on a marked beat: still counted
  addClick(clicks, 4.0, 0.7); // strong but hard-ignored (demo drum): dropped
  const pump = makePump(ctx, (t) => sigNoise[Math.round(t * SR)] + clicks[Math.round(t * SR)]);
  const got = [];
  ears.onHit((t) => got.push(t));
  ears.markPlayback([1.0, 3.0]); // soft (default)
  ears.markPlayback(4.0, { factor: Infinity });
  pump(5);
  assert.equal(got.length, 2, JSON.stringify(got));
  near(got[0], 2.0, 8);
  near(got[1], 3.0, 8);
});

test('calibrate(): measures the speaker->mic round trip from played clicks', async () => {
  const TRUE_LATENCY = 0.037;
  for (const lat of [0.037, 0.12]) {
    const ctx = makeFakeCtx();
    const sigNoise = noise(SR * 30, 0.005, 51);
    // the mic hears every click the app scheduled, `lat` seconds later; plus one stray hit from the room
    const micAt = (t) => {
      let v = sigNoise[Math.round(t * SR)];
      for (const c of ctx.started) {
        const dt = t - c - lat;
        if (dt >= 0 && dt < 0.08) v += 0.5 * Math.exp(-dt / 0.008) * Math.sin(2 * Math.PI * 1500 * dt + 1) + 0.3 * Math.exp(-dt / 0.006) * (((Math.round(t * SR) * 2654435761) >>> 0) / 4294967296 - 0.5);
      }
      return v;
    };
    const pump = makePump(ctx, micAt);
    const ears = createEars(ctx, {
      forceScriptProcessor: true,
      getUserMedia: async () => fakeStream(),
      wait: async (ms) => pump(ms / 1000),
    });
    const hits = [];
    ears.onHit((t) => hits.push(t));
    const ms = await ears.calibrate();
    assert.ok(Math.abs(ms - lat * 1000) <= 8, `latency ${ms} vs ${lat * 1000}`);
    assert.equal(ears.getLatencyMs(), ms);
    assert.equal(ctx.started.length, 6);
    assert.equal(hits.length, 0, 'calibration clicks must not leak into onHit');
    ears.stop();
  }
  assert.ok(TRUE_LATENCY > 0);
});

test('calibrate(): rejects when the clicks are not heard (headphones, muted)', async () => {
  const ctx = makeFakeCtx();
  const sigNoise = noise(SR * 30, 0.004, 52);
  const pump = makePump(ctx, (t) => sigNoise[Math.round(t * SR)]);
  const ears = createEars(ctx, {
    forceScriptProcessor: true,
    getUserMedia: async () => fakeStream(),
    wait: async (ms) => pump(ms / 1000),
  });
  await assert.rejects(ears.calibrate(), (e) => e.code === 'no-clicks-heard');
  assert.equal(ears.getLatencyMs(), 0);
  // ears still work afterwards (calibrating flag is released)
  const got = [];
  ears.onHit((t) => got.push(t));
  ears.tapHit(1);
  assert.equal(got.length, 1);
});

test('calibrated latency shifts the own-playback windows; setLatencyMs works', async () => {
  const ctx = makeFakeCtx();
  const ears = createEars(ctx, { forceScriptProcessor: true, getUserMedia: async () => fakeStream() });
  ears.setLatencyMs(150);
  assert.equal(ears.getLatencyMs(), 150);
  ears.setLatencyMs(-5);
  ears.setLatencyMs(NaN);
  assert.equal(ears.getLatencyMs(), 150);
  await ears.start();
  const sigNoise = noise(SR * 6, 0.004, 61);
  const clicks = new Float32Array(SR * 6);
  addClick(clicks, 2.15, 0.04); // speaker event at t=2.0 heard 150 ms later
  const pump = makePump(ctx, (t) => sigNoise[Math.round(t * SR)] + clicks[Math.round(t * SR)]);
  const got = [];
  ears.onHit((t) => got.push(t));
  ears.markPlayback(2.0, { factor: Infinity });
  pump(4);
  assert.equal(got.length, 0);
  ears.clearPlayback();
  const ctx2 = makeFakeCtx();
  const ears2 = createEars(ctx2, { forceScriptProcessor: true, getUserMedia: async () => fakeStream() });
  await ears2.start();
  const pump2 = makePump(ctx2, (t) => sigNoise[Math.round(t * SR)] + clicks[Math.round(t * SR)]);
  const got2 = [];
  ears2.onHit((t) => got2.push(t));
  ears2.markPlayback(2.0, { factor: Infinity }); // latency unknown (0): window ends at 2.1, the 2.15 click is NOT covered
  pump2(4);
  assert.equal(got2.length, 1);
});

test('a late permission grant releases only the cancelled stream', async () => {
  const old = fakeStream();
  const current = fakeStream();
  let grant;
  const pending = new Promise(resolve => { grant = resolve; });
  let calls = 0;
  const ears = createEars(makeFakeCtx(), {
    forceScriptProcessor: true,
    getUserMedia: () => ++calls === 1 ? pending : current,
  });
  const first = ears.start();
  ears.stop();
  await ears.start();
  grant(old);
  await assert.rejects(first, /cancelled/);
  assert.equal(old.stopped, 1);
  assert.equal(current.stopped, 0);
  assert.equal(ears.running, true);
  ears.stop();
});

test('an externally ended microphone clears listening state and permits retry', async () => {
  let ended;
  let notices = 0;
  const track = { stop() {}, addEventListener(type, cb) { if (type === 'ended') ended = cb; } };
  const ears = createEars(makeFakeCtx(), {
    forceScriptProcessor: true,
    getUserMedia: async () => ({ getTracks: () => [track] }),
    onEnded: () => notices++,
  });
  await ears.start();
  ended();
  assert.equal(ears.running, false);
  assert.equal(notices, 1);
  await ears.start();
  assert.equal(ears.running, true);
  ears.stop();
});
