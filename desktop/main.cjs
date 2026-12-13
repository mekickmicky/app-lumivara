const { app, BrowserWindow, WebContentsView, ipcMain, session, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { lowResourceSettingsScript } = require('./low-resource-settings.cjs');
const {
  accountTabDataScript,
  normalizeAccountTabData,
  updateSavedAccountTabData,
  liveAccountTabInfo,
} = require('./account-tab-data.cjs');
const { drawerBounds } = require('./drawer-layout.cjs');
const { installEarlyPageBridge, loadWithEarlyPageBridge, evaluateBridgeRequest: evaluateBridgeRequestRaw, dispatchLoginAndConfirm, dispatchSelectorAndConfirm } = require('./game-page-bridge.cjs');
const { normalizeFarmPoint, storedFarmPoint } = require('./farm-point-data.cjs');
const { normalizeBuffPresets, applyBuffPreset } = require('./buff-presets.cjs');
const { normalizeSharedFarmPresets, applyFarmPreset, readSharedFarmPresets, writeSharedFarmPresets } = require('./farm-presets-store.cjs');
const { executeDashboardFarmCommand } = require('./dashboard-farm-command.cjs');
const { runAccountEntryFlow, persistConfirmedManualCharacterIndex } = require('./account-entry-flow.cjs');
const { writeProfileStore, readProfileStore } = require('./profile-store.cjs');
const { classifyGameNavigation, handleGameDidNavigate } = require('./game-navigation.cjs');
const { DEFAULT_BUFF_CONFIG, normalizeBuffConfig, createBuffController } = require('./buff-controller.cjs');
const { createAutoFarmController } = require('./auto-farm-controller.cjs');
const { createAutoControlController } = require('./auto-control-controller.cjs');
const { createDashboardGameAccess } = require('./dashboard-game-access.cjs');
const { gameAutoDesired, setGameAutoDesired } = require('./game-auto-preferences.cjs');
const { createFarmEffectsController } = require('./farm-effects-controller.cjs');
const { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord } = require('./dashboard-data.cjs');
const { createDashboardMaintenanceController, dashboardMaintenanceScript } = require('./dashboard-maintenance-controller.cjs');

const GAME_URL = 'https://lumivaraonline.com/';
const GOOGLE_HOST_SUFFIX = '.google.com';
const MIN_VIEW_WIDTH = 300;
const MIN_VIEW_HEIGHT = 180;
const MAX_ACCOUNTS = 12;
const MAX_EVENTS_PER_ACCOUNT = 80;
const CHARACTER_REFRESH_MS = 3000;

let windowRef = null;
let drawerView = null;
let drawerExpanded = false;
let gameViewport = null;
let profiles = [];
let profileStorePath = '';
let farmPresetStorePath = '';
let sharedFarmPresets = [];
let dashboardStorePath = '';
let eventSequence = 0;
let visibleAccountId = null;
let selectionVersion = 0;
let farmMinimapPreviewAccountId = null;
const farmMinimapFrames = new Map();
const gameViews = new Map();
const accountStates = new Map();
const accountEvents = new Map();
const accountInfos = new Map();
const accountReadiness = new Map();
const pageBridgeLifecycles = new Map();
const pageBridgeInstalls = new Map();
const pageGenerations = new Map();
const buffControllers = new Map();
const autoFarmControllers = new Map();
const autoControlControllers = new Map();
const autoControlToggleGenerations = new Map();
const dashboardFarmPreflightInFlight = new Set();
const dashboardFarmAccessLeases = new Map();
const farmTravelAccessLeases = new Map();
const dashboardAccessStates = new Map();
let dashboardGameAccess = null;
const farmEffectsControllers = new Map();
const buffLogs = new Map();
const buffPointSessionBaselines = new Map();
const buffSurfaceByAccount = new Map();
const buffOverlayByAccount = new Map();
const settingsInFlight = new Set();
const dashboardFarmCommandInFlight = new Set();
const identityRefreshInFlight = new Set();
const manualSlotPersistInFlight = new Set();

function evaluateBridgeRequest(debuggerApi, request, timeoutMs) {
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents.debugger === debuggerApi);
  const profile = entry ? profiles.find((item) => item.id === entry[0]) : null;
  const policyRequest = profile ? { autoPolicyManaged: true, autoPolicyEnabled: gameAutoDesired(profile) } : {};
  return evaluateBridgeRequestRaw(debuggerApi, { ...request, ...policyRequest }, timeoutMs);
}
let characterRefreshTimer = null;
let profileSaveQueue = Promise.resolve();
let farmPresetSaveQueue = Promise.resolve();
const dashboardData = new Map();
const dashboardErrors = new Map();
const dashboardDeaths = new Map();
const dashboardPolls = new Set();
let dashboardSaveQueue = Promise.resolve();
let dashboardMaintenance = null;
let dashboardIsOpen = true;
let dashboardSelectedAccountId = null;
const dashboardMaintenanceStates = new Map();
const dashboardMaintenanceDesiredSave = new Map();
const dashboardManagedSavers = new Set();
let dashboardOperationToken = 0;
let accountEntryGeneration = 0;
let activeEntryAccountId = null;
const accountEntryStatuses = new Map();

async function saveDashboardDeaths() {
  const save = dashboardSaveQueue.catch(() => {}).then(async () => {
    const tempPath = `${dashboardStorePath}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(Object.fromEntries(dashboardDeaths)), 'utf8');
    await fs.rename(tempPath, dashboardStorePath);
  });
  dashboardSaveQueue = save;
  return save;
}

async function pollDashboardProfile(profile) {
  const view = gameViews.get(profile.id);
  if (dashboardPolls.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
    || !isAllowedGameUrl(view.webContents.getURL())) return;
  dashboardPolls.add(profile.id);
  const generation = pageGenerations.get(profile.id) || 0;
  try {
    const raw = await view.webContents.executeJavaScript(DASHBOARD_POLL_SCRIPT, true);
    if (!profiles.includes(profile) || gameViews.get(profile.id) !== view || view.webContents.isDestroyed()
      || (pageGenerations.get(profile.id) || 0) !== generation) return;
    const normalized = normalizeDashboardData(raw);
    const previousData = dashboardData.get(profile.id);
    const data = normalized ? {
      ...normalized,
      storage: normalized.storage ?? previousData?.storage ?? null,
      storageMax: normalized.storageMax ?? previousData?.storageMax ?? null,
    } : null;
    if (!data) {
      const error = 'อ่านข้อมูลหน้าเกมไม่ได้';
      dashboardErrors.set(profile.id, error);
      send('accounts:dashboard', dashboardAccountSnapshot(profile, { error }));
      return;
    }
    dashboardErrors.delete(profile.id);
    dashboardData.set(profile.id, data);
    const previous = dashboardDeaths.get(profile.id);
    const next = updateDeathRecord(previous, data);
    dashboardDeaths.set(profile.id, next);
    if (JSON.stringify(previous || {}) !== JSON.stringify(next)) await saveDashboardDeaths();
    send('accounts:dashboard', dashboardAccountSnapshot(profile, { data, deaths: next }));
  } catch (error) {
    if (!profiles.includes(profile) || gameViews.get(profile.id) !== view || view.webContents.isDestroyed()
      || (pageGenerations.get(profile.id) || 0) !== generation) return;
    const message = error instanceof Error ? error.message : String(error);
    dashboardErrors.set(profile.id, message.slice(0, 180));
    send('accounts:dashboard', dashboardAccountSnapshot(profile, { error: dashboardErrors.get(profile.id) }));
  } finally {
    dashboardPolls.delete(profile.id);
  }
}

function pollDashboard() {
  for (const profile of profiles) void pollDashboardProfile(profile);
}

function dashboardAccountSnapshot(profile, extra = {}) {
  return { accountId: profile.id, data: dashboardData.get(profile.id) || null,
    deaths: dashboardDeaths.get(profile.id) || updateDeathRecord(null, null),
    farmPoint: profile.automation?.farmPoint || null, farmPresets: sharedFarmPresets,
    gameAuto: { desired: gameAutoDesired(profile), ...(autoControlControllers.get(profile.id)?.snapshot() || { actual: null, phase: 'WAITING_FOR_GAME', error: '' }) },
    gameAccess: dashboardAccessStates.get(profile.id) || { phase: 'idle', error: '' },
    autoFarm: autoFarmControllers.get(profile.id)?.snapshot() || { enabled: false, phase: 'OFF', error: '' }, ...extra };
}

function send(channel, payload) {
  if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.send(channel, payload);
}

function sendDrawer(channel, payload) {
  if (drawerView && !drawerView.webContents.isDestroyed()) drawerView.webContents.send(channel, payload);
}

function drawerSnapshot() {
  const profile = profiles.find((item) => item.id === visibleAccountId);
  return {
    accountId: profile?.id || null,
    name: profile ? (profile.characterName || profile.name) : '',
    selectionVersion,
    events: profile ? (accountEvents.get(profile.id) || []) : [],
    automation: profile ? emptyAutomationSnapshot(profile.id, profile) : null,
  };
}

function emptyAutomationSnapshot(accountId, profile = null) {
  const storedBuff = profile?.automation?.buffConfig || {};
  const liveBuff = buffControllers.get(accountId)?.snapshot();
  return {
    accountId,
    farmPoint: profile?.automation?.farmPoint || null,
    buffPoint: profile?.automation?.buffPoint || null,
    buffSeconds: 50,
    buffRotation: { characterRotationEnabled: false, characterIndex: 0, sitAfterLogin: false },
    farmConfig: { rangeEnabled: false, rangeRadius: 300, ...(profile?.automation?.farmConfig || {}) },
    farmPresets: sharedFarmPresets,
    buffPresets: profile?.automation?.buffPresets || [],
    buffConfig: normalizeBuffConfig(storedBuff),
    buffLogs: buffLogs.get(accountId) || [],
    autoFarm: autoFarmControllers.get(accountId)?.snapshot() || { status: 'OFF', phase: 'OFF', error: '' },
    farmEffects: farmEffectsControllers.get(accountId)?.snapshot() || { dashEnabled: profile?.automation?.farmConfig?.dashEnabled === true, canvasDisabled: profile?.automation?.farmConfig?.canvasDisabled === true, dashStatus: 'WAITING_FOR_PAGE', canvasStatus: 'WAITING_FOR_PAGE', dashError: '', canvasError: '' },
    buff: { status: liveBuff?.enabled ? 'ON' : 'OFF', phase: liveBuff?.phase || 'OFF', error: liveBuff?.error || '', nextRunAt: liveBuff?.nextRunAt || null },
  };
}

function assertDrawerAccountRequest(event, accountId) {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) {
    throw new Error('คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก');
  }
}

function appendBuffLog(accountId, item) {
  const rows = buffLogs.get(accountId) || [];
  rows.push({ at: new Date().toISOString(), phase: item.phase || '', message: String(item.message || item.reason || ''), level: item.level || 'info' });
  if (rows.length > 100) rows.splice(0, rows.length - 100);
  buffLogs.set(accountId, rows);
  const profile = profiles.find((row) => row.id === accountId);
  if (profile) recordEvent(profile, item.level === 'error' ? 'error' : 'info', `Buff: ${item.phase ? `${item.phase} · ` : ''}${String(item.message || item.reason || '')}`);
  if (profile?.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
}

function buffPointSignature(point) {
  if (!point || typeof point !== 'object') return '';
  return JSON.stringify({ mapKey: point.mapKey, mapName: point.mapName, x: Number(point.x), y: Number(point.y), channel: point.channel ?? null, channelType: point.channelType || 'normal' });
}

function publishBuffOverlay(profile) {
  if (!profile) return;
  const controller = buffControllers.get(profile.id);
  const live = controller?.snapshot() || { enabled: false, phase: 'OFF', nextRunAt: null, config: profile.automation?.buffConfig || {} };
  const surface = buffSurfaceByAccount.get(profile.id) || {};
  const overlay = {
    accountId: profile.id,
    enabled: live.enabled === true,
    rotationEnabled: live.enabled === true && live.config?.characterRotationEnabled === true && live.config?.screenSaverEnabled !== true,
    phase: live.phase || 'OFF',
    nextActionAt: live.nextRunAt || null,
    selectorVisible: surface.selectorVisible === true,
    gameReady: surface.gameReady === true,
    characterSlots: Number(surface.characterSlots) || 0,
  };
  buffOverlayByAccount.set(profile.id, overlay);
  send('accounts:buff-overlay', overlay);
}

function updateBuffSurface(profile, state) {
  if (!profile) return;
  buffSurfaceByAccount.set(profile.id, {
    selectorVisible: state?.selectorVisible === true,
    gameReady: state?.gameReady === true,
    characterSlots: Number(state?.characterSlots) || 0,
  });
  publishBuffOverlay(profile);
}

function clearBuffSurface(profile) {
  if (!profile) return;
  buffSurfaceByAccount.set(profile.id, { selectorVisible: false, gameReady: false, characterSlots: 0 });
  publishBuffOverlay(profile);
}

function ensureBuffController(profile) {
  if (buffControllers.has(profile.id)) return buffControllers.get(profile.id);
  const controller = createBuffController({
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      if (request.action === 'buffClick' && request.name === 'character-selector') {
        const result = await dispatchSelectorAndConfirm({
          dispatch: () => evaluateBridgeRequest(view.webContents.debugger, request, 20000),
          readState: async () => {
            if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
            if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
            const state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffState' }, 5000);
            if (!state.success) throw new Error(state.reason || 'game-state-unavailable');
            return state.state;
          },
          characterIndex: Number(request.index) || 0,
          isCurrent: request.isCurrent,
        });
        if (result.success) updateBuffSurface(profile, result.state);
        return result;
      }
      if (request.action === 'buffDoubleClickCharacter') {
        const result = await dispatchLoginAndConfirm({
          dispatch: () => evaluateBridgeRequest(view.webContents.debugger, request, 20000),
          readState: async () => {
            if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
            if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
            const state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffState' }, 5000);
            if (!state.success) throw new Error(state.reason || 'game-state-unavailable');
            return state.state;
          },
          isCurrent: request.isCurrent,
        });
        if (result.success) updateBuffSurface(profile, result.state);
        return result;
      }
      const generation = pageGenerations.get(profile.id) || 0;
      const result = await evaluateBridgeRequest(view.webContents.debugger, request, 20000);
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      return result;
    },
    report: (status) => {
      const live = accountStates.get(profile.id) || {};
      live.buff = status;
      accountStates.set(profile.id, live);
      if (status.status === 'OFF') clearBuffSurface(profile);
      else publishBuffOverlay(profile);
      if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    },
    log: (item) => appendBuffLog(profile.id, item),
    onFarmPointChange: async (point, token) => {
      const runtime = buffControllers.get(profile.id)?.snapshot();
      const baseline = buffPointSessionBaselines.get(profile.id);
      if (!runtime?.enabled || runtime.generation !== token || !baseline || baseline.generation !== token
        || buffPointSignature(profile.automation?.buffPoint) !== baseline.signature) return;
      profile.automation = { ...(profile.automation || {}), buffPoint: await normalizeFarmPoint(point, point?.source === 'game-read' ? 'game-read' : 'manual') };
      baseline.signature = buffPointSignature(profile.automation.buffPoint);
      await saveProfiles();
      sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    },
  });
  buffControllers.set(profile.id, controller);
  return controller;
}

function ensureAutoControlController(profile) {
  if (autoControlControllers.has(profile.id)) return autoControlControllers.get(profile.id);
  const controller = createAutoControlController({
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = pageGenerations.get(profile.id) || 0;
      let result;
      if (request.action === 'farmSetAuto') {
        const access = await acquireDashboardGameAccess(profile, `auto-control:${randomUUID()}`);
        if (!access.success) throw new Error(access.reason || 'game-access-failed');
        try {
          result = await evaluateBridgeRequest(view.webContents.debugger, request, 5000);
          if (!result?.success) throw new Error(result?.reason || 'auto-control-unavailable');
          const verified = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
          if (!verified?.success || verified.state?.auto !== String(request.enabled === true)) throw new Error(verified?.reason || 'auto-readback-failed');
          result = { ...result, state: verified.state };
        } finally {
          const released = await access.release();
          if (!released.success) throw new Error(released.reason || 'save-mode-restore-failed');
        }
      } else {
        result = await evaluateBridgeRequest(view.webContents.debugger, request, 5000);
      }
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      return result;
    },
    report: (status) => {
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
    },
  });
  autoControlControllers.set(profile.id, controller);
  controller.setDesired(gameAutoDesired(profile));
  return controller;
}

function ensureAutoFarmController(profile) {
  if (autoFarmControllers.has(profile.id)) return autoFarmControllers.get(profile.id);
  const controller = createAutoFarmController({
    onTraveling: async (traveling) => {
      if (traveling && !farmTravelAccessLeases.has(profile.id)) {
        const access = await acquireDashboardGameAccess(profile, `farm-travel:${randomUUID()}`);
        if (!access.success) throw new Error(access.reason || 'game-access-failed');
        farmTravelAccessLeases.set(profile.id, access);
      } else if (!traveling && farmTravelAccessLeases.has(profile.id)) {
        const access = farmTravelAccessLeases.get(profile.id);
        farmTravelAccessLeases.delete(profile.id);
        const result = await access.release();
        if (!result.success) throw new Error(result.reason || 'save-mode-restore-failed');
      }
      await ensureFarmEffectsController(profile).setTraveling(traveling);
    },
    request: async (request) => {
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = pageGenerations.get(profile.id) || 0;
      const result = request.action === 'farmUnlockScreenSaver'
        ? await unlockScreenSaverWithDebugger(profile)
        : await evaluateBridgeRequest(view.webContents.debugger, request, 12000);
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (!result?.success) throw new Error(result?.reason || 'game-command-failed');
      return result;
    },
    report: (status) => {
      const live = accountStates.get(profile.id) || {};
      live.autoFarm = status;
      accountStates.set(profile.id, live);
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
      const commandAccess = dashboardFarmAccessLeases.get(profile.id);
      if (commandAccess && (status.phase === 'AT_FARM' || status.phase === 'AT_FARM_CHANNEL_MISMATCH' || status.phase === 'ERROR' || status.enabled === false)) {
        dashboardFarmAccessLeases.delete(profile.id);
        void commandAccess.release().then((released) => {
          if (!released.success) {
            dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: released.reason || 'save-mode-restore-failed' });
            send('accounts:dashboard', dashboardAccountSnapshot(profile));
          }
        });
      }
      if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    },
  });
  autoFarmControllers.set(profile.id, controller);
  return controller;
}

function ensureFarmEffectsController(profile) {
  if (farmEffectsControllers.has(profile.id)) return farmEffectsControllers.get(profile.id);
  const controller = createFarmEffectsController({
    initialConfig: profile.automation?.farmConfig || {},
    request: async (request) => {
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = pageGenerations.get(profile.id) || 0;
      const result = await evaluateBridgeRequest(view.webContents.debugger, request, 10000);
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      return result;
    },
    report: () => { if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile)); },
  });
  farmEffectsControllers.set(profile.id, controller);
  return controller;
}

function partitionFor(profile) {
  return `persist:lumivara-account-${profile.id}`;
}

function isAllowedGameUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && (parsed.hostname === 'lumivaraonline.com' || parsed.hostname.endsWith('.lumivaraonline.com'));
  } catch {
    return false;
  }
}

async function unlockScreenSaverWithDebugger(profile) {
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-not-ready' };
  const webContents = view.webContents;
  const generation = pageGenerations.get(profile.id) || 0;
  const isCurrent = () => gameViews.get(profile.id) === view && !webContents.isDestroyed()
    && (pageGenerations.get(profile.id) || 0) === generation;
  let geometry;
  try {
    geometry = await evaluateBridgeRequest(webContents.debugger, { requestId: randomUUID(), action: 'farmScreenSaverUnlockGeometry' }, 5000);
  } catch (error) { return { success: false, reason: error.message || 'save-mode-slider-unavailable' }; }
  if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
  if (!geometry?.success) return { success: false, reason: geometry?.reason || 'save-mode-slider-unavailable' };
  if (geometry.active === false) return { success: true, reason: 'save-mode-already-unlocked' };
  const { startX, endX, y } = geometry;
  const { width, height } = geometry.viewport || {};
  if (![startX, endX, y, width, height].every(Number.isFinite)
    || width <= 0 || height <= 0 || startX < 0 || endX <= startX || endX >= width || y < 0 || y >= height) {
    return { success: false, reason: 'save-mode-slider-geometry-unavailable' };
  }
  let pressed = false;
  let lastX = startX;
  try {
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y, button: 'none', buttons: 0 });
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y, button: 'left', buttons: 1, clickCount: 1 });
    pressed = true;
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (let step = 1; step <= 10; step += 1) {
      if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
      lastX = startX + (endX - startX) * step / 10;
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lastX, y, button: 'left', buttons: 1 });
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
    return { success: true, reason: 'save-mode-drag-dispatched' };
  } catch (error) {
    return { success: false, reason: error.message || 'save-mode-drag-failed' };
  } finally {
    if (pressed && !webContents.isDestroyed()) {
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lastX, y, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
    }
  }
}

function dashboardAutomationBusy(accountId, reason = '') {
  const farm = autoFarmControllers.get(accountId)?.snapshot();
  const buff = buffControllers.get(accountId)?.snapshot();
  const stableFarm = ['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(farm?.phase);
  const farmActive = farm?.enabled === true && !(reason === 'mode-sync' && stableFarm);
  return dashboardGameAccess?.isActive(accountId) === true || dashboardFarmPreflightInFlight.has(accountId)
    || dashboardFarmCommandInFlight.has(accountId) || Boolean(farmActive || farm?.stopping || buff?.enabled || buff?.stopping);
}

function dashboardWantedSave(accountId) {
  if (dashboardGameAccess?.isActive(accountId)) return false;
  return dashboardBaseWantedSave(accountId);
}

function dashboardBaseWantedSave(accountId) {
  if (dashboardMaintenanceDesiredSave.has(accountId)) return dashboardMaintenanceDesiredSave.get(accountId);
  return dashboardIsOpen;
}

function publishDashboardMaintenance(status) {
  dashboardMaintenanceStates.set(status.accountId, status);
  send('accounts:dashboard-maintenance', status);
}

function createDashboardMaintenance() {
  dashboardMaintenance?.stop();
  dashboardMaintenance = createDashboardMaintenanceController({
    getAccounts: () => profiles,
    isEligible: async (profile, reason) => {
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { eligible: false, reason: 'page-unavailable' };
      if (!isAllowedGameUrl(view.webContents.getURL()) || view.webContents.isLoading()) return { eligible: false, reason: 'page-not-ready' };
      if (dashboardAutomationBusy(profile.id, reason)) return { eligible: false, reason: 'automation-active' };
      const selectedUnlock = reason === 'mode-sync' && dashboardSelectedAccountId === profile.id && !dashboardWantedSave(profile.id);
      if (!dashboardIsOpen && visibleAccountId === profile.id && !selectedUnlock) return { eligible: false, reason: 'account-in-use' };
      return { eligible: true };
    },
    runAccount: async (profile, { signal, reason }) => {
      if (dashboardFarmCommandInFlight.has(profile.id)) return { success: false, reason: 'automation-active' };
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'page-unavailable' };
      const generation = pageGenerations.get(profile.id) || 0;
      const token = ++dashboardOperationToken;
      const wanted = dashboardWantedSave(profile.id);
      let canceledTask = false;
      const cancelPageOperation = () => {
        if (canceledTask || view.webContents.isDestroyed()) return;
        canceledTask = true;
        const desired = dashboardWantedSave(profile.id);
        void view.webContents.executeJavaScript(`(() => { window.__lumivaraMaintenanceDesiredSave = ${JSON.stringify(desired)}; window.__lumivaraMaintenanceToken = ${token + 1}; })()`, true).catch(() => {});
      };
      signal.addEventListener('abort', cancelPageOperation, { once: true });
      if (signal.aborted) cancelPageOperation();
      try {
        if (signal.aborted) return { success: false, reason: 'cancelled' };
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript(reason, wanted, token), true);
        if (signal.aborted || view.webContents.isDestroyed() || gameViews.get(profile.id) !== view
          || (pageGenerations.get(profile.id) || 0) !== generation) return { success: false, reason: 'cancelled' };
        if (raw?.success && reason === 'storage-refresh') {
          const previous = dashboardData.get(profile.id) || {};
          const data = { ...previous, storage: raw.storage, storageMax: raw.storageMax, sampledAt: new Date().toISOString() };
          dashboardData.set(profile.id, data);
          send('accounts:dashboard', dashboardAccountSnapshot(profile, { data, maintenance: dashboardMaintenanceStates.get(profile.id) || null }));
        }
        return raw;
      } catch (error) {
        if (signal.aborted) return { success: false, reason: 'cancelled' };
        return { success: false, reason: error.message || 'page-operation-failed' };
      } finally {
        signal.removeEventListener('abort', cancelPageOperation);
      }
    },
    onStatus: publishDashboardMaintenance,
  });
  dashboardMaintenance.start();
}

function ensureDashboardGameAccess() {
  if (dashboardGameAccess) return dashboardGameAccess;
  dashboardGameAccess = createDashboardGameAccess({
    isWantedSave: dashboardBaseWantedSave,
    waitForMaintenance: async (accountId) => {
      if (dashboardMaintenance?.isRunning(accountId)) dashboardMaintenance.invalidate(accountId);
      const deadline = Date.now() + 12_000;
      while (dashboardMaintenance?.isRunning(accountId) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
      return dashboardMaintenance?.isRunning(accountId)
        ? { success: false, reason: 'dashboard-maintenance-cleanup-timeout' }
        : { success: true };
    },
    readState: async (accountId) => {
      const profile = profiles.find((item) => item.id === accountId);
      const view = gameViews.get(accountId);
      if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
        || !isAllowedGameUrl(view.webContents.getURL()) || !pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
        return { success: false, reason: 'game-page-not-ready' };
      }
      try {
        const probe = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'probe' }, 5000);
        const state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
        if (!state.success) return { success: false, reason: state.reason || 'game-state-unavailable' };
        return { success: true, gameReady: probe.gameReady === true && probe.selectorVisible !== true, state: state.state };
      } catch (error) { return { success: false, reason: error.message || 'game-state-unavailable' }; }
    },
    unlock: async (accountId) => {
      const view = gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'game-page-unavailable' };
      return unlockScreenSaverWithDebugger(profiles.find((item) => item.id === accountId) || { id: accountId });
    },
    restore: async (accountId, desiredSave) => {
      const view = gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoading() || !isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
      const token = ++dashboardOperationToken;
      try {
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript('mode-sync', desiredSave, token), true);
        return raw?.success === true && raw.saveMode === desiredSave ? { success: true } : { success: false, reason: raw?.reason || 'save-mode-restore-not-confirmed' };
      } catch (error) { return { success: false, reason: error.message || 'save-mode-restore-not-confirmed' }; }
    },
    onStatus: (status) => {
      dashboardAccessStates.set(status.accountId, status);
      const profile = profiles.find((item) => item.id === status.accountId);
      if (profile) send('accounts:dashboard', dashboardAccountSnapshot(profile));
    },
  });
  return dashboardGameAccess;
}

async function acquireDashboardGameAccess(profile, owner) {
  return ensureDashboardGameAccess().acquire(profile.id, owner);
}

async function waitForGameAutoPolicy(profile, enabled, timeoutMs = 12_000) {
  const controller = ensureAutoControlController(profile);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = controller.snapshot();
    if (state.enabled === enabled && state.phase === 'SYNCED' && state.actual === enabled) return { success: true, state };
    if (state.enabled === enabled && state.phase === 'ERROR') return { success: false, reason: state.error || 'game-auto-not-applied', state };
    if (state.phase === 'WAITING_FOR_GAME') return { success: false, reason: 'game-page-not-ready', state };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return { success: false, reason: 'game-auto-readback-timeout', state: controller.snapshot() };
}

function isAllowedAuthUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && (parsed.hostname === 'google.com' || parsed.hostname.endsWith(GOOGLE_HOST_SUFFIX));
  } catch {
    return false;
  }
}

function publicProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    characterName: profile.characterName || '',
    className: profile.className || '',
    avatar: profile.avatar || '',
    createdAt: profile.createdAt,
  };
}

function safeNetworkError(error) {
  return String(error).match(/ERR_[A-Z_]+/)?.[0] || 'ไม่ทราบสาเหตุ';
}

async function saveProfiles() {
  const save = profileSaveQueue.catch(() => {}).then(async () => {
    await writeProfileStore(profileStorePath, profiles, fs);
  });
  profileSaveQueue = save;
  return save;
}

async function saveSharedFarmPresets(presets = sharedFarmPresets) {
  const save = farmPresetSaveQueue.catch(() => {}).then(async () => {
    await writeSharedFarmPresets(farmPresetStorePath, presets, fs);
  });
  farmPresetSaveQueue = save;
  return save;
}

function clearLiveAccountInfo(accountId) {
  if (!accountInfos.delete(accountId)) return;
  send('accounts:info', { accountId, level: '', silver: '', silverFull: '', hpPercent: null, spPercent: null });
}

async function refreshCharacter(profile) {
  const view = gameViews.get(profile.id);
  if (identityRefreshInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
    || !isAllowedGameUrl(view.webContents.getURL())) return;
  identityRefreshInFlight.add(profile.id);
  try {
    const data = normalizeAccountTabData(await view.webContents.executeJavaScript(accountTabDataScript));
    if (!profiles.includes(profile)) return;
    if (!data) {
      clearLiveAccountInfo(profile.id);
      return;
    }
    const changed = updateSavedAccountTabData(profile, data);
    const info = liveAccountTabInfo(profile.id, data);
    if (info) {
      const previous = accountInfos.get(profile.id);
      if (!previous || Object.keys(info).some((key) => info[key] !== previous[key])) {
        accountInfos.set(profile.id, info);
        send('accounts:info', info);
      }
    } else clearLiveAccountInfo(profile.id);
    if (!changed) return;
    await saveProfiles();
    notifyAccounts();
    if (profile.id === visibleAccountId) sendDrawer('drawer:state', drawerSnapshot());
  } catch (error) {
    console.warn('[App Lumivara] Could not refresh character:', error.message);
  } finally {
    identityRefreshInFlight.delete(profile.id);
  }
}

function refreshCharacters() {
  for (const profile of profiles) {
    void refreshCharacter(profile);
    const view = gameViews.get(profile.id);
    if (view && !view.webContents.isLoading()) void probeGamePage(profile, view);
  }
}

async function loadProfiles() {
  profileStorePath = path.join(app.getPath('userData'), 'accounts.json');
  farmPresetStorePath = path.join(app.getPath('userData'), 'farm-presets.json');
  dashboardStorePath = path.join(app.getPath('userData'), 'dashboard-deaths.json');
  try {
    const savedDeaths = JSON.parse(await fs.readFile(dashboardStorePath, 'utf8'));
    if (savedDeaths && typeof savedDeaths === 'object' && !Array.isArray(savedDeaths)) {
      for (const [id, row] of Object.entries(savedDeaths)) dashboardDeaths.set(id, updateDeathRecord(row, null));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[App Lumivara] Could not read dashboard history:', error.message);
  }
  try {
    const storedProfiles = await readProfileStore(profileStorePath, fs);
    profiles = storedProfiles
      .filter((profile) => typeof profile.id === 'string' && typeof profile.name === 'string');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[App Lumivara] Could not read account profiles:', error.message);
    profiles = [];
  }
  profiles = profiles.slice(0, MAX_ACCOUNTS);
  for (const profile of profiles) {
    setGameAutoDesired(profile, gameAutoDesired(profile));
    if (!Number.isSafeInteger(profile.lastManualCharacterIndex) || profile.lastManualCharacterIndex < 0 || profile.lastManualCharacterIndex >= 50) {
      delete profile.lastManualCharacterIndex;
    }
  }
  let storedFarmPresets = null;
  try {
    storedFarmPresets = await readSharedFarmPresets(farmPresetStorePath, fs);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[App Lumivara] Could not read shared farm presets:', error.message);
      throw error;
    }
  }
  const usedNames = new Set();
  for (const profile of profiles) {
    if (!profile.automation || typeof profile.automation !== 'object') profile.automation = {};
    const farmPoint = await storedFarmPoint(profile);
    if (farmPoint) profile.automation.farmPoint = farmPoint;
    else delete profile.automation.farmPoint;
    if (!profile.automation.buffPoint && farmPoint) profile.automation.buffPoint = { ...farmPoint };
    if (profile.automation.buffPoint) profile.automation.buffPoint = await normalizeFarmPoint(profile.automation.buffPoint, profile.automation.buffPoint.source === 'game-read' ? 'game-read' : 'manual').catch(() => null);
    if (!profile.automation.buffPoint) delete profile.automation.buffPoint;
    const normalizedName = profile.name.toLowerCase();
    if (/^account-[1-9]\d*$/.test(normalizedName) && !usedNames.has(normalizedName)) {
      profile.name = normalizedName;
      usedNames.add(normalizedName);
    } else {
      profile.name = '';
    }
  }
  for (const profile of profiles) {
    if (profile.name) continue;
    let number = 1;
    while (usedNames.has(`account-${number}`)) number += 1;
    profile.name = `account-${number}`;
    usedNames.add(profile.name);
  }
  const legacyPresets = profiles.flatMap((profile) => Array.isArray(profile.automation?.farmPresets) ? profile.automation.farmPresets : []);
  sharedFarmPresets = await normalizeSharedFarmPresets([...(storedFarmPresets || []), ...legacyPresets], normalizeFarmPoint);
  await saveSharedFarmPresets();
  for (const profile of profiles) {
    if (profile.automation && Object.hasOwn(profile.automation, 'farmPresets')) delete profile.automation.farmPresets;
  }
  await saveProfiles();
}

function recordEvent(profile, level, message) {
  const event = {
    accountId: profile.id,
    sequence: ++eventSequence,
    at: new Date().toISOString(),
    level,
    message,
  };
  const events = accountEvents.get(profile.id) || [];
  events.push(event);
  if (events.length > MAX_EVENTS_PER_ACCOUNT) events.shift();
  accountEvents.set(profile.id, events);
  send('accounts:event', event);
  if (profile.id === visibleAccountId) sendDrawer('drawer:event', event);
  return event;
}

function reportProfileState(profile, state, message, details = {}) {
  const event = recordEvent(profile, state === 'error' || state === 'crashed' ? 'error' : 'info', message);
  const status = { accountId: profile.id, state, sequence: event.sequence, ...details };
  accountStates.set(profile.id, status);
  send('accounts:state', status);
}

function setAccountReadiness(profile, page, game, reason = null) {
  const readiness = {
    accountId: profile.id,
    page: { state: page, at: new Date().toISOString(), ...(reason ? { reason } : {}) },
    game: { state: game, at: new Date().toISOString(), ...(reason ? { reason } : {}) },
  };
  accountReadiness.set(profile.id, readiness);
  send('accounts:readiness', readiness);
  return readiness;
}

function ensurePageBridge(profile, webContents) {
  if (pageBridgeLifecycles.has(profile.id) && webContents.debugger.isAttached()) {
    return Promise.resolve(pageBridgeLifecycles.get(profile.id));
  }
  if (pageBridgeInstalls.has(profile.id)) {
    return pageBridgeInstalls.get(profile.id).then((installed) => {
      if (installed && pageBridgeLifecycles.get(profile.id) === installed && webContents.debugger.isAttached()) return installed;
      return ensurePageBridge(profile, webContents);
    });
  }
  if (webContents.debugger.isAttached()) return Promise.reject(new Error('debugger-attachment-state-unknown'));
  const prepare = webContents.getURL() === 'about:blank'
    ? webContents.loadURL('about:blank').then(() => installEarlyPageBridge(webContents))
    : installEarlyPageBridge(webContents);
  const install = prepare.then((bridge) => trackPageBridge(profile, webContents, bridge));
  pageBridgeInstalls.set(profile.id, install);
  void install.then(() => {
    if (pageBridgeInstalls.get(profile.id) === install) pageBridgeInstalls.delete(profile.id);
  }, () => {
    if (pageBridgeInstalls.get(profile.id) === install) pageBridgeInstalls.delete(profile.id);
  });
  return install;
}

function trackPageBridge(profile, webContents, lifecycle) {
  const debuggerApi = webContents.debugger;
  const trackedLifecycle = {
    ...lifecycle,
    dispose: async () => {
      debuggerApi.removeListener('detach', onDetach);
      await lifecycle.dispose();
    },
  };
  function onDetach(_event, reason) {
    debuggerApi.removeListener('detach', onDetach);
    if (pageBridgeLifecycles.get(profile.id) !== trackedLifecycle) return;
    pageBridgeLifecycles.delete(profile.id);
    const current = accountReadiness.get(profile.id);
    const pageState = webContents.isCrashed() ? 'crashed' : (current?.page?.state || 'loaded');
    setAccountReadiness(profile, pageState, 'unavailable', `debugger-detached:${reason || 'unknown'}`);
  }
  pageBridgeLifecycles.set(profile.id, trackedLifecycle);
  debuggerApi.on('detach', onDetach);
  recordEvent(profile, 'info', 'ตั้ง Bridge ใน page world ก่อนโหลดเอกสาร');
  return trackedLifecycle;
}

function accountEntryIsCurrent(profile, generation) {
  return profiles.includes(profile) && generation === accountEntryGeneration && activeEntryAccountId === profile.id;
}

function accountEntryIsVisible(profile, generation) {
  return accountEntryIsCurrent(profile, generation) && visibleAccountId === profile.id && Boolean(gameViewport);
}

function publishAccountEntryStatus(profile, phase, reason = '', message = '') {
  const status = { accountId: profile.id, phase, reason, message, updatedAt: new Date().toISOString() };
  accountEntryStatuses.set(profile.id, status);
  send('accounts:entry-status', status);
}

async function runAccountEntryForProfile(profile, generation) {
  const isCurrent = () => accountEntryIsCurrent(profile, generation);
  const visibleDeadline = Date.now() + 30_000;
  publishAccountEntryStatus(profile, 'waiting-page', '', 'กำลังแสดงบัญชีและรอหน้าเกมพร้อม');
  while (isCurrent() && (!gameViewport || visibleAccountId !== profile.id) && Date.now() < visibleDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (!gameViewport || visibleAccountId !== profile.id) {
    publishAccountEntryStatus(profile, 'error', 'account-not-visible', 'แสดงบัญชีนี้ไม่สำเร็จ กรุณาลองเลือกอีกครั้ง');
    return { success: false, reason: 'account-not-visible' };
  }
  const readState = async () => {
    if (!isCurrent()) return { success: false, reason: 'cancelled' };
    if (!accountEntryIsVisible(profile, generation)) return { success: false, reason: 'account-not-visible' };
    const view = gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { success: false, reason: 'account-unavailable' };
    const url = view.webContents.getURL();
    if (isAllowedAuthUrl(url)) return { success: false, reason: 'authentication-required' };
    if (!isAllowedGameUrl(url)) return { success: false, reason: 'page-loading' };
    if (view.webContents.isLoading()) return { success: false, reason: 'page-loading' };
    if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
    try {
      return await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountEntryState' }, 5000);
    } catch { return { success: false, reason: 'bridge-unavailable' }; }
  };
  publishAccountEntryStatus(profile, 'checking', '', 'กำลังตรวจสอบหน้าเกม');
  const result = await runAccountEntryFlow({
    readState,
    lastManualCharacterIndex: Number.isSafeInteger(profile.lastManualCharacterIndex) ? profile.lastManualCharacterIndex : null,
    canSelectCharacter: () => !['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]),
    isCurrent,
    timeoutMs: 90_000,
    loginTimeoutMs: 30_000,
    clickStart: async () => {
      const view = gameViews.get(profile.id);
      if (!accountEntryIsVisible(profile, generation) || !view || view.webContents.isDestroyed()) return { success: false, reason: 'cancelled' };
      const response = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountClickStart' }, 5000).catch((error) => ({
        success: false,
        reason: /context.*destroyed|navigat|target.*closed/i.test(error.message || '') ? 'page-changed-during-command' : error.message || 'bridge-unavailable',
      }));
      if (response.success) publishAccountEntryStatus(profile, 'start-clicked', response.reason, 'เริ่มเกมแล้ว กำลังรอหน้าเลือกตัวละคร');
      return response;
    },
    selectCharacter: async (index, timeoutMs) => {
      const view = gameViews.get(profile.id);
      if (!accountEntryIsVisible(profile, generation) || !view || view.webContents.isDestroyed()) return { success: false, reason: 'cancelled' };
      publishAccountEntryStatus(profile, 'selecting-character', '', `กำลังเข้าเกมด้วยช่องตัวละคร ${index + 1}`);
      return dispatchLoginAndConfirm({
        dispatch: () => evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountSelectCharacter', index }, 5000),
        readState: async () => { const response = await readState(); return response?.success ? response.state : null; },
        isCurrent,
        timeoutMs,
      });
    },
  });
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (result.success && result.reason === 'selector-awaiting-manual-choice') {
    publishAccountEntryStatus(profile, 'manual-choice-needed', result.reason, 'หน้าเลือกตัวละครพร้อมแล้ว กรุณาเลือกตัวละครเองครั้งแรก');
  } else if (result.success && result.reason === 'already-in-game') {
    publishAccountEntryStatus(profile, 'already-in-game', result.reason, 'บัญชีนี้เข้าเกมอยู่แล้ว');
  } else if (result.success) {
    publishAccountEntryStatus(profile, 'entered', result.reason, 'เข้าเกมแล้ว');
  } else if (result.reason !== 'cancelled') {
    const message = result.reason === 'authentication-required' ? 'ต้องเข้าสู่ระบบในหน้าล็อกอินที่เปิดอยู่ก่อน'
      : result.reason === 'saved-character-slot-unavailable' ? 'ช่องตัวละครที่บันทึกไว้ไม่มีแล้ว กรุณาเลือกตัวละครด้วยตัวเอง'
        : result.reason === 'character-entry-controller-active' ? 'มีระบบเปลี่ยนตัวละครทำงานอยู่ จึงไม่ได้กดเลือกตัวละครซ้ำ'
        : result.reason === 'start-button-ambiguous' ? 'พบปุ่มเริ่มเกมหลายปุ่ม จึงไม่ได้กดปุ่มใด'
          : `เข้าเกมอัตโนมัติไม่สำเร็จ (${result.reason || 'unknown'})`;
    publishAccountEntryStatus(profile, 'error', result.reason || 'entry-failed', message);
  }
  return result;
}

async function probeGamePage(profile, view) {
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) return null;
  const generation = pageGenerations.get(profile.id) || 0;
  const requestId = randomUUID();
  try {
    const response = await evaluateBridgeRequest(view.webContents.debugger, { requestId, action: 'probe' });
    if ((pageGenerations.get(profile.id) || 0) !== generation) return null;
    const gameState = response.bridgeInstalled && response.socketOpen && response.characterAvailable
      ? 'ready' : response.bridgeInstalled ? 'probing' : 'unavailable';
    ensureAutoControlController(profile).setReady(gameState === 'ready' && response.gameReady === true && response.selectorVisible !== true);
    const readiness = accountReadiness.get(profile.id) || {
      accountId: profile.id, page: { state: 'loaded', at: new Date().toISOString() },
    };
    readiness.game = {
      state: gameState,
      at: response.timestamp || new Date().toISOString(),
      reason: response.bridgeInstalled
        ? gameState === 'ready' ? 'bridge-socket-open-character-present' : 'waiting-for-game-client'
        : 'bridge-unavailable',
      bridgeInstalled: response.bridgeInstalled === true,
      socketCreated: response.socketCreated === true,
      socketOpen: response.socketOpen === true,
      characterAvailable: response.characterAvailable === true,
    };
    accountReadiness.set(profile.id, readiness);
    send('accounts:readiness', readiness);
    if (profiles.includes(profile) && gameViews.get(profile.id) === view && (pageGenerations.get(profile.id) || 0) === generation
      && !manualSlotPersistInFlight.has(profile.id) && gameState === 'ready' && response.socketOpen === true
      && response.gameReady === true && response.selectorVisible !== true) {
      manualSlotPersistInFlight.add(profile.id);
      try {
        const saved = await persistConfirmedManualCharacterIndex(profile, response, saveProfiles);
        if (saved && profiles.includes(profile) && gameViews.get(profile.id) === view && (pageGenerations.get(profile.id) || 0) === generation) {
          await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountClearManualSlot', index: saved.index, candidateAt: response.manualCharacterCandidateAt }, 3000).catch(() => {});
          if (saved.changed) notifyAccounts();
          if (visibleAccountId === profile.id) publishAccountEntryStatus(profile, 'manual-character-saved', 'manual-character-confirmed', `จำช่องตัวละคร ${saved.index + 1} ไว้สำหรับครั้งถัดไปแล้ว`);
        }
      } catch (error) { console.warn('[App Lumivara] Could not save manually entered character slot:', error.message); }
      finally { manualSlotPersistInFlight.delete(profile.id); }
    }
    return readiness.game;
  } catch (error) {
    if ((pageGenerations.get(profile.id) || 0) !== generation) return null;
    const readiness = accountReadiness.get(profile.id) || {
      accountId: profile.id, page: { state: 'loaded', at: new Date().toISOString() },
    };
    readiness.game = { state: 'unavailable', at: new Date().toISOString(), reason: error.message || 'bridge-probe-failed' };
    accountReadiness.set(profile.id, readiness);
    send('accounts:readiness', readiness);
    return readiness.game;
  }
}

function makeGameView(profile) {
  const accountSession = session.fromPartition(partitionFor(profile));
  const view = new WebContentsView({
    webPreferences: {
      partition: partitionFor(profile),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const initialBounds = windowRef?.getContentBounds?.() || { width: 1200, height: 800 };
  view.setBounds({ x: 0, y: 0, width: Math.max(MIN_VIEW_WIDTH, initialBounds.width), height: Math.max(MIN_VIEW_HEIGHT, initialBounds.height) });
  view.setVisible(false);
  let bridgeReady;

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (!isAllowedAuthUrl(url)) {
      recordEvent(profile, 'warning', 'บล็อกหน้าต่างที่ไม่ใช่หน้าล็อกอินที่อนุญาต');
      return { action: 'deny' };
    }
    recordEvent(profile, 'info', 'เปิดหน้าต่างล็อกอิน');
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 520,
        height: 720,
        minWidth: 420,
        minHeight: 560,
        parent: windowRef,
        autoHideMenuBar: true,
        webPreferences: {
          partition: partitionFor(profile),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
    };
  });

  view.webContents.on('will-navigate', (event, url) => {
    if (classifyGameNavigation(url, isAllowedGameUrl, isAllowedAuthUrl) === 'blocked') {
      event.preventDefault();
      recordEvent(profile, 'warning', 'บล็อกการนำทางไปยังเว็บที่ไม่อนุญาต');
    }
  });

  view.webContents.on('did-start-loading', () => {
    pageGenerations.set(profile.id, (pageGenerations.get(profile.id) || 0) + 1);
    ensureAutoControlController(profile).setReady(false);
    farmMinimapFrames.delete(profile.id);
    farmEffectsControllers.get(profile.id)?.pageUnavailable();
    autoFarmControllers.get(profile.id)?.stop();
    buffControllers.get(profile.id)?.stop();
    clearBuffSurface(profile);
    setAccountReadiness(profile, 'loading', 'unknown', 'document-loading');
    reportProfileState(profile, 'loading', 'เริ่มโหลดหน้าเกม');
  });
  view.webContents.on('did-finish-load', () => {
    const url = view.webContents.getURL();
    if (isAllowedGameUrl(url)) {
      setAccountReadiness(profile, 'loaded', 'unknown', 'game-client-not-yet-confirmed');
      reportProfileState(profile, 'page-loaded', 'โหลดเอกสารหน้าเกมเสร็จ; สถานะเกมยังไม่ยืนยัน');
      void bridgeReady.then(async () => { await ensureFarmEffectsController(profile).pageAvailable(); await probeGamePage(profile, view); });
      void refreshCharacter(profile);
    } else if (isAllowedAuthUrl(url)) {
      clearLiveAccountInfo(profile.id);
      setAccountReadiness(profile, 'auth', 'unavailable', 'authentication-required');
      reportProfileState(profile, 'auth', 'โหลดหน้าล็อกอินเสร็จ');
    }
  });
  view.webContents.on('did-fail-load', (_event, code, description) => {
    if (code !== -3) {
      const error = safeNetworkError(description);
      setAccountReadiness(profile, 'error', 'unavailable', error);
      reportProfileState(profile, 'error', `โหลดหน้าไม่สำเร็จ (${code}: ${error})`, { error });
    }
  });
  view.webContents.on('render-process-gone', (_event, details) => {
    setAccountReadiness(profile, 'crashed', 'unavailable', details.reason);
    reportProfileState(profile, 'crashed', `WebView หยุดทำงาน (${details.reason})`);
  });
  view.webContents.on('destroyed', () => {
    autoControlControllers.get(profile.id)?.setReady(false);
    autoFarmControllers.get(profile.id)?.dispose();
    autoFarmControllers.delete(profile.id);
    void farmEffectsControllers.get(profile.id)?.dispose();
    farmEffectsControllers.delete(profile.id);
    buffControllers.get(profile.id)?.stop();
    const lifecycle = pageBridgeLifecycles.get(profile.id);
    pageBridgeLifecycles.delete(profile.id);
    if (lifecycle) void lifecycle.dispose().catch(() => {});
    accountReadiness.delete(profile.id);
  });
  view.webContents.on('did-navigate', (_event, url) => {
    handleGameDidNavigate(url, {
      isAllowedGameUrl,
      isAllowedAuthUrl,
      onBlocked: () => {
        recordEvent(profile, 'warning', 'กลับไปหน้าเกมหลังพบเว็บที่ไม่อนุญาต');
        void view.webContents.loadURL(GAME_URL);
      },
      onAuth: () => {
        setAccountReadiness(profile, 'auth', 'unavailable', 'authentication-required');
        reportProfileState(profile, 'auth', 'เปิดหน้าล็อกอิน');
      },
    });
  });

  windowRef.contentView.addChildView(view);
  if (drawerView && !drawerView.webContents.isDestroyed()) windowRef.contentView.addChildView(drawerView);
  gameViews.set(profile.id, view);
  ensureAutoControlController(profile);
  accountSession.setPermissionRequestHandler((requestingContents, permission, callback) => {
    callback(permission === 'notifications' && isAllowedGameUrl(requestingContents.getURL()));
  });
  bridgeReady = loadWithEarlyPageBridge(view.webContents, GAME_URL).then(({ lifecycle, navigation }) => {
    const trackedLifecycle = trackPageBridge(profile, view.webContents, lifecycle);
    void navigation.catch((error) => {
      const reason = safeNetworkError(error.message);
      setAccountReadiness(profile, 'error', 'unavailable', reason);
      reportProfileState(profile, 'error', `เปิดหน้าเกมไม่สำเร็จ (${reason})`, { error: reason });
    });
    return trackedLifecycle;
  }).catch((error) => {
    const reason = safeNetworkError(error.message);
    setAccountReadiness(profile, 'error', 'unavailable', error.message || 'bridge-install-failed');
    recordEvent(profile, 'error', 'ติดตั้ง Game Bridge ก่อนโหลดหน้าไม่สำเร็จ');
    reportProfileState(profile, 'error', `ติดตั้ง Game Bridge ไม่สำเร็จ (${reason})`, { error: reason });
    return null;
  });
  pageBridgeInstalls.set(profile.id, bridgeReady);
  void bridgeReady.then(() => {
    if (pageBridgeInstalls.get(profile.id) === bridgeReady) pageBridgeInstalls.delete(profile.id);
  }, () => {
    if (pageBridgeInstalls.get(profile.id) === bridgeReady) pageBridgeInstalls.delete(profile.id);
  });
  return view;
}

function applyViewport(viewport) {
  const { accountId, x, y, width, height } = viewport || {};
  const valid = profiles.some((profile) => profile.id === accountId)
    && [x, y, width, height].every(Number.isFinite)
    && Math.abs(x) <= 100_000 && Math.abs(y) <= 100_000
    && width >= MIN_VIEW_WIDTH && height >= MIN_VIEW_HEIGHT
    && width <= 10_000 && height <= 10_000;
  const nextVisibleId = valid ? accountId : null;
  gameViewport = valid ? { x, y, width, height } : null;
  if (nextVisibleId !== visibleAccountId) {
    farmMinimapPreviewAccountId = null;
    farmMinimapFrames.clear();
    const previous = profiles.find((profile) => profile.id === visibleAccountId);
    const next = profiles.find((profile) => profile.id === nextVisibleId);
    if (previous) recordEvent(previous, 'info', 'ซ่อนแท็บบัญชี');
    if (next) recordEvent(next, 'info', 'แสดงแท็บบัญชี');
    visibleAccountId = nextVisibleId;
    selectionVersion += 1;
    sendDrawer('drawer:state', drawerSnapshot());
  }
  for (const [id, view] of gameViews) {
    if (view.webContents.isDestroyed()) continue;
    const selected = id === nextVisibleId;
    if (selected) {
      view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
    view.setVisible(selected);
  }
  updateDrawerBounds();
}

function updateDrawerBounds() {
  if (!drawerView || drawerView.webContents.isDestroyed()) return;
  if (!gameViewport || !visibleAccountId) {
    drawerView.setVisible(false);
    return;
  }
  drawerView.setBounds(drawerBounds(gameViewport, drawerExpanded));
  drawerView.setVisible(true);
}

function createDrawerView() {
  drawerView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'drawer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  drawerView.setVisible(false);
  drawerView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  windowRef.contentView.addChildView(drawerView);
  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) {
    void drawerView.webContents.loadURL(`${devUrl}/drawer.html`);
  } else {
    void drawerView.webContents.loadFile(path.join(__dirname, 'dist', 'drawer.html'));
  }
}

function notifyAccounts() {
  send('accounts:list', profiles.map(publicProfile));
}

function createWindow() {
  dashboardIsOpen = true;
  dashboardSelectedAccountId = null;
  windowRef = new BrowserWindow({
    width: 1440,
    height: 960,
    minWidth: 720,
    minHeight: 600,
    backgroundColor: '#0b0f14',
    title: 'Lumivara Multi-Account',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (process.env.LUMIVARA_APP_DEV === '1' && devUrl) void windowRef.loadURL(devUrl);
  else void windowRef.loadFile(path.join(__dirname, 'dist', 'index.html'));

  windowRef.on('resize', () => send('accounts:layout-request', null));
  windowRef.on('closed', () => {
    clearInterval(characterRefreshTimer);
    characterRefreshTimer = null;
    dashboardMaintenance?.stop();
    dashboardMaintenance = null;
    windowRef = null;
    drawerView = null;
    visibleAccountId = null;
    gameViewport = null;
    drawerExpanded = false;
  });
  for (const profile of profiles) {
    makeGameView(profile);
    dashboardManagedSavers.add(profile.id);
    dashboardMaintenanceDesiredSave.set(profile.id, true);
  }
  createDashboardMaintenance();
  for (const profile of profiles) {
    dashboardMaintenance.request(profile.id, 'mode-sync');
  }
  characterRefreshTimer = setInterval(refreshCharacters, CHARACTER_REFRESH_MS);
  pollDashboard();
  const dashboardTimer = setInterval(pollDashboard, CHARACTER_REFRESH_MS);
  windowRef.once('closed', () => clearInterval(dashboardTimer));
  createDrawerView();
  notifyAccounts();
}

ipcMain.handle('accounts:list', () => profiles.map(publicProfile));
ipcMain.handle('accounts:dashboard-maintenance', (event) => {
  if (event.sender !== windowRef?.webContents) return [];
  return [...dashboardMaintenanceStates.values()];
});
ipcMain.handle('accounts:set-game-auto', async (event, accountId, enabled) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-auto-preference' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  const generation = (autoControlToggleGenerations.get(accountId) || 0) + 1;
  autoControlToggleGenerations.set(accountId, generation);
  const previous = gameAutoDesired(profile);
  setGameAutoDesired(profile, enabled);
  const controller = ensureAutoControlController(profile);
  controller.setDesired(gameAutoDesired(profile));
  if (['enabled', 'stopping'].some((key) => buffControllers.get(accountId)?.snapshot()?.[key])) {
    buffControllers.get(accountId)?.stop();
  }
  send('accounts:dashboard', dashboardAccountSnapshot(profile));
  try {
    await saveProfiles();
    const applied = await waitForGameAutoPolicy(profile, gameAutoDesired(profile));
    const gameAuto = { desired: gameAutoDesired(profile), ...controller.snapshot() };
    if (!applied.success && applied.reason !== 'game-page-not-ready') {
      return { success: false, reason: 'game-auto-not-applied', detail: applied.reason, enabled: gameAutoDesired(profile), gameAuto };
    }
    return { success: true, reason: applied.success ? 'game-auto-synced' : 'preference-saved-waiting-for-game', enabled: gameAutoDesired(profile), gameAuto };
  } catch (error) {
    if (autoControlToggleGenerations.get(accountId) === generation) {
      setGameAutoDesired(profile, previous);
      controller.setDesired(previous);
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
    }
    return { success: false, reason: 'preference-save-failed', message: error.message || 'Could not save Auto preference' };
  }
});
ipcMain.on('accounts:dashboard-mode', (event, payload = {}) => {
  if (event.sender !== windowRef?.webContents) return;
  const show = payload.show === true;
  const selectedId = profiles.some((profile) => profile.id === payload.selectedAccountId) ? payload.selectedAccountId : null;
  dashboardIsOpen = show;
  if (show) {
    dashboardSelectedAccountId = selectedId;
    for (const profile of profiles) {
      dashboardManagedSavers.add(profile.id);
      dashboardMaintenanceDesiredSave.set(profile.id, true);
      dashboardMaintenance?.request(profile.id, 'mode-sync');
    }
  } else {
    const previousSelected = dashboardSelectedAccountId;
    dashboardSelectedAccountId = selectedId;
    for (const id of dashboardManagedSavers) {
      const desired = id !== selectedId;
      dashboardMaintenanceDesiredSave.set(id, desired);
      dashboardMaintenance?.request(id, 'mode-sync');
    }
    if (previousSelected && previousSelected !== selectedId) {
      dashboardMaintenanceDesiredSave.set(previousSelected, true);
      dashboardMaintenance?.request(previousSelected, 'mode-sync');
    }
    if (selectedId) {
      dashboardMaintenanceDesiredSave.set(selectedId, false);
      dashboardManagedSavers.add(selectedId);
      dashboardMaintenance?.request(selectedId, 'mode-sync');
    }
  }
});
ipcMain.handle('accounts:diagnostics', () => ({
  states: profiles.map((profile) => accountStates.get(profile.id)).filter(Boolean),
  readiness: profiles.map((profile) => accountReadiness.get(profile.id)).filter(Boolean),
  events: profiles.flatMap((profile) => accountEvents.get(profile.id) || []),
  infos: profiles.map((profile) => accountInfos.get(profile.id)).filter(Boolean),
  dashboard: profiles.map((profile) => ({ accountId: profile.id, data: dashboardData.get(profile.id) || null,
    deaths: dashboardDeaths.get(profile.id) || updateDeathRecord(null, null), farmPoint: profile.automation?.farmPoint || null, farmPresets: sharedFarmPresets,
    gameAuto: { desired: gameAutoDesired(profile), ...(autoControlControllers.get(profile.id)?.snapshot() || { actual: null, phase: 'WAITING_FOR_GAME', error: '' }) },
    gameAccess: dashboardAccessStates.get(profile.id) || { phase: 'idle', error: '' },
    error: dashboardErrors.get(profile.id) || null,
    maintenance: dashboardMaintenanceStates.get(profile.id) || null })),
  buffOverlays: profiles.map((profile) => buffOverlayByAccount.get(profile.id) || {
    accountId: profile.id, enabled: false, rotationEnabled: false, phase: 'OFF', nextActionAt: null,
    selectorVisible: false, gameReady: false, characterSlots: 0,
  }),
}));
ipcMain.handle('drawer:get-state', (event) => {
  if (event.sender !== drawerView?.webContents) return { accountId: null, name: '', events: [] };
  return drawerSnapshot();
});
ipcMain.handle('automation:read-current-location', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  const timestamp = new Date().toISOString();
  if (!profile || !view || view.webContents.isDestroyed()) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'account-unavailable', timestamp };
  if (!isAllowedGameUrl(view.webContents.getURL())) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'game-page-unavailable', timestamp };
  if (!pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { accountId, action: 'readFarmPoint', phase: 'probe', success: false, reason: 'bridge-unavailable', timestamp };
  const generation = pageGenerations.get(accountId) || 0;
  try {
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
    if ((pageGenerations.get(accountId) || 0) !== generation) return { accountId, action: 'readFarmPoint', phase: 'read-location', success: false, reason: 'page-changed-during-command', timestamp: new Date().toISOString() };
    if (!result.success) return { ...result, accountId, timestamp: result.timestamp || timestamp };
    const point = await normalizeFarmPoint(result.point, 'game-read');
    return { ...result, accountId, point };
  } catch (error) {
    return { accountId, action: 'readFarmPoint', phase: 'read-location', success: false, reason: error.message || 'location-read-failed', timestamp };
  }
});
ipcMain.handle('drawer:set-farm-minimap-preview', (event, accountId, enabled) => {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) return false;
  if (enabled === true && drawerExpanded) farmMinimapPreviewAccountId = accountId;
  else if (farmMinimapPreviewAccountId === accountId) farmMinimapPreviewAccountId = null;
  if (enabled !== true) farmMinimapFrames.delete(accountId);
  return true;
});
ipcMain.handle('automation:read-farm-minimap', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId);
  if (!drawerExpanded || farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-preview-inactive' };
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
  if (!pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
  const generation = pageGenerations.get(accountId) || 0;
  try {
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmMinimapFrame' }, 5000);
    if ((pageGenerations.get(accountId) || 0) !== generation || accountId !== visibleAccountId || farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-frame-stale' };
    if (!result.success) return result;
    if (typeof result.dataUrl !== 'string' || result.dataUrl.length > 1_000_000) return { success: false, reason: 'minimap-frame-too-large' };
    const frameId = randomUUID();
    const frame = {
      frameId, accountId, pageGeneration: generation, capturedAt: Date.now(),
      mapKey: result.mapKey, mapName: result.mapName, signature: result.signature,
      playerX: result.playerX, playerY: result.playerY, zoom: result.zoom, zoomIndex: result.zoomIndex,
    };
    farmMinimapFrames.set(accountId, frame);
    return { success: true, ...frame, dataUrl: result.dataUrl };
  } catch (error) { return { success: false, reason: error.message || 'minimap-frame-read-failed' }; }
});
ipcMain.handle('automation:click-farm-minimap', async (event, accountId, frameId, xFraction, yFraction) => {
  assertDrawerAccountRequest(event, accountId);
  if (!drawerExpanded || farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-preview-inactive' };
  if (![xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return { success: false, reason: 'minimap-click-invalid' };
  const frame = farmMinimapFrames.get(accountId);
  const generation = pageGenerations.get(accountId) || 0;
  if (!frame || frame.frameId !== frameId || frame.pageGeneration !== generation || Date.now() - frame.capturedAt < 0 || Date.now() - frame.capturedAt > 2000) return { success: false, reason: 'minimap-frame-stale' };
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL()) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
  try {
    const result = await evaluateBridgeRequest(view.webContents.debugger, {
      requestId: randomUUID(), action: 'farmMinimapClick', frame, xFraction, yFraction,
    }, 5000);
    if ((pageGenerations.get(accountId) || 0) !== generation || accountId !== visibleAccountId || farmMinimapPreviewAccountId !== accountId) return { success: false, reason: 'minimap-frame-stale' };
    if (result.success) farmMinimapFrames.delete(accountId);
    return result;
  } catch (error) { return { success: false, reason: error.message || 'minimap-click-failed' }; }
});
ipcMain.handle('automation:save-current-point', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  const timestamp = new Date().toISOString();
  if (!profile || !view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'probe', success: false, reason: 'game-page-unavailable', timestamp };
  }
  if (!pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'probe', success: false, reason: 'bridge-unavailable', timestamp };
  }
  const generation = pageGenerations.get(accountId) || 0;
  try {
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
    if ((pageGenerations.get(accountId) || 0) !== generation) return { accountId, action: 'saveCurrentFarmPoint', phase: 'read-location', success: false, reason: 'page-changed-during-command', timestamp: new Date().toISOString() };
    if (!result.success) return { ...result, accountId, action: 'saveCurrentFarmPoint' };
    const point = await normalizeFarmPoint(result.point, 'game-read');
    profile.automation = { ...(profile.automation || {}), farmPoint: point };
    await saveProfiles();
    await autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'persist', success: true, reason: 'saved-observed-game-location', timestamp: new Date().toISOString(), farmPoint: point, ...emptyAutomationSnapshot(accountId, profile) };
  } catch (error) {
    return { accountId, action: 'saveCurrentFarmPoint', phase: 'persist', success: false, reason: error.message || 'farm-point-save-failed', timestamp };
  }
});
ipcMain.handle('automation:save-point', async (event, accountId, rawPoint, target = 'farm') => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  const timestamp = new Date().toISOString();
  if (!profile) return { accountId, action: 'saveFarmPoint', phase: 'validate', success: false, reason: 'account-unavailable', timestamp };
  try {
    const point = await normalizeFarmPoint(rawPoint, rawPoint?.source === 'game-read' ? 'game-read' : 'manual');
    const key = target === 'buff' ? 'buffPoint' : 'farmPoint';
    profile.automation = { ...(profile.automation || {}), [key]: point };
    await saveProfiles();
    if (key === 'farmPoint') await autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
    return { accountId, action: 'saveFarmPoint', phase: 'persist', success: true, reason: 'farm-point-saved', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  } catch (error) {
    return { accountId, action: 'saveFarmPoint', phase: 'validate', success: false, reason: error.message || 'farm-point-invalid', timestamp };
  }
});
ipcMain.handle('automation:settings', async (event, accountId, patch = {}) => {
    assertDrawerAccountRequest(event, accountId);
    const profile = profiles.find((item) => item.id === accountId);
    if (!profile) return { accountId, action: 'saveAutomationSettings', phase: 'validate', success: false, reason: 'account-unavailable', timestamp: new Date().toISOString() };
    if (dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'saveAutomationSettings', phase: 'preflight', success: false, reason: 'dashboard-command-in-progress', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    try {
    const nextAutomation = { ...(profile.automation || {}) };
    if (Object.hasOwn(patch, 'applyFarmPresetId')) {
      if (Object.keys(patch).some((key) => key !== 'applyFarmPresetId')) throw new Error('farm-preset-apply-conflict');
      Object.assign(nextAutomation, applyFarmPreset(nextAutomation, sharedFarmPresets, patch.applyFarmPresetId));
    }
    if (Object.hasOwn(patch, 'applyBuffPresetId')) {
      if (Object.keys(patch).some((key) => key !== 'applyBuffPresetId')) throw new Error('buff-preset-apply-conflict');
      const applied = await applyBuffPreset(nextAutomation, patch.applyBuffPresetId, normalizeFarmPoint);
      nextAutomation.buffPoint = applied.buffPoint;
      nextAutomation.buffConfig = normalizeBuffConfig(applied.buffConfig);
    }
    if (patch.buffConfig && typeof patch.buffConfig === 'object') nextAutomation.buffConfig = normalizeBuffConfig({ ...(nextAutomation.buffConfig || {}), ...patch.buffConfig });
    if (Object.hasOwn(patch, 'buffPoint')) {
      nextAutomation.buffPoint = patch.buffPoint === null
        ? null
        : await normalizeFarmPoint(patch.buffPoint, patch.buffPoint?.source === 'game-read' ? 'game-read' : 'manual');
    }
    if (Object.hasOwn(patch, 'buffPresets')) nextAutomation.buffPresets = await normalizeBuffPresets(patch.buffPresets, normalizeFarmPoint);
    if (patch.farmConfig && typeof patch.farmConfig === 'object') {
      const input = patch.farmConfig;
      const radius = Number(input.rangeRadius ?? nextAutomation.farmConfig?.rangeRadius ?? 300);
      if (!Number.isSafeInteger(radius) || radius < 50 || radius > 2000 || radius % 10 !== 0) throw new Error('farm-radius-invalid');
      nextAutomation.farmConfig = { ...(nextAutomation.farmConfig || {}), ...input, rangeEnabled: input.rangeEnabled === true, rangeRadius: radius };
    }
    if (Array.isArray(patch.farmPresets)) {
      if (patch.farmPresets.length > 500) throw new Error('too-many-farm-presets');
      const nextSharedFarmPresets = await normalizeSharedFarmPresets(patch.farmPresets, normalizeFarmPoint, { strict: true });
      await saveSharedFarmPresets(nextSharedFarmPresets);
      sharedFarmPresets = nextSharedFarmPresets;
    }
    profile.automation = nextAutomation;
    if (Object.hasOwn(patch, 'applyFarmPresetId')) await autoFarmControllers.get(accountId)?.update(nextAutomation.farmPoint, nextAutomation.farmConfig || {});
    await saveProfiles();
    if (patch.farmConfig || Object.hasOwn(patch, 'applyFarmPresetId')) {
      await ensureFarmEffectsController(profile).configure(profile.automation?.farmConfig || {});
      autoFarmControllers.get(accountId)?.updateConfig(profile.automation?.farmConfig || {});
    }
    const result = { accountId, action: 'saveAutomationSettings', phase: 'persist', success: true, reason: 'settings-saved', buffPointDeferred: (Object.hasOwn(patch, 'buffPoint') || Object.hasOwn(patch, 'applyBuffPresetId')) && buffControllers.get(accountId)?.snapshot()?.enabled === true, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
    if (Array.isArray(patch.farmPresets)) {
      for (const item of profiles) {
        send('accounts:dashboard', dashboardAccountSnapshot(item));
      }
    }
    return result;
    } catch (error) {
      return { accountId, action: 'saveAutomationSettings', phase: 'validate', success: false, reason: error.message || 'settings-invalid', timestamp: new Date().toISOString() };
    }
});
ipcMain.handle('accounts:dashboard-farm', async (event, accountId, presetId) => {
  const profile = profiles.find((item) => item.id === accountId);
  if (!windowRef || event.sender !== windowRef.webContents) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'unauthorized-dashboard-command' };
  if (!profile) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'account-unavailable' };
  if (!sharedFarmPresets.some((item) => item.id === presetId)) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'farm-preset-not-found' };
  if (dashboardFarmPreflightInFlight.has(accountId) || dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'dashboard-command-in-progress' };
  dashboardFarmPreflightInFlight.add(accountId);
  const access = await acquireDashboardGameAccess(profile, `dashboard-farm:${randomUUID()}`);
  if (!access.success) {
    dashboardFarmPreflightInFlight.delete(accountId);
    return { accountId, action: 'dashboardFarmCommand', success: false, reason: access.reason || 'game-page-not-ready' };
  }
  const previousDashboardLease = dashboardFarmAccessLeases.get(accountId);
  if (previousDashboardLease) await previousDashboardLease.release();
  dashboardFarmAccessLeases.set(accountId, access);
  const farmState = profile ? autoFarmControllers.get(profile.id)?.snapshot() : null;
  const buffState = profile ? buffControllers.get(profile.id)?.snapshot() : null;
  let result;
  try {
    result = await executeDashboardFarmCommand({
      sender: event.sender,
      mainWindowWebContents: windowRef?.webContents,
      profiles,
      presets: sharedFarmPresets,
      accountId,
      presetId,
      inFlight: dashboardFarmCommandInFlight,
      gameReady: true,
      maintenanceActive: false,
      buffActive: Boolean(buffState?.enabled || buffState?.stopping),
      farmStopping: farmState?.stopping === true,
      farmRunning: farmState?.enabled === true,
      persist: async (target, automation) => { target.automation = automation; await saveProfiles(); },
      execute: async (target, automation, wasRunning, previousAutomation) => {
        const controller = ensureAutoFarmController(target);
        const started = wasRunning
          ? await controller.update(automation.farmPoint, automation.farmConfig || {})
          : controller.start(automation.farmPoint, automation.farmConfig || {});
        if (!started.success) {
          if (wasRunning && previousAutomation.farmPoint) {
            const current = controller.snapshot();
            if (current.enabled) await controller.update(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
            else controller.start(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
          }
          return started;
        }
        try { await ensureFarmEffectsController(target).configure(automation.farmConfig || {}); }
        catch (error) {
          await controller.stop();
          if (wasRunning && previousAutomation.farmPoint) controller.start(previousAutomation.farmPoint, previousAutomation.farmConfig || {});
          throw error;
        }
        return { success: true, autoFarm: controller.snapshot() };
      },
    });
  } catch (error) {
    result = { success: false, reason: error.message || 'dashboard-farm-command-failed' };
  } finally {
    dashboardFarmPreflightInFlight.delete(accountId);
  }
  if (result.success) {
    const liveFarm = autoFarmControllers.get(accountId)?.snapshot();
    if (!liveFarm?.enabled || ['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(liveFarm.phase)) {
      dashboardFarmAccessLeases.delete(accountId);
      const released = await access.release();
      if (!released.success) result = { success: false, reason: released.reason || 'save-mode-restore-failed', accessRestored: false };
    }
  } else {
    if (dashboardFarmAccessLeases.get(accountId) === access) dashboardFarmAccessLeases.delete(accountId);
    const released = await access.release();
    if (!released.success) result = { ...result, accessRestoreError: released.reason || 'save-mode-restore-failed' };
  }
  if (result.success && profile) {
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
  }
  dashboardMaintenance?.reconcile();
  return { accountId, action: 'dashboardFarmCommand', timestamp: new Date().toISOString(), ...result };
});
ipcMain.handle('automation:toggle', async (event, accountId, feature, enabled, rawConfig = {}) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { accountId, action: 'toggleAutomation', phase: 'validate', success: false, reason: 'account-unavailable', timestamp: new Date().toISOString() };
  if (dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-command-in-progress', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  if (feature === 'auto-farm') {
    const controller = ensureAutoFarmController(profile);
    if (enabled !== true) {
      const stopped = await controller.stop();
      sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
      return { accountId, action: 'toggleAutomation', phase: 'stop', ...stopped, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    }
    if (dashboardMaintenance?.isRunning(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-maintenance-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    if (buffControllers.get(accountId)?.snapshot()?.enabled) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'buff-controller-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    const started = controller.start(profile.automation?.farmPoint || null, profile.automation?.farmConfig || {});
    if (!started.success) return { accountId, action: 'toggleAutomation', phase: 'preflight', ...started, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    return { accountId, action: 'toggleAutomation', phase: 'start', ...started, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  }
  if (feature !== 'buff') return { accountId, action: 'toggleAutomation', phase: 'dispatch', success: false, reason: 'unknown-feature', timestamp: new Date().toISOString() };
  if (enabled === true) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'game-auto-policy-managed', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  if (enabled === true && dashboardMaintenance?.isRunning(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-maintenance-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  if (enabled === true && ['enabled', 'stopping'].some((key) => autoFarmControllers.get(accountId)?.snapshot()?.[key])) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'auto-farm-controller-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  const controller = ensureBuffController(profile);
  if (enabled !== true) {
    controller.stop();
    buffPointSessionBaselines.delete(accountId);
    appendBuffLog(accountId, { phase: 'OFF', message: 'Buff stopped' });
    return { accountId, action: 'toggleAutomation', phase: 'stop', success: true, reason: 'buff-stopped', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  }
  const config = normalizeBuffConfig({ ...(profile.automation?.buffConfig || {}), ...rawConfig, farmPoint: profile.automation?.buffPoint || null });
  profile.automation = { ...(profile.automation || {}), buffConfig: Object.fromEntries(Object.entries(config).filter(([key]) => key !== 'farmPoint')) };
  await saveProfiles();
  if (['enabled', 'stopping'].some((key) => autoFarmControllers.get(accountId)?.snapshot()?.[key])) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'auto-farm-controller-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  const started = controller.start(config);
  if (!started.success) {
    appendBuffLog(accountId, { phase: started.reason === 'farm-point-not-saved' ? 'CHECK_AREA' : 'ERROR', level: 'error', message: started.reason });
    return { accountId, action: 'toggleAutomation', phase: started.reason === 'farm-point-not-saved' ? 'preflight' : 'start', success: false, reason: started.reason, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  }
  const runningBuff = controller.snapshot();
  buffPointSessionBaselines.set(accountId, { generation: runningBuff.generation, signature: buffPointSignature(profile.automation?.buffPoint) });
  appendBuffLog(accountId, { phase: 'STARTING', message: 'Buff controller started' });
  return { accountId, action: 'toggleAutomation', phase: 'start', success: true, reason: 'buff-started', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
});
ipcMain.handle('accounts:add', async () => {
  if (profiles.length >= MAX_ACCOUNTS) throw new Error(`รองรับได้สูงสุด ${MAX_ACCOUNTS} account ใน prototype`);
  const usedNames = new Set(profiles.map((profile) => profile.name.toLowerCase()));
  let number = 1;
  while (usedNames.has(`account-${number}`)) number += 1;
  const name = `account-${number}`;
  const profile = { id: randomUUID(), name, createdAt: new Date().toISOString() };
  profiles.push(profile);
  try {
    await saveProfiles();
  } catch (error) {
    profiles.pop();
    throw error;
  }
  recordEvent(profile, 'info', 'เพิ่มบัญชี');
  if (windowRef) makeGameView(profile);
  dashboardManagedSavers.add(profile.id);
  dashboardMaintenanceDesiredSave.set(profile.id, dashboardIsOpen);
  dashboardMaintenance?.reconcile();
  dashboardMaintenance?.request(profile.id, 'mode-sync');
  notifyAccounts();
  return publicProfile(profile);
});
ipcMain.handle('accounts:remove', async (_event, accountId) => {
  const index = profiles.findIndex((profile) => profile.id === accountId);
  if (index < 0) return false;
  const profile = profiles[index];
  buffControllers.get(profile.id)?.stop();
  buffControllers.delete(profile.id);
  buffLogs.delete(profile.id);
  buffPointSessionBaselines.delete(profile.id);
  const result = await dialog.showMessageBox(windowRef, {
    type: 'warning',
    buttons: ['ยกเลิก', 'ลบบัญชี'],
    defaultId: 0,
    cancelId: 0,
    title: 'ลบบัญชีออกจากรายการ',
    message: `ลบ ${profile.characterName || profile.name} ออกจากรายการหรือไม่?`,
    detail: 'ข้อมูล login ของ WebView จะยังอยู่ในเครื่องและไม่ได้ถูกลบใน prototype นี้',
  });
  if (result.response === 0) return false;
  autoControlControllers.get(profile.id)?.dispose();
  autoControlControllers.delete(profile.id);
  await autoFarmControllers.get(profile.id)?.stop();
  autoFarmControllers.delete(profile.id);
  await farmEffectsControllers.get(profile.id)?.dispose();
  farmEffectsControllers.delete(profile.id);
  recordEvent(profile, 'info', 'ลบบัญชีออกจากรายการ');
  profiles.splice(index, 1);
  const view = gameViews.get(profile.id);
  if (view) {
    windowRef.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    gameViews.delete(profile.id);
  }
  accountStates.delete(profile.id);
  buffSurfaceByAccount.delete(profile.id);
  buffOverlayByAccount.delete(profile.id);
  accountEvents.delete(profile.id);
  accountInfos.delete(profile.id);
  accountReadiness.delete(profile.id);
  dashboardData.delete(profile.id);
  dashboardErrors.delete(profile.id);
  dashboardDeaths.delete(profile.id);
  dashboardMaintenanceDesiredSave.delete(profile.id);
  dashboardManagedSavers.delete(profile.id);
  dashboardMaintenanceStates.delete(profile.id);
  dashboardMaintenance?.reconcile();
  pageGenerations.delete(profile.id);
  if (visibleAccountId === profile.id) visibleAccountId = null;
  await saveProfiles();
  notifyAccounts();
  return true;
});
ipcMain.handle('accounts:reload', async (_event, accountId) => {
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed()) return false;
  const profile = profiles.find((item) => item.id === accountId);
  if (profile) recordEvent(profile, 'info', 'สั่งโหลดหน้าใหม่');
  try {
    if (profile) await ensurePageBridge(profile, view.webContents);
  } catch (error) {
    if (profile) recordEvent(profile, 'error', `โหลดใหม่โดยไม่มี Game Bridge (${error.message})`);
    return false;
  }
  if (view.webContents.getURL() === 'about:blank') {
    try {
      await view.webContents.loadURL(GAME_URL);
      return true;
    } catch (error) {
      const reason = safeNetworkError(error.message);
      if (profile) reportProfileState(profile, 'error', `เปิดหน้าเกมไม่สำเร็จ (${reason})`, { error: reason });
      return false;
    }
  }
  view.webContents.reload();
  return true;
});
ipcMain.handle('accounts:apply-low-resource-settings', async (event, accountId) => {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) {
    return { error: 'คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก' };
  }
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed()) return { error: 'ไม่พบบัญชีที่เลือก' };
  if (!isAllowedGameUrl(view.webContents.getURL())) return { error: 'กรุณาเปิดหน้าเกมของบัญชีนี้ก่อน' };
  if (settingsInFlight.has(accountId)) return { error: 'กำลังใช้ค่าตั้งค่าอยู่' };

  settingsInFlight.add(accountId);
  try {
    const result = await view.webContents.executeJavaScript(lowResourceSettingsScript());
    if (!result || typeof result !== 'object') throw new Error('No settings result');
    if (result.error) {
      recordEvent(profile, 'warning', result.error);
    } else {
      if (!Number.isInteger(result.changedCount) || !Number.isInteger(result.alreadySetCount)
        || !Array.isArray(result.missing) || !Array.isArray(result.unsupported)) {
        throw new Error('Invalid settings result');
      }
      const skipped = result.missing.length + result.unsupported.length;
      recordEvent(profile, skipped ? 'warning' : 'info',
        `ใช้ค่าประหยัด: เปลี่ยน ${result.changedCount} รายการ, เดิมตรงอยู่แล้ว ${result.alreadySetCount} รายการ${skipped ? `, ข้าม ${skipped} รายการ` : ''}`);
    }
    return result;
  } catch {
    recordEvent(profile, 'error', 'ใช้ค่าประหยัดไม่สำเร็จ');
    return { error: 'ใช้ค่าตั้งค่าไม่สำเร็จ กรุณาเปิดหน้าตั้งค่าเกมแล้วลองใหม่' };
  } finally {
    settingsInFlight.delete(accountId);
  }
});
ipcMain.on('accounts:viewport', (event, viewport) => {
  if (event.sender !== windowRef?.webContents) return;
  applyViewport(viewport);
});
ipcMain.handle('accounts:activate', async (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-account-activation' };
  const generation = ++accountEntryGeneration;
  if (activeEntryAccountId && activeEntryAccountId !== accountId) {
    const previous = profiles.find((item) => item.id === activeEntryAccountId);
    if (previous) publishAccountEntryStatus(previous, 'cancelled', 'account-switched', 'สลับไปยังบัญชีอื่นแล้ว');
  }
  const profile = profiles.find((item) => item.id === accountId);
  activeEntryAccountId = profile?.id || null;
  if (!profile) return { success: true, reason: 'account-entry-cancelled' };
  void runAccountEntryForProfile(profile, generation).catch((error) => {
    if (accountEntryIsCurrent(profile, generation)) publishAccountEntryStatus(profile, 'error', error.message || 'entry-failed', `เข้าเกมอัตโนมัติไม่สำเร็จ (${error.message || 'unknown'})`);
  });
  return { success: true, reason: 'account-entry-started', accountId };
});
ipcMain.handle('accounts:focus', (event, accountId) => {
  if (event.sender !== windowRef?.webContents || accountId !== visibleAccountId || !gameViewport) return false;
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed()) return false;
  // The renderer sends this after its next animation frame, following viewport layout.
  const focusWhenReady = () => setImmediate(() => {
    if (accountId === visibleAccountId && gameViewport && !view.webContents.isDestroyed()) {
      view.webContents.focus();
    }
  });
  if (view.webContents.isLoading()) view.webContents.once('did-finish-load', focusWhenReady);
  else focusWhenReady();
  return true;
});
ipcMain.on('drawer:set-expanded', (event, expanded) => {
  if (event.sender !== drawerView?.webContents) return;
  drawerExpanded = expanded === true;
  if (!drawerExpanded) { farmMinimapPreviewAccountId = null; farmMinimapFrames.clear(); }
  updateDrawerBounds();
});

app.whenReady().then(async () => {
  await loadProfiles();
  createWindow();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => {
  dashboardMaintenance?.stop();
  for (const controller of autoFarmControllers.values()) controller.stop();
  autoFarmControllers.clear();
  for (const controller of autoControlControllers.values()) controller.dispose();
  autoControlControllers.clear();
  for (const controller of farmEffectsControllers.values()) void controller.dispose();
  farmEffectsControllers.clear();
  for (const controller of buffControllers.values()) controller.stop();
  buffControllers.clear();
});
