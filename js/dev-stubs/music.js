// DEV STAND-IN for js/music.js (contract in SPEC.md): simple synth drums + a dumb bass pulse.
export function createBand(ctx) {
  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(ctx.destination);
  const noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  let timers = [];
  let style = 'chip';

  function osc(type, f0, f1, t, dur, vol, dest = master) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.02);
  }
  function hat(t, dur, vol, hp) {
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noise; f.type = 'highpass'; f.frequency.value = hp;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur + 0.02);
  }
  const drums = {
    hit(drum, t) {
      if (drum === 'kick') osc('sine', 150, 45, t, 0.18, 1);
      else if (drum === 'snare') { hat(t, 0.14, 0.7, 1500); osc('triangle', 220, 120, t, 0.08, 0.4); }
      else hat(t, 0.05, 0.35, 7000);
    },
  };
  return {
    async load(s) { style = s; },
    play(startTime, { bpm, bars }) {
      const spb = 60 / bpm;
      for (let i = 0; i < bars * 4; i++) {
        const f = [55, 55, 65.4, 49][Math.floor(i / 4) % 4];
        osc(style === 'chip' ? 'square' : 'triangle', f, f, startTime + i * spb, spb * 0.8, 0.25);
      }
    },
    stop() { timers.forEach(clearTimeout); timers = []; },
    setVolume(v) { master.gain.value = v; },
    drums,
  };
}
