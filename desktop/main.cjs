const { app, BrowserWindow, WebContentsView, ipcMain, session, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const https = require('node:https');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { checkForUpdate, downloadAsset, buildWindowsUpdateScript } = require('./app-updater.cjs');
const { lowResourceSettingsScript } = require('./low-resource-settings.cjs');
const { readMemoryUsage, trimAccounts } = require('./memory-trimmer.cjs');
const { fetchCharacter, buildSnapshot, downloadItemIcon, ICON_ID } = require('./inventory-sync.cjs');
const { writeSnapshot, readAllSnapshots } = require('./inventory-store.cjs');
const { updateHistory, loadHistory } = require('./market-history.cjs');
const { estimatePrice } = require('./price-estimator.cjs');
const { gearReadScript, normalizeWornGear } = require('./gear-reader.cjs');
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
const { createWorldBossController } = require('./world-boss-controller.cjs');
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
// After 3 unconfirmed class packets, wait this long and then try again while the
// same PK target is still wanted (the game can ignore a class change shortly after
// the previous one, so giving up permanently left round 2 stuck).
const PK_RETRY_BACKOFF_MS = 10_000;

let windowRef = null;
let drawerView = null;
let drawerExpanded = false;
const automationMouseDispatches = new WeakSet();

function watchForDrawerOutsideClicks(webContents) {
  webContents.on('before-mouse-event', (event, input) => {
    if (input?.type !== 'mouseDown' || !drawerExpanded || automationMouseDispatches.has(webContents)) return;
    sendDrawer('drawer:dismiss');
  });
}
let gameViewport = null;
let profiles = [];
let profileStorePath = '';
let farmPresetStorePath = '';
let farmShortcutStorePath = '';
const FARM_SHORTCUT_DEFAULTS = Object.freeze({
  previousChannel: 'Ctrl+Z', nextChannel: 'Ctrl+X', toggleDash: 'Ctrl+D', openCharacter: 'Ctrl+E',
  toggleCanvas: 'Ctrl+C', commandPreset: 'Ctrl+F', savePoint: 'Ctrl+S', toggleScreenSaver: 'Ctrl+V', toggleGameAuto: 'F',
});
const FARM_SHORTCUT_LEGACY_DEFAULTS = Object.freeze({
  previousChannel: 'Ctrl+[', nextChannel: 'Ctrl+]', toggleDash: 'Ctrl+G', openCharacter: 'Ctrl+T',
  toggleCanvas: 'Ctrl+Y', commandPreset: 'Ctrl+P', savePoint: 'Ctrl+S', toggleScreenSaver: 'Ctrl+V', toggleGameAuto: 'F',
});
let farmShortcutBindings = { ...FARM_SHORTCUT_DEFAULTS };
// Any key combination of 1-3 keys named by physical key (see game-shortcuts-preload.cjs),
// e.g. "F", "Ctrl+Z", "Ctrl+Shift+1", "Q+W". Needs at least one non-modifier key.
function isValidFarmShortcutBinding(value) {
  if (typeof value !== 'string' || !value || value.length > 40) return false;
  const parts = value.split('+');
  if (parts.length > 3 || parts.some((part) => !part || part.length > 12 || /\s/.test(part) || part === 'Escape')) return false;
  if (new Set(parts).size !== parts.length) return false;
  return parts.some((part) => !['Ctrl', 'Alt', 'Shift', 'Meta'].includes(part));
}
let sharedFarmPresets = [];
let dashboardStorePath = '';
let pkStorePath = '';
let pkLedger = [];
const pkLatches = new Map();
const pkRuntime = new Map();
const pkJobsByAccount = new Map();
const rememberPkJobs = (accountId, state) => {
  if (state?.jobMenuPresent === true && Array.isArray(state?.jobs)) pkJobsByAccount.set(accountId, {
    jobs: state.jobs, generation: pageGenerations.get(accountId) || 0, characterName: String(state.characterName || '')
  });
};
const cachedPkJobs = (accountId, characterName = '') => {
  const cached = pkJobsByAccount.get(accountId);
  if (!cached || cached.generation !== (pageGenerations.get(accountId) || 0)
    || !characterName || cached.characterName !== characterName) return [];
  return cached.jobs;
};
const pkAccessReleases = new Map();
const selectedUnlockInFlight = new Set();
let telegramSettingsPath = '';
let telegramSettings = { botToken: '', chatId: '', inventoryFull: false, characterDeath: false };
const telegramTransitions = new Map();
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
const worldBossControllers = new Map();
const worldBossTransactions = new Set();
const worldBossPreparations = new Set();
const worldBossPersistSignatures = new Map();
const worldBossAccessLeases = new Map();
const worldBossToggleQueues = new Map();
const autoControlControllers = new Map();
const autoControlToggleGenerations = new Map();
const autoControlToggleInFlight = new Set();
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
const dashboardFarmMeterResetInFlight = new Set();
const dashboardFarmPresetSaveGenerations = new Map();
const farmShortcutActionsInFlight = new Set();
const farmShortcutLastAtByAccount = new Map();
const saveModeShortcutUnlockInFlight = new Set();
const identityRefreshInFlight = new Set();
const manualSlotPersistInFlight = new Set();

function evaluateBridgeRequest(debuggerApi, request, timeoutMs) {
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents.debugger === debuggerApi);
  const profile = entry ? profiles.find((item) => item.id === entry[0]) : null;
  const policyRequest = profile ? { autoPolicyManaged: true, autoPolicyEnabled: gameAutoDesired(profile) && !worldBossTransactions.has(profile.id) } : {};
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
let pkSaveQueue = Promise.resolve();
let dashboardMaintenance = null;
let dashboardIsOpen = true;
let rendererOverlayOpen = false;
let pkListOverlayOpen = false;
let dashboardSelectedAccountId = null;
const dashboardMaintenanceStates = new Map();
const dashboardStorageRefreshGeneration = new Map();
const dashboardMaintenanceDesiredSave = new Map();
const backgroundSaveSyncRequestedAt = new Map();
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
  if (dashboardPolls.has(profile.id) || dashboardFarmMeterResetInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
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
    await processTelegramTransitions(profile, normalized);
    await processPkWatch(profile, normalized);
    dashboardErrors.delete(profile.id);
    dashboardData.set(profile.id, data);
    // Read storage once as soon as the character is in game on this page load; afterwards every 2 hours.
    if (normalized.characterName && dashboardStorageRefreshGeneration.get(profile.id) !== generation) {
      dashboardStorageRefreshGeneration.set(profile.id, generation);
      dashboardMaintenance?.refreshNow(profile.id);
    }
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

async function savePkLedger() {
  const save = pkSaveQueue.catch(() => {}).then(async () => {
    const temp = `${pkStorePath}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ entries: pkLedger, latches: Object.fromEntries(pkLatches) }), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temp, pkStorePath);
  });
  pkSaveQueue = save; return save;
}

async function releasePkAccess(accountId) {
  const runtime = pkRuntime.get(accountId);
  const release = pkAccessReleases.get(accountId);
  pkAccessReleases.delete(accountId);
  let result = { success: true, reason: 'no-pk-access-lease' };
  if (release) {
    try { result = await release(); }
    catch (error) { result = { success: false, reason: error.message || 'save-mode-restore-failed' }; }
  }
  if (runtime) runtime.saverRestoreStatus = result.success ? result.reason : `restore-failed:${result.reason || 'unknown'}`;
  if (!result.success && dashboardBaseWantedSave(accountId)) dashboardMaintenance?.request(accountId, 'mode-sync');
  return result;
}

const pkClassIds = new Map([
  ['swordsman', 'swordman'], ['swordman', 'swordman'], ['mage', 'mage'], ['archer', 'archer'],
  ['merchant', 'merchant'], ['thief', 'thief'], ['mamushi', 'mamushi'], ['nekobaku', 'nekobaku'],
  ['kensei', 'kensei'], ['ironfist', 'ironfist'], ['iron fist', 'ironfist'], ['king', 'king'], ['the king', 'king'], ['sinister', 'sinister'],
  ['harvestknight', 'harvestknight'], ['harvest knight', 'harvestknight'], ['priest', 'acolyte'], ['cleric', 'acolyte'], ['acolyte', 'acolyte'],
]);
const pkClassKey = (value) => String(value || '').replace(/\bF[6-9]\b/gi, '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
const pkClassId = (value) => pkClassIds.get(pkClassKey(value)) || null;
const pkClassReadback = (state, classId) => {
  // In Save Mode the HUD class text is stale; only the Save Mode card (saverClassId) can be trusted there.
  if (state?.classReliable === false) return { classId, actualId: null, confirmed: false, unreliable: true };
  const actualId = state?.saverClassId || pkClassId(state?.className) || state?.classId || null;
  return { classId, actualId, confirmed: Boolean(classId) && actualId === classId, unreliable: false };
};
const PK_UNVERIFIED_RESEND_MS = 15_000;
const pkClassLabel = (state) => state?.classReliable === false ? `ไม่ทราบ (Save Mode · HUD แสดง ${state?.className || '?'} · การ์ด Save Mode: ${state?.saverText || '-'})`
  : state?.saverClassId ? `${state.saverClassId} (จากหน้า Save Mode)` : state?.className || '?';
async function requestPkClassPacket(accountId, classId) {
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
  return evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkSelectClass', classId }, 5000);
}

async function beginPkSafeReturn(profile, runtime, screenSaverBefore) {
  if (runtime.safeReturnTxn) return { success: true, transaction: runtime.safeReturnTxn };
  const accountId = profile.id;
  const token = `pk-safe-return:${accountId}:${randomUUID()}`;
  const txn = { token, safeKey: profile.automation?.pkWatch?.safeClassId || '', safeEpoch: runtime.safeEpoch,
    phase: 'switching-safe-class', startedAt: Date.now(), screenSaverBefore,
    cancelled: false, cleaned: false };
  runtime.safeReturnTxn = txn;
  runtime.safeReturnPhase = txn.phase;
  const cleanup = async () => {
    if (txn.cleaned) return { success: true, reason: 'safe-return-already-cleaned' };
    txn.cancelled = true;
    if (txn.watchdog) clearTimeout(txn.watchdog);
    if (txn.waitTimer) clearTimeout(txn.waitTimer);
    txn.waitResolve?.(); txn.waitResolve = null;
    txn.cleaned = true;
    runtime.safeReturnPhase = txn.completed ? 'complete' : runtime.safeReturnPhase || 'cancelled';
    runtime.saverRestoreStatus = txn.completed ? 'save-mode-left-unchanged' : 'save-mode-not-modified';
    if (runtime.safeReturnTxn === txn) runtime.safeReturnTxn = null;
    if (pkAccessReleases.get(accountId) === cleanup) pkAccessReleases.delete(accountId);
    return { success: true, reason: txn.completed ? 'save-mode-left-unchanged' : 'save-mode-not-modified' };
  };
  pkAccessReleases.set(accountId, cleanup);
  txn.readyAt = Date.now(); txn.lastCommandAt = 0;
  return { success: true, transaction: txn };
}

async function runPkSafeReturnLoop(profile, runtime, txn, generation) {
  const accountId = profile.id;
  const delay = (ms = 2000) => new Promise((resolve) => {
    if (txn.cancelled) return resolve();
    txn.waitResolve = resolve;
    txn.waitTimer = setTimeout(() => { txn.waitTimer = null; txn.waitResolve = null; resolve(); }, ms);
  });
  const watchedPresent = (state) => (state?.foes || []).some((foe) =>
    pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
  const safeState = (state) => {
    return pkClassReadback(state, txn.safeKey);
  };
  const readState = async () => {
    const view = gameViews.get(accountId);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoading() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
    return evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000);
  };
  const cancelForThreat = async (state) => {
    if (!watchedPresent(state)) return false;
    runtime.responseActive = true; runtime.safeTargetLatched = false; runtime.absentSince = null;
    runtime.target = profile.automation?.pkWatch?.threatClassId || null;
    runtime.safeReturnPhase = 'threat-returned'; txn.cancelled = true;
    await releasePkAccess(accountId);
    return true;
  };
  while (!txn.cancelled && runtime.safeReturnTxn === txn) {
    const liveView = gameViews.get(accountId);
    if (!liveView || liveView.webContents.isDestroyed()) {
      runtime.blockedReason = 'game-view-destroyed'; runtime.error = runtime.blockedReason;
      runtime.safeReturnPhase = 'cancelled-by-view-destroyed';
      await releasePkAccess(accountId); return;
    }
    if (pkRuntime.get(accountId) !== runtime || profile.automation?.pkWatch?.enabled !== true
      || (pageGenerations.get(accountId) || 0) !== generation || worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) {
      runtime.blockedReason = 'safe-return-cancelled-by-lifecycle'; runtime.error = runtime.blockedReason;
      await releasePkAccess(accountId); return;
    }
    let read;
    try { read = await readState(); }
    catch (error) {
      runtime.safeReturnPhase = 'reading-game-state'; runtime.blockedReason = error.message || 'safe-state-read-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    if (txn.cancelled || runtime.safeReturnTxn !== txn) return;
    if (!read.success) {
      runtime.safeReturnPhase = 'reading-game-state'; runtime.blockedReason = read.reason || 'safe-state-read-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    if (await cancelForThreat(read.state)) return;
    const selected = safeState(read.state);
    if (selected.unreliable && txn.unverifiedSent) {
      recordEvent(profile, 'info', `PK: ส่งคำสั่งคืนอาชีพ ${txn.safeKey} แล้ว · อยู่ใน Save Mode จึงอ่านอาชีพยืนยันไม่ได้ ถือว่าเสร็จ`);
      runtime.currentClassConfirmation = { target: txn.safeKey, actualClass: '', screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'sent-unverified-save-mode' };
    }
    if (selected.confirmed || (selected.unreliable && txn.unverifiedSent)) {
      runtime.currentClassConfirmation = { target: txn.safeKey, actualClass: read.state.className || '',
        screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'live-class-id-or-label' };
      if (runtime.lastAttempt?.target === txn.safeKey) {
        runtime.lastAttempt.actualClass = read.state.className || '';
        runtime.lastAttempt.readbackSampleAt = new Date().toISOString();
        runtime.lastAttempt.screenSaverAfter = read.state.screenSaver;
        runtime.lastAttempt.readbackCurrent = true;
        runtime.lastAttempt.verifiedAt = runtime.currentClassConfirmation.verifiedAt;
        runtime.lastAttempt.status = 'verified';
      }
      runtime.safeReturnPhase = 'complete'; runtime.blockedReason = ''; runtime.error = ''; runtime.retryStatus = '';
      recordEvent(profile, 'info', `PK: คืนอาชีพปลอดภัย ${txn.safeKey} สำเร็จ`);
      runtime.active = false; runtime.responseActive = false;
      txn.completed = true;
      runtime.safeReturnCompletedEpoch = runtime.safeEpoch;
      runtime.safeReturnCompletedAt = runtime.currentClassConfirmation.verifiedAt;
      runtime.safeReturnCompletedTarget = txn.safeKey;
      await releasePkAccess(accountId);
      return;
    }
    if (read.state.lifeState === 'dead') {
      runtime.safeReturnPhase = 'waiting-for-living-character'; runtime.blockedReason = 'character-dead'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    runtime.safeReturnPhase = 'switching-safe-class'; runtime.blockedReason = ''; runtime.error = '';
    txn.attemptCount = (txn.attemptCount || 0) + 1;
    if (txn.attemptCount > 3) {
      // Do not give up on the safe class for the whole epoch: the game can ignore
      // a class change shortly after the previous one. Back off, then try again
      // until the safe class is confirmed or a watched player returns.
      runtime.safeReturnPhase = 'safe-class-retry-backoff';
      recordEvent(profile, 'warning', `PK: คืนอาชีพ ${txn.safeKey} ยังไม่สำเร็จหลังลอง 3 ครั้ง (${runtime.lastAttempt?.sentReason || 'เกมยังไม่เปลี่ยนอาชีพ'}) · รอ 10 วินาทีแล้วลองใหม่`);
      runtime.retryStatus = 'pk-retries-exhausted';
      runtime.blockedReason = runtime.lastAttempt?.sent ? 'class-readback-retries-exhausted' : (runtime.lastAttempt?.sentReason || 'class-packet-unavailable'); runtime.error = runtime.blockedReason;
      txn.attemptCount = 0;
      await delay(PK_RETRY_BACKOFF_MS);
      continue;
    }
    runtime.lastAttempt = { target: txn.safeKey, observedNames: (read.state.foes || []).map((foe) => foe.name),
      sampleAt: new Date().toISOString(), screenSaverBefore: read.state.screenSaver,
      actualClassBefore: read.state.className || '', sent: false, sentReason: '', actualClass: '', verifiedAt: null,
      screenSaverAfter: null, status: 'safe-epoch-command' };
    let sent;
    try {
      sent = await requestPkClassPacket(accountId, txn.safeKey);
    } catch (error) {
      runtime.blockedReason = error.message || 'safe-class-command-failed'; runtime.error = runtime.blockedReason;
      await delay(); continue;
    }
    runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || null;
    recordEvent(profile, 'info', `PK: ส่งคำสั่งคืนอาชีพ ${txn.safeKey} (ครั้งที่ ${txn.attemptCount}) · ${sent.success ? 'ส่งแล้ว' : sent.reason || 'ส่งไม่ได้'} · อาชีพตอนนี้ ${pkClassLabel(read.state)}`+` · Save Mode ${read.state.screenSaver === true ? 'เปิด' : read.state.screenSaver === false ? 'ปิด' : '?'} · socket ${read.state.socketState || '?'}${read.state.packetSender ? ' (sender)' : ''}`);
    if (sent.success && selected.unreliable) txn.unverifiedSent = true;
    if (sent.success) {
      txn.lastCommandAt = Date.now(); runtime.lastAttempt.sent = true;
      runtime.lastAttempt.status = 'packet-sent-awaiting-readback';
      runtime.awaitingKey = txn.safeKey; runtime.awaitingAt = txn.lastCommandAt;
      runtime.safeReturnPhase = 'verifying-safe-class';
    } else {
      runtime.lastAttempt.sentReason = sent.reason || 'class-switch-failed';
      runtime.blockedReason = runtime.lastAttempt.sentReason; runtime.error = runtime.blockedReason;
    }
    await delay();
  }
}

async function processPkWatch(profile, data) {
  if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) return;
  const character = data.characterName || '';
  const latchKey = character ? `${profile.id}:${character}` : '';
  if (character && data.lifeState === 'alive' && pkLatches.has(latchKey)) { pkLatches.delete(latchKey); await savePkLedger(); }
  const state = profile.automation?.pkWatch || {};
  // Accept the killer when the death text says "<name> โจมตี", when the game marks the
  // death as PK, or when the name was seen in the nearby-player list shortly before.
  const rawKiller = String(data.deathKiller || '').trim();
  const strippedKiller = rawKiller.replace(/\s+โจมตี\s*$/u, '').trim();
  const killerIsPlayer = Boolean(strippedKiller) && (/\s+โจมตี\s*$/u.test(rawKiller) || data.deathPk === true
    || recentFoesByAccount.get(profile.id)?.has(strippedKiller) === true);
  const killer = killerIsPlayer ? strippedKiller : '';
  if (character && data.lifeState === 'dead') {
    const oldLatch = pkLatches.get(latchKey);
    const latch = oldLatch || { dead: true, counted: false };
    const wasCounted = latch.counted === true;
    if (killer && !latch.counted) {
      const key = killer.toLocaleLowerCase();
      let row = pkLedger.find((item) => item.key === key);
      if (!row) { row = { key, name: killer, kills: 0, watched: false, manual: false }; pkLedger.push(row); }
      row.kills += 1; const newlyWatched = row.kills >= 2 && !row.watched; if (row.kills >= 2) row.watched = true;
      latch.counted = true;
      recordEvent(profile, 'warning', `PK: ${row.name} ฆ่าตัวละคร ${character} · รวม ${row.kills} ครั้ง${newlyWatched ? ' · เพิ่มเข้ารายชื่อเฝ้าดูแล้ว' : row.watched ? ' · อยู่ในรายชื่อเฝ้าดู' : ' · อีก 1 ครั้งจะเริ่มเฝ้าดู'}`);
    } else if (!killer && !latch.unreadLogged && (rawKiller || data.deathCause)) {
      latch.unreadLogged = true;
      recordEvent(profile, 'info', `PK: ตายแต่ไม่นับเป็น PK · ข้อความในหน้าต่างตาย: "${(data.deathCause || rawKiller).slice(0, 80)}"`);
    }
    pkLatches.set(latchKey, latch); if (!oldLatch || killer && !wasCounted && latch.counted) await savePkLedger();
  }
  const view = gameViews.get(profile.id);
  if (!state.enabled) { await releasePkAccess(profile.id); pkRuntime.delete(profile.id); return; }
  if (!state.threatClassId || !state.safeClassId || state.threatClassId === state.safeClassId) {
    const runtime = pkRuntime.get(profile.id) || { active: false };
    runtime.error = 'ต้องเลือกอาชีพสำหรับสถานะเตือนและปลอดภัย'; pkRuntime.set(profile.id, runtime); return;
  }
  const runtime = pkRuntime.get(profile.id) || { active: false, absentSince: null, target: null, lastSeenAt: null, pending: false, awaitingKey: null, awaitingAt: 0, confirmedKey: '' };
  const buffBusy = ['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]);
  const viewReady = view && !view.webContents.isDestroyed() && !view.webContents.isLoading() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached();
  if (!viewReady || buffBusy) {
    runtime.blockedReason = buffBusy ? 'buff-automation-active' : 'game-view-unavailable';
    runtime.error = runtime.blockedReason; pkRuntime.set(profile.id, runtime); return;
  }
  const foes = data.nearbyFoes || [];
  const watchedPresent = foes.some((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()));
  const now = Date.now();
  const sampleTime = Date.parse(data.sampledAt) || now;
  const previousTarget = runtime.target;
  if (watchedPresent) {
    runtime.responseActive = true;
    runtime.safeTargetLatched = false;
    runtime.absentSince = null;
    runtime.safeReturnFailedEpoch = null;
    runtime.target = state.threatClassId || null;
  } else if (data.foesAvailable === true) {
    if (runtime.absentSince === null) runtime.absentSince = now;
    if (now - runtime.absentSince >= 30_000) {
      if (!runtime.safeTargetLatched) runtime.safeEpoch = (runtime.safeEpoch || 0) + 1;
      runtime.safeTargetLatched = true;
      runtime.target = state.safeClassId || null;
    }
    else runtime.target = null;
  } else if (runtime.safeTargetLatched && runtime.target === state.safeClassId) {
    // Once reliable absence has lasted 30 seconds, keep verifying/retrying the
    // safe class through brief unreadable samples. Only a watched name or page
    // lifecycle reset should cancel this confirmed safe target.
    runtime.target = state.safeClassId || null;
  } else {
    // Foe list unreadable for this sample (panel hidden, death screen, page
    // hiccup). Keep the 30s absence timer running instead of restarting it,
    // otherwise brief unreadable samples could postpone the safe return forever.
    // The safe class is only latched by a reliable absent sample (branch above).
    runtime.target = null;
  }
  if (previousTarget !== runtime.target) {
    const names = foes.map((foe) => foe.name).slice(0, 8).join(', ') || '-';
    recordEvent(profile, 'info', `PK: เป้าหมาย ${previousTarget || '-'} → ${runtime.target || '-'} · พบ PK ${watchedPresent ? 'ใช่' : 'ไม่'} · อ่านแผงได้ ${data.foesAvailable === true ? 'ใช่' : 'ไม่'} · ใกล้เคียง: ${names}`);
  }
  if (watchedPresent !== Boolean(runtime.lastLoggedWatched) && (watchedPresent || data.foesAvailable === true)) {
    const wasPresent = runtime.lastLoggedWatched === true; runtime.lastLoggedWatched = watchedPresent;
    if (!watchedPresent && wasPresent) recordEvent(profile, 'info', 'PK: ไม่พบคนในรายชื่อแล้ว · เริ่มนับ 30 วินาที');
    if (watchedPresent) {
      const seen = foes.filter((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase())).map((foe) => foe.name).join(', ');
      const domAge = Number.isFinite(Date.parse(data.foeDomChangedAt)) ? `${Math.round((Date.now() - Date.parse(data.foeDomChangedAt)) / 1000)}s` : '?';
      recordEvent(profile, 'warning', `PK: พบคนในรายชื่อ ${seen} · Save Mode ${data.screenSaver === true ? 'เปิด' : data.screenSaver === false ? 'ปิด' : '?'} · อาชีพ (HUD) ${data.className || '?'} · แผงศัตรูเปลี่ยนล่าสุด ${domAge} ก่อน`);
    }
  }
  if (previousTarget !== runtime.target) {
    // Every new PK episode (threat <-> null/safe) gets a fresh retry budget.
    // Without this, retryTarget stayed equal to the threat class from round 1,
    // so leftover/exhausted retries blocked the class switch on round 2.
    runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0;
    runtime.unverifiedSentTarget = null; runtime.unverifiedSentAt = 0;
  }
  if (previousTarget && previousTarget !== runtime.target) {
    runtime.retryStatus = '';
    if (runtime.lastAttempt?.target === previousTarget && !runtime.lastAttempt.verifiedAt) {
      runtime.lastAttempt.status = 'superseded'; runtime.lastAttempt.supersededBy = runtime.target || '';
    }
    runtime.awaitingKey = null; runtime.awaitingAt = 0;
  }
  if (data.foesAvailable === true) {
    const exhaustedForCurrentTarget = runtime.retryStatus === 'pk-retries-exhausted'
      && ((runtime.retryTarget === runtime.target && runtime.retryCount >= 3)
        || (runtime.safeReturnFailedEpoch === runtime.safeEpoch && runtime.target === state.safeClassId));
    if (!exhaustedForCurrentTarget) { runtime.blockedReason = ''; runtime.error = ''; }
  }
  runtime.lastSeenAt = sampleTime;
  pkRuntime.set(profile.id, runtime);
  if (!runtime.target && runtime.safeReturnTxn) {
    runtime.safeReturnPhase = 'cancelled-target-unavailable';
    await releasePkAccess(profile.id);
    return;
  }
  if (runtime.safeReturnTxn) {
    if (watchedPresent) {
      runtime.safeTargetLatched = false; runtime.absentSince = null; runtime.target = state.threatClassId || null;
      runtime.safeReturnPhase = 'threat-returned'; await releasePkAccess(profile.id);
    }
    return;
  }
  if (runtime.pending || !runtime.target) return;
  runtime.pending = true;
  try {
    const generation = pageGenerations.get(profile.id) || 0;
    let read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000);
    if (!read.success) { runtime.blockedReason = read.reason || 'pk-state-read-failed'; runtime.error = runtime.blockedReason; return; }
    if (pkRuntime.get(profile.id) !== runtime || generation !== (pageGenerations.get(profile.id) || 0)) return;
    const getClassTarget = (state) => pkClassReadback(state, runtime.target);
    const bridgeHasWatchedFoe = (state) => (state.foes || []).some((foe) =>
      pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
    let classTarget = getClassTarget(read.state);
    if (read.state.jobMenuPresent && !(read.state.jobs || []).some((job) => job.classId === runtime.target)) {
      runtime.blockedReason = 'class-id-unavailable'; runtime.error = runtime.blockedReason; return;
    }
    const isSafeTarget = runtime.target === state.safeClassId && runtime.safeTargetLatched === true;
    if (isSafeTarget && bridgeHasWatchedFoe(read.state)) {
      runtime.responseActive = true; runtime.safeTargetLatched = false; runtime.absentSince = null;
      runtime.target = state.threatClassId || null; runtime.safeReturnPhase = 'threat-returned';
      if (runtime.safeReturnTxn) await releasePkAccess(profile.id);
      return;
    }
    if (runtime.safeReturnTxn && !isSafeTarget) {
      runtime.safeReturnPhase = 'cancelled-threat-return';
      await releasePkAccess(profile.id);
      runtime.blockedReason = 'safe-return-cancelled-threat-present'; runtime.error = runtime.blockedReason;
      return;
    }
    if (isSafeTarget && runtime.safeReturnCompletedEpoch !== runtime.safeEpoch
      && runtime.safeReturnFailedEpoch !== runtime.safeEpoch) {
      const started = await beginPkSafeReturn(profile, runtime, read.state.screenSaver);
      if (!started.success) {
        runtime.blockedReason = started.reason || runtime.blockedReason || 'safe-return-unavailable'; runtime.error = runtime.blockedReason; return;
      }
      runtime.safeReturnPhase = 'switching-safe-class';
      void runPkSafeReturnLoop(profile, runtime, started.transaction, generation).catch(async (error) => {
        runtime.blockedReason = error.message || 'safe-return-loop-failed'; runtime.error = runtime.blockedReason;
        runtime.safeReturnPhase = 'recovering-safe-return';
        await releasePkAccess(profile.id);
      });
      return;
    }
    if (isSafeTarget) return;
    if (classTarget.unreliable && runtime.unverifiedSentTarget === runtime.target
      && Date.now() - runtime.unverifiedSentAt < PK_UNVERIFIED_RESEND_MS) return;
    const { confirmed: classConfirmed } = classTarget;
    if (classConfirmed) {
      runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0;
      if (runtime.awaitingKey === runtime.target && Date.now() - runtime.awaitingAt < CHARACTER_REFRESH_MS) return;
      runtime.confirmedKey = runtime.target;
      runtime.awaitingKey = null; runtime.awaitingAt = 0; runtime.error = ''; runtime.blockedReason = '';
      if (runtime.lastAttempt?.status === 'superseded' && !runtime.lastAttempt.supersededBy) runtime.lastAttempt.supersededBy = runtime.target;
      runtime.currentClassConfirmation = { target: runtime.target, actualClass: read.state.className || '',
        screenSaver: read.state.screenSaver, verifiedAt: new Date().toISOString(), source: 'live-class-id-or-label' };
      if (runtime.lastAttempt?.target === runtime.target) {
        runtime.lastAttempt.actualClass = read.state.className || '';
        runtime.lastAttempt.readbackSampleAt = data.sampledAt;
        runtime.lastAttempt.screenSaverAfter = read.state.screenSaver;
        runtime.lastAttempt.readbackCurrent = true;
        runtime.lastAttempt.verifiedAt = new Date().toISOString();
        runtime.lastAttempt.status = 'verified';
      }
      if (!watchedPresent && runtime.target === state.safeClassId && runtime.absentSince !== null && Date.now() - runtime.absentSince >= 30_000) {
        runtime.active = false; runtime.responseActive = false;
        runtime.safeReturnCompletedAt = runtime.currentClassConfirmation.verifiedAt;
        runtime.safeReturnCompletedTarget = runtime.target;
        if (runtime.safeReturnTxn) {
          runtime.safeReturnPhase = 'confirming-safe-class';
          await releasePkAccess(profile.id);
        } else runtime.safeReturnPhase = 'already-current';
      }
      return;
    }
    if (runtime.awaitingKey === runtime.target && Date.now() - runtime.awaitingAt < CHARACTER_REFRESH_MS) return;
    if (runtime.retryTarget !== runtime.target) { runtime.retryTarget = runtime.target; runtime.retryCount = 0; runtime.retryExhaustedAt = 0; }
    if (runtime.retryCount >= 3) {
      if (!runtime.retryExhaustedAt) runtime.retryExhaustedAt = Date.now();
      if (Date.now() - runtime.retryExhaustedAt < PK_RETRY_BACKOFF_MS) {
        runtime.retryStatus = 'pk-retries-exhausted';
        runtime.blockedReason = runtime.lastAttempt?.sent ? 'class-readback-retries-exhausted' : (runtime.lastAttempt?.sentReason || 'class-packet-unavailable'); runtime.error = runtime.blockedReason;
        return;
      }
      runtime.retryCount = 0; runtime.retryExhaustedAt = 0; runtime.retryStatus = '';
    }
    if (data.lifeState === 'dead' || read.state.lifeState === 'dead') {
      runtime.blockedReason = 'character-dead'; runtime.error = runtime.blockedReason; return;
    }
    if (read.state.ready !== true) {
      runtime.blockedReason = read.state.readyReason || 'class-switch-not-ready'; runtime.error = runtime.blockedReason; return;
    }
    if (isSafeTarget && !runtime.safeReturnTxn && read.state.screenSaver === null) {
      runtime.blockedReason = 'save-mode-state-unavailable'; runtime.error = runtime.blockedReason;
    }
    if (runtime.awaitingKey === runtime.target) runtime.error = 'class-readback-timeout';
    if (worldBossTransactions.has(profile.id) || pkRuntime.get(profile.id) !== runtime || profile.automation?.pkWatch?.enabled !== true || ['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]) || view.webContents.isLoading()) {
      runtime.blockedReason = 'class-action-preempted'; runtime.error = runtime.blockedReason; return;
    }
    runtime.lastAttempt = { target: runtime.target, observedNames: foes.map((foe) => foe.name), sampleAt: data.sampledAt,
      screenSaverBefore: read.state.screenSaver, actualClassBefore: read.state.className || '', sent: false, sentReason: '', actualClass: '', verifiedAt: null, screenSaverAfter: null };
    runtime.lastAttempt.status = runtime.safeReturnTxn ? 'safe-return-requested' : 'class-switch-requested';
    runtime.retryCount += 1;
    const sent = await requestPkClassPacket(profile.id, runtime.target);
    recordEvent(profile, 'info', `PK: ส่งคำสั่งเปลี่ยนอาชีพ ${runtime.target} (ครั้งที่ ${runtime.retryCount}) · ${sent.success ? 'ส่งแล้ว' : sent.reason || 'ส่งไม่ได้'} · อาชีพตอนนี้ ${pkClassLabel(read.state)}`+` · Save Mode ${read.state.screenSaver === true ? 'เปิด' : read.state.screenSaver === false ? 'ปิด' : '?'} · socket ${read.state.socketState || '?'}${read.state.packetSender ? ' (sender)' : ''}`);
    if (sent.success && classTarget.unreliable) {
      // Cannot read the class back in Save Mode: count this as done and only resend periodically.
      runtime.unverifiedSentTarget = runtime.target; runtime.unverifiedSentAt = Date.now(); runtime.retryCount = 0;
    }
    if (sent.success) {
      runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || runtime.target;
      runtime.lastAttempt.status = 'packet-sent-awaiting-readback';
      runtime.awaitingKey = runtime.target; runtime.awaitingAt = Date.now();
      if (runtime.safeReturnTxn) { runtime.safeReturnTxn.packetSent = true; runtime.safeReturnTxn.packetAt = runtime.awaitingAt; runtime.safeReturnPhase = 'waiting-for-safe-class-readback'; }
    }
    else { runtime.error = sent.reason || 'class-switch-failed'; runtime.blockedReason = runtime.error; runtime.lastAttempt.sentReason = runtime.error; runtime.lastAttempt.method = 'packet'; runtime.lastAttempt.classId = sent.classId || runtime.target; }
    runtime.lastAttempt.sent = sent.success === true;
  } catch (error) {
    runtime.blockedReason = error.message || 'pk-class-request-failed'; runtime.error = runtime.blockedReason;
  } finally {
    runtime.pending = false;
    if ((runtime.error || '') !== (runtime.lastLoggedError || '')) {
      runtime.lastLoggedError = runtime.error || '';
      if (runtime.error) recordEvent(profile, 'warning', `PK: สลับอาชีพ ${runtime.target || '-'} ไม่ได้ · ${runtime.error}`);
    }
  }
}

function publicTelegramSettings() {
  return { configured: Boolean(telegramSettings.botToken && telegramSettings.chatId), botTokenSet: Boolean(telegramSettings.botToken),
    chatId: telegramSettings.chatId, inventoryFull: telegramSettings.inventoryFull, characterDeath: telegramSettings.characterDeath };
}

function telegramRequest(text) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ chat_id: telegramSettings.chatId, text });
    const request = https.request({ hostname: 'api.telegram.org', path: `/bot${telegramSettings.botToken}/sendMessage`, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, timeout: 12000 }, (response) => {
      let responseBody = '';
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => {
        let result = null; try { result = JSON.parse(responseBody); } catch {}
        if (response.statusCode >= 200 && response.statusCode < 300 && result?.ok) resolve(true);
        else reject(new Error('Telegram ส่งข้อความไม่สำเร็จ ตรวจสอบ Bot Token และ Chat ID'));
      });
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', () => reject(new Error('เชื่อมต่อ Telegram ไม่สำเร็จ')));
    request.end(body);
  });
}

async function sendTelegramMessage(text) {
  if (!telegramSettings.botToken || !telegramSettings.chatId) return false;
  try { await telegramRequest(text); return true; } catch {
    send('telegram:status', { message: 'Telegram ไม่สามารถส่งข้อความได้ ตรวจสอบการเชื่อมต่อและตั้งค่า' });
    return false;
  }
}

// The enemy panel keeps updating inside Save Mode even though the death window
// does not, so remember who was nearby recently to name suspects on a death.
const recentFoesByAccount = new Map();
const lastKnownRegion = new Map();
const RECENT_FOE_WINDOW_MS = 60_000;
function rememberRecentFoes(accountId, data) {
  const now = Date.now();
  const seen = recentFoesByAccount.get(accountId) || new Map();
  if (data.foesAvailable === true) for (const foe of data.nearbyFoes || []) if (foe?.name) seen.set(foe.name, now);
  for (const [name, at] of seen) if (now - at > RECENT_FOE_WINDOW_MS) seen.delete(name);
  recentFoesByAccount.set(accountId, seen);
  if (data.region) {
    lastKnownRegion.set(accountId, data.region);
    const profile = profiles.find((item) => item.id === accountId);
    if (profile && profile.lastRegion !== data.region) { profile.lastRegion = data.region; void saveProfiles().catch(() => {}); }
  }
}
function recentFoeSummary(accountId) {
  const now = Date.now();
  const rows = [...(recentFoesByAccount.get(accountId) || new Map())].sort((a, b) => b[1] - a[1]).slice(0, 10);
  return rows.map(([name, at]) => {
    const watched = pkLedger.some((row) => row.watched && row.key === name.toLocaleLowerCase());
    return `${watched ? '⚠️' : ''}${name} (${Math.max(0, Math.round((now - at) / 1000))} วิก่อน)`;
  }).join(', ');
}

async function processTelegramTransitions(profile, data) {
  rememberRecentFoes(profile.id, data);
  const character = (typeof data.characterName === 'string' ? data.characterName.trim() : '') || profile.characterName || profile.name || '';
  if (!character || character === '-') return;
  const transitionKey = `${profile.id}:${character}`;
  const state = telegramTransitions.get(transitionKey) || { dead: false, storageFull: false, killerLookupAttempted: false };
  if (data.dead && !state.dead) {
    let cause = data.deathCause || 'ไม่ทราบ';
    let channelNumber = data.channel;
    let channelType = data.channelType;
    let region = data.region;
    let deathPk = data.deathPk;
    let deathPkLog = data.deathPkLog;
    if (cause === 'ไม่ทราบ' && data.deathCauseHidden) {
      cause = data.deathCauseHidden;
      data.deathCause = data.deathCauseHidden; data.deathKiller = data.deathKillerHidden || data.deathKiller;
      recordEvent(profile, 'info', `ตาย: อ่านสาเหตุจากหน้าต่างตายที่ถูก Save Mode บังได้ · ${cause}`);
    }
    if (cause === 'ไม่ทราบ' && data.screenSaver === true && !state.killerLookupAttempted) {
      // Save Mode hides the death window. Unlock it in the background (the tab is not
      // shown and background canvases stay suppressed), wait for the death window to
      // render, read the killer, then restore Save Mode.
      state.killerLookupAttempted = true;
      const generation = pageGenerations.get(profile.id) || 0;
      const view = gameViews.get(profile.id);
      let access;
      let lookupResult = '';
      const lookupStartedAt = Date.now();
      try {
        access = await acquireDashboardGameAccess(profile, `death-cause:${randomUUID()}`);
        if (!access.success) lookupResult = `ปลด Save Mode ไม่สำเร็จ: ${access.reason || 'unknown'}`;
        const deadline = Date.now() + 6000;
        while (access.success && Date.now() < deadline && view && !view.webContents.isDestroyed() && gameViews.get(profile.id) === view
          && (pageGenerations.get(profile.id) || 0) === generation) {
          const revealed = normalizeDashboardData(await view.webContents.executeJavaScript(DASHBOARD_POLL_SCRIPT, true));
          if (revealed?.channel && !channelNumber) { channelNumber = revealed.channel; channelType = revealed.channelType; }
          if (revealed?.region) { region = revealed.region; rememberRecentFoes(profile.id, { region: revealed.region }); }
          if (revealed?.deathPk) { deathPk = true; deathPkLog = revealed.deathPkLog || deathPkLog; }
          if (revealed?.deathCause || (revealed?.lifeState === 'dead' && revealed?.deathCauseHidden)) {
            cause = revealed.deathCause || revealed.deathCauseHidden;
            // Let the PK watcher count the killer from this same sample.
            data.deathCause = cause; data.deathKiller = revealed.deathKiller || revealed.deathKillerHidden || data.deathKiller;
            break;
          }
          if (revealed?.lifeState === 'alive') { lookupResult = 'ตัวละครฟื้นแล้วก่อนอ่านหน้าต่างตาย'; break; }
          await new Promise((resolve) => setTimeout(resolve, 300));
        }
        if (access.success && cause === 'ไม่ทราบ' && !lookupResult) lookupResult = 'ปลด Save Mode แล้ว แต่ไม่พบหน้าต่างสาเหตุการตายภายใน 6 วิ';
      } catch (error) { lookupResult = `อ่านสาเหตุไม่สำเร็จ: ${error.message || error}`; } finally {
        if (access?.success) {
          try {
            const released = await access.release();
            if (!released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
          } catch { if (dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync'); }
        }
      }
      recordEvent(profile, cause === 'ไม่ทราบ' ? 'warning' : 'info', cause === 'ไม่ทราบ'
        ? `ตาย: ${lookupResult} (ใช้เวลา ${((Date.now() - lookupStartedAt) / 1000).toFixed(1)} วิ)` : `ตาย: ปลด Save Mode เบื้องหลังแล้วอ่านสาเหตุได้ · ${cause} (ใช้เวลา ${((Date.now() - lookupStartedAt) / 1000).toFixed(1)} วิ)`);
    }
    if (telegramSettings.characterDeath) {
    const detail = deathPk ? `\nประเภท: ถูกผู้เล่นฆ่า (PK)${deathPkLog ? `\nบันทึก PK: ${deathPkLog}` : ''}` : '';
    const suspects = recentFoeSummary(profile.id);
    // Nearby players stay in the ☷ log only (not in the Telegram message).
    if (!region && !lastKnownRegion.get(profile.id) && !profile.lastRegion) recordEvent(profile, 'info', `ตาย: อ่านเซิร์ฟเวอร์ไม่ได้ · socket: ${data.socketHost || '-'}`);
    if (cause === 'ไม่ทราบ') recordEvent(profile, 'warning', `ตาย: อ่านสาเหตุไม่ได้ (Save Mode ${data.screenSaver === true ? 'เปิด' : 'ปิด'})${suspects ? ` · ใกล้ตัว: ${suspects}` : ''}`);
    const channel = Number.isSafeInteger(channelNumber) && channelNumber > 0 ? `CH ${channelNumber} (${channelType === 'pk' ? 'PK' : 'ปกติ'})` : 'CH ไม่ทราบ';
    const rememberedRegion = lastKnownRegion.get(profile.id) || profile.lastRegion || '';
    region = region || (rememberedRegion ? `${rememberedRegion} (ค่าล่าสุดที่อ่านได้)` : 'ไม่ทราบ');
    void sendTelegramMessage(`💀 ตัวละคร ${character} ตาย\nสาเหตุ: ${cause}${detail}\nช่อง: ${channel}\nเซิร์ฟเวอร์: ${region}`);
    }
  }
  if (telegramSettings.inventoryFull && data.storageVisible && data.storageFull && !state.storageFull) {
    void sendTelegramMessage(`🎒 คลังเต็ม\nตัวละคร: ${character}\n${data.storage ?? '—'} / ${data.storageMax ?? '—'}`);
  }
  if (data.lifeState === 'dead') state.dead = true;
  else if (data.lifeState === 'alive') { state.dead = false; state.killerLookupAttempted = false; }
  if (data.storageVisible && Number.isFinite(data.storage) && Number.isFinite(data.storageMax) && data.storageMax > 0) state.storageFull = data.storageFull;
  telegramTransitions.set(transitionKey, state);
}

function pollDashboard() {
  syncBackgroundCanvases();
  const now = Date.now();
  for (const profile of profiles) {
    const background = dashboardIsOpen || dashboardSelectedAccountId !== profile.id;
    const data = dashboardData.get(profile.id);
    if (background && dashboardBaseWantedSave(profile.id) && dashboardWantedSave(profile.id)
      && data?.screenSaver !== true && !worldBossTransactions.has(profile.id) && !worldBossPreparations.has(profile.id)
      && now - (backgroundSaveSyncRequestedAt.get(profile.id) || 0) >= 10_000) {
      backgroundSaveSyncRequestedAt.set(profile.id, now);
      dashboardMaintenance?.request(profile.id, 'mode-sync');
    }
    void pollDashboardProfile(profile);
  }
}

function dashboardAccountSnapshot(profile, extra = {}) {
  return { accountId: profile.id, data: dashboardData.get(profile.id) || null,
    deaths: dashboardDeaths.get(profile.id) || updateDeathRecord(null, null),
    farmPoint: profile.automation?.farmPoint || null, farmPresets: sharedFarmPresets,
    dashboardFarmPresetId: profile.dashboardFarmPresetId || '',
    worldBossConfig: { enabled: false, ...(profile.automation?.worldBossConfig || {}) },
    worldBoss: worldBossControllers.get(profile.id)?.snapshot() || { enabled: profile.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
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

function publishFarmShortcutBindings() {
  for (const view of gameViews.values()) {
    if (!view.webContents.isDestroyed()) view.webContents.send('accounts:farm-shortcut-bindings', isAllowedGameUrl(view.webContents.getURL())
      ? { ...farmShortcutBindings, __gamePage: true } : {});
  }
}

function drawerSnapshot() {
  const profile = profiles.find((item) => item.id === visibleAccountId) || profiles.find((item) => item.id === dashboardSelectedAccountId) || profiles[0];
  return {
    accountId: profile?.id || null,
    name: pkListOverlayOpen ? 'รายชื่อ PK ร่วมกัน' : profile ? (profile.characterName || profile.name) : '',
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
    saveModeOnTabSwitch: profile?.automation?.saveModeOnTabSwitch !== false,
    buffConfig: normalizeBuffConfig(storedBuff),
    buffLogs: buffLogs.get(accountId) || [],
    autoFarm: autoFarmControllers.get(accountId)?.snapshot() || { status: 'OFF', phase: 'OFF', error: '' },
    worldBossConfig: { enabled: false, ...(profile?.automation?.worldBossConfig || {}) },
    worldBoss: worldBossControllers.get(accountId)?.snapshot() || { enabled: profile?.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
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
      if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) throw new Error('world-boss-transaction-active');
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
      if ((worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) && request.action !== 'farmStop') throw new Error('world-boss-transaction-active');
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

function worldBossLog(profile, message) {
  try {
    const line = `${new Date().toISOString()} [${profile?.name || profile?.id || '-'}] ${message}\n`;
    const file = path.join(app.getPath('userData'), 'world-boss.log');
    void fs.appendFile(file, line).catch(() => {});
  } catch {}
}

function ensureWorldBossController(profile) {
  if (worldBossControllers.has(profile.id)) return worldBossControllers.get(profile.id);
  if (profile.automation?.worldBossConfig?.transaction) worldBossTransactions.add(profile.id);
  const controller = createWorldBossController({
    initialState: profile.automation?.worldBossConfig || {},
    log: (message) => worldBossLog(profile, message),
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = pageGenerations.get(profile.id) || 0;
      const timeout = ['worldBossExit', 'worldBossRevive'].includes(request.action) ? 30_000 : 10_000;
      const result = await evaluateBridgeRequest(view.webContents.debugger, request, timeout);
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      return result;
    },
    prepare: async () => {
      if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) return { success: false, reason: 'world-boss-transaction-active' };
      if (buffControllers.get(profile.id)?.snapshot()?.enabled || buffControllers.get(profile.id)?.snapshot()?.stopping) return { success: false, reason: 'buff-active' };
      worldBossPreparations.add(profile.id);
      try {
        if (dashboardMaintenance?.isRunning(profile.id)) {
          dashboardMaintenance.invalidate(profile.id);
          const deadline = Date.now() + 5000;
          while (dashboardMaintenance.isRunning(profile.id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50));
          if (dashboardMaintenance.isRunning(profile.id)) return { success: false, reason: 'maintenance-active' };
        }
        // The farm may be mid-walk or chasing mobs when the boss spawns; that must not block entry.
        // When farming, the saved farm point is used as the return point instead of the live position.
        const farm = autoFarmControllers.get(profile.id)?.snapshot();
        const view = gameViews.get(profile.id);
        if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
        const access = await acquireDashboardGameAccess(profile, `world-boss:${randomUUID()}`);
        if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
        let origin;
        let state;
        try {
          // Save mode freezes the HUD; give it a moment to refresh after access unlocks it.
          await new Promise((resolve) => setTimeout(resolve, 600));
          origin = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' }, 5000);
          state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
        } catch (error) { await access.release(); throw error; }
        if (!origin?.success || !origin.point?.mapKey || !Number.isFinite(Number(origin.point.x)) || !Number.isFinite(Number(origin.point.y))) { await access.release(); return { success: false, reason: origin?.reason || 'origin-location-unavailable' }; }
        // Auto-play keeps the character pathing toward mobs, so movement is not a reason to wait.
        if (!state?.success || state.state?.lifeState !== 'alive') { await access.release(); return { success: false, reason: state?.state?.lifeState === 'dead' ? 'character-dead' : 'farm-origin-not-stable' }; }
        const farmPoint = profile.automation?.farmPoint;
        if (!farmPoint || origin.point.mapKey !== farmPoint.mapKey) { await access.release(); return { success: false, reason: 'farm-origin-map-mismatch' }; }
        if (farm?.enabled && Number.isFinite(Number(farmPoint.x)) && Number.isFinite(Number(farmPoint.y))) {
          origin = { ...origin, point: { ...origin.point, x: Number(farmPoint.x), y: Number(farmPoint.y),
            channel: farmPoint.channel ?? origin.point.channel, channelType: farmPoint.channelType || origin.point.channelType } };
        }
        const farmConfig = { ...(profile.automation?.farmConfig || {}) };
        let bossState;
        try { bossState = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000); }
        catch (error) { await access.release(); throw error; }
        if (!bossState?.success || !Number.isFinite(bossState.rangeRadius)) { await access.release(); return { success: false, reason: 'farm-range-readback-unavailable' }; }
        const transaction = { originPoint: origin.point, farmPoint: { ...origin.point }, previousFarmEnabled: farm?.enabled === true,
          farmConfig, rangeEnabled: bossState.rangeEnabled === true, rangeRadius: bossState.rangeRadius, startedAt: Date.now() };
        worldBossTransactions.add(profile.id);
        dashboardMaintenance?.invalidate(profile.id);
        await autoFarmControllers.get(profile.id)?.stop();
        ensureAutoControlController(profile).setReady(false);
        await releasePkAccess(profile.id);
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), enabled: true, transaction } };
        worldBossAccessLeases.set(profile.id, access);
        await saveProfiles();
        worldBossLog(profile, `prepared origin=${origin.point.mapKey} ${origin.point.x},${origin.point.y} farm=${farm?.enabled === true ? farm.phase : 'off'}`);
        return transaction;
      } finally { worldBossPreparations.delete(profile.id); }
    },
    restore: async (transaction) => {
      if (!transaction?.originPoint) return { success: false, pending: false, reason: 'world-boss-origin-unavailable' };
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, pending: true, reason: 'bridge-unavailable' };
      if (!worldBossAccessLeases.has(profile.id)) {
        const access = await acquireDashboardGameAccess(profile, `world-boss-return:${randomUUID()}`);
        if (!access.success) return { success: false, pending: true, reason: access.reason || 'game-access-failed' };
        worldBossAccessLeases.set(profile.id, access);
      }
      if (transaction.returnPrepared !== true) {
        const prepared = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossPrepareReturn' }, 5000);
        if (!prepared?.success) return { success: false, pending: true, reason: prepared?.reason || 'world-boss-return-not-ready' };
        transaction.returnPrepared = true;
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction } };
        await saveProfiles();
      }
      const origin = transaction.originPoint;
      const travel = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmTravelStep', anchor: { ...origin, tolerance: 0 } }, 10_000);
      if (!travel?.success && !travel?.deferred) return { success: false, pending: true, reason: travel?.reason || 'return-to-origin-pending' };
      const readback = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
      if (!readback?.success) return { success: false, pending: true, reason: 'return-location-unavailable' };
      const state = readback.state;
      const sameMap = [state.mapKey, state.uiMapKey, state.sceneMapKey].includes(origin.mapKey);
      const sameGrid = sameMap && Math.floor(Number(state.x)) === Math.floor(Number(origin.x)) && Math.floor(Number(state.y)) === Math.floor(Number(origin.y));
      if (!sameGrid) return { success: false, pending: true, reason: 'returning-to-origin' };
      if (origin.channel && (state.channel !== Number(origin.channel) || state.channelType !== (origin.channelType || 'normal'))) {
        const channel = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffSelectChannel', channel: Number(origin.channel), channelType: origin.channelType || 'normal' }, 10_000);
        if (!channel?.success) return { success: false, pending: true, reason: channel?.reason || 'return-channel-pending' };
        const verified = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
        if (!verified?.success || verified.state.channel !== Number(origin.channel) || verified.state.channelType !== (origin.channelType || 'normal')) return { success: false, pending: true, reason: 'return-channel-unconfirmed' };
      }
      const finalReadback = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
      if (!finalReadback?.success || finalReadback.state.lifeState !== 'alive'
        || ![finalReadback.state.mapKey, finalReadback.state.uiMapKey, finalReadback.state.sceneMapKey].includes(origin.mapKey)
        || Math.floor(Number(finalReadback.state.x)) !== Math.floor(Number(origin.x))
        || Math.floor(Number(finalReadback.state.y)) !== Math.floor(Number(origin.y))) return { success: false, pending: true, reason: 'return-location-unconfirmed' };
      const farmConfig = transaction.farmConfig || {};
      const range = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossSetRange', rangeEnabled: transaction.rangeEnabled === true, rangeRadius: transaction.rangeRadius || 300 }, 7000);
      if (!range?.success) return { success: false, pending: true, reason: range?.reason || 'farm-range-restore-unconfirmed' };
      const accessLease = worldBossAccessLeases.get(profile.id);
      if (accessLease) {
        const released = await accessLease.release();
        if (!released.success) return { success: false, pending: true, reason: released.reason || 'screen-saver-restore-pending' };
        worldBossAccessLeases.delete(profile.id);
      }
      worldBossTransactions.delete(profile.id);
      const config = profile.automation?.worldBossConfig || {};
      profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction: null } };
      await saveProfiles();
      if (transaction.previousFarmEnabled) ensureAutoFarmController(profile).start(transaction.farmPoint || profile.automation?.farmPoint || origin, farmConfig);
      ensureAutoControlController(profile).setReady(true);
      return { success: true, arrived: true };
    },
    report: (status) => {
      const prior = profile.automation?.worldBossConfig || {};
      const nextPersistent = { ...prior, enabled: status.enabled, transaction: status.transaction ?? prior.transaction ?? null,
        completedEventKey: status.completedEventKey ?? prior.completedEventKey ?? '', completedAt: status.completedAt ?? prior.completedAt ?? 0 };
      if (Object.hasOwn(status, 'transaction')) nextPersistent.transaction = status.transaction;
      if (Object.hasOwn(status, 'completedEventKey')) nextPersistent.completedEventKey = status.completedEventKey;
      nextPersistent.eventWasActive = status.eventWasActive ?? prior.eventWasActive ?? false;
      const persistSignature = JSON.stringify(nextPersistent);
      if (persistSignature !== worldBossPersistSignatures.get(profile.id)) {
        profile.automation = { ...(profile.automation || {}), worldBossConfig: nextPersistent };
        worldBossPersistSignatures.set(profile.id, persistSignature);
        void saveProfiles().catch(() => {});
      }
      if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
    },
  });
  worldBossControllers.set(profile.id, controller);
  return controller;
}

function setWorldBossEnabled(profile, enabled) {
  const previous = worldBossToggleQueues.get(profile.id) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    const oldConfig = { ...(profile.automation?.worldBossConfig || {}) };
    const nextConfig = { ...oldConfig, enabled: enabled === true };
    profile.automation = { ...(profile.automation || {}), worldBossConfig: nextConfig };
    try {
      await saveProfiles();
    } catch (error) {
      profile.automation = { ...(profile.automation || {}), worldBossConfig: oldConfig };
      return { success: false, reason: 'world-boss-preference-save-failed', message: error.message || 'Could not save World Boss preference' };
    }
    const controller = ensureWorldBossController(profile);
    try {
      if (enabled === true) controller.start();
      else await controller.stop();
    } catch (error) {
      profile.automation = { ...(profile.automation || {}), worldBossConfig: oldConfig };
      if (oldConfig.enabled === true) controller.start(); else await controller.stop().catch(() => {});
      await saveProfiles().catch(() => {});
      return { success: false, reason: 'world-boss-controller-update-failed', message: error.message || 'Could not update World Boss' };
    }
    const worldBossConfig = { enabled: enabled === true, ...(profile.automation?.worldBossConfig || {}) };
    const worldBoss = controller.snapshot();
    if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: true, worldBossConfig, worldBoss };
  });
  worldBossToggleQueues.set(profile.id, operation);
  return operation.finally(() => {
    if (worldBossToggleQueues.get(profile.id) === operation) worldBossToggleQueues.delete(profile.id);
  });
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
      if (!worldBossTransactions.has(profile.id)) await ensureFarmEffectsController(profile).setTraveling(traveling);
    },
    request: async (request) => {
      if ((worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) && request.action !== 'farmStop') throw new Error('world-boss-transaction-active');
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
      if ((worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) && request.action !== 'farmSetCanvasBackgrounded') throw new Error('world-boss-transaction-active');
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

function syncBackgroundCanvases() {
  const foregroundAccountId = !dashboardIsOpen
    ? (dashboardSelectedAccountId || (gameViewport ? visibleAccountId : null))
    : null;
  const suppressBackground = dashboardIsOpen || rendererOverlayOpen || Boolean(foregroundAccountId);
  for (const profile of profiles) {
    const controller = ensureFarmEffectsController(profile);
    void controller.setBackgrounded(suppressBackground && profile.id !== foregroundAccountId);
  }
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

async function unlockScreenSaverWithDebugger(profile, stillCurrent = () => true, options = {}) {
  // fast: used by the ESC shortcut so the slider unlocks without a visible wait.
  const holdMs = options.fast ? 16 : 100;
  const steps = options.fast ? 4 : 10;
  const stepMs = options.fast ? 16 : 60;
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-not-ready' };
  const webContents = view.webContents;
  const generation = pageGenerations.get(profile.id) || 0;
  const isCurrent = () => gameViews.get(profile.id) === view && !webContents.isDestroyed()
    && (pageGenerations.get(profile.id) || 0) === generation && stillCurrent();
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
  automationMouseDispatches.add(webContents);
  try {
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: startX, y, button: 'none', buttons: 0 });
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: startX, y, button: 'left', buttons: 1, clickCount: 1 });
    pressed = true;
    await new Promise((resolve) => setTimeout(resolve, holdMs));
    for (let step = 1; step <= steps; step += 1) {
      if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
      lastX = startX + (endX - startX) * step / steps;
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lastX, y, button: 'left', buttons: 1 });
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    return { success: true, reason: 'save-mode-drag-dispatched' };
  } catch (error) {
    return { success: false, reason: error.message || 'save-mode-drag-failed' };
  } finally {
    if (pressed && !webContents.isDestroyed()) {
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lastX, y, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
    }
    automationMouseDispatches.delete(webContents);
  }
}

function dashboardAutomationBusy(accountId, reason = '') {
  const farm = autoFarmControllers.get(accountId)?.snapshot();
  const buff = buffControllers.get(accountId)?.snapshot();
  const stableFarm = ['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(farm?.phase);
  // mode-sync and the quick storage open/close may run while Auto Farm is settled at the farm point.
  const farmActive = farm?.enabled === true && !((reason === 'mode-sync' || reason === 'storage-refresh') && stableFarm);
  return worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId) || dashboardGameAccess?.isActive(accountId) === true || dashboardFarmPreflightInFlight.has(accountId)
    || dashboardFarmCommandInFlight.has(accountId) || Boolean(farmActive || farm?.stopping || buff?.enabled || buff?.stopping);
}

function dashboardWantedSave(accountId) {
  if (dashboardGameAccess?.isActive(accountId)) return false;
  return dashboardBaseWantedSave(accountId);
}

// Per-account option: when false, leaving this account's tab (or opening the
// dashboard) does not put it into Save Mode.
function saveModeOnTabSwitch(accountId) {
  return profiles.find((profile) => profile.id === accountId)?.automation?.saveModeOnTabSwitch !== false;
}

function dashboardBaseWantedSave(accountId) {
  const wanted = dashboardMaintenanceDesiredSave.has(accountId) ? dashboardMaintenanceDesiredSave.get(accountId) : dashboardIsOpen;
  return wanted === true && saveModeOnTabSwitch(accountId);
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
      const backgroundModeSync = reason === 'mode-sync' && dashboardBaseWantedSave(profile.id) === true
        && (dashboardIsOpen || dashboardSelectedAccountId !== profile.id)
        && !dashboardGameAccess?.isActive(profile.id) && !worldBossTransactions.has(profile.id)
        && !worldBossPreparations.has(profile.id) && !dashboardFarmPreflightInFlight.has(profile.id)
        && !dashboardFarmCommandInFlight.has(profile.id);
      if (dashboardAutomationBusy(profile.id, reason) && !backgroundModeSync) return { eligible: false, reason: 'automation-active' };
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
          const characterName = typeof raw.characterName === 'string' ? raw.characterName.trim().slice(0, 48) : '';
          const full = Number(raw.storageMax) > 0 && Number(raw.storage) >= Number(raw.storageMax);
          if (telegramSettings.inventoryFull && characterName) {
            const transitionKey = `${profile.id}:${characterName}`;
            const state = telegramTransitions.get(transitionKey) || { dead: false, storageFull: false };
            if (full && !state.storageFull) void sendTelegramMessage(`🎒 คลังเต็ม\nตัวละคร: ${characterName}\n${raw.storage} / ${raw.storageMax}`);
            state.storageFull = full;
            telegramTransitions.set(transitionKey, state);
          }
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
        const access = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
        if (!access.success) return { success: false, reason: access.reason || 'game-state-unavailable' };
        return { success: true, gameReady: access.gameReady === true, state: access.state };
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

async function unlockSelectedAccount(profile) {
  if (!profile || selectedUnlockInFlight.has(profile.id) || worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) return;
  selectedUnlockInFlight.add(profile.id);
  const generation = pageGenerations.get(profile.id) || 0;
  try {
    const access = await acquireDashboardGameAccess(profile, `selected-tab:${randomUUID()}`);
    if (!access.success) {
      dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: access.reason || 'game-access-failed' });
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
      return;
    }
    if (dashboardIsOpen || dashboardSelectedAccountId !== profile.id || (pageGenerations.get(profile.id) || 0) !== generation) {
      await access.release(); return;
    }
    const released = await access.release();
    if (!released.success) {
      dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: released.reason || 'save-mode-restore-failed' });
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
    }
  } finally { selectedUnlockInFlight.delete(profile.id); }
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
      if (data.saveMode && previous) {
        for (const key of ['level', 'silver', 'silverFull']) {
          if (!info[key]) info[key] = previous[key] || '';
        }
      }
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
  farmShortcutStorePath = path.join(app.getPath('userData'), 'farm-shortcuts.json');
  try {
    const saved = JSON.parse(await fs.readFile(farmShortcutStorePath, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const validBinding = (_action, value) => isValidFarmShortcutBinding(value);
      const bindings = Object.fromEntries(Object.keys(FARM_SHORTCUT_DEFAULTS).map((action) => [action,
        validBinding(action, saved[action]) ? saved[action] : action === 'toggleGameAuto' && saved[action] === undefined ? FARM_SHORTCUT_DEFAULTS[action] : '']));
      const migrations = Object.keys(FARM_SHORTCUT_DEFAULTS).filter((action) => FARM_SHORTCUT_DEFAULTS[action] !== FARM_SHORTCUT_LEGACY_DEFAULTS[action]
        && saved[action] === FARM_SHORTCUT_LEGACY_DEFAULTS[action]);
      const customBindings = new Set(Object.keys(FARM_SHORTCUT_DEFAULTS).filter((action) => saved[action]
        && saved[action] !== FARM_SHORTCUT_LEGACY_DEFAULTS[action] && validBinding(action, saved[action])).map((action) => saved[action]));
      for (const action of migrations) {
        const nextBinding = FARM_SHORTCUT_DEFAULTS[action];
        bindings[action] = customBindings.has(nextBinding) ? '' : nextBinding;
      }
      farmShortcutBindings = bindings;
      if (migrations.length) {
        try { await fs.writeFile(farmShortcutStorePath, JSON.stringify(bindings, null, 2)); }
        catch (error) { console.warn('[App Lumivara] Migrated Farm shortcuts could not be saved:', error.message); }
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Farm shortcuts could not be read'); }
  dashboardStorePath = path.join(app.getPath('userData'), 'dashboard-deaths.json');
  pkStorePath = path.join(app.getPath('userData'), 'pk-watch.json');
  try {
    const savedPk = JSON.parse(await fs.readFile(pkStorePath, 'utf8'));
    pkLedger = Array.isArray(savedPk.entries) ? savedPk.entries.filter((row) => row && typeof row.key === 'string' && typeof row.name === 'string').slice(0, 1000) : [];
    if (savedPk.latches && typeof savedPk.latches === 'object') for (const [key, value] of Object.entries(savedPk.latches)) if (value === true || value?.dead === true) pkLatches.set(key, value === true ? { dead: true, counted: true } : value);
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] PK records could not be read'); }
  telegramSettingsPath = path.join(app.getPath('userData'), 'telegram-settings.json');
  try {
    const savedTelegram = JSON.parse(await fs.readFile(telegramSettingsPath, 'utf8'));
    if (savedTelegram && typeof savedTelegram === 'object') telegramSettings = {
      botToken: typeof savedTelegram.botToken === 'string' ? savedTelegram.botToken : '',
      chatId: typeof savedTelegram.chatId === 'string' ? savedTelegram.chatId : '',
      inventoryFull: savedTelegram.inventoryFull === true, characterDeath: savedTelegram.characterDeath === true,
    };
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Telegram settings could not be read'); }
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
    canSelectCharacter: () => !worldBossTransactions.has(profile.id) && !worldBossPreparations.has(profile.id)
      && !['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]),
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
    ensureAutoControlController(profile).setReady(gameState === 'ready' && response.gameReady === true && response.selectorVisible !== true && !worldBossTransactions.has(profile.id));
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
  ensureWorldBossController(profile);
  const accountSession = session.fromPartition(partitionFor(profile));
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'game-shortcuts-preload.cjs'),
      partition: partitionFor(profile),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  watchForDrawerOutsideClicks(view.webContents);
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
    const classification = classifyGameNavigation(url, isAllowedGameUrl, isAllowedAuthUrl);
    if (classification === 'blocked') {
      event.preventDefault();
      recordEvent(profile, 'warning', 'บล็อกการนำทางไปยังเว็บที่ไม่อนุญาต');
    } else if (classification !== 'game') view.webContents.send('accounts:farm-shortcut-bindings', {});
  });

  view.webContents.on('did-start-loading', () => {
    view.webContents.send('accounts:farm-shortcut-bindings', {});
    pageGenerations.set(profile.id, (pageGenerations.get(profile.id) || 0) + 1);
    void releasePkAccess(profile.id);
    pkRuntime.delete(profile.id);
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
      view.webContents.send('accounts:farm-shortcut-bindings', { ...farmShortcutBindings, __gamePage: true });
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
    void releasePkAccess(profile.id);
    pkRuntime.delete(profile.id);
    autoControlControllers.get(profile.id)?.setReady(false);
    worldBossControllers.get(profile.id)?.dispose();
    worldBossControllers.delete(profile.id);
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
  view.webContents.on('did-navigate-in-page', (_event, url) => {
    if (isAllowedGameUrl(url)) view.webContents.send('accounts:farm-shortcut-bindings', { ...farmShortcutBindings, __gamePage: true });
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
  view.webContents.send('accounts:farm-shortcut-bindings', isAllowedGameUrl(view.webContents.getURL())
    ? { ...farmShortcutBindings, __gamePage: true } : {});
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
    if (!dashboardIsOpen && nextVisibleId) dashboardSelectedAccountId = nextVisibleId;
    selectionVersion += 1;
    sendDrawer('drawer:state', drawerSnapshot());
  }
  for (const [id, view] of gameViews) {
    if (view.webContents.isDestroyed()) continue;
    const selected = id === nextVisibleId;
    if (selected) {
      view.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
    }
    view.setVisible(selected && !rendererOverlayOpen);
  }
  syncBackgroundCanvases();
  updateDrawerBounds();
}

function updateDrawerBounds() {
  if (!drawerView || drawerView.webContents.isDestroyed()) return;
  if (pkListOverlayOpen && !rendererOverlayOpen && (!gameViewport || !visibleAccountId) && windowRef) {
    const { width, height } = windowRef.getContentBounds();
    drawerView.setBounds(drawerBounds({ x: 0, y: 0, width: Math.max(50, width - 50), height }, drawerExpanded));
    drawerView.setVisible(true);
    return;
  }
  if (!gameViewport || !visibleAccountId) {
    drawerView.setVisible(false);
    return;
  }
  drawerView.setBounds(drawerBounds(gameViewport, drawerExpanded));
  drawerView.setVisible(!rendererOverlayOpen);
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
  watchForDrawerOutsideClicks(windowRef.webContents);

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


let updateInProgress = false;
ipcMain.handle('app:get-version', () => app.getVersion());
ipcMain.handle('app:check-update', async (event) => {
  if (event.sender !== windowRef?.webContents || updateInProgress) return { status: 'busy' };
  updateInProgress = true;
  try {
    const result = await checkForUpdate(app.getVersion());
    if (result.status === 'current') {
      await dialog.showMessageBox(windowRef, { type: 'info', message: `ใช้เวอร์ชันล่าสุดแล้ว (${app.getVersion()})`, buttons: ['ตกลง'] });
      return result;
    }
    if (result.status === 'no-asset') {
      await dialog.showMessageBox(windowRef, { type: 'info', message: `มีเวอร์ชัน ${result.latest} แต่ยังไม่มีไฟล์ Windows ใน Release`, detail: 'ลองใหม่อีกครั้งหลัง GitHub build เสร็จ', buttons: ['ตกลง'] });
      return result;
    }
    if (result.status !== 'available') {
      await dialog.showMessageBox(windowRef, { type: 'info', message: 'ยังไม่พบเวอร์ชันใหม่', buttons: ['ตกลง'] });
      return result;
    }
    const canInstall = app.isPackaged && process.platform === 'win32';
    const choice = await dialog.showMessageBox(windowRef, {
      type: 'question', message: `มีเวอร์ชันใหม่ ${result.latest} (ปัจจุบัน ${app.getVersion()})`,
      detail: `${result.notes || ''}${canInstall ? '\n\nแอปจะปิดและเปิดใหม่หลังอัปเดต ข้อมูลบัญชีไม่หาย' : '\n\nเวอร์ชันนี้ติดตั้งอัตโนมัติไม่ได้ จะเปิดหน้าดาวน์โหลดแทน'}`.trim(),
      buttons: [canInstall ? 'อัปเดตเลย' : 'เปิดหน้าดาวน์โหลด', 'ภายหลัง'], defaultId: 0, cancelId: 1,
    });
    if (choice.response !== 0) return result;
    if (!canInstall) { await shell.openExternal(result.url); return result; }
    const zipPath = path.join(os.tmpdir(), 'lumivara-update', result.asset.name);
    windowRef?.setProgressBar(0);
    try {
      await downloadAsset(result.asset, zipPath, (fraction) => windowRef?.setProgressBar(fraction));
    } finally {
      windowRef?.setProgressBar(-1);
    }
    const appDir = path.dirname(process.execPath);
    const scriptPath = path.join(os.tmpdir(), 'lumivara-update', 'apply-update.ps1');
    await fs.writeFile(scriptPath, `\ufeff${buildWindowsUpdateScript({ pid: process.pid, zipPath, appDir, exeName: path.basename(process.execPath), stagingDir: path.join(os.tmpdir(), 'lumivara-update', 'staging') })}`, 'utf8');
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    app.quit();
    return result;
  } catch (error) {
    await dialog.showMessageBox(windowRef, { type: 'error', message: 'อัปเดตไม่สำเร็จ', detail: String(error?.message || error), buttons: ['ตกลง'] });
    return { status: 'error' };
  } finally {
    updateInProgress = false;
  }
});

ipcMain.handle('accounts:list', () => profiles.map(publicProfile));
ipcMain.on('accounts:renderer-overlay', (event, open) => {
  if (event.sender !== windowRef?.webContents) return;
  rendererOverlayOpen = open === true;
  for (const [id, view] of gameViews) if (!view.webContents.isDestroyed()) view.setVisible(!rendererOverlayOpen && id === visibleAccountId);
  syncBackgroundCanvases();
  updateDrawerBounds();
});
ipcMain.handle('inventory:list', async (event) => {
  if (event.sender !== windowRef?.webContents) return [];
  return readAllSnapshots(path.join(app.getPath('userData'), 'inventory'));
});
ipcMain.handle('inventory:sync', async (event, accountId = null) => {
  if (event.sender !== windowRef?.webContents) return { success: false, results: [] };
  const targets = profiles.filter((profile) => profile.characterName && (!accountId || profile.id === accountId));
  const results = [];
  for (const profile of targets) {
    try {
      const snapshot = buildSnapshot(profile.characterName, await fetchCharacter(profile.characterName));
      const previous = (await readAllSnapshots(path.join(app.getPath('userData'), 'inventory'))).find((item) => item.characterName.toLowerCase() === profile.characterName.toLowerCase());
      if (previous?.worn) { snapshot.worn = previous.worn; snapshot.wornReadAt = previous.wornReadAt; }
      await writeSnapshot(path.join(app.getPath('userData'), 'inventory'), snapshot);
      results.push({ characterName: profile.characterName, ok: true, gear: snapshot.gear.length, gearHidden: snapshot.gearHidden });
    } catch (error) {
      results.push({ characterName: profile.characterName, ok: false, error: String(error.message || error).slice(0, 80) });
    }
    if (targets.length > 1) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return { success: true, results };
});
let gearReadInFlight = false;
ipcMain.handle('inventory:read-gear', async (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'invalid-request' };
  if (gearReadInFlight) return { success: false, reason: 'busy' };
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { success: false, reason: 'page-unavailable' };
  if (!isAllowedGameUrl(view.webContents.getURL()) || view.webContents.isLoading()) return { success: false, reason: 'page-not-ready' };
  if (dashboardAutomationBusy(accountId, 'storage-refresh')) return { success: false, reason: 'automation-active' };
  gearReadInFlight = true;
  try {
    const token = ++dashboardOperationToken;
    const raw = await view.webContents.executeJavaScript(gearReadScript(token), true);
    if (!raw?.success) return { success: false, reason: String(raw?.reason || 'read-failed').slice(0, 60), toggles: Array.isArray(raw?.toggles) ? raw.toggles.slice(0, 40) : undefined };
    const characterName = String(raw.characterName || profile.characterName || '').trim().slice(0, 48);
    if (!characterName) return { success: false, reason: 'character-name-unavailable' };
    const worn = (Array.isArray(raw.items) ? raw.items : []).map(normalizeWornGear).filter(Boolean);
    const dir = path.join(app.getPath('userData'), 'inventory');
    const existing = (await readAllSnapshots(dir)).find((item) => item.characterName.toLowerCase() === characterName.toLowerCase());
    const snapshot = existing || { version: 1, characterName, classId: profile.className || '', level: 0, syncedAt: 0, gearHidden: false, gear: [] };
    snapshot.worn = worn;
    snapshot.wornReadAt = Date.now();
    await writeSnapshot(dir, snapshot);
    return { success: true, characterName, count: worn.length };
  } catch (error) {
    return { success: false, reason: String(error.message || error).slice(0, 60) };
  } finally {
    gearReadInFlight = false;
  }
});
ipcMain.handle('inventory:icons', async (event, ids = []) => {
  if (event.sender !== windowRef?.webContents || !Array.isArray(ids)) return {};
  const dir = path.join(app.getPath('userData'), 'item-icons');
  const out = {};
  for (const id of [...new Set(ids)].filter((value) => typeof value === 'string' && ICON_ID.test(value)).slice(0, 200)) {
    const file = path.join(dir, `${id}.webp`);
    try {
      let bytes;
      try { bytes = await fs.readFile(file); } catch { bytes = await downloadItemIcon(id); if (bytes) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file, bytes); } }
      if (bytes) out[id] = `data:image/webp;base64,${bytes.toString('base64')}`;
    } catch { /* icon unavailable */ }
  }
  return out;
});
// Sell list: gear in each account's bag with a price estimated from recent completed market sales (Explorer data, not the in-game market).
const marketHistoryFile = () => path.join(app.getPath('userData'), 'market-history.json');
let marketHistoryRunning = false;
ipcMain.handle('market:update-history', async (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'invalid-request' };
  if (marketHistoryRunning) return { success: false, reason: 'busy' };
  marketHistoryRunning = true;
  try {
    const result = await updateHistory(marketHistoryFile(), {
      onProgress: (progress) => { if (!event.sender.isDestroyed()) event.sender.send('market:history-progress', progress); },
    });
    return { success: true, ...result };
  } catch (error) {
    return { success: false, reason: String(error.message || error).slice(0, 80) };
  } finally {
    marketHistoryRunning = false;
  }
});
ipcMain.handle('market:sell-list', async (event, options = {}) => {
  if (event.sender !== windowRef?.webContents) return { items: [], sales: 0 };
  const allowed = new Set((Array.isArray(options?.sources) ? options.sources : ['bag']).filter((value) => value === 'bag' || value === 'storage'));
  const history = await loadHistory(marketHistoryFile());
  const snapshots = await readAllSnapshots(path.join(app.getPath('userData'), 'inventory'));
  const items = [];
  for (const snapshot of snapshots) {
    for (const gear of snapshot.gear || []) {
      if (!allowed.has(gear.source) || gear.tier !== 6) continue; // only Tier VI is sold
      items.push({
        key: `${snapshot.characterName}:${gear.serial || gear.name}`, character: snapshot.characterName, serial: gear.serial, name: gear.name, slot: gear.slot,
        tier: gear.tier, refine: gear.refine, set: gear.set, source: gear.source, bonuses: gear.bonuses, cards: gear.cards, top: gear.top,
        estimate: estimatePrice(gear, history.sales),
      });
    }
  }
  return { items, sales: history.sales.length, updatedAt: history.updatedAt || 0, oldestTime: history.oldestTime || 0 };
});
ipcMain.handle('telegram:get-settings', (event) => event.sender === windowRef?.webContents ? publicTelegramSettings() : null);
ipcMain.handle('telegram:save-settings', async (event, raw = {}) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'คำขอไม่ถูกต้อง' };
  const next = {
    botToken: typeof raw.botToken === 'string' ? raw.botToken.trim().slice(0, 180) : telegramSettings.botToken,
    chatId: typeof raw.chatId === 'string' ? raw.chatId.trim().slice(0, 100) : telegramSettings.chatId,
    inventoryFull: raw.inventoryFull === true, characterDeath: raw.characterDeath === true,
  };
  if (!next.botToken && next.chatId || next.botToken && !next.chatId) return { success: false, message: 'กรอก Bot Token และ Chat ID ให้ครบ' };
  const tempPath = `${telegramSettingsPath}.tmp`;
  try {
    await fs.writeFile(tempPath, JSON.stringify(next), { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tempPath, telegramSettingsPath);
    const credentialsChanged = telegramSettings.botToken !== next.botToken || telegramSettings.chatId !== next.chatId;
    const inventoryChanged = telegramSettings.inventoryFull !== next.inventoryFull;
    const deathChanged = telegramSettings.characterDeath !== next.characterDeath;
    telegramSettings = next;
    if (credentialsChanged) telegramTransitions.clear();
    else for (const state of telegramTransitions.values()) {
      if (inventoryChanged) state.storageFull = false;
      if (deathChanged) state.dead = false;
    }
    return { success: true, settings: publicTelegramSettings() };
  } catch { return { success: false, message: 'บันทึกการตั้งค่า Telegram ไม่สำเร็จ' }; }
});
ipcMain.handle('telegram:test', async (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'คำขอไม่ถูกต้อง' };
  if (!telegramSettings.botToken || !telegramSettings.chatId) return { success: false, message: 'กรอก Bot Token และ Chat ID ก่อน' };
  return await sendTelegramMessage('✅ ทดสอบการแจ้งเตือน App Lumivara สำเร็จ')
    ? { success: true, message: 'ส่งข้อความทดสอบแล้ว' } : { success: false, message: 'ส่งข้อความไม่สำเร็จ ตรวจสอบ Bot Token, Chat ID และการเชื่อมต่อ' };
});
ipcMain.handle('accounts:dashboard-maintenance', (event) => {
  if (event.sender !== windowRef?.webContents) return [];
  return [...dashboardMaintenanceStates.values()];
});
async function applyGameAutoPreference(profile, enabled) {
  const accountId = profile.id;
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-auto-preference' };
  if (autoControlToggleInFlight.has(accountId)) return { success: false, reason: 'game-auto-toggle-in-progress', enabled: gameAutoDesired(profile) };
  autoControlToggleInFlight.add(accountId);
  try {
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
  } finally { autoControlToggleInFlight.delete(accountId); }
}
ipcMain.handle('accounts:set-game-auto', async (event, accountId, enabled) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  return applyGameAutoPreference(profile, enabled);
});
ipcMain.handle('accounts:set-world-boss', async (event, accountId, enabled) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-world-boss-preference' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (dashboardFarmCommandInFlight.has(accountId)) return { success: false, reason: 'dashboard-command-in-progress' };
  return setWorldBossEnabled(profile, enabled);
});
ipcMain.handle('accounts:dashboard-farm-meter-reset', async (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { accountId, success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || !accountId) return { accountId, success: false, reason: 'account-unavailable' };
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoading()
    || !isAllowedGameUrl(view.webContents.getURL())) return { accountId, success: false, reason: 'game-page-not-ready' };
  if (dashboardFarmMeterResetInFlight.has(accountId)) return { accountId, success: false, reason: 'farm-meter-reset-in-progress' };
  dashboardFarmMeterResetInFlight.add(accountId);
  try {
    await ensurePageBridge(profile, view.webContents);
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'resetFarmMeter' }, 5000);
    if (result?.success && result.state) {
      const current = dashboardData.get(accountId);
      if (current) {
        const data = normalizeDashboardData({ ...current, farmMeter: result.state, sampledAt: new Date().toISOString() });
        if (data) {
          dashboardData.set(accountId, data);
          send('accounts:dashboard', dashboardAccountSnapshot(profile, { data }));
        }
      }
    }
    return { accountId, ...result };
  } catch (error) {
    return { accountId, success: false, reason: error?.message || 'farm-meter-reset-failed' };
  } finally {
    dashboardFarmMeterResetInFlight.delete(accountId);
    void pollDashboardProfile(profile);
  }
});
ipcMain.handle('accounts:dashboard-farm-preset', async (event, accountId, presetId) => {
  if (!windowRef || event.sender !== windowRef.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || typeof presetId !== 'string') return { success: false, reason: 'invalid-farm-preset-selection' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (presetId && !sharedFarmPresets.some((item) => item.id === presetId)) return { success: false, reason: 'farm-preset-not-found' };
  const previousPresetId = profile.dashboardFarmPresetId || '';
  const generation = (dashboardFarmPresetSaveGenerations.get(accountId) || 0) + 1;
  dashboardFarmPresetSaveGenerations.set(accountId, generation);
  if (presetId) profile.dashboardFarmPresetId = presetId;
  else delete profile.dashboardFarmPresetId;
  try {
    await saveProfiles();
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: true, dashboardFarmPresetId: presetId };
  } catch (error) {
    if (dashboardFarmPresetSaveGenerations.get(accountId) === generation && (profile.dashboardFarmPresetId || '') === presetId) {
      if (previousPresetId) profile.dashboardFarmPresetId = previousPresetId;
      else delete profile.dashboardFarmPresetId;
    }
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: false, reason: 'farm-preset-selection-save-failed', message: error.message || 'Could not save farm preset selection', dashboardFarmPresetId: profile.dashboardFarmPresetId || '' };
  }
});
ipcMain.handle('accounts:farm-shortcut-bindings:get', (event) => {
  const isGameView = [...gameViews.values()].some((view) => view.webContents === event.sender);
  if (!isGameView || event.sender.isDestroyed() || !isAllowedGameUrl(event.sender.getURL())) return {};
  return { ...farmShortcutBindings, __gamePage: true };
});
ipcMain.handle('accounts:farm-shortcuts:get', (event) => {
  if (event.sender !== drawerView?.webContents && event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-farm-shortcuts' };
  return { success: true, bindings: { ...farmShortcutBindings } };
});
ipcMain.handle('accounts:farm-shortcuts:save', async (event, rawBindings) => {
  if (event.sender !== drawerView?.webContents && event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-farm-shortcuts' };
  if (!rawBindings || typeof rawBindings !== 'object' || Array.isArray(rawBindings)) return { success: false, reason: 'invalid-farm-shortcuts' };
  const bindings = Object.fromEntries(Object.keys(FARM_SHORTCUT_DEFAULTS).map((action) => {
    const value = rawBindings[action];
    const valid = isValidFarmShortcutBinding(value);
    return [action, value === '' ? '' : valid ? value : null];
  }));
  if (Object.values(bindings).some((value) => value === null)) return { success: false, reason: 'invalid-farm-shortcut-binding' };
  const assigned = Object.values(bindings).filter(Boolean);
  if (new Set(assigned).size !== assigned.length) return { success: false, reason: 'duplicate-farm-shortcut-binding' };
  const previous = farmShortcutBindings;
  farmShortcutBindings = bindings;
  try {
    await fs.writeFile(farmShortcutStorePath, JSON.stringify(bindings, null, 2));
    publishFarmShortcutBindings();
    return { success: true, bindings: { ...bindings } };
  } catch (error) {
    farmShortcutBindings = previous;
    return { success: false, reason: error.message || 'farm-shortcuts-save-failed' };
  }
});
ipcMain.on('accounts:farm-shortcut:key', (event, action) => {
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents === event.sender);
  if (!entry || entry[0] !== visibleAccountId || rendererOverlayOpen || !event.sender.isFocused()
    || !isAllowedGameUrl(event.sender.getURL())) return;
  if (!['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'commandPreset', 'savePoint', 'toggleScreenSaver', 'toggleGameAuto', 'unlockSaveMode'].includes(action)) return;
  const accountId = entry[0];
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return;
  if (action === 'unlockSaveMode') {
    const view = entry[1];
    if (saveModeShortcutUnlockInFlight.has(accountId)) return;
    saveModeShortcutUnlockInFlight.add(accountId);
    const isSelectedAndFocused = () => visibleAccountId === accountId && gameViews.get(accountId) === view
      && !view.webContents.isDestroyed() && view.webContents.isFocused() && !rendererOverlayOpen
      && isAllowedGameUrl(view.webContents.getURL());
    void (async () => {
      if (!isSelectedAndFocused() || !pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) {
        return { success: false, reason: 'selected-game-not-ready' };
      }
      // The preload already saw the Save Mode overlay; the geometry read inside the drag
      // re-checks it, so drag straight away instead of paying an extra state round trip.
      const readUnlocked = async (windowMs) => {
        const deadline = Date.now() + windowMs;
        let stableSamples = 0;
        while (Date.now() < deadline) {
          if (!isSelectedAndFocused()) return 'changed';
          const read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
          if (!isSelectedAndFocused()) return 'changed';
          stableSamples = read?.success && read.state?.screenSaver === false ? stableSamples + 1 : 0;
          if (stableSamples >= 2) return 'unlocked';
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return 'locked';
      };
      const pressedAt = Date.now();
      const fast = await unlockScreenSaverWithDebugger(profile, isSelectedAndFocused, { fast: true });
      if (!fast.success) return fast;
      if (fast.reason === 'save-mode-already-unlocked') return { success: false, reason: 'save-mode-not-active' };
      const fastRead = await readUnlocked(600);
      if (fastRead === 'changed') return { success: false, reason: 'selected-account-changed' };
      if (fastRead === 'unlocked') return { success: true, reason: 'save-mode-unlocked-and-confirmed' };
      // The quick swipe did not take, most likely because the slider is still bouncing
      // (~2s) from a key event. Wait that out, then fall back to the original slower drag.
      const bounceWait = pressedAt + 2100 - Date.now();
      if (bounceWait > 0) await new Promise((resolve) => setTimeout(resolve, bounceWait));
      if (!isSelectedAndFocused()) return { success: false, reason: 'selected-account-changed' };
      const dragged = await unlockScreenSaverWithDebugger(profile, isSelectedAndFocused);
      if (!dragged.success) return dragged;
      if (dragged.reason === 'save-mode-already-unlocked') return { success: true, reason: 'save-mode-unlocked-and-confirmed' };
      const slowRead = await readUnlocked(5000);
      if (slowRead === 'changed') return { success: false, reason: 'selected-account-changed' };
      return slowRead === 'unlocked' ? { success: true, reason: 'save-mode-unlocked-slow-drag' } : { success: false, reason: 'save-mode-unlock-readback-failed' };
    })().then((result) => {
      recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: unlockSaveMode · ${result.reason || 'unlock-failed'}`);
    }).catch((error) => {
      recordEvent(profile, 'warning', `Farm shortcut: unlockSaveMode · ${error.message || 'unlock-failed'}`);
    }).finally(() => saveModeShortcutUnlockInFlight.delete(accountId));
    return;
  }
  const lastAt = farmShortcutLastAtByAccount.get(accountId) || 0;
  if (Date.now() - lastAt < 500) return;
  farmShortcutLastAtByAccount.set(accountId, Date.now());
  if (action === 'toggleGameAuto') {
    void applyGameAutoPreference(profile, !gameAutoDesired(profile)).then((result) => {
      recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: toggleGameAuto · ${result.reason || 'auto-toggle-failed'}`);
    }).catch((error) => {
      recordEvent(profile, 'warning', `Farm shortcut: toggleGameAuto · ${error.message || 'auto-toggle-failed'}`);
    });
    return;
  }
  if (action === 'commandPreset' && !profile.dashboardFarmPresetId) {
    recordEvent(profile, 'warning', 'Farm shortcut: select a dashboard Farm preset before using Ctrl+P');
    return;
  }
  if (!windowRef || windowRef.webContents.isDestroyed()) return;
  windowRef.webContents.send('accounts:farm-shortcut', { accountId, action, presetId: profile.dashboardFarmPresetId || '' });
});
ipcMain.handle('accounts:farm-shortcut', async (event, accountId, action) => {
  if (event.sender !== windowRef?.webContents || accountId !== visibleAccountId) return { success: false, reason: 'farm-shortcut-account-not-visible' };
  if (!['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'savePoint', 'toggleScreenSaver'].includes(action)) return { success: false, reason: 'unsupported-farm-shortcut' };
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
  if (farmShortcutActionsInFlight.has(accountId)) return { success: false, reason: 'farm-shortcut-in-progress' };
  farmShortcutActionsInFlight.add(accountId);
  try {
    let result;
    if (action === 'savePoint') {
      if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) result = { success: false, reason: 'world-boss-transaction-active' };
      else if (!pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) result = { success: false, reason: 'bridge-unavailable' };
      else {
        const generation = pageGenerations.get(accountId) || 0;
        const read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' });
        if ((pageGenerations.get(accountId) || 0) !== generation) result = { success: false, reason: 'page-changed-during-command' };
        else if (!read.success) result = read;
        else {
          const point = await normalizeFarmPoint(read.point, 'game-read');
          profile.automation = { ...(profile.automation || {}), farmPoint: point };
          await saveProfiles();
          await autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
          sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
          result = { success: true, reason: 'saved-observed-game-location', farmPoint: point };
        }
      }
    } else if (action === 'toggleDash' || action === 'toggleCanvas') {
      const config = { ...(profile.automation?.farmConfig || {}) };
      const key = action === 'toggleDash' ? 'dashEnabled' : 'canvasDisabled';
      config[key] = config[key] !== true;
      profile.automation = { ...(profile.automation || {}), farmConfig: config };
      await saveProfiles();
      await ensureFarmEffectsController(profile).configure(config);
      autoFarmControllers.get(accountId)?.updateConfig(config);
      sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
      result = { success: true, reason: `${key}-${config[key] ? 'enabled' : 'disabled'}`, enabled: config[key] };
    } else {
      if (!pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) result = { success: false, reason: 'bridge-unavailable' };
      else {
        const request = action === 'previousChannel' || action === 'nextChannel'
          ? { action: 'farmShortcutAdjacentChannel', direction: action === 'previousChannel' ? -1 : 1 }
          : { action: 'farmToggleControl', name: action === 'openCharacter' ? 'character-selector' : 'screen-saver' };
        result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), ...request }, 20000);
      }
    }
    if (result?.success) recordEvent(profile, 'info', `Farm shortcut: ${action} · ${result.reason || 'completed'}`);
    else recordEvent(profile, 'warning', `Farm shortcut: ${action} · ${result?.reason || 'action-failed'}`);
    return { accountId, action, ...result };
  } catch (error) {
    recordEvent(profile, 'warning', `Farm shortcut: ${action} · ${error.message || 'action-failed'}`);
    return { accountId, action, success: false, reason: error.message || 'farm-shortcut-failed' };
  } finally { farmShortcutActionsInFlight.delete(accountId); }
});
ipcMain.on('accounts:dashboard-mode', (event, payload = {}) => {
  if (event.sender !== windowRef?.webContents) return;
  const show = payload.show === true;
  const selectedId = profiles.some((profile) => profile.id === payload.selectedAccountId) ? payload.selectedAccountId : null;
  const previousSelected = dashboardSelectedAccountId;
  dashboardIsOpen = show;
  dashboardSelectedAccountId = selectedId;
  syncBackgroundCanvases();
  if (show) {
    for (const profile of profiles) {
      dashboardManagedSavers.add(profile.id);
      dashboardMaintenanceDesiredSave.set(profile.id, true);
    }
    void Promise.all(profiles.filter((profile) => !pkRuntime.get(profile.id)?.safeReturnTxn)
      .map((profile) => releasePkAccess(profile.id))).then(() => {
      for (const profile of profiles) dashboardMaintenance?.request(profile.id, 'mode-sync');
    });
  } else {
    for (const id of dashboardManagedSavers) {
      const desired = id !== selectedId;
      dashboardMaintenanceDesiredSave.set(id, desired);
      if (id !== selectedId) dashboardMaintenance?.request(id, 'mode-sync');
    }
    if (previousSelected && previousSelected !== selectedId) {
      dashboardMaintenanceDesiredSave.set(previousSelected, true);
      if (previousSelected !== selectedId) dashboardMaintenance?.request(previousSelected, 'mode-sync');
    }
    if (selectedId) {
      dashboardMaintenanceDesiredSave.set(selectedId, false);
      dashboardManagedSavers.add(selectedId);
      const selectedProfile = profiles.find((profile) => profile.id === selectedId);
      const pkSafeReturnRunning = Boolean(pkRuntime.get(selectedId)?.safeReturnTxn);
      const accessRelease = pkSafeReturnRunning ? Promise.resolve({ success: true, reason: 'pk-safe-return-continues-in-background' })
        : releasePkAccess(selectedId);
      void accessRelease.then(() => {
        dashboardMaintenance?.request(selectedId, 'mode-sync');
        return unlockSelectedAccount(selectedProfile);
      });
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
    dashboardFarmPresetId: profile.dashboardFarmPresetId || '',
    worldBossConfig: { enabled: false, ...(profile.automation?.worldBossConfig || {}) },
    worldBoss: worldBossControllers.get(profile.id)?.snapshot() || { enabled: profile.automation?.worldBossConfig?.enabled === true, phase: 'OFF', error: '' },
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
ipcMain.handle('pk:open-list', (event) => {
  if (event.sender !== windowRef?.webContents) return false;
  pkListOverlayOpen = true; drawerExpanded = true;
  sendDrawer('drawer:state', drawerSnapshot());
  sendDrawer('drawer:open-panel', 'pk-list');
  updateDrawerBounds();
  return true;
});
ipcMain.on('drawer:set-shared-list-open', (event, open) => {
  if (event.sender !== drawerView?.webContents) return;
  pkListOverlayOpen = open === true;
  sendDrawer('drawer:state', drawerSnapshot());
  updateDrawerBounds();
});
ipcMain.handle('pk:get-state', async (event, accountId) => {
  if (event.sender !== drawerView?.webContents) return null;
  if (!pkListOverlayOpen) assertDrawerAccountRequest(event, accountId);
  else if (accountId !== null && accountId !== undefined && !profiles.some((item) => item.id === accountId)) return null;
  const profile = profiles.find((item) => item.id === accountId); const view = gameViews.get(accountId);
  let slots = []; let rawSlots = []; let liveClassName = ''; let liveScreenSaver = null; let livePkState = null; let classReadAt = null;
  if (view && !view.webContents.isDestroyed() && !view.webContents.isLoading() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
    try { const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000); if (result.success) { livePkState = result.state; rawSlots = result.state.rawSlots || []; slots = rawSlots.length ? rawSlots : result.state.slots; liveClassName = result.state.className || ''; liveScreenSaver = result.state.screenSaver; classReadAt = new Date().toISOString(); rememberPkJobs(accountId, result.state); } } catch {}
  }
  const sample = dashboardData.get(accountId) || null;
  const storedRuntime = pkRuntime.get(accountId) || null;
  const runtime = storedRuntime ? { ...storedRuntime,
    safeReturnTxn: storedRuntime.safeReturnTxn ? { phase: storedRuntime.safeReturnTxn.phase,
      startedAt: storedRuntime.safeReturnTxn.startedAt, readyAt: storedRuntime.safeReturnTxn.readyAt,
      deadline: storedRuntime.safeReturnTxn.deadline, packetAt: storedRuntime.safeReturnTxn.packetAt,
      screenSaverBefore: storedRuntime.safeReturnTxn.screenSaverBefore } : null } : null;
  const storedSettings = profile?.automation?.pkWatch || {};
  const settings = { enabled: storedSettings.enabled === true, threatClassId: storedSettings.threatClassId || '', safeClassId: storedSettings.safeClassId || '', legacyClassKeys: Boolean((storedSettings.threatKey || storedSettings.safeKey) && !(storedSettings.threatClassId || storedSettings.safeClassId)) };
  const jobs = livePkState?.jobMenuPresent ? livePkState.jobs : cachedPkJobs(accountId, livePkState?.characterName);
  return { settings, jobs, jobCatalogAvailable: jobs.length > 0, slots,
    diagnostics: sample ? { screenSaver: liveScreenSaver ?? sample.screenSaver, screenSaverObservedAt: liveScreenSaver === null ? sample.sampledAt : classReadAt,
      foePanelPresent: sample.foePanelPresent, foeListPresent: sample.foeListPresent,
      foePanelVisible: sample.foePanelVisible, foeListVisible: sample.foeListVisible, foesAvailable: sample.foesAvailable,
      lifeState: livePkState?.lifeState || sample.lifeState, selectorVisible: livePkState?.selectorVisible ?? sample.characterSelectorVisible,
      pkClassControlsPresent: sample.pkClassControlsPresent, pkReady: livePkState?.ready ?? null, pkReadyReason: livePkState?.readyReason || '',
      nearbyFoes: sample.nearbyFoes, sampledAt: sample.sampledAt, foeDomChangedAt: sample.foeDomChangedAt,
      className: liveClassName || sample.className || '', classId: livePkState?.classId || '', classReadAt: classReadAt || sample.sampledAt,
      classSource: liveClassName ? 'bridge-read' : 'dashboard-DOM-sample', selectedSlots: rawSlots.filter((slot) => slot.current).map((slot) => slot.key), rawSlots }
      : { screenSaver: null, foePanelPresent: false, foeListPresent: false, foePanelVisible: false, foeListVisible: false,
        foesAvailable: false, lifeState: livePkState?.lifeState || 'unknown', selectorVisible: livePkState?.selectorVisible ?? false,
        pkClassControlsPresent: rawSlots.length > 0, pkReady: livePkState?.ready ?? null, pkReadyReason: livePkState?.readyReason || '',
        nearbyFoes: [], sampledAt: null, foeDomChangedAt: null, className: liveClassName, classId: livePkState?.classId || '', selectedSlots: rawSlots.filter((slot) => slot.current).map((slot) => slot.key), rawSlots },
    entries: pkLedger.map(({ key, name, kills, watched, manual }) => ({ key, name, kills, watched, manual })), runtime };
});
ipcMain.handle('accounts:set-save-mode-on-switch', async (event, accountId, enabled) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false };
  profile.automation = { ...(profile.automation || {}), saveModeOnTabSwitch: enabled === true };
  await saveProfiles();
  backgroundSaveSyncRequestedAt.delete(accountId);
  dashboardMaintenance?.request(accountId, 'mode-sync');
  if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
  return { success: true, enabled: profile.automation.saveModeOnTabSwitch };
});
ipcMain.handle('pk:save-settings', async (event, accountId, raw = {}) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  if (raw.enabled === true && ['enabled', 'stopping'].some((key) => buffControllers.get(accountId)?.snapshot()?.[key])) return { success: false, reason: 'buff-controller-active' };
  const allowed = new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']);
  const existing = profile.automation?.pkWatch || {};
  const threatClassId = String(raw.threatClassId || (raw.enabled === true ? '' : existing.threatClassId) || '');
  const safeClassId = String(raw.safeClassId || (raw.enabled === true ? '' : existing.safeClassId) || '');
  const hasClasses = Boolean(threatClassId && safeClassId);
  if (raw.enabled === true && (!hasClasses || !allowed.has(threatClassId) || !allowed.has(safeClassId) || threatClassId === safeClassId)) return { success: false, reason: 'pk-classes-required' };
  if (hasClasses && (!allowed.has(threatClassId) || !allowed.has(safeClassId) || threatClassId === safeClassId)) return { success: false, reason: 'pk-classes-required' };
  const view = gameViews.get(accountId); let liveState = null;
  if (hasClasses && view && !view.webContents.isDestroyed() && !view.webContents.isLoading() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
    try { const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000); if (result.success) { liveState = result.state; rememberPkJobs(accountId, result.state); } } catch {}
  }
  const jobs = liveState?.jobMenuPresent ? liveState.jobs : cachedPkJobs(accountId, liveState?.characterName);
  if (hasClasses && !jobs.length) return { success: false, reason: 'pk-job-list-unavailable' };
  if (hasClasses && (!jobs.some((job) => job.classId === threatClassId) || !jobs.some((job) => job.classId === safeClassId))) return { success: false, reason: 'pk-class-unavailable' };
  profile.automation = { ...(profile.automation || {}), pkWatch: { enabled: raw.enabled === true, threatClassId, safeClassId } };
  await releasePkAccess(accountId); pkRuntime.delete(accountId); await saveProfiles(); return { success: true };
});
ipcMain.handle('pk:add', async (event, raw = '') => {
  if (event.sender !== drawerView?.webContents) throw new Error('คำสั่งไม่ถูกต้อง');
  const name = String(raw).trim().slice(0, 48); if (!name) return { success: false };
  const key = name.toLocaleLowerCase(); let row = pkLedger.find((item) => item.key === key);
  if (row) { row.manual = true; row.watched = true; }
  else { row = { key, name, kills: 0, watched: true, manual: true }; pkLedger.push(row); }
  await savePkLedger(); return { success: true };
});
ipcMain.handle('pk:delete', async (event, key) => {
  if (event.sender !== drawerView?.webContents) throw new Error('คำสั่งไม่ถูกต้อง');
  pkLedger = pkLedger.filter((item) => item.key !== key); await savePkLedger(); return { success: true };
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
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return { accountId, action: 'saveCurrentFarmPoint', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp };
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
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return { accountId, action: 'saveFarmPoint', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp };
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
    if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return { accountId, action: 'saveAutomationSettings', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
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
ipcMain.handle('accounts:dashboard-farm', async (event, accountId, presetId, source = '') => {
  const profile = profiles.find((item) => item.id === accountId);
  if (!windowRef || event.sender !== windowRef.webContents) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'unauthorized-dashboard-command' };
  if (!profile) return { accountId, action: 'dashboardFarmCommand', success: false, reason: 'account-unavailable' };
  const respond = (result) => {
    if (source === 'farm-shortcut') recordEvent(profile, result.success ? 'info' : 'warning', `Farm shortcut: commandPreset · ${result.reason || (result.success ? 'command-started' : 'command-failed')}`);
    return result;
  };
  if (source === 'farm-shortcut' && (accountId !== visibleAccountId || !profile.dashboardFarmPresetId || presetId !== profile.dashboardFarmPresetId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'dashboard-farm-preset-selection-changed' });
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'world-boss-transaction-active' });
  if (!sharedFarmPresets.some((item) => item.id === presetId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'farm-preset-not-found' });
  if (dashboardFarmPreflightInFlight.has(accountId) || dashboardFarmCommandInFlight.has(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'dashboard-command-in-progress' });
  dashboardFarmPreflightInFlight.add(accountId);
  const access = await acquireDashboardGameAccess(profile, `dashboard-farm:${randomUUID()}`);
  if (!access.success) {
    dashboardFarmPreflightInFlight.delete(accountId);
    return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: access.reason || 'game-page-not-ready' });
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
  return respond({ accountId, action: 'dashboardFarmCommand', timestamp: new Date().toISOString(), ...result });
});
ipcMain.handle('automation:toggle', async (event, accountId, feature, enabled, rawConfig = {}) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { accountId, action: 'toggleAutomation', phase: 'validate', success: false, reason: 'account-unavailable', timestamp: new Date().toISOString() };
  if ((worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) && feature !== 'world-boss') return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'world-boss-transaction-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  if (dashboardFarmCommandInFlight.has(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-command-in-progress', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
  if (feature === 'world-boss') {
    const result = await setWorldBossEnabled(profile, enabled === true);
    return { accountId, action: 'toggleAutomation', phase: enabled ? 'start' : 'stop', timestamp: new Date().toISOString(), ...result, ...emptyAutomationSnapshot(accountId, profile) };
  }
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
  if (enabled === true && profile.automation?.pkWatch?.enabled === true) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'pk-controller-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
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
  worldBossControllers.get(profile.id)?.dispose();
  worldBossControllers.delete(profile.id);
  worldBossTransactions.delete(profile.id);
  worldBossPreparations.delete(profile.id);
  worldBossPersistSignatures.delete(profile.id);
  const bossLease = worldBossAccessLeases.get(profile.id);
  worldBossAccessLeases.delete(profile.id);
  if (bossLease) await bossLease.release();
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
  await releasePkAccess(profile.id);
  pkRuntime.delete(profile.id);
  for (const key of pkLatches.keys()) if (key.startsWith(`${profile.id}:`)) pkLatches.delete(key);
  await savePkLedger();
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
function memoryEntries(accountId = null) {
  return profiles
    .filter((profile) => !accountId || profile.id === accountId)
    .map((profile) => ({ accountId: profile.id, webContents: gameViews.get(profile.id)?.webContents }))
    .filter((entry) => entry.webContents && !entry.webContents.isDestroyed());
}
let memoryTrimInFlight = null;
ipcMain.handle('accounts:memory-usage', (event) => {
  if (event.sender !== windowRef?.webContents) return null;
  return readMemoryUsage(app, memoryEntries());
});
ipcMain.handle('accounts:trim-memory', async (event, accountId = null) => {
  if (event.sender !== windowRef?.webContents) return { error: 'unauthorized' };
  if (memoryTrimInFlight) return memoryTrimInFlight;
  memoryTrimInFlight = trimAccounts(app, memoryEntries(typeof accountId === 'string' ? accountId : null))
    .then((result) => {
      for (const item of result.accounts) {
        const profile = profiles.find((entry) => entry.id === item.accountId);
        if (profile && Number.isFinite(item.freedMb)) recordEvent(profile, 'info', `ลด RAM: ${item.beforeMb} → ${item.afterMb} MB`);
      }
      return result;
    })
    .catch((error) => ({ error: error.message || 'trim-failed' }))
    .finally(() => { memoryTrimInFlight = null; });
  return memoryTrimInFlight;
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
  if (!drawerExpanded) pkListOverlayOpen = false;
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
let waitingForPkLeasesBeforeQuit = false;
app.on('before-quit', (event) => {
  if (!waitingForPkLeasesBeforeQuit && (pkAccessReleases.size || worldBossAccessLeases.size)) {
    event.preventDefault();
    waitingForPkLeasesBeforeQuit = true;
    void Promise.all([
      ...[...pkAccessReleases.keys()].map((accountId) => releasePkAccess(accountId)),
      ...[...worldBossAccessLeases.entries()].map(async ([accountId, lease]) => { worldBossAccessLeases.delete(accountId); await lease.release(); }),
    ]).finally(() => app.quit());
    return;
  }
  dashboardMaintenance?.stop();
  for (const controller of autoFarmControllers.values()) controller.stop();
  autoFarmControllers.clear();
  for (const controller of worldBossControllers.values()) controller.dispose();
  worldBossControllers.clear();
  for (const controller of autoControlControllers.values()) controller.dispose();
  autoControlControllers.clear();
  for (const controller of farmEffectsControllers.values()) void controller.dispose();
  farmEffectsControllers.clear();
  for (const controller of buffControllers.values()) controller.stop();
  buffControllers.clear();
});
