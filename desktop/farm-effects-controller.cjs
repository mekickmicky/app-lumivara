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
  let backgrounded = false;
  const backgroundSuppressionTokens = new Set();
  let dashTimer = null;
  let dashGeneration = 0;
  let dashFailures = 0;
  let dashStatus = config.dashEnabled ? 'WAITING_FOR_PAGE' : 'OFF';
  let dashError = '';
  let canvasStatus = config.canvasDisabled ? 'WAITING_FOR_PAGE' : 'OFF';
  let canvasError = '';
  let appliedCanvas = null;
  let appliedBackgrounded = null;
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
      // Dash button on cooldown: not an error, just try again shortly (like my-game-helper).
      if (result && !result.success && result.reason === 'dash-button-unavailable') { scheduleDash(token, DASH_RETRY_MS); return; }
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
  const applyCanvas = (enabled, force = false, forceBackground = false) => {
    void enabled;
    const desired = targetCanvas();
    if (!pageReady || stopped) { canvasStatus = desired ? 'WAITING_FOR_PAGE' : 'OFF'; publish(); return Promise.resolve({ success: true, reason: 'waiting-for-page' }); }
    canvasQueue = canvasQueue.catch(() => {}).then(async () => {
      if (!pageReady || stopped) return { success: false, reason: 'game-page-unavailable' };
      const latest = targetCanvas();
      const latestBackgrounded = targetBackgrounded();
      let result = { success: true, reason: 'already-applied' };
      if (appliedBackgrounded !== latestBackgrounded || forceBackground) {
        result = await call('farmSetCanvasBackgrounded', { enabled: latestBackgrounded });
        if (!result.success) {
          canvasStatus = 'ERROR'; canvasError = result.reason || 'background-canvas-setting-failed'; publish(); return result;
        }
        appliedBackgrounded = latestBackgrounded;
      }
      if (appliedCanvas !== latest || force) {
        result = await call('farmSetCanvas', { enabled: latest });
        if (!result.success) {
          canvasStatus = 'ERROR'; canvasError = result.reason || 'canvas-setting-failed'; publish(); return result;
        }
        appliedCanvas = latest;
      }
      canvasStatus = (latest || latestBackgrounded) ? 'ACTIVE' : 'OFF'; canvasError = '';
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
  // "Disable canvas" only applies while the account is in the background: the
  // account whose tab is open must always show its game canvas.
  // Ctrl+C on the open tab: a temporary canvas off/on for that tab only (not saved), reset when
  // the tab goes to the background. Background tabs follow the saved canvasDisabled setting.
  let foregroundCanvasOff = false;
  const targetCanvas = () => !traveling && (backgrounded ? config.canvasDisabled === true : foregroundCanvasOff);
  const targetBackgrounded = () => backgrounded || backgroundSuppressionTokens.size > 0;
  const setBackgroundSuppression = (token, enabled) => {
    if (typeof token !== 'string' || !token) return Promise.resolve({ success: false, reason: 'invalid-background-suppression-token' });
    if (enabled === true) backgroundSuppressionTokens.add(token);
    else backgroundSuppressionTokens.delete(token);
    // Safe return can target a live game bridge while its WebContentsView is
    // hidden, before this controller has received pageAvailable for that view.
    // The request callback performs the authoritative bridge/lifecycle check.
    if (stopped) return Promise.resolve({ success: false, reason: 'farm-effects-stopped' });
    canvasQueue = canvasQueue.catch(() => {}).then(async () => {
      if (stopped) return { success: false, reason: 'farm-effects-stopped' };
      const latest = targetBackgrounded();
      const result = await request({ requestId: randomUUID(), action: 'farmSetCanvasBackgrounded', enabled: latest });
      if (result.success) { appliedBackgrounded = latest; canvasError = ''; canvasStatus = (targetCanvas() || latest) ? 'ACTIVE' : 'OFF'; }
      else { canvasStatus = 'ERROR'; canvasError = result.reason || 'background-canvas-setting-failed'; }
      publish();
      return result;
    }).catch((error) => { canvasStatus = 'ERROR'; canvasError = error.message || 'background-canvas-setting-failed'; publish(); return { success: false, reason: canvasError }; });
    return canvasQueue;
  };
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
    // A Canvas toggle (Ctrl+C) always re-syncs the page, so a canvas left hidden by an
    // earlier background/foreground race comes back.
    const canvasToggled = config.canvasDisabled !== previousCanvas;
    if (canvasToggled || appliedCanvas !== targetCanvas()) await applyCanvas(targetCanvas(), canvasToggled, canvasToggled);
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
  const setBackgrounded = async (value) => {
    const next = value === true;
    // Foreground again (tab selected): always reconcile the page even if the cached state says
    // it is already shown, so a canvas hidden out of step with this controller is restored.
    if (backgrounded === next) return applyCanvas(targetCanvas(), !next, !next);
    const wasBackgrounded = backgrounded;
    backgrounded = next;
    if (next) foregroundCanvasOff = false;
    // Background suppression uses reversible CSS and keeps game canvas nodes
    // connected; force a DOM reconciliation when the selected account returns.
    return applyCanvas(targetCanvas(), wasBackgrounded && !next, wasBackgrounded && !next);
  };
  const pageUnavailable = () => {
    pageReady = false; appliedCanvas = null; appliedBackgrounded = null; dashGeneration += 1; clearDashTimer();
    rangeGeneration += 1; clearRangeTimer(); rangeApplied = null;
    if (rangeConfigured) rangeStatus = 'WAITING_FOR_PAGE';
    if (config.dashEnabled) dashStatus = 'WAITING_FOR_PAGE';
    if (config.canvasDisabled && !traveling) canvasStatus = 'WAITING_FOR_PAGE';
    publish();
  };
  const pageAvailable = async () => {
    stopped = false; pageReady = true; appliedCanvas = null; appliedBackgrounded = null;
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
    if (pageReady && (appliedCanvas === true || appliedBackgrounded === true || backgroundSuppressionTokens.size > 0)) {
      const previousBackgrounded = backgrounded;
      const previousCanvasPreference = config.canvasDisabled;
      const previousTokens = [...backgroundSuppressionTokens];
      backgrounded = false; backgroundSuppressionTokens.clear(); config = { ...config, canvasDisabled: false };
      stopped = false; await applyCanvas(false, true, true); stopped = true;
      previousTokens.forEach((token) => backgroundSuppressionTokens.add(token));
      backgrounded = previousBackgrounded; config = { ...config, canvasDisabled: previousCanvasPreference };
    }
    pageReady = false; publish();
  };
  const toggleForegroundCanvas = async () => {
    foregroundCanvasOff = !foregroundCanvasOff;
    const result = await applyCanvas(targetCanvas(), true, true);
    return { ...result, enabled: foregroundCanvasOff };
  };
  return { configure, setTraveling, setBackgrounded, toggleForegroundCanvas, setBackgroundSuppression, pageAvailable, pageUnavailable, dispose, snapshot };
}

module.exports = { createFarmEffectsController, DASH_INTERVAL_MS, DASH_RETRY_MS, DASH_MAX_BACKOFF_MS };
