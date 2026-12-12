// DEV STAND-IN for js/ears.js (contract in SPEC.md). Not shipped: app.js uses it only with USE_STUBS / ?stubs=1.
export function createEars(audioCtx) {
  const cbs = [];
  return {
    async start() {},
    stop() {},
    onHit(cb) { cbs.push(cb); },
    tapHit(time) { cbs.forEach((cb) => cb(time, { source: 'tap' })); },
    async calibrate() { return 60; },
  };
}
