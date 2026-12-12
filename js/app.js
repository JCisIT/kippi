// Kippi app: UI + wiring. Logic lives in lessons.js / clock.js / progress.js (pure); audio + mic modules are
// loaded from ears.js / score.js / music.js (see SPEC.md for their contracts).
import { BEATS, COUNT_IN_BEATS, feedbackFor } from './lessons.js';
import { STAGES, getStage, rhythmBeat, bestStreak } from './rhythm.js';
import { createClock, expectedOnsets, barSeconds } from './clock.js';
import { createProgress } from './progress.js';
import { prepareHits, scoreSteady } from './take.js';

// ---- switches ------------------------------------------------------------------------------------------
// One constant: false = real modules (js/ears.js, js/score.js, js/music.js); true = js/dev-stubs/*.
// (Also: open the page with ?stubs=1 to force the stand-ins while developing.)
const USE_STUBS = false;
const $ = (id) => document.getElementById(id);
const el = (tag, cls, html) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};

const progress = createProgress();
let settings = progress.settings;

// ---- audio engine (created after the first tap: iOS) ----------------------------------------------------
const audio = { ctx: null, band: null, ears: null, styleReady: null, micOn: false, micFailed: false };

async function loadModules() {
  const stubs = USE_STUBS || new URLSearchParams(location.search).has('stubs');
  const dir = stubs ? './dev-stubs/' : './';
  const [e, s, m] = await Promise.all([import(`${dir}ears.js`), import(`${dir}score.js`), import(`${dir}music.js`)]);
  return { createEars: e.createEars, scoreTake: s.scoreTake, createBand: m.createBand };
}
const modulesReady = loadModules();
modulesReady.catch((err) => console.error('Kippi: audio modules failed to load', err));

/** Must run synchronously inside a tap handler. */
function unlockAudio() {
  if (!audio.ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      audio.ctx = new AC({ latencyHint: 'interactive' });
    } catch {
      audio.ctx = new AC();
    }
    // silent blip: fully unlocks output on older iOS
    try {
      const src = audio.ctx.createBufferSource();
      src.buffer = audio.ctx.createBuffer(1, 1, 22050);
      src.connect(audio.ctx.destination);
      src.start(0);
    } catch { /* ignore */ }
  }
  if (audio.ctx.state !== 'running') audio.ctx.resume().catch(() => {});
}

async function ensureEngine() {
  unlockAudio();
  if (!audio.ctx) throw new Error('No WebAudio');
  const mods = await modulesReady;
  audio.mods = mods;
  if (!audio.band) {
    audio.band = mods.createBand(audio.ctx);
    audio.band.setVolume(settings.volume);
  }
  if (!audio.ears) {
    audio.ears = mods.createEars(audio.ctx, { onEnded() {
      stopMic();
      audio.micFailed = true;
      oops('Mic disconnected. Tap the microphone to retry.');
    } });
    audio.ears.onHit(onEarsHit);
    if (audio.ears.setLatencyMs) audio.ears.setLatencyMs(settings.latencyMs);
  }
  if (audio.ctx.state !== 'running') await audio.ctx.resume();
  return audio;
}

function prepareStyle(style) {
  audio.styleReady = (async () => {
    await ensureEngine();
    await audio.band.load(style, beatIndex);
  })();
  audio.styleReady.catch((err) => console.error('Kippi: could not load style', err));
  return audio.styleReady;
}

let micRequest = null;
let cancelMicRequest;
let micSession = 0;

function updateMicUi() {
  const b = $('btnMic');
  b.classList.toggle('on', audio.micOn);
  b.setAttribute('aria-pressed', String(audio.micOn));
  b.setAttribute('aria-busy', String(!!micRequest));
  $('micStatus').textContent = micRequest ? 'Wait…' : audio.micOn ? 'On' : audio.micFailed ? 'Retry' : 'Off';
  $('optMic').setAttribute('aria-checked', String(settings.mic));
}

function micProblem(err) {
  const name = (err && err.name) || 'Error';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Allow microphone access for this site in Safari, then tap Retry. You can still use the pads.';
  }
  if (name === 'NotFoundError') return '🎤 No microphone found on this device.';
  return `🎤 Mic did not start (${name}: ${(err && err.message) || 'unknown'}).`;
}

// Play, the mic button and calibration share one permission request.
function ensureMic() {
  if (micRequest) return micRequest;
  if (!settings.mic || audio.micFailed || document.hidden) return Promise.resolve(false);
  if (audio.micOn) return Promise.resolve(true);
  const session = ++micSession;
  unlockAudio();
  const begin = audio.ears ? audio.ears.start() : ensureEngine().then(() => {
    if (session === micSession) return audio.ears.start();
  });
  // A browser permission prompt can stay open indefinitely. Let pads work immediately on cancel.
  const cancelled = new Promise(resolve => { cancelMicRequest = () => resolve(false); });
  micRequest = Promise.race([begin.then(() => {
    if (session !== micSession) return false;
    audio.micOn = true;
    return true;
  }).catch((err) => {
    if (session !== micSession) return false;
    audio.micFailed = true;
    oops(micProblem(err), 9000);
    return false;
  }), cancelled]).finally(() => {
    if (session === micSession) {
      cancelMicRequest = null;
      micRequest = null;
      updateMicUi();
    }
  });
  updateMicUi();
  return micRequest;
}

function setMicPreference(enabled) {
  settings.mic = enabled;
  progress.setSetting('mic', enabled);
  audio.micFailed = false;
  if (!enabled) stopMic();
  else updateMicUi();
}

async function toggleMic() {
  const enable = !audio.micOn && !micRequest;
  setMicPreference(enable);
  if (!enable) return oops('Mic off. Tap the pads!');
  $('oops').hidden = true;
  if (await ensureMic()) oops('Listening! Play your drums.');
}

function stopMic() {
  micSession++;
  cancelMicRequest?.();
  cancelMicRequest = null;
  micRequest = null;
  audio.ears?.stop();
  audio.micOn = false;
  updateMicUi();
}

// tiny helper sounds (count-in click, slow-stage click, win chime) — not part of the band
function tone(type, freq, t, dur, vol) {
  const ctx = audio.ctx;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  g.connect(ctx.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
  return o;
}
const click = (t, accent, vol = 0.45) => tone('square', accent ? 1600 : 1100, t, 0.045, vol);
function chime() {
  if (!audio.ctx) return;
  const t = audio.ctx.currentTime + 0.03;
  [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone('triangle', f, t + i * 0.09, 0.3, 0.28));
}

// ---- state ------------------------------------------------------------------------------------------------
let beatIndex = 0;
let stageId = 'watch';
let take = null; // running take
let starting = null;
let rafId = 0;
let vq = []; // visual events queue [{time, kind, ...}]
const curBeat = () => BEATS[beatIndex];

// ---- toast ------------------------------------------------------------------------------------------------
let oopsTimer = 0;
function oops(msg, ms = 3500) {
  const o = $('oops');
  o.textContent = msg;
  o.hidden = false;
  clearTimeout(oopsTimer);
  oopsTimer = setTimeout(() => (o.hidden = true), ms);
}

// ---- screens ------------------------------------------------------------------------------------------------
function show(screen) {
  $('home').hidden = screen !== 'home';
  $('beat').hidden = screen !== 'beat';
}

function starsHtml(beat) {
  return STAGES.map((s) => `<span class="${progress.hasStar(beat.id, s.id) ? '' : 'off'}">⭐</span>`).join('');
}

function renderHome() {
  const cards = $('cards');
  cards.innerHTML = '';
  BEATS.forEach((b, i) => {
    const open = progress.isUnlocked(i, BEATS);
    const c = el('button', 'card' + (open ? '' : ' locked'));
    c.style.setProperty('--c', b.color);
    c.setAttribute('aria-label', `Beat ${i + 1}${open ? '' : ' (locked)'}`);
    c.innerHTML = `<span class="num">${i + 1}</span><span class="emoji">${b.emoji}</span>` +
      `<span class="name">${b.name}</span>` +
      `<span class="stars">${starsHtml(b)}</span>` + (open ? '' : '<span class="lock">🔒</span>');
    c.addEventListener('click', () => {
      unlockAudio();
      if (!open) {
        c.classList.remove('shake');
        void c.offsetWidth;
        c.classList.add('shake');
        return;
      }
      openBeat(i);
    });
    cards.appendChild(c);
  });
}

function openBeat(i) {
  beatIndex = i;
  const b = curBeat();
  stageId = progress.nextStage(b.id);
  show('beat');
  renderBeatHeader();
  setFeedback(null);
  $('btnNext').hidden = true;
  setPips(0, getStage(stageId).bars, -1);
  prepareStyle(b.style);
}

function goHome() {
  stopTake();
  stopMic();
  show('home');
  renderHome();
}

function renderBeatHeader() {
  const b = curBeat();
  $('beatEmoji').textContent = b.emoji;
  $('beatName').textContent = b.name;
  $('beatTempo').textContent = '♩ ' + rhythmBeat(b, getStage(stageId)).bpm;
  resetLane();
  const nav = $('stages');
  nav.innerHTML = '';
  STAGES.forEach((s) => {
    const btn = el('button', 'stage' + (s.id === stageId ? ' active' : ''));
    btn.dataset.stage = s.id;
    btn.setAttribute('aria-pressed', String(s.id === stageId));
    btn.innerHTML = s.name + (progress.hasStar(b.id, s.id) ? '<span class="st done">⭐</span>' : '');
    btn.addEventListener('click', () => selectStage(s.id));
    nav.appendChild(btn);
  });
}

function selectStage(id) {
  stopTake();
  stageId = id;
  renderBeatHeader();
  setPips(0, getStage(id).bars, -1);
  setFeedback(null);
}

function resetLane() {
  const stage = getStage(stageId);
  $('cue').textContent = stage.name;
  $('hint').textContent = stage.hint;
  $('stats').textContent = '';
  $('boss').hidden = !stage.backing;
  $('health').max = $('health').value = 1;
  $('notes').replaceChildren();
  $('ring').style.transform = '';
  if (stage.id !== 'slow') {
    for (const x of [18, 40, 62, 84]) $('notes').appendChild(noteAt(x));
  }
}

function noteAt(x) {
  const note = el('span', 'note', '★');
  note.style.left = x + '%';
  return note;
}

function moveNotes(t, now) {
  const elapsed = now - t.t0;
  const copy = t.stage.id === 'slow';
  // A shrinking halo leads into the first answer beat without revealing the pattern.
  if (copy && elapsed >= -60 / t.bpm) {
    const scale = 1 + Math.max(0, -elapsed * t.bpm / 60);
    $('ring').style.transform = 'translate(-50%,-50%) scale(' + scale + ')';
  }
  if (copy && elapsed >= 0) {
    $('notes').hidden = true;
    return;
  }
  t.notes.forEach((note, i) => {
    const delta = t.expected[i].time - elapsed - (copy ? t.barDur : 0);
    const x = 18 + 32 * delta * t.bpm / 60;
    note.hidden = x < 0 || x > 108;
    if (!note.hidden) note.style.left = x + '%';
  });
}

function scoreRound(t) {
  const played = prepareHits(t.played, {
    t0: t.t0, span: t.stage.bars * t.barDur,
    micLatency: settings.latencyMs / 1000, outLatency: audio.ctx.outputLatency || 0,
  });
  return scoreSteady(audio.mods.scoreTake, t.expected, played,
    { windowMs: 100, bars: t.stage.bars, barSec: t.barDur });
}

function showHits(t, result) {
  const matches = result.matches || [];
  const hit = new Set(matches.map(m => m.expectedIndex));
  t.notes.forEach((note, i) => note.classList.toggle('scored', hit.has(i)));
  $('stats').textContent = result.hits + ' / ' + t.expected.length + '   🔥 Best ' + bestStreak(matches);
  $('health').value = Math.max(0, $('health').max - result.hits);
  if (result.hits > t.hits) {
    $('ring').classList.add('hit');
    setTimeout(() => $('ring').classList.remove('hit'), 130);
  }
  t.hits = result.hits;
}

function setPips(done, total, cur) {
  const pips = $('pips');
  pips.innerHTML = '';
  for (let i = 0; i < total; i++) pips.appendChild(el('i', i < done ? 'done' : i === cur ? 'cur' : ''));
}

function setFeedback(fb) {
  const f = $('feedback');
  f.className = 'feedback' + (fb ? ` pop ${fb.kind}` : '');
  f.innerHTML = fb ? `<span class="fe">${fb.emoji}</span><span>${fb.text}</span>` : '';
}

function showCount(n) {
  const c = $('countdown');
  c.textContent = String(n);
  c.classList.remove('show');
  void c.offsetWidth;
  c.classList.add('show');
}

function confetti() {
  const base = $('feedback').getBoundingClientRect();
  const x0 = base.left + 90;
  const y0 = base.top + 20;
  const bits = ['⭐', '🎉', '✨', '🌟', '🎵'];
  for (let i = 0; i < 16; i++) {
    const s = el('span', 'confetti', bits[i % bits.length]);
    s.style.left = `${x0}px`;
    s.style.top = `${y0}px`;
    s.style.setProperty('--dx', `${Math.round((Math.random() - 0.2) * 520)}px`);
    s.style.setProperty('--dy', `${Math.round((Math.random() - 0.9) * 360)}px`);
    s.style.setProperty('--rot', `${Math.round((Math.random() - 0.5) * 540)}deg`);
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 1300);
  }
}

function wirePad() {
  $('pad').addEventListener('pointerdown', ev => {
    ev.preventDefault();
    padHit('snare', ev);
  });
  $('pad').addEventListener('click', ev => {
    if (ev.detail === 0) padHit('snare', ev);
  });
}

function eventAudioTime(ev) {
  const now = audio.ctx.currentTime;
  const age = ev && ev.timeStamp ? (performance.now() - ev.timeStamp) / 1000 : 0;
  return now - Math.min(Math.max(age, 0), 0.1);
}

function padHit(drum, ev) {
  unlockAudio();
  if (!audio.band) {
    ensureEngine().then(() => {
      if (!$('beat').hidden && !document.hidden) padHit(drum, ev);
    }).catch(() => oops('Sound did not start. Tap again!'));
    return;
  }
  const t = eventAudioTime(ev);
  const when = Math.max(audio.ctx.currentTime, t);
  audio.band.drums.hit(drum, when);
  // the pad's own sound comes out of the speaker: tell the ears so the mic ignores it
  if (audio.ears && audio.ears.markPlayback) audio.ears.markPlayback(when, { factor: Infinity });
  if (audio.ears && typeof audio.ears.tapHit === 'function') audio.ears.tapHit(t);
  else onEarsHit(t, { source: 'tap' });
}

/** Single path for mic onsets and pad taps. info.source is 'mic' or 'tap' (ears.js). */
function onEarsHit(time, info) {
  if (!info || info.source !== 'tap') {
    const b = $('btnMic');
    if (b) {
      b.classList.add('heard');
      setTimeout(() => b.classList.remove('heard'), 90);
    }
  }
  if (!take || time < take.t0 - .15) return;
  take.played.push({ t: time, src: info && info.source === 'tap' ? 'tap' : 'mic' });
  showHits(take, scoreRound(take));
}

// ---- takes ------------------------------------------------------------------------------------------------
function setPlayUi(running) {
  const b = $('btnPlay');
  b.classList.toggle('stop', running);
  b.textContent = running ? '⏹' : '▶';
  b.setAttribute('aria-label', running ? 'Stop' : 'Start');
}

async function startTake() {
  if (starting || take) {
    stopTake();
    return;
  }
  unlockAudio(); // synchronous, inside the tap
  const request = starting = Symbol();
  setPlayUi(true);
  try {
    await ensureEngine();
    await audio.styleReady;
    if (starting !== request) return;
    const beat = curBeat();
    const stage = getStage(stageId);
    await ensureMic();
    // the screen may have changed while we waited (mic prompt)
    if (starting !== request || document.hidden || curBeat() !== beat || stage !== getStage(stageId) || $('beat').hidden) return;
    runTake(beat, stage);
  } catch (err) {
    console.error('Kippi: could not start', err);
    oops('😵 Sound did not start. Tap again!');
  } finally {
    if (starting === request) {
      starting = null;
      if (!take) setPlayUi(false);
    }
  }
}

function runTake(beat, stage) {
  const ctx = audio.ctx;
  const band = audio.band;
  const b = rhythmBeat(beat, stage);
  const spb = 60 / b.bpm;
  const barDur = barSeconds(b.bpm);
  const copy = stage.id === 'slow';
  const start = ctx.currentTime + 0.3 + COUNT_IN_BEATS * spb;
  const t0 = start + (copy ? barDur : 0);
  const tEnd = t0 + stage.bars * barDur;

  setFeedback(null);
  $('btnNext').hidden = true;
  setPips(0, stage.bars, -1);
  vq = [];
  const ears = audio.ears;
  if (ears && ears.clearPlayback) ears.clearPlayback();
  const mark = (t) => ears && ears.markPlayback && ears.markPlayback(t, { postMs: 60 });

  const clicks = [];
  for (let i = 0; i < COUNT_IN_BEATS; i++) {
    const tc = start - (COUNT_IN_BEATS - i) * spb;
    clicks.push(click(tc, i === 0));
    mark(tc);
    vq.push({ time: tc, kind: 'count', n: i + 1 });
  }

  const expected = expectedOnsets(b, stage.bars);
  const notes = expected.map(() => noteAt(110));
  $('notes').hidden = false;
  $('notes').replaceChildren(...notes);
  $('cue').textContent = copy ? 'Listen…' : 'Get ready!';
  $('hint').textContent = copy ? 'My turn first' : 'Drum on your chair or tap below';
  $('health').max = Math.ceil(expected.length * .85);
  $('health').value = $('health').max;
  const clock = createClock(ctx, b);
  clock.onStep((step, time, bar) => {
    if (copy && bar === 0) {
      if (b.pattern.snare.includes(step)) {
        band.drums.hit('snare', time);
        mark(time);
      }
      if (step === 12) vq.push({ time, kind: 'ready' });
      return;
    }
    const round = bar - Number(copy);
    if (round < stage.bars && step === 0) vq.push({ time, kind: 'step', bar: round });
  });

  take = { beat, stage, bpm: b.bpm, clock, clicks, t0, barDur, played: [], expected, notes, hits: 0 };
  showHits(take, scoreRound(take));
  clock.start(start);
  if (stage.backing) band.play(t0, { bpm: b.bpm, swing: b.swing, bars: stage.bars });
  vq.push({ time: tEnd + 0.35, kind: 'end' });

  setPlayUi(true);
  cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(visualLoop);
}

function visualLoop() {
  if (!take) return;
  rafId = requestAnimationFrame(visualLoop);
  const ctx = audio.ctx;
  const now = ctx.currentTime - (ctx.outputLatency ?? ctx.baseLatency ?? 0);
  moveNotes(take, now);
  const due = vq.filter((e) => e.time <= now).sort((a, b) => a.time - b.time);
  if (!due.length) return;
  vq = vq.filter((e) => e.time > now);
  for (const e of due) {
    if (e.kind === 'count') showCount(e.n);
    else if (e.kind === 'ready') $('hint').textContent = 'Your turn next!';
    else if (e.kind === 'step') {
      $('cue').textContent = 'Your turn!';
      if (take.stage.id === 'slow') $('hint').textContent = 'Repeat what you heard';
      setPips(e.bar, take.stage.bars, e.bar);
    } else if (e.kind === 'end') {
      finishTake();
      return;
    }
  }
}

function endTakeAudio() {
  const t = take;
  if (!t) return null;
  take = null;

  t.clock.stop();
  for (const sound of t.clicks) sound.stop();
  try { audio.band && audio.band.stop(); } catch { /* ignore */ }
  cancelAnimationFrame(rafId);
  vq = [];
  $('notes').hidden = false;
  resetLane();
  setPlayUi(false);
  $('countdown').classList.remove('show');
  return t;
}

function stopTake() {
  if (starting) {
    starting = null;
    setPlayUi(false);
    if (micRequest) stopMic();
  }
  if (!take) return;
  endTakeAudio();
  setPips(0, getStage(stageId).bars, -1);
}

function finishTake() {
  const t = endTakeAudio();
  if (!t) return;
  const { beat, stage } = t;
  const result = scoreRound(t);
  const fb = feedbackFor(result);
  if (fb.pass) progress.setStar(beat.id, stage.id);
  setPips(stage.bars, stage.bars, -1);
  setFeedback(fb);
  if (fb.pass) celebrate(beat, stage);
  $('stats').textContent = Math.round(result.accuracy * 100) + '%   🔥 Best ' + bestStreak(result.matches || []);
  $('cue').textContent = fb.pass ? (stage.backing ? 'Boss beaten!' : 'Star earned!') : 'Try again';
  if (fb.pass && stage.backing && stageId === stage.id) $('health').value = 0;
  if (!fb.pass && stage.backing) {
    $('health').max = Math.ceil(t.expected.length * .85);
    $('health').value = Math.max(1, $('health').max - result.hits);
  }
  if (result.extras && !fb.pass) $('hint').textContent = 'Leave a gap between hits';

}

function celebrate(beat, stage) {
  confetti();
  chime();
  const nextId = progress.nextStage(beat.id);
  const done = progress.starCount(beat.id) >= 3;
  stageId = done ? stage.id : nextId;
  renderBeatHeader();
  const tab = $('stages').querySelector(`[data-stage="${stageId}"]`);
  if (tab && !done) tab.classList.add('nudge');
  if (done) {
    const hasNext = BEATS[beatIndex + 1];
    $('btnNext').textContent = hasNext ? '🔓' : '🏆';
    $('btnNext').hidden = false;
  }
}

// ---- settings (grown-up corner) ---------------------------------------------------------------------------
function openSettings() {
  $('optMic').setAttribute('aria-checked', String(settings.mic));
  $('optVol').value = String(settings.volume);
  $('calStatus').textContent = settings.latencyMs ? `Saved: ${settings.latencyMs} ms` : 'Not calibrated';
  const r = $('btnReset');
  r.classList.remove('armed');
  r.textContent = 'Reset';
  $('settings').hidden = false;
}

function wireSettings() {
  function closeSettings() {
    $('settings').hidden = true;
    stopMic();
  }
  $('btnCloseSettings').addEventListener('click', closeSettings);
  $('settings').addEventListener('click', (e) => {
    if (e.target === $('settings')) closeSettings();
  });

  $('btnMic').addEventListener('click', toggleMic);

  $('optMic').addEventListener('click', () => {
    setMicPreference(!settings.mic);
  });

  $('optVol').addEventListener('input', (e) => {
    settings.volume = Number(e.target.value);
    progress.setSetting('volume', settings.volume);
    if (audio.band) audio.band.setVolume(settings.volume);
  });

  $('btnCal').addEventListener('click', async () => {
    unlockAudio();
    const status = $('calStatus');
    const btn = $('btnCal');
    btn.disabled = true;
    try {
      if (!settings.mic) {
        status.textContent = 'Turn on Microphone first';
        return;
      }
      audio.micFailed = false;
      status.textContent = 'Waiting for microphone…';
      if (!await ensureMic()) {
        status.textContent = 'Microphone unavailable';
        return;
      }
      const session = micSession;
      status.textContent = 'Listening… keep the room quiet';
      const ms = Math.round(await audio.ears.calibrate());
      if (session !== micSession) return;
      settings.latencyMs = ms;
      progress.setSetting('latencyMs', ms);
      status.textContent = `Saved: ${ms} ms`;
    } catch (err) {
      console.warn('Kippi: calibration failed', err);
      status.textContent = 'Could not use the mic';
    } finally {
      if (!$('settings').hidden) stopMic();
      btn.disabled = false;
    }
  });

  let armTimer = 0;
  $('btnReset').addEventListener('click', () => {
    const r = $('btnReset');
    if (!r.classList.contains('armed')) {
      r.classList.add('armed');
      r.textContent = 'Tap again';
      clearTimeout(armTimer);
      armTimer = setTimeout(() => {
        r.classList.remove('armed');
        r.textContent = 'Reset';
      }, 3000);
      return;
    }
    clearTimeout(armTimer);
    progress.resetProgress();
    r.classList.remove('armed');
    r.textContent = 'Done ✓';
    renderHome();
  });

  // hold the gear for 0.7 s (keeps little fingers out)
  const gear = $('btnGear');
  let holdTimer = 0;
  let hintTimer = 0;
  const cancel = () => {
    clearTimeout(holdTimer);
    gear.classList.remove('holding');
  };
  gear.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    gear.classList.remove('holding');
    void gear.offsetWidth;
    gear.classList.add('holding');
    clearTimeout(holdTimer);
    holdTimer = setTimeout(() => {
      cancel();
      gear.classList.remove('hinting');
      openSettings();
    }, 700);
  });
  gear.addEventListener('pointerup', () => {
    if (gear.classList.contains('holding')) {
      gear.classList.add('hinting');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => gear.classList.remove('hinting'), 1600);
    }
    cancel();
  });
  gear.addEventListener('pointercancel', cancel);
  gear.addEventListener('pointerleave', cancel);
  gear.addEventListener('contextmenu', (e) => e.preventDefault());
  // keyboard users (desktop testing): Enter opens directly
  gear.addEventListener('click', (e) => {
    if (e.detail === 0) openSettings();
  });
}

// ---- boot --------------------------------------------------------------------------------------------------
function boot() {
  wireSettings();
  wirePad();
  $('btnBack').addEventListener('click', goHome);
  $('btnPlay').addEventListener('click', startTake);
  $('btnNext').addEventListener('click', () => {
    const next = beatIndex + 1;
    if (BEATS[next] && progress.isUnlocked(next, BEATS)) {
      stopTake();
      openBeat(next);
    } else goHome();
  });

  // iOS: unlock audio on the very first touch / click anywhere
  const unlockOnce = () => {
    unlockAudio();
    if (audio.ctx && audio.ctx.state === 'running') {
      document.removeEventListener('touchend', unlockOnce, true);
      document.removeEventListener('click', unlockOnce, true);
    }
  };
  document.addEventListener('touchend', unlockOnce, true);
  document.addEventListener('click', unlockOnce, true);

  // no pinch / double-tap zoom, no rubber-band scrolling
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  document.addEventListener('touchmove', (e) => {
    if (!e.target.closest || !e.target.closest('.panel')) e.preventDefault();
  }, { passive: false });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // leaving the app: stop everything (mic light off, no runaway scheduler)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopTake();
      stopMic();
    } else if (audio.ctx && audio.ctx.state !== 'running') {
      audio.ctx.resume().catch(() => {});
    }
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !new URLSearchParams(location.search).has('nosw')) {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Kippi: no offline cache', err));
  }

  renderHome();
  show('home');
  // dev aid: ?beat=0 opens a beat straight away
  const qb = new URLSearchParams(location.search).get('beat');
  if (qb !== null && BEATS[Number(qb)]) openBeat(Number(qb));
}

boot();

// tiny hook for tests / debugging in the browser console
window.__kippi = { audio, progress, get take() { return take; } };
