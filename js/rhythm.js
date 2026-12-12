// Keep the saved star keys so returning players retain their unlocks.
export const STAGES = [
  { id: 'watch', name: 'Rhythm Rush', tempo: .85, bars: 3, hint: 'Drum when each star reaches the ring' },
  { id: 'slow', name: 'Copycat', tempo: .85, bars: 1, hint: 'Listen once, then copy the rhythm from memory' },
  { id: 'full', name: 'Boss Battle', tempo: 1, bars: 4, backing: true, hint: 'Hit the stars to beat the boss!' },
];
export const getStage = id => STAGES.find(s => s.id === id);

// A single surface needs distinct rhythms even when two original kit parts overlap.
const rhythms = {
  pulse: [0, 4, 8, 12],
  eighths: [0, 2, 4, 6, 8, 10, 12, 14],
  bounce: [0, 4, 8, 10, 12],
  shuffle: [0, 2, 4, 6, 8, 10, 12, 14],
  floor: [0, 4, 6, 8, 12, 14],
  fill: [0, 4, 8, 10, 12, 14],
};
export function rhythmBeat(beat, stage) {
  return { ...beat, bpm: Math.round(beat.bpm * stage.tempo), pattern: { snare: rhythms[beat.id] } };
}

export function bestStreak(matches) {
  let best = 0, run = 0, prev;
  for (const hit of matches) {
    run = prev && hit.expectedIndex === prev.expectedIndex + 1 &&
      hit.playedIndex === prev.playedIndex + 1 ? run + 1 : 1;
    best = Math.max(best, run);
    prev = hit;
  }
  return best;
}
