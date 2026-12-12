// Kippi progress + settings, saved to localStorage (falls back to memory if storage is blocked).

const KEY = 'kippi.v1';
export const DEFAULT_SETTINGS = { mic: true, volume: 0.8, latencyMs: 0 };
const STAGE_ORDER = ['watch', 'slow', 'full'];

function memoryStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => void m.set(k, String(v)),
    removeItem: (k) => void m.delete(k),
  };
}

export function safeStorage() {
  try {
    const s = globalThis.localStorage;
    if (!s) return memoryStorage();
    s.setItem('kippi.test', '1');
    s.removeItem('kippi.test');
    return s;
  } catch {
    return memoryStorage();
  }
}

export function createProgress(storage = safeStorage()) {
  let state = { stars: {}, settings: { ...DEFAULT_SETTINGS } };

  try {
    const raw = storage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        state.stars = parsed.stars && typeof parsed.stars === 'object' ? parsed.stars : {};
        state.settings = { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) };
      }
    }
  } catch {
    /* corrupt data: start fresh */
  }

  function save() {
    try {
      storage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage full / blocked: keep going in memory */
    }
  }

  const api = {
    hasStar(beatId, stage) {
      return !!(state.stars[beatId] && state.stars[beatId][stage]);
    },
    setStar(beatId, stage) {
      if (!STAGE_ORDER.includes(stage)) return;
      state.stars[beatId] = { ...(state.stars[beatId] || {}), [stage]: true };
      save();
    },
    starCount(beatId) {
      return STAGE_ORDER.filter((s) => api.hasStar(beatId, s)).length;
    },
    /** A stage opens once the one before it has its star. */
    stageUnlocked(beatId, stage) {
      const i = STAGE_ORDER.indexOf(stage);
      if (i <= 0) return i === 0;
      return api.hasStar(beatId, STAGE_ORDER[i - 1]);
    },
    /** First stage still without a star (or the last one when all are done). */
    nextStage(beatId) {
      return STAGE_ORDER.find((s) => !api.hasStar(beatId, s)) || STAGE_ORDER[STAGE_ORDER.length - 1];
    },
    /** First beat is open; each next beat needs all 3 stars on the one before. */
    isUnlocked(index, beats) {
      if (index <= 0) return true;
      const prev = beats[index - 1];
      return !!prev && api.starCount(prev.id) >= 3;
    },
    get settings() {
      return { ...state.settings };
    },
    setSetting(key, value) {
      state.settings[key] = value;
      save();
    },
    /** Grown-up reset: clears stars, keeps settings. */
    resetProgress() {
      state.stars = {};
      save();
    },
  };
  return api;
}
