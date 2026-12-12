# Kippi — drum trainer for a 9-year-old (iPad web app)

Goal: teach a FEW beats and get each one played correctly. Quality over quantity.
Runs in iPad Safari (added to Home Screen), served as static files over HTTPS. He plays a real
drum kit / practice pad next to the iPad; the mic hears his hits. On-screen tap pads are the fallback.

## Rules
- No build step, no dependencies, no CDN. Vanilla ES modules, plain CSS. Must work offline once loaded.
- iPad Safari first: landscape, big touch targets (>=64px), audio starts only after a tap (AudioContext unlock).
- All music is ORIGINAL, synthesized in WebAudio. Styles: electro swing, video-game chiptune. No samples,
  no melodies copied from any existing song, show or game.
- Kid-friendly: almost no reading, bright, playful, zero ads/links/accounts. Progress in localStorage.
- Tests: `node --test test/` (pure logic only; no browser needed). Keep logic pure and separate from DOM/audio.

## Flow
Home (6 beat cards, locked until earned) -> Beat screen: 1) Watch & listen (demo plays the beat on the grid)
2) Play slow (60-70% tempo) 3) Play at full tempo with backing track. Each stage needs a clean pass
(>= 85% of hits within +/-70 ms, no more than 1 missed/extra hit per bar, over 4 bars) to earn a star.
3 stars unlocks the next beat. Feedback after each try: one thing only ("a bit early", "a bit late", "nice!").

## Module contract (each file owned by ONE builder; do not edit the others')
- `js/lessons.js` (owner: app) — `export const BEATS = [{id, name, style:'swing'|'chip', bpm, swing:0..0.33,
  steps:16, pattern:{hihat:[step...], snare:[...], kick:[...]}}]`; 6 beats, easy -> harder
  (quarter-note rock, 8th-note rock, kick variations, swing shuffle, four-on-the-floor, a simple fill).
- `js/clock.js` (owner: app) — `createClock(audioCtx,{bpm,steps,swing})` -> `{start(), stop(), onStep(cb(step,time)),
  stepTime(step,bar)}`; lookahead scheduler on audioCtx.currentTime. `expectedHits(beat, bars)` pure ->
  `[{time, drum}]` seconds from bar 0.
- `js/score.js` (owner: ears) — pure: `scoreTake(expected:[{time}], played:[time], {windowMs=70, latencyMs=0})` ->
  `{accuracy:0..1, hits, misses, extras, meanOffsetMs, pass:boolean, tip:'early'|'late'|'uneven'|'nice'}`.
- `js/ears.js` (owner: ears) — `createEars(audioCtx)` -> `{start():Promise, stop(), onHit(cb(time)), calibrate():Promise<latencyMs>}`;
  mic onset detection (getUserMedia, echoCancellation/noiseSuppression/autoGainControl off, energy/spectral-flux
  with adaptive threshold, ~80 ms refractory), times in audioCtx seconds. Must reject the app's own speaker
  output as best it can (calibration + threshold); also `tapHit(time)` so on-screen pads feed the same path.
- `js/music.js` (owner: music) — `createBand(audioCtx)` -> `{load(style), play(startTime,{bpm,swing,bars}), stop(),
  setVolume(v), drums:{hit(drum,time)}}`; original looping backing tracks (bass, chords, lead; NO drums in the
  backing, he is the drummer) for 'swing' (electro swing: walking bass, stabs, clarinet-ish lead, swung 8ths)
  and 'chip' (square/triangle chiptune). `drums.hit` = synthesized kick/snare/hihat for the demo. Plus count-in click.
- `index.html`, `css/app.css`, `js/app.js`, `manifest.webmanifest`, `sw.js`, icons (owner: app) — UI + wiring.

Commit your work on your branch with clear messages. Do not push anywhere. Finish by replying with: files
changed, how you tested, and anything the integrator must know.
