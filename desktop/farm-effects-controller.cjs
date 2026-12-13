const { randomUUID } = require('node:crypto');

const DASH_INTERVAL_MS = 2100;
const DASH_RETRY_MS = 200;
const DASH_MAX_BACKOFF_MS = 5000;

function createFarmEffectsController({ request, report = () => {}, initialConfig = {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let config = { ...initialConfig };
  const hasConfiguredRadius = (value) => (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value)));
  let rangeConfigured = typeof initialConfig.rangeEnabled === 'boolean' || hasConfiguredRadius(initialConfig.rangeRadius);
  let pageReady = false;
  let traveling = false;
  let stopped = false;
  let dashTimer = null;
  let dashGeneration = 0;
  let dashFailures = 0;
  let dashStatus = config.dashEnabled ? 'WAITING_FOR_PAGE' : 'OFF';
  let dashError = '';
  let canvasStatus = config.canvasDisabled ? 'WAITING_FOR_PAGE' : 'OFF';
  let canvasError = '';
  let appliedCanvas = null;
  let canvasQueue = Promise.resolve();
  let rangeStatus = rangeConfigured ? 'WAITING_FOR_PAGE' : 'OFF';
  let rangeError = '';
  let rangeMethod = null;
  let rangeApplied = null;
  let rangeTimer = null;
  let rangeGeneration = 0;
  let rangeAttempts = 0;
  const rangeRadius = () => Number(config.rangeRadius ?? 300);
  const rangeEnabled = () => config.rangeEnabled === true;
  const snapshot = () => ({ dashEnabled: config.dashEnabled === true, dashStatus, dashError, canvasDisabled: config.canvasDisabled === true, canvasStatus, canvasError, rangeEnabled: rangeEnabled(), rangeRadius: rangeRadius(), rangeStatus, rangeError, rangeMethod, traveling, pageReady });
  const publish = () => report(snapshot());
  const clearDashTimer = () => { if (dashTimer !== null) clearTimer(dashTimer); dashTimer = null; };
  const clearRangeTimer = () => { if (rangeTimer !== null) clearTimer(rangeTimer); rangeTimer = null; };
  const call = async (action, fields = {}) => {
    if (!pageReady || stopped) return { success: false, reason: pageReady ? 'farm-effects-stopped' : 'game-page-unavailable' };
    return request({ requestId: randomUUID(), action, ...fields });
  };
  const dashDelay = () => {
    if (dashFailures <= 1) return DASH_RETRY_MS;
    return Math.min(DASH_MAX_BACKOFF_MS, DASH_RETRY_MS * (2 ** Math.min(5, dashFailures - 1)));
  };
  const scheduleDash = (token, delay) => {
    if (stopped || !pageReady || traveling || config.dashEnabled !== true || token !== dashGeneration) return;
    clearDashTimer();
    dashTimer = setTimer(() => { dashTimer = null; void runDash(token); }, delay);
  };
  const runDash = async (token) => {
    if (stopped || !pageReady || traveling || !config.dashEnabled || token !== dashGeneration) return;
    try {
      const result = await call('farmDash');
      if (token !== dashGeneration || stopped || traveling || !config.dashEnabled) return;
      if (result.success) {
        dashFailures = 0; dashError = ''; dashStatus = 'REQUEST_SENT'; publish();
        scheduleDash(token, DASH_INTERVAL_MS);
      } else {
        dashFailures += 1; dashError = result.reason || 'dash-unavailable'; dashStatus = 'RETRYING'; publish();
        scheduleDash(token, dashDelay());
      }
    } catch (error) {
      if (token !== dashGeneration || stopped || traveling || !config.dashEnabled) return;
      dashFailures += 1; dashError = error.message || 'dash-request-failed'; dashStatus = 'RETRYING'; publish();
      scheduleDash(token, dashDelay());
    }
  };
  const applyCanvas = (enabled) => {
    const desired = enabled === true;
    if (!pageReady || stopped) { canvasStatus = desired ? 'WAITING_FOR_PAGE' : 'OFF'; publish(); return Promise.resolve({ success: true, reason: 'waiting-for-page' }); }
    if (appliedCanvas === desired) return Promise.resolve({ success: true, reason: 'already-applied' });
    canvasQueue = canvasQueue.catch(() => {}).then(async () => {
      if (!pageReady || stopped) return { success: false, reason: 'game-page-unavailable' };
      const result = await call('farmSetCanvas', { enabled: desired });
      if (result.success) { appliedCanvas = desired; canvasStatus = desired ? 'ACTIVE' : 'OFF'; canvasError = ''; }
      else { canvasStatus = 'ERROR'; canvasError = result.reason || 'canvas-setting-failed'; }
      publish();
      return result;
    }).catch((error) => { canvasStatus = 'ERROR'; canvasError = error.message || 'canvas-setting-failed'; publish(); return { success: false, reason: canvasError }; });
    return canvasQueue;
  };
  const scheduleRangeRetry = (token, delay) => {
    if (stopped || !pageReady || !rangeConfigured || token !== rangeGeneration) return;
    clearRangeTimer();
    rangeTimer = setTimer(() => { rangeTimer = null; void applyRange(token); }, delay);
  };
  const applyRange = async (token = rangeGeneration) => {
    if (!rangeConfigured) { rangeStatus = 'OFF'; rangeError = ''; publish(); return { success: true, reason: 'range-not-configured' }; }
    if (!pageReady || stopped) { rangeStatus = 'WAITING_FOR_PAGE'; publish(); return { success: false, reason: 'game-page-unavailable' }; }
    if (token !== rangeGeneration) return { success: false, reason: 'cancelled' };
    rangeStatus = 'APPLYING'; publish();
    try {
      const result = await call('farmSetRange', { rangeEnabled: rangeEnabled(), rangeRadius: rangeRadius() });
      if (token !== rangeGeneration || stopped || !pageReady) return { success: false, reason: 'cancelled' };
      if (result.success) {
        rangeApplied = { rangeEnabled: rangeEnabled(), rangeRadius: rangeRadius() };
        rangeStatus = 'ACTIVE'; rangeError = ''; rangeMethod = result.method || null; rangeAttempts = 0; clearRangeTimer(); publish();
        return result;
      }
      rangeError = result.reason || 'farm-range-apply-failed';
      if (String(result.reason || '').includes('invalid')) { rangeStatus = 'ERROR'; publish(); return result; }
      rangeStatus = result.reason === 'world-boss-room-active' || result.deferred === true ? 'WAITING_FOR_WORLD_BOSS' : 'WAITING_FOR_CONTROLS';
      rangeAttempts += 1;
      const delay = result.reason === 'world-boss-room-active' || result.deferred === true ? 5000 : Math.min(5000, 500 * (2 ** Math.min(4, rangeAttempts - 1)));
      scheduleRangeRetry(token, delay); publish();
      return result;
    } catch (error) {
      if (token !== rangeGeneration || stopped || !pageReady) return { success: false, reason: 'cancelled' };
      rangeError = error.message || 'farm-range-apply-failed'; rangeStatus = 'WAITING_FOR_CONTROLS'; rangeAttempts += 1;
      scheduleRangeRetry(token, Math.min(5000, 500 * (2 ** Math.min(4, rangeAttempts - 1)))); publish();
      return { success: false, reason: rangeError };
    }
  };
  const targetCanvas = () => config.canvasDisabled === true && !traveling;
  const configure = async (nextConfig = {}) => {
    const previousDash = config.dashEnabled === true;
    const previousCanvas = config.canvasDisabled === true;
    const previousRangeEnabled = rangeEnabled();
    const previousRangeRadius = rangeRadius();
    if (typeof nextConfig.rangeEnabled === 'boolean' || hasConfiguredRadius(nextConfig.rangeRadius)) rangeConfigured = true;
    config = { ...config, ...nextConfig };
    if (config.dashEnabled === true && !previousDash) {
      dashFailures = 0; dashGeneration += 1;
      dashStatus = traveling ? 'PAUSED_FOR_TRAVEL' : pageReady ? 'READY' : 'WAITING_FOR_PAGE';
    } else if (config.dashEnabled !== true && previousDash) {
      dashGeneration += 1; clearDashTimer(); dashStatus = 'OFF'; dashError = ''; dashFailures = 0;
    }
    if (config.canvasDisabled !== previousCanvas || appliedCanvas !== targetCanvas()) await applyCanvas(targetCanvas());
    if (rangeConfigured && (previousRangeEnabled !== rangeEnabled() || previousRangeRadius !== rangeRadius() || !rangeApplied || rangeApplied.rangeEnabled !== rangeEnabled() || rangeApplied.rangeRadius !== rangeRadius())) {
      rangeGeneration += 1; rangeAttempts = 0; clearRangeTimer(); rangeApplied = null;
      if (pageReady) await applyRange(rangeGeneration); else rangeStatus = 'WAITING_FOR_PAGE';
    }
    if (config.dashEnabled && pageReady && !traveling) scheduleDash(dashGeneration, previousDash ? DASH_INTERVAL_MS : 0);
    publish();
    return { success: canvasStatus !== 'ERROR', reason: canvasError || 'farm-effects-configured', ...snapshot() };
  };
  const setTraveling = async (value) => {
    const next = value === true;
    if (traveling === next) return { success: true, reason: 'travel-state-unchanged' };
    traveling = next;
    if (next) {
      dashGeneration += 1; clearDashTimer();
      if (config.dashEnabled) dashStatus = 'PAUSED_FOR_TRAVEL';
      const result = await applyCanvas(false);
      publish();
      return result;
    }
    const result = await applyCanvas(targetCanvas());
    if (config.dashEnabled && pageReady && !stopped) { dashStatus = 'READY'; scheduleDash(dashGeneration, 0); }
    publish();
    return result;
  };
  const pageUnavailable = () => {
    pageReady = false; appliedCanvas = null; dashGeneration += 1; clearDashTimer();
    rangeGeneration += 1; clearRangeTimer(); rangeApplied = null;
    if (rangeConfigured) rangeStatus = 'WAITING_FOR_PAGE';
    if (config.dashEnabled) dashStatus = 'WAITING_FOR_PAGE';
    if (config.canvasDisabled && !traveling) canvasStatus = 'WAITING_FOR_PAGE';
    publish();
  };
  const pageAvailable = async () => {
    stopped = false; pageReady = true; appliedCanvas = null;
    await applyCanvas(targetCanvas());
    if (rangeConfigured) { rangeGeneration += 1; rangeAttempts = 0; rangeApplied = null; await applyRange(rangeGeneration); }
    dashGeneration += 1;
    if (config.dashEnabled && !traveling) { dashStatus = 'READY'; scheduleDash(dashGeneration, 0); }
    else if (config.dashEnabled) dashStatus = 'PAUSED_FOR_TRAVEL';
    publish();
    return snapshot();
  };
  const dispose = async () => {
    stopped = true; dashGeneration += 1; clearDashTimer();
    rangeGeneration += 1; clearRangeTimer();
    if (pageReady && appliedCanvas === true) {
      stopped = false; await applyCanvas(false); stopped = true;
    }
    pageReady = false; publish();
  };
  return { configure, setTraveling, pageAvailable, pageUnavailable, dispose, snapshot };
}

module.exports = { createFarmEffectsController, DASH_INTERVAL_MS, DASH_RETRY_MS, DASH_MAX_BACKOFF_MS };
