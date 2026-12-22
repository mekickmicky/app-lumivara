const { randomUUID } = require('node:crypto');

const DEFAULT_INTERVAL_MS = 1200;
// Once the game's Auto matches the wanted state nothing needs fixing quickly; setDesired/setReady still reconcile at once.
const SYNCED_INTERVAL_MS = 3000;
// Short cap: Auto often fails to apply while dead or warping, and the game turns Auto off on revive,
// so a long backoff left the character standing without Auto for up to 30 s after reviving.
const MAX_RETRY_MS = 5_000;

function createAutoControlController({ request, report = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, intervalMs = DEFAULT_INTERVAL_MS }) {
  let enabled = false;
  let actual = null;
  let phase = 'WAITING_FOR_GAME';
  let error = '';
  let ready = false;
  let disposed = false;
  let timer = null;
  let generation = 0;
  let running = false;
  let retryDelay = intervalMs;
  // Held while the app walks back to the farm spot on the farm map: the game drops Auto when a walk
  // command is sent, and switching it back on mid-walk cancels the walk. Turning Auto off is still allowed.
  let held = false;

  const snapshot = () => ({ enabled, actual, phase, error, held, managed: true, updatedAt: Date.now() });
  const publish = () => report(snapshot());
  const schedule = (token, delay = intervalMs) => {
    if (disposed || !ready || token !== generation) return;
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => { timer = null; void reconcile(token); }, delay);
  };
  const read = async (token) => {
    const result = await request({ requestId: randomUUID(), action: 'farmState', isCurrent: () => !disposed && token === generation });
    if (!result?.success) throw new Error(result?.reason || 'auto-state-unavailable');
    const value = result.state?.auto;
    return value === 'true' ? true : value === 'false' ? false : null;
  };
  const reconcile = async (token = generation) => {
    if (disposed || !ready || token !== generation) return;
    if (running) return;
    running = true;
    try {
      const observed = await read(token);
      if (disposed || token !== generation) return;
      actual = observed;
      if (observed === null) throw new Error('auto-state-unavailable');
      if (observed !== enabled && held && enabled) {
        phase = 'HELD'; error = ''; retryDelay = intervalMs;
      } else if (observed !== enabled) {
        phase = 'APPLYING'; error = ''; publish();
        const response = await request({ requestId: randomUUID(), action: 'farmSetAuto', enabled, isCurrent: () => !disposed && token === generation });
        if (disposed || token !== generation) return;
        if (!response?.success) throw new Error(response?.reason || 'auto-control-unavailable');
        const responseAuto = response.state?.auto;
        const verified = responseAuto === 'true' ? true : responseAuto === 'false' ? false : await read(token);
        if (disposed || token !== generation) return;
        actual = verified;
        if (verified !== enabled) throw new Error('auto-readback-mismatch');
      }
      if (phase !== 'HELD' || actual === enabled) { phase = actual === enabled ? 'SYNCED' : 'APPLYING'; error = ''; retryDelay = intervalMs; }
    } catch (failure) {
      if (disposed || token !== generation) return;
      phase = 'ERROR'; error = failure?.message || 'auto-control-failed'; retryDelay = Math.min(MAX_RETRY_MS, Math.max(intervalMs, retryDelay * 2));
    } finally {
      running = false;
      if (!disposed) {
        publish();
        if (token === generation) schedule(token, phase === 'SYNCED' ? Math.max(retryDelay, SYNCED_INTERVAL_MS) : retryDelay);
        else if (ready) void reconcile(generation);
      }
    }
  };
  const setDesired = (value) => {
    enabled = value === true;
    generation += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
    phase = ready ? 'CHECKING' : 'WAITING_FOR_GAME'; error = '';
    publish();
    if (ready) void reconcile(generation);
    return snapshot();
  };
  const setReady = (value) => {
    const next = value === true;
    if (ready === next) { if (next) void reconcile(generation); return snapshot(); }
    ready = next;
    generation += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (!ready) actual = null;
    phase = ready ? 'CHECKING' : 'WAITING_FOR_GAME'; error = '';
    publish();
    if (ready) void reconcile(generation);
    return snapshot();
  };
  const setHeld = (value) => {
    const next = value === true;
    if (held === next) return snapshot();
    held = next;
    generation += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
    phase = ready ? 'CHECKING' : 'WAITING_FOR_GAME'; error = '';
    publish();
    if (ready) void reconcile(generation);
    return snapshot();
  };
  const dispose = () => {
    disposed = true; ready = false; generation += 1;
    if (timer !== null) clearTimer(timer);
    timer = null;
  };
  return { setDesired, setReady, setHeld, reconcile: () => reconcile(generation), dispose, snapshot };
}

module.exports = { createAutoControlController, DEFAULT_INTERVAL_MS, MAX_RETRY_MS };
