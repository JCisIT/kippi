// Kippi: ears. Listens to the real drum through the iPad mic and reports hit times in audioCtx seconds.
//
// Contract (SPEC.md):  createEars(audioCtx) -> { start():Promise, stop(), onHit(cb(time)), calibrate():Promise<latencyMs>, tapHit(time) }
// Extras (optional, they do not change the contract):
//   onHit(cb) returns an unsubscribe function; cb gets (time, info) with info = {source:'mic'|'tap', level, ratio}
//   markPlayback(times, opts) / clearPlayback()   tell the ears when the APP is making noise (see below)
//   setSensitivity(x), getLatencyMs(), setLatencyMs(ms), getLevel(), running, mode
//
// TIMES. A mic hit is reported as the audioCtx time at which the sound reached the mic INPUT stream.
// Hardware latency (speaker out + air + mic in) is NOT removed here; calibrate() measures that round
// trip and the app hands it to scoreTake({latencyMs}). tapHit(time) is passed through unchanged (a touch
// has no mic latency), so score taps with latencyMs: 0 (check info.source if a take can mix both).
//
// DETECTION. Pure functions below take Float32Array frames (testable in node):
//   createOnsetDetector(opts).push(samples, startTime) -> [{time, level, ratio}]
//     high-pass (kills rumble/footsteps) -> RMS per ~3 ms hop -> an onset is a hop that is
//     (a) above an adaptive threshold (slow noise-floor tracker x3.5, or an absolute minimum),
//     (b) >= 2.2x louder than the quietest of the previous 3 hops (a real attack, not steady noise or music),
//     (c) >= 80 ms after the previous onset (refractory). Onset time is back-dated to where the attack
//     starts inside the hop, and the peak of the next few hops is used for `level`/`ratio`.
//   createClockMap(sampleRate) maps audio-callback buffers to audioCtx time (ScriptProcessor fallback).
//   isSuppressed(onset, windows, latencyMs), estimateLatency(clickTimes, onsets), workletSource().
//
// RUNTIME. AudioWorklet (inlined as a Blob URL, so no extra file) when available, else ScriptProcessor.
// The worklet runs the very same createOnsetDetector (its source text is embedded via Function#toString),
// so there is exactly one implementation.
//
// OWN PLAYBACK. The mic hears the speaker. Two defences: (1) calibrate() plays clicks and the threshold
// adapts to steady sound, since only sudden rises count; (2) markPlayback(times) registers speaker events
// (backing-track accents, demo drums, count-in clicks). Mic onsets near them (shifted by the calibrated
// latency) are dropped when `factor` is Infinity, or DOWN-WEIGHTED by default: they only count if they are
// `factor` (default 4) times above the detection threshold, so a real stick hit that lands on the beat
// still gets through while a quiet speaker bleed does not. Use {factor: Infinity} for the demo drums.

// ---------------------------------------------------------------------------------------------
// Onset detector. MUST stay self-contained (no outside references): it is embedded in the worklet.
// ---------------------------------------------------------------------------------------------
export function createOnsetDetector(options) {
  const opt = {
    sampleRate: 44100,
    hopMs: 3, // analysis hop
    refractoryMs: 80, // no new onset this soon after the last one
    hpHz: 150, // one-pole high-pass corner
    riseRatio: 2.2, // hop must be this much louder than the quietest of the previous 3 hops
    floorRatio: 3.5, // ... and this much above the tracked noise floor
    minRms: 0.004, // ... and above this absolute level (post high-pass RMS, full scale = 1)
    peakHops: 3, // keep measuring the peak this many hops after the trigger
    sensitivity: 1, // >1 = more sensitive (lowers the thresholds)
  };
  if (options) for (const k in options) if (options[k] !== undefined && k in opt) opt[k] = options[k];
  const sr = opt.sampleRate;
  const hop = Math.max(16, Math.round((sr * opt.hopMs) / 1000));
  const refractory = Math.round((sr * opt.refractoryMs) / 1000);
  const hpA = 1 / (1 + (2 * Math.PI * opt.hpHz) / sr);
  const buf = new Float32Array(hop);
  let fill = 0;
  let n = 0; // samples consumed so far
  let x1 = 0;
  let y1 = 0;
  let h1 = 0;
  let h2 = 0;
  let h3 = 0;
  let floor = 0;
  let haveFloor = false;
  let lastOnset = -1e15;
  let pending = null;
  let level = 0;

  function analyse(start, out, toTime) {
    let sum = 0;
    let peak = 0;
    for (let j = 0; j < hop; j++) {
      const v = buf[j];
      sum += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const e = Math.sqrt(sum / hop);
    level = e > level ? e : level * 0.97;
    if (!haveFloor) {
      floor = e;
      haveFloor = true;
    }
    const sens = opt.sensitivity > 0 ? opt.sensitivity : 1;
    const thr = Math.max(opt.minRms, floor * opt.floorRatio) / sens;
    const prevMin = Math.min(h1, h2, h3);
    const inRefractory = start - lastOnset < refractory;
    if (pending) {
      if (e > pending.peak) pending.peak = e;
      if (--pending.left <= 0) {
        out.push({ time: toTime(pending.idx), level: pending.peak, ratio: pending.peak / pending.thr });
        pending = null;
      }
    } else if (!inRefractory && e >= thr && e >= prevMin * opt.riseRatio) {
      const lim = peak * 0.3;
      let k = 0;
      while (k < hop - 1 && Math.abs(buf[k]) < lim) k++;
      const idx = start + k;
      lastOnset = idx;
      pending = { idx, peak: e, thr, left: opt.peakHops };
    }
    // noise floor: follows quiet quickly, rises slowly, and never rises while a hit is ringing
    if (e < floor) floor += (e - floor) * 0.25;
    else if (!pending && !inRefractory) floor += (e - floor) * 0.004;
    h3 = h2;
    h2 = h1;
    h1 = e;
  }

  return {
    // samples: Float32Array (any length, any chunking gives the same result).
    // startTime: time (seconds) of samples[0]; defaults to the stream position. Returns finished onsets.
    push(samples, startTime) {
      const blockStart = n;
      const t0 = startTime === undefined ? blockStart / sr : startTime;
      const toTime = (idx) => t0 + (idx - blockStart) / sr;
      const out = [];
      for (let i = 0; i < samples.length; i++) {
        const x = samples[i];
        const y = hpA * (y1 + x - x1);
        x1 = x;
        y1 = y;
        buf[fill++] = y;
        n++;
        if (fill === hop) {
          fill = 0;
          analyse(n - hop, out, toTime);
        }
      }
      return out;
    },
    // emit an onset that is still waiting for its peak (call at the end of a test signal)
    flush(startTime) {
      const out = [];
      if (pending) {
        const t0 = startTime === undefined ? n / sr : startTime;
        out.push({ time: t0 + (pending.idx - n) / sr, level: pending.peak, ratio: pending.peak / pending.thr });
        pending = null;
      }
      return out;
    },
    configure(o) {
      if (o) for (const k in o) if (o[k] !== undefined && (k === 'sensitivity' || k === 'minRms' || k === 'riseRatio' || k === 'floorRatio')) opt[k] = o[k];
    },
    getLevel() {
      return level;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Time mapping for ScriptProcessor callbacks (no exact clock there, only "now" when the callback runs).
// Every callback arrives at or after the end of its buffer, so the smallest (now - bufferEnd) seen
// recently is the best estimate of the true offset; jitter from busy callbacks is ignored.
// ---------------------------------------------------------------------------------------------
export function createClockMap(sampleRate, windowSize = 64) {
  const offs = [];
  let consumed = 0;
  return {
    // call once per callback with audioCtx.currentTime and the number of new samples;
    // returns the audioCtx time of the first of those samples
    observe(now, count) {
      const start = consumed;
      consumed += count;
      offs.push(now - consumed / sampleRate);
      if (offs.length > windowSize) offs.shift();
      let m = Infinity;
      for (let i = 0; i < offs.length; i++) if (offs[i] < m) m = offs[i];
      return m + start / sampleRate;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Own-playback suppression. windows: [{time, preMs, postMs, factor}] in audioCtx seconds (speaker time).
// The sound reaches the mic latencyMs later, so each window is shifted by it.
// ---------------------------------------------------------------------------------------------
export function isSuppressed(onset, windows, latencyMs = 0) {
  const lat = (Number.isFinite(latencyMs) ? latencyMs : 0) / 1000;
  const ratio = Number.isFinite(onset.ratio) ? onset.ratio : Infinity;
  for (let i = 0; i < windows.length; i++) {
    const w = windows[i];
    const lo = w.time + lat - w.preMs / 1000;
    const hi = w.time + lat + w.postMs / 1000;
    if (onset.time >= lo && onset.time <= hi && (w.factor === Infinity || ratio < w.factor)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Latency from calibration clicks: for each click take the first unused onset in [click-preMs, click+maxMs),
// throw out matches far from the median (a stray hit/noise), return the median of the rest.
// ---------------------------------------------------------------------------------------------
export function estimateLatency(clickTimes, onsetTimes, opts = {}) {
  const preS = (opts.preMs !== undefined ? opts.preMs : 10) / 1000;
  const maxS = (opts.maxMs !== undefined ? opts.maxMs : 400) / 1000;
  const outlierMs = opts.outlierMs !== undefined ? opts.outlierMs : 40;
  const minMatches = opts.minMatches !== undefined ? opts.minMatches : 3;
  const on = onsetTimes.filter(Number.isFinite).sort((a, b) => a - b);
  const used = new Set();
  const offs = [];
  for (const c of clickTimes) {
    for (let i = 0; i < on.length; i++) {
      if (used.has(i)) continue;
      if (on[i] >= c - preS && on[i] < c + maxS) {
        used.add(i);
        offs.push((on[i] - c) * 1000);
        break;
      }
    }
  }
  const median = (a) => {
    const s = a.slice().sort((x, y) => x - y);
    const h = s.length >> 1;
    return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
  };
  if (offs.length < minMatches) return { ok: false, latencyMs: null, matched: offs.length, spreadMs: 0, offsets: offs };
  const med = median(offs);
  const inl = offs.filter((v) => Math.abs(v - med) <= outlierMs);
  if (inl.length < minMatches) return { ok: false, latencyMs: null, matched: inl.length, spreadMs: 0, offsets: offs };
  const lat = median(inl);
  return {
    ok: true,
    latencyMs: Math.max(0, Math.round(lat * 10) / 10),
    matched: inl.length,
    spreadMs: Math.max(...inl) - Math.min(...inl),
    offsets: offs,
  };
}

// ---------------------------------------------------------------------------------------------
// AudioWorklet module source (a string; loaded through a Blob URL).
// currentFrame / sampleRate are globals of the worklet scope. currentFrame/sampleRate is the audioCtx
// time of the first sample of the 128-frame block being processed: no buffer-delay guesswork needed.
// ---------------------------------------------------------------------------------------------
export const WORKLET_NAME = 'kippi-onset';
export function workletSource() {
  return `${createOnsetDetector.toString()}
class KippiOnsetProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.det = createOnsetDetector(Object.assign({ sampleRate: sampleRate }, o));
    this.blocks = 0;
    this.port.onmessage = (e) => { if (e.data && typeof e.data === 'object') this.det.configure(e.data); };
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) {
      const ons = this.det.push(ch, currentFrame / sampleRate);
      for (let i = 0; i < ons.length; i++) {
        this.port.postMessage({ type: 'onset', time: ons[i].time, level: ons[i].level, ratio: ons[i].ratio });
      }
      if ((++this.blocks & 15) === 0) this.port.postMessage({ type: 'level', v: this.det.getLevel() });
    }
    return true;
  }
}
registerProcessor('${WORKLET_NAME}', KippiOnsetProcessor);
`;
}

// ---------------------------------------------------------------------------------------------
// The ears.
// ---------------------------------------------------------------------------------------------
const CALIBRATION = { clicks: 6, spacingS: 0.5, leadInS: 0.6, tailS: 0.7 };

// A click the mic can't miss: 40 ms of decaying noise (deterministic).
function makeClickBuffer(audioCtx) {
  const len = Math.max(64, Math.round(audioCtx.sampleRate * 0.04));
  const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  let seed = 12345;
  for (let i = 0; i < len; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const r = seed / 4294967296 - 0.5;
    d[i] = r * 2 * 0.95 * Math.exp(-i / (audioCtx.sampleRate * 0.006));
  }
  return buf;
}

export function createEars(audioCtx, opts = {}) {
  const listeners = new Set();
  const rawListeners = new Set(); // see every onset, unfiltered (calibration)
  let windows = [];
  let latencyMs = 0;
  let sensitivity = 1;
  let level = 0;
  let running = false;
  let starting = null;
  let generation = 0;
  let workletReady = false;
  let calibrating = false;
  let mode = 'idle'; // 'worklet' | 'script' | 'idle'
  let stream = null;
  let source = null;
  let node = null;
  let sink = null;
  let workletUrl = null;
  let detector = null;

  const wait = opts.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));

  function emit(time, info) {
    for (const cb of Array.from(listeners)) {
      try {
        cb(time, info);
      } catch (err) {
        if (typeof console !== 'undefined') console.error(err);
      }
    }
  }

  function handleOnset(o) {
    for (const r of Array.from(rawListeners)) r(o.time, o);
    if (calibrating) return;
    if (isSuppressed(o, windows, latencyMs)) return;
    emit(o.time, { source: 'mic', level: o.level, ratio: o.ratio });
  }

  function teardown() {
    try {
      if (node) {
        node.onaudioprocess = null;
        if (node.port) {
          node.port.onmessage = null;
          if (node.port.close) node.port.close();
        }
        node.disconnect();
      }
      if (source) source.disconnect();
      if (sink) sink.disconnect();
    } catch (err) {
      /* already gone */
    }
    if (stream && stream.getTracks) for (const t of stream.getTracks()) t.stop();
    if (workletUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) URL.revokeObjectURL(workletUrl);
    node = source = sink = stream = detector = workletUrl = null;
    mode = 'idle';
    running = false;
  }

  async function doStart(id) {
    if (audioCtx.state === 'suspended' && audioCtx.resume) {
      try {
        const p = audioCtx.resume();
        if (p && p.catch) p.catch(() => {});
      } catch (err) {
        /* needs a user gesture; the app unlocks the context on tap */
      }
    }
    const gum =
      opts.getUserMedia ||
      (typeof navigator !== 'undefined' && navigator.mediaDevices && navigator.mediaDevices.getUserMedia
        ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        : null);
    if (!gum) throw new Error('Microphone not available (needs HTTPS and a browser that allows it)');
    const input = await gum({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 1 } },
      video: false,
    });
    if (id !== generation) {
      for (const track of input.getTracks()) track.stop();
      throw new Error('Microphone request cancelled');
    }
    stream = input;
    try {
      for (const track of input.getTracks()) {
        track.addEventListener?.('ended', () => {
          if (id !== generation) return;
          stop();
          opts.onEnded?.();
        }, { once: true });
      }
      source = audioCtx.createMediaStreamSource(stream);
      sink = audioCtx.createGain();
      sink.gain.value = 0; // keeps the node pulled by the graph without playing the mic through the speaker
      const dOpts = { sampleRate: audioCtx.sampleRate, sensitivity };

      const AWN = opts.AudioWorkletNode || (typeof AudioWorkletNode !== 'undefined' ? AudioWorkletNode : null);
      if (!opts.forceScriptProcessor && AWN && audioCtx.audioWorklet && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
        try {
          if (!workletReady) {
            workletUrl = URL.createObjectURL(new Blob([workletSource()], { type: 'application/javascript' }));
            await audioCtx.audioWorklet.addModule(workletUrl);
            if (id !== generation) throw new Error('Microphone request cancelled');
            workletReady = true;
          }
          node = new AWN(audioCtx, WORKLET_NAME, {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
            processorOptions: dOpts,
          });
          node.port.onmessage = (ev) => {
            const m = ev.data;
            if (!m) return;
            if (m.type === 'onset') handleOnset({ time: m.time, level: m.level, ratio: m.ratio });
            else if (m.type === 'level') level = m.v;
          };
          mode = 'worklet';
        } catch (err) {
          if (id !== generation) throw err;
          node = null; // fall through to ScriptProcessor
          if (workletUrl && URL.revokeObjectURL) URL.revokeObjectURL(workletUrl);
          workletUrl = null;
        }
      }
      if (!node) {
        if (!audioCtx.createScriptProcessor) throw new Error('No way to listen to the microphone in this browser');
        detector = createOnsetDetector(dOpts);
        const clock = createClockMap(audioCtx.sampleRate);
        node = audioCtx.createScriptProcessor(512, 1, 1);
        node.onaudioprocess = (ev) => {
          const data = ev.inputBuffer.getChannelData(0);
          const t = clock.observe(audioCtx.currentTime, data.length);
          const ons = detector.push(data, t);
          level = detector.getLevel();
          for (let i = 0; i < ons.length; i++) handleOnset(ons[i]);
        };
        mode = 'script';
      }
      source.connect(node);
      node.connect(sink);
      sink.connect(audioCtx.destination);
      running = true;
    } catch (err) {
      if (id === generation) teardown();
      throw err;
    }
  }

  function start() {
    if (running) return Promise.resolve();
    if (!starting) {
      const id = ++generation;
      starting = doStart(id).finally(() => {
        if (id === generation) starting = null;
      });
    }
    return starting;
  }

  function stop() {
    generation++;
    starting = null;
    teardown();
  }

  function onHit(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  function tapHit(time) {
    const t = Number.isFinite(time) ? time : audioCtx.currentTime;
    emit(t, { source: 'tap', level: 1, ratio: Infinity });
  }

  // times: audioCtx seconds (when the app's speaker sound starts); number or array.
  // opts: preMs (15), postMs (100), factor (4; Infinity = ignore completely)
  function markPlayback(times, o = {}) {
    const list = Array.isArray(times) ? times : [times];
    const preMs = o.preMs !== undefined ? o.preMs : 15;
    const postMs = o.postMs !== undefined ? o.postMs : 100;
    const factor = o.factor !== undefined ? o.factor : 4;
    for (const t of list) if (Number.isFinite(t)) windows.push({ time: t, preMs, postMs, factor });
    const cutoff = audioCtx.currentTime - 1 - latencyMs / 1000;
    if (windows.length > 256) windows = windows.filter((w) => w.time >= cutoff);
    if (windows.length > 4096) windows = windows.slice(-2048);
  }

  function clearPlayback() {
    windows = [];
  }

  function setSensitivity(s) {
    if (!(s > 0)) return;
    sensitivity = s;
    if (mode === 'worklet' && node) node.port.postMessage({ sensitivity: s });
    else if (detector) detector.configure({ sensitivity: s });
  }

  async function calibrate() {
    await start();
    if (calibrating) throw new Error('calibration already running');
    calibrating = true;
    const heard = [];
    const rec = (t) => heard.push(t);
    rawListeners.add(rec);
    try {
      const buf = makeClickBuffer(audioCtx);
      const t0 = audioCtx.currentTime + CALIBRATION.leadInS;
      const clicks = [];
      for (let i = 0; i < CALIBRATION.clicks; i++) {
        const t = t0 + i * CALIBRATION.spacingS;
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(audioCtx.destination);
        src.start(t);
        clicks.push(t);
      }
      const end = clicks[clicks.length - 1] + CALIBRATION.tailS;
      let guard = 0;
      while (audioCtx.currentTime < end && guard++ < 1000) await wait(25);
      const est = estimateLatency(clicks, heard);
      if (!est.ok) {
        const err = new Error('Could not hear the calibration clicks (heard ' + est.matched + ' of ' + CALIBRATION.clicks + ')');
        err.code = 'no-clicks-heard';
        throw err;
      }
      latencyMs = est.latencyMs;
      return latencyMs;
    } finally {
      rawListeners.delete(rec);
      calibrating = false;
    }
  }

  return {
    start,
    stop,
    onHit,
    calibrate,
    tapHit,
    markPlayback,
    clearPlayback,
    setSensitivity,
    getLatencyMs: () => latencyMs,
    setLatencyMs(ms) {
      if (Number.isFinite(ms) && ms >= 0) latencyMs = ms;
    },
    getLevel: () => level,
    get running() {
      return running;
    },
    get mode() {
      return mode;
    },
  };
}
