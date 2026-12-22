const { app, BrowserWindow, WebContentsView, ipcMain, session, dialog, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { randomUUID } = require('node:crypto');
const https = require('node:https');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { checkForUpdate, compareVersions } = require('./app-updater.cjs');
const { lowResourceSettingsScript, autoLowResourceSettingsScript, batterySaverIdleScript, playerDisplayScript } = require('./low-resource-settings.cjs');
const { readMemoryUsage, trimAccounts } = require('./memory-trimmer.cjs');
const { fetchCharacter, buildSnapshot, downloadItemIcon, ICON_ID, EQUIPMENT_ASSETS, downloadEquipmentAsset } = require('./inventory-sync.cjs');
const { writeSnapshot, readAllSnapshots, deleteSnapshot } = require('./inventory-store.cjs');
const { updateHistory, loadHistory } = require('./market-history.cjs');
const marketSearch = require('./market-search.cjs');
const { estimatePrice } = require('./price-estimator.cjs');
const { createTriageStore } = require('./triage-store.cjs');
const { normalizeJobs, actionTimeoutMs, bagActionScript } = require('./bag-actions.cjs');
const { gearReadScript, normalizeBagGear } = require('./gear-reader.cjs');
const { equipmentReadScript, normalizeEquipment } = require('./equipment-reader.cjs');
const { mailClaimScript } = require('./mail-claim.cjs');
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
const { ACCOUNT_FARM_POINT_ID, normalizeSharedFarmPresets, applyFarmPreset, readSharedFarmPresets, writeSharedFarmPresets } = require('./farm-presets-store.cjs');
const { executeDashboardFarmCommand } = require('./dashboard-farm-command.cjs');
const { runAccountEntryFlow, persistConfirmedManualCharacterIndex } = require('./account-entry-flow.cjs');
const { writeProfileStore, readProfileStore } = require('./profile-store.cjs');
const { classifyGameNavigation, handleGameDidNavigate } = require('./game-navigation.cjs');
const { DEFAULT_BUFF_CONFIG, normalizeBuffConfig, createBuffController } = require('./buff-controller.cjs');
const { createAutoFarmController } = require('./auto-farm-controller.cjs');
const { createWorldBossController, normalizeRangeRadius } = require('./world-boss-controller.cjs');
const { createAutoControlController } = require('./auto-control-controller.cjs');
const { createDashboardGameAccess } = require('./dashboard-game-access.cjs');
const { gameAutoDesired, setGameAutoDesired } = require('./game-auto-preferences.cjs');
const { createFarmEffectsController } = require('./farm-effects-controller.cjs');
const { DASHBOARD_POLL_SCRIPT, normalizeDashboardData, updateDeathRecord } = require('./dashboard-data.cjs');
const { createDashboardMaintenanceController, dashboardMaintenanceScript } = require('./dashboard-maintenance-controller.cjs');
const { createStatsRecorder, classifyEvent: classifyStatsEvent, parseAmount: statsParseAmount } = require('./stats-recorder.cjs');
const { processMemoryMb: statsProcessMb } = require('./memory-trimmer.cjs');
const { createJunkLoot, holdingsFromPlayer } = require('./junk-loot.cjs');
const junkDefaultPrices = require('./junk-default-prices.json');
const junkCatalog = require('./junk-catalog.json');
const junkMaps = require('./junk-maps.json');
const { createPartySync } = require('./party-sync.cjs');
const { dungeonSetupScript, normalizeTicketAmount } = require('./dungeon-setup.cjs');
const { DAILY_TASK_KINDS, createDailyTasksController, dailyTaskScript } = require('./daily-tasks.cjs');
const { analyzeCapture } = require('./packet-capture.cjs');
const { lanternBoonsScript } = require('./lantern-boons.cjs');
const passiveSets = require('./passive-sets.cjs');

const GAME_URL = 'https://lumivaraonline.com/';
const GOOGLE_HOST_SUFFIX = '.google.com';
const MIN_VIEW_WIDTH = 300;
const MIN_VIEW_HEIGHT = 180;
const MAX_EVENTS_PER_ACCOUNT = 500;
const CHARACTER_REFRESH_MS = 3000;
// HP/SP (and other account-tab info) follow the game every second, including in Save Mode.
const ACCOUNT_INFO_REFRESH_MS = 1000;
// HP/SP of accounts in the ปาร์ตี้ sync list refresh faster while that sidebar tab is shown.
const PARTY_INFO_REFRESH_MS = 250;
let partySyncViewOpen = false;
let lanternLastSweepAt = 0;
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
  togglePartySync: 'Ctrl+B', passiveSet1: 'Ctrl+1', passiveSet2: 'Ctrl+2', passiveSet3: 'Ctrl+3',
});
const FARM_SHORTCUT_LEGACY_DEFAULTS = Object.freeze({
  previousChannel: 'Ctrl+[', nextChannel: 'Ctrl+]', toggleDash: 'Ctrl+G', openCharacter: 'Ctrl+T',
  toggleCanvas: 'Ctrl+Y', commandPreset: 'Ctrl+P', savePoint: 'Ctrl+S', toggleScreenSaver: 'Ctrl+V', toggleGameAuto: 'F',
  togglePartySync: 'Ctrl+B', passiveSet1: 'Ctrl+1', passiveSet2: 'Ctrl+2', passiveSet3: 'Ctrl+3',
});
// Wear set 1, 2 or 3 of the Preset in use. "1" is the number row; the numpad is "Num1".
const PASSIVE_SET_ACTIONS = ['passiveSet1', 'passiveSet2', 'passiveSet3'];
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
// The death window can append/prepend an attack word to the killer's name
// (e.g. "Name Attack", "Name โจมตี", "Attacked by Name"). Strip it so the PK
// list stores the real player name only.
const PK_ATTACK_SUFFIX = /(?:[\s:·\-–—]+a+t+a+c+k+(?:s|ed|ing|er)?|[\s:·\-–—]*โจมตี)[\s!.:]*$/iu;
const PK_ATTACK_PREFIX = /^(?:a+t+a+c+k+(?:s|ed|ing|er)?(?:\s+by)?|ถูก\s*โจมตี(?:\s*โดย)?|โจมตีโดย)[\s:·\-–—]+/iu;
function cleanPkName(raw) {
  let name = String(raw || '').trim();
  for (let i = 0; i < 3; i += 1) {
    const next = name.replace(PK_ATTACK_SUFFIX, '').replace(PK_ATTACK_PREFIX, '').trim();
    if (next === name || !next) break;
    name = next;
  }
  return name.slice(0, 48);
}
function normalizePkLedger(rows) {
  const merged = new Map();
  for (const row of rows) {
    const name = cleanPkName(row.name);
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    const existing = merged.get(key);
    const byAccount = row.byAccount && typeof row.byAccount === 'object' ? row.byAccount : {};
    const firstBy = row.firstBy && typeof row.firstBy === 'object' && row.firstBy.accountId ? row.firstBy : null;
    if (!existing) { merged.set(key, { ...row, key, name, kills: Number(row.kills) || 0, watched: row.watched === true, manual: row.manual === true, firstBy, byAccount: { ...byAccount } }); continue; }
    existing.kills += Number(row.kills) || 0;
    if (firstBy && (!existing.firstBy || Date.parse(firstBy.at) < Date.parse(existing.firstBy.at))) existing.firstBy = firstBy;
    for (const [accountId, value] of Object.entries(byAccount)) {
      const target = existing.byAccount[accountId] ||= { name: value?.name || '', kills: 0, seen: 0, lastSeenAt: null, lastKillAt: null };
      target.kills += Number(value?.kills) || 0; target.seen += Number(value?.seen) || 0;
      for (const field of ['lastSeenAt', 'lastKillAt']) if (value?.[field] && (!target[field] || value[field] > target[field])) target[field] = value[field];
    }
    existing.watched = existing.watched || row.watched === true || existing.kills >= 2;
    existing.manual = existing.manual || row.manual === true;
  }
  return [...merged.values()];
}
// Which account found / met each PK name. Kills and the watch rule stay shared by
// all accounts; byAccount only records who was killed or met that player and when.
function pkCreditAccount(row, profile, how) {
  if (!row || !profile) return;
  const at = new Date().toISOString();
  const name = profile.characterName || profile.name || profile.id;
  if (!row.firstBy) row.firstBy = { accountId: profile.id, name, at, how };
  row.byAccount = row.byAccount && typeof row.byAccount === 'object' ? row.byAccount : {};
  const entry = row.byAccount[profile.id] ||= { name, kills: 0, seen: 0, lastSeenAt: null, lastKillAt: null };
  entry.name = name;
  if (how === 'kill') { entry.kills += 1; entry.lastKillAt = at; entry.lastSeenAt = at; }
  if (how === 'seen') { entry.seen += 1; entry.lastSeenAt = at; }
}
function pkPublicEntry(row) {
  const labelFor = (accountId, fallback) => { const profile = profiles.find((item) => item.id === accountId); return profile?.characterName || profile?.name || fallback || accountId; };
  const byAccount = Object.entries(row.byAccount || {}).map(([accountId, value]) => ({ accountId, name: labelFor(accountId, value.name), kills: value.kills || 0, seen: value.seen || 0, lastSeenAt: value.lastSeenAt || null, lastKillAt: value.lastKillAt || null }))
    .sort((a, b) => String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || '')));
  return { key: row.key, name: row.name, kills: row.kills, watched: row.watched, manual: row.manual,
    firstBy: row.firstBy ? { ...row.firstBy, name: labelFor(row.firstBy.accountId, row.firstBy.name) } : null, byAccount };
}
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
// Dashboard 'walk to farm spot' is a one-time trip: when it started the farm controller itself, stop it on arrival.
const dashboardFarmOneShot = new Set();
// Farm mode that was on when the game page reloaded; it is switched back on once the page is ready again.
const farmResumeAfterReload = new Set();
// Stuck-dead watchdog (2026-12-17): characters lay dead for hours when town revive never went through.
// Dead for 3 min with farm on -> reload the game page once (farm restarts by itself) and tell Telegram.
const FARM_DEAD_PHASES = new Set(['WAITING_DEAD', 'DEATH_DETECTED', 'WAITING_FOR_TOWN_REVIVE', 'WAITING_FOR_REVIVE_READBACK', 'RETURNING_TO_TOWN', 'RECOVERING']);
const FARM_STUCK_DEAD_MS = 3 * 60_000;
const farmDeadSince = new Map();
const farmStuckReloadAt = new Map();
function watchFarmStuckDead(profile, status) {
  if (!status.enabled || !FARM_DEAD_PHASES.has(status.phase)) { farmDeadSince.delete(profile.id); return; }
  if (!farmDeadSince.has(profile.id)) { farmDeadSince.set(profile.id, Date.now()); return; }
  if (Date.now() - farmDeadSince.get(profile.id) < FARM_STUCK_DEAD_MS) return;
  farmDeadSince.set(profile.id, Date.now());
  const name = profile.automation?.characterName || profile.name || profile.id;
  const lastReload = farmStuckReloadAt.get(profile.id) || 0;
  if (Date.now() - lastReload < 15 * 60_000) {
    recordEvent(profile, 'error', 'ตายค้างเกิน 3 นาทีอีกครั้งหลังรีเฟรช · รอให้กดเกิดเอง');
    void sendTelegramMessage(`⚠️ ${name} ตายค้างเกิน 3 นาที (รีเฟรชไปแล้วไม่หาย) · ${status.phase} ${status.error || ''}`).catch(() => {});
    return;
  }
  farmStuckReloadAt.set(profile.id, Date.now());
  recordEvent(profile, 'warning', `ตายค้างเกิน 3 นาที (${status.phase} ${status.error || ''}) · รีเฟรชหน้าเกม 1 ครั้ง`);
  autoDebugLog(profile, 'farm', `stuck dead ${status.phase} ${status.error || ''} -> reload page`);
  void sendTelegramMessage(`⚠️ ${name} ตายค้างเกิน 3 นาที · รีเฟรชหน้าเกมแล้ว · ${status.phase} ${status.error || ''}`).catch(() => {});
  const view = gameViews.get(profile.id);
  if (view && !view.webContents.isDestroyed()) {
    if (!dashboardFarmOneShot.has(profile.id)) farmResumeAfterReload.add(profile.id);
    view.webContents.reload();
  }
}
// PK vs farm walk-back (user plan 2026-12-16): deaths by a player while farming, per account, for the death-loop guard.
const PK_FARM_LOOP_WINDOW_MS = 10 * 60_000;
const pkFarmDeaths = new Map(); // accountId -> [{ killerKey, killer, at, channel, channelType }]
const pkAvoidChannels = new Map(); // accountId -> { channel, channelType, until }
const pkGuardRefreshAt = new Map(); // accountId -> last page refresh done to regain the spawn guard
// At most one guard refresh per account per 30 min (risk #10: a wrong Outlaw read must not refresh every 5 min).
const PK_GUARD_REFRESH_COOLDOWN_MS = 30 * 60_000;
// A refresh that brings no spawn/entry guard within this time turns the method off for this account for 2 hours.
const PK_GUARD_REFRESH_VERIFY_MS = 3 * 60_000;
const PK_GUARD_REFRESH_OFF_MS = 2 * 60 * 60_000;
const pkGuardRefreshCheck = new Map(); // accountId -> refresh time still waiting to see a guard
const pkGuardRefreshOffUntil = new Map(); // accountId -> time the refresh method is allowed again
function recordPkFarmDeath(profile, killerName) {
  const farm = autoFarmControllers.get(profile.id)?.snapshot();
  if (!farm?.enabled || dashboardFarmOneShot.has(profile.id)) return;
  const now = Date.now();
  const killerKey = killerName.toLocaleLowerCase();
  const rows = (pkFarmDeaths.get(profile.id) || []).filter((row) => now - row.at < PK_FARM_LOOP_WINDOW_MS);
  // Channel numbers exist in both lists (normal 3 and PK 3 are different channels), so keep the type too.
  rows.push({ killerKey, killer: killerName, at: now, channel: Number.isSafeInteger(farm.channel) ? farm.channel : null, channelType: farm.channelType || 'normal' });
  pkFarmDeaths.set(profile.id, rows);
  const repeats = rows.filter((row) => row.killerKey === killerKey).length;
  autoDebugLog(profile, 'pk', `farm death by ${killerName} · ${repeats} time(s) in 10 min · channel ${farm.channelType || 'normal'} ${farm.channel ?? '-'}`);
  if (repeats === 2) {
    const { channel, channelType } = rows[rows.length - 1];
    if (Number.isSafeInteger(channel)) pkAvoidChannels.set(profile.id, { channel, channelType, until: now + PK_FARM_LOOP_WINDOW_MS });
    recordEvent(profile, 'warning', channelType === 'normal'
      ? `PK: ${killerName} ฆ่าซ้ำ 2 ครั้งใน 10 นาที · กลับจุดฟาร์มแล้วจะย้ายไป channel ธรรมดาที่ว่างแทน channel ${channel ?? '?'}`
      : `PK: ${killerName} ฆ่าซ้ำ 2 ครั้งใน 10 นาที ที่ช่อง PK ${channel ?? '?'} · ไม่หลบ channel ธรรมดาเลขเดียวกัน`);
  } else if (repeats >= 3) {
    pkAvoidChannels.delete(profile.id);
    pkFarmDeaths.delete(profile.id);
    farmResumeAfterReload.delete(profile.id);
    void autoFarmControllers.get(profile.id)?.stop();
    recordEvent(profile, 'error', `PK: ${killerName} ฆ่าซ้ำ ${repeats} ครั้งใน 10 นาที · หยุดโหมดกลับจุดฟาร์มเพื่อกันวนตาย`);
  }
}
const farmTravelAccessLeases = new Map();
// Accounts walking back to their farm spot: game Auto is held off until the character reaches the farm
// coordinates, otherwise Auto starts fighting mid-walk and the character farms at the wrong place.
const farmTravelAutoSuppressed = new Set();
// Only while that account's Auto Farm is really running: a stale entry must never keep Auto off.
function farmTravelSuppressesAuto(accountId) {
  if (!farmTravelAutoSuppressed.has(accountId)) return false;
  if (autoFarmControllers.get(accountId)?.snapshot()?.enabled === true) return true;
  farmTravelAutoSuppressed.delete(accountId);
  return false;
}
function effectiveGameAuto(profile) {
  // Party Sync member: its own Auto preference is set aside and it follows the leader's Auto,
  // otherwise the app re-enables Auto on a member every 1.2s and the mirrored walk stops.
  const syncLeaderId = partySync?.snapshot().leaderId;
  if (syncLeaderId && syncLeaderId !== profile.id && partySync.isSynced(profile.id)) {
    // User rule (2026-12-16): F works everywhere. A member that pressed F keeps its own choice until the leader toggles Auto or Sync restarts.
    if (partyMemberAutoOverride.has(profile.id)) return partyMemberAutoOverride.get(profile.id) === true && !farmTravelSuppressesAuto(profile.id);
    const leader = profiles.find((item) => item.id === syncLeaderId);
    if (leader) return gameAutoDesired(leader) && !farmTravelSuppressesAuto(leader.id);
  }
  return gameAutoDesired(profile) && !farmTravelSuppressesAuto(profile.id);
}
// Push the current effective Auto to every account (after Party Sync starts/stops or the leader's Auto changes).
function accountFollowsPartyLeader(accountId) {
  const syncLeaderId = partySync?.snapshot().leaderId;
  return Boolean(syncLeaderId && syncLeaderId !== accountId && partySync.isSynced(accountId));
}
// Auto choice a Party Sync member made with F (overrides following the leader until the leader toggles or Sync changes).
const partyMemberAutoOverride = new Map();
function refreshPartyAutoDesired() {
  partyMemberAutoOverride.clear();
  for (const profile of profiles) autoControlControllers.get(profile.id)?.setDesired(effectiveGameAuto(profile));
}
const dashboardAccessStates = new Map();
let dashboardGameAccess = null;
let resetEpoch = 0; // +1 on every in-app reset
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

// Auto choice the player made with F / the Auto toggle while a World Boss run was open (cleared per run).
const worldBossPlayerAuto = new Map();
const worldBossCanvasRoomKeys = new Map();
function evaluateBridgeRequest(debuggerApi, request, timeoutMs) {
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents.debugger === debuggerApi);
  const profile = entry ? profiles.find((item) => item.id === entry[0]) : null;
  // During World Boss the app keeps Auto off unless the player pressed F (Auto toggle) during it: the player wins.
  const policyRequest = profile ? { autoPolicyManaged: true, autoPolicyEnabled: worldBossTransactions.has(profile.id)
    ? worldBossPlayerAuto.get(profile.id) === true : effectiveGameAuto(profile) } : {};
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
let partySync = null;
let dashboardIsOpen = true;
let rendererOverlayOpen = false;
let pkListOverlayOpen = false;
let dashboardSelectedAccountId = null;
const dashboardMaintenanceStates = new Map();
const dashboardStorageRefreshGeneration = new Map();
const dashboardStorageLoginAt = new Map();
const dashboardStorageKeyUsed = new Set(); // accounts whose one V press of this login is spent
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
  if (dashboardPolls.has(profile.id) || dashboardFarmMeterResetInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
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
    junkObserveBag(profile, normalized);
    // User 2026-12-22: at every login read storage straight away, retry every 5 s until it is read, then every 2 hours.
    // Back at the character list counts as logged out, so entering again (same page load) reads it again.
    if (normalized.characterSelectorVisible) dashboardStorageRefreshGeneration.delete(profile.id);
    else if (normalized.characterName && dashboardStorageRefreshGeneration.get(profile.id) !== generation) {
      dashboardStorageRefreshGeneration.set(profile.id, generation);
      dashboardStorageLoginAt.set(profile.id, Date.now());
      dashboardStorageKeyUsed.delete(profile.id);
      dashboardMaintenance?.refreshAtLogin(profile.id);
    }
    // The player opened storage before the app did: the count is known, so don't pay to open it again.
    if (normalized.storage !== null && normalized.storageMax !== null) dashboardMaintenance?.markStorageRead(profile.id);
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
  const watchedPresent = (state) => pkLeaderTargeted(profile, state) || (state?.foes || []).some((foe) =>
    pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
  const safeState = (state) => {
    return pkClassReadback(state, txn.safeKey);
  };
  const readState = async () => {
    const view = gameViews.get(accountId);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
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

// When a PK-listed player is nearby, use the buff items ticked on the PK page
// (Divine Scroll / Berserk potion). The bridge only sends the use packet when
// the buff chip is missing from #status-bar; wait 30s before re-using an item.
const PK_BUFF_ITEMS = { useDivineScroll: 'divine_scroll', useBerserk: 'berserk_potion' };
const pkBuffItemsLastUsed = new Map();
const pkBuffItemsInFlight = new Set();
const pkBuffItemsLastCheck = new Map();
async function usePkBuffItems(profile, data, state) {
  const wanted = Object.entries(PK_BUFF_ITEMS).filter(([key]) => state[key] === true).map(([, item]) => item);
  if (!wanted.length || data.lifeState === 'dead' || pkBuffItemsInFlight.has(profile.id)) return;
  const foes = data.nearbyFoes || [];
  const watched = foes.filter((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()));
  if (!watched.length) return;
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  const lastUsed = pkBuffItemsLastUsed.get(profile.id) || {};
  const now = Date.now();
  // Checking the status bar is cheap but the fast PK scan runs every 500ms.
  if (now - (pkBuffItemsLastCheck.get(profile.id) || 0) < 2000) return;
  pkBuffItemsLastCheck.set(profile.id, now);
  const items = wanted.filter((item) => now - (lastUsed[item] || 0) >= 30_000);
  if (!items.length) return;
  pkBuffItemsInFlight.add(profile.id);
  try {
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmAutoBuffItems', items }, 5000);
    const used = Array.isArray(result?.used) ? result.used : [];
    if (used.length) {
      const next = { ...(pkBuffItemsLastUsed.get(profile.id) || {}) };
      for (const item of used) next[item] = Date.now();
      pkBuffItemsLastUsed.set(profile.id, next);
      const labels = used.map((item) => item === 'divine_scroll' ? 'Divine Scroll' : 'Berserk');
      recordEvent(profile, 'info', `PK: พบ ${watched.map((foe) => foe.name).slice(0, 3).join(', ')} ใกล้ตัว · ใช้ ${labels.join(', ')}`);
    }
  } catch { /* Next dashboard poll retries. */ }
  finally { pkBuffItemsInFlight.delete(profile.id); }
}

// The dashboard poll runs every 3s, which made the PK job switch feel slow.
// This light scan reads only the nearby-player names every 500ms and, as soon
// as a PK-listed name appears, runs the PK logic with the fresh list instead of
// waiting for the next full poll. Absence (safe return) still uses the 3s poll.
const PK_FAST_SCAN_MS = 500;
const PK_FAST_SCAN_SCRIPT = `(() => {
  const panel = document.getElementById('foe-panel');
  const list = panel?.querySelector('.foe-list') || null;
  const foes = [...document.querySelectorAll('#foe-panel .foe-list .foe-row')].slice(0, 100).map((row) => ({
    id: row.getAttribute('data-id') || '', name: row.querySelector('.foe-who b')?.textContent?.trim() || '',
    // Empty HP bar (<span class="foe-hp"><i style="width:0%">) = not in range.
    hp: (() => { const m = String(row.querySelector('.foe-hp > i')?.style?.width || '').match(/(-?\\d+(?:\\.\\d+)?)\\s*%/); return m ? Number(m[1]) : null; })() }))
    .filter((row) => row.id && row.name && !(row.hp !== null && row.hp <= 0));
  return { available: Boolean(panel && list), foes };
})()`;
const pkFastScanInFlight = new Set();
function pkFastScan() {
  for (const profile of profiles) {
    const state = profile.automation?.pkWatch || {};
    const wantsItems = state.useDivineScroll === true || state.useBerserk === true;
    if ((!state.enabled && !wantsItems) || pkFastScanInFlight.has(profile.id) || !pkLedger.some((row) => row.watched)) continue;
    if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id) || dashboardPolls.has(profile.id)) continue;
    const last = dashboardData.get(profile.id);
    if (!last || last.lifeState === 'dead') continue;
    const view = gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())) continue;
    pkFastScanInFlight.add(profile.id);
    const generation = pageGenerations.get(profile.id) || 0;
    void (async () => {
      try {
        const scan = await view.webContents.executeJavaScript(PK_FAST_SCAN_SCRIPT, true);
        if (!scan?.available || !Array.isArray(scan.foes) || (pageGenerations.get(profile.id) || 0) !== generation) return;
        const foes = scan.foes.slice(0, 100).map((foe) => ({ id: String(foe.id || '').slice(0, 100), name: String(foe.name || '').trim().slice(0, 80) })).filter((foe) => foe.id && foe.name);
        if (!foes.some((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()))) return;
        const runtime = pkRuntime.get(profile.id);
        const switchNeeded = state.enabled === true && (!runtime || runtime.target !== state.threatClassId || !runtime.confirmedKey || runtime.confirmedKey !== state.threatClassId);
        if (!switchNeeded && !wantsItems) return;
        const current = dashboardData.get(profile.id) || last;
        const previousFoes = new Map((current.nearbyFoes || []).map((foe) => [foe.id, foe]));
        const fresh = { ...current, nearbyFoes: foes.map((foe) => ({ ...(previousFoes.get(foe.id) || {}), ...foe })),
          foesAvailable: true, sampledAt: new Date().toISOString() };
        if (switchNeeded) await processPkWatch(profile, fresh);
        else await usePkBuffItems(profile, fresh, state);
      } catch { /* Next scan or dashboard poll retries. */ }
      finally { pkFastScanInFlight.delete(profile.id); }
    })();
  }
}

// "ตรวจดู leader" (user 2026-12-19): a selected MONSTER whose name contains "leader" counts like a watched player,
// so the PK switch moves to the threat class and back to the safe class 30 s after it is gone.
function pkLeaderTargeted(profile, pkStateValue) {
  const target = pkStateValue?.targetFrame;
  return profile?.automation?.pkWatch?.watchLeader === true && target?.monster === true && /leader/i.test(String(target.name || ''));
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
  const strippedKiller = cleanPkName(rawKiller);
  const killerIsPlayer = Boolean(strippedKiller) && (strippedKiller !== rawKiller.slice(0, 48) || data.deathPk === true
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
      recordPkFarmDeath(profile, killer);
      row.kills += 1; pkCreditAccount(row, profile, 'kill'); const newlyWatched = row.kills >= 2 && !row.watched; if (row.kills >= 2) row.watched = true;
      latch.counted = true;
      void statsRecorder?.pkKilled(profile.id, statsName(profile), row.name);
      recordEvent(profile, 'warning', `PK: ${row.name} ฆ่าตัวละคร ${character} · รวม ${row.kills} ครั้ง${newlyWatched ? ' · เพิ่มเข้ารายชื่อเฝ้าดูแล้ว' : row.watched ? ' · อยู่ในรายชื่อเฝ้าดู' : ' · อีก 1 ครั้งจะเริ่มเฝ้าดู'}`);
    } else if (!killer && !latch.unreadLogged && (rawKiller || data.deathCause)) {
      latch.unreadLogged = true;
      recordEvent(profile, 'info', `PK: ตายแต่ไม่นับเป็น PK · ข้อความในหน้าต่างตาย: "${(data.deathCause || rawKiller).slice(0, 80)}"`);
    }
    pkLatches.set(latchKey, latch); if (!oldLatch || killer && !wasCounted && latch.counted) await savePkLedger();
  }
  await usePkBuffItems(profile, data, state);
  const view = gameViews.get(profile.id);
  if (!state.enabled) { await releasePkAccess(profile.id); pkRuntime.delete(profile.id); return; }
  if (!state.threatClassId || !state.safeClassId || state.threatClassId === state.safeClassId) {
    const runtime = pkRuntime.get(profile.id) || { active: false };
    runtime.error = 'ต้องเลือกอาชีพสำหรับสถานะเตือนและปลอดภัย'; pkRuntime.set(profile.id, runtime); return;
  }
  const runtime = pkRuntime.get(profile.id) || { active: false, absentSince: null, target: null, lastSeenAt: null, pending: false, awaitingKey: null, awaitingAt: 0, confirmedKey: '' };
  const buffBusy = ['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]);
  const viewReady = view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached();
  if (!viewReady || buffBusy) {
    runtime.blockedReason = buffBusy ? 'buff-automation-active' : 'game-view-unavailable';
    runtime.error = runtime.blockedReason; pkRuntime.set(profile.id, runtime); return;
  }
  const foes = data.nearbyFoes || [];
  const foeWatched = foes.some((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase()));
  // The target frame is not in the dashboard sample, so read it from the page when leader watching is on.
  let leaderPresent = false;
  if (state.watchLeader === true && !foeWatched) {
    const leaderRead = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    if (!leaderRead?.success) autoDebugLog(profile, 'pk-leader', `target read failed: ${leaderRead?.reason || 'unknown'}`);
    leaderPresent = pkLeaderTargeted(profile, leaderRead?.state);
    if (leaderPresent !== (runtime.leaderLogged === true)) {
      runtime.leaderLogged = leaderPresent;
      recordEvent(profile, 'info', leaderPresent ? `PK: เลือกเป้าเป็น leader (${leaderRead.state.targetFrame.name}) · สลับเป็นอาชีพเตือน` : 'PK: เป้าไม่ใช่ leader แล้ว');
    }
  }
  const watchedPresent = foeWatched || leaderPresent;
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
    if (!watchedPresent && wasPresent) void statsRecorder?.pkEnded(profile.id);
    if (watchedPresent) {
      const seen = foes.filter((foe) => pkLedger.some((row) => row.watched && row.key === foe.name.toLocaleLowerCase())).map((foe) => foe.name).join(', ');
      void statsRecorder?.pkSeen(profile.id, statsName(profile), seen.split(', ').filter(Boolean));
      for (const foe of foes) { const ledgerRow = pkLedger.find((row) => row.watched && row.key === foe.name.toLocaleLowerCase()); if (ledgerRow) pkCreditAccount(ledgerRow, profile, 'seen'); }
      void savePkLedger().catch(() => {});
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
    const bridgeHasWatchedFoe = (state) => pkLeaderTargeted(profile, state) || (state.foes || []).some((foe) =>
      pkLedger.some((row) => row.watched && row.key === String(foe.name || '').toLocaleLowerCase()));
    let classTarget = getClassTarget(read.state);
    {
      // Did the last guard refresh actually give a guard? If not, stop using it for a while.
      const refreshedAt = pkGuardRefreshCheck.get(profile.id);
      if (refreshedAt && read.state.selfStatusesFresh === true && read.state.pkGuardActive === true) pkGuardRefreshCheck.delete(profile.id);
      else if (refreshedAt && Date.now() - refreshedAt >= PK_GUARD_REFRESH_VERIFY_MS) {
        pkGuardRefreshCheck.delete(profile.id);
        pkGuardRefreshOffUntil.set(profile.id, Date.now() + PK_GUARD_REFRESH_OFF_MS);
        recordEvent(profile, 'warning', 'PK: รีเฟรชเกมแล้วไม่ได้สถานะอมตะ · หยุดใช้วิธีรีเฟรช 2 ชั่วโมง');
        autoDebugLog(profile, 'pk', `refresh gave no guard (statuses: ${(read.state.selfStatusIds || []).join(',') || '-'}) · refresh off for 2h`);
      }
    }
    if (read.state.jobMenuPresent && !(read.state.jobs || []).some((job) => job.classId === runtime.target)) {
      runtime.blockedReason = 'class-id-unavailable'; runtime.error = runtime.blockedReason; return;
    }
    // Farm walk-back vs class switch (user plan 2026-12-16). A class switch drops the PK guard (spawnguard/
    // entryguard) and cancels the walk, so: no switch while walking back under the guard; once at the spot,
    // a needed switch goes ahead while guarded, and without a guard (and not Outlaw) the game is refreshed
    // once to get the guard back first.
    if (!classTarget.confirmed) {
      const farm = autoFarmControllers.get(profile.id)?.snapshot();
      const farmOn = farm?.enabled === true;
      const walkingBack = farmOn && farm.phase !== 'AT_FARM' && farmTravelAutoSuppressed.has(profile.id);
      const guarded = read.state.pkGuardActive === true;
      if (walkingBack && guarded) {
        if (runtime.blockedReason !== 'pk-switch-deferred-walking-with-guard') {
          recordEvent(profile, 'info', `PK: กำลังเดินกลับจุดฟาร์มและยังอมตะ (${read.state.pkGuardId || 'guard'}) · ยังไม่สลับอาชีพ`);
          autoDebugLog(profile, 'pk', `switch deferred: walking back with ${read.state.pkGuardId}`);
        }
        runtime.blockedReason = 'pk-switch-deferred-walking-with-guard'; runtime.error = '';
        return;
      }
      const threatSwitch = runtime.target === state.threatClassId && bridgeHasWatchedFoe(read.state);
      if (farmOn && !walkingBack && threatSwitch && !guarded && read.state.selfStatusesFresh === true && read.state.outlawActive !== true
        && Date.now() - (pkGuardRefreshAt.get(profile.id) || 0) >= PK_GUARD_REFRESH_COOLDOWN_MS
        && Date.now() >= (pkGuardRefreshOffUntil.get(profile.id) || 0)) {
        pkGuardRefreshAt.set(profile.id, Date.now());
        pkGuardRefreshCheck.set(profile.id, Date.now());
        recordEvent(profile, 'warning', 'PK: เจอคนในรายชื่อที่จุดฟาร์มแต่ไม่อมตะแล้ว · รีเฟรชเกม 1 ครั้งเพื่อรับสถานะอมตะก่อนสลับอาชีพ');
        autoDebugLog(profile, 'pk', `refresh for guard (statuses: ${(read.state.selfStatusIds || []).join(',') || '-'} · status-bar outlaw: ${read.state.outlawChipText || '-'})`);
        if (!view.webContents.isDestroyed()) view.webContents.reload();
        return;
      }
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
      if (runtime.target === state.threatClassId) void statsRecorder?.pkSwitched(profile.id);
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
    if (worldBossTransactions.has(profile.id) || pkRuntime.get(profile.id) !== runtime || profile.automation?.pkWatch?.enabled !== true || ['enabled', 'stopping'].some((key) => buffControllers.get(profile.id)?.snapshot()?.[key]) || view.webContents.isLoadingMainFrame()) {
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
      if (runtime.target === state.threatClassId) void statsRecorder?.pkSwitched(profile.id);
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
    // lastServer replaces the old lastRegion field, which could only ever hold SEA (old region regex).
    if (profile && (profile.lastServer !== data.region || 'lastRegion' in profile)) { profile.lastServer = data.region; delete profile.lastRegion; void saveProfiles().catch(() => {}); }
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
    if (!region && !lastKnownRegion.get(profile.id) && !profile.lastServer) recordEvent(profile, 'info', `ตาย: อ่านเซิร์ฟเวอร์ไม่ได้ · socket: ${data.socketHost || '-'}`);
    if (cause === 'ไม่ทราบ') recordEvent(profile, 'warning', `ตาย: อ่านสาเหตุไม่ได้ (Save Mode ${data.screenSaver === true ? 'เปิด' : 'ปิด'})${suspects ? ` · ใกล้ตัว: ${suspects}` : ''}`);
    // One line, e.g. "SEA CH8 (PK)" / "EUR CH3". "?" after the server = last value read, not read at death.
    const channel = Number.isSafeInteger(channelNumber) && channelNumber > 0 ? `CH${channelNumber}${channelType === 'pk' ? ' (PK)' : ''}` : 'CH?';
    const rememberedRegion = lastKnownRegion.get(profile.id) || profile.lastServer || '';
    region = region || (rememberedRegion ? `${rememberedRegion}?` : '?');
    void sendTelegramMessage(`💀 ${character}\nสาเหตุ: ${cause}${detail}\n${region} ${channel}`);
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
      && !dashboardMaintenance?.isRunning(profile.id) // a storage read unlocks for a moment; a request now would cancel it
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
    autoFarm: autoFarmControllers.get(profile.id)?.snapshot() || { enabled: false, phase: 'OFF', error: '' },
    pkWatch: pkWatchDashboardState(profile), dailyTasks: ensureDailyTasks().snapshot(profile), ...extra };
}

// PK job switching as shown on the dashboard toggle. The warning explains why an
// enabled toggle cannot switch jobs yet (no jobs chosen, or both the same).
function pkWatchDashboardState(profile) {
  const state = profile.automation?.pkWatch || {};
  const enabled = state.enabled === true;
  const threatClassId = state.threatClassId || '';
  const safeClassId = state.safeClassId || '';
  const warning = !enabled ? ''
    : !threatClassId || !safeClassId ? 'ยังไม่ได้เลือกอาชีพเตือนหรืออาชีพปลอดภัย (ตั้งในหน้า PK)'
      : threatClassId === safeClassId ? 'อาชีพเตือนกับอาชีพปลอดภัยเป็นอาชีพเดียวกัน (แก้ในหน้า PK)' : '';
  return { enabled, threatClassId, safeClassId, warning };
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
      autoDebugLog(profile, 'auto-sync', `want=${status.enabled} actual=${status.actual} phase=${status.phase} error=${status.error || '-'} pref=${gameAutoDesired(profile)} suppressed=${farmTravelAutoSuppressed.has(profile.id)} wb=${worldBossTransactions.has(profile.id)}`);
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
    },
  });
  autoControlControllers.set(profile.id, controller);
  controller.setDesired(effectiveGameAuto(profile));
  return controller;
}

const WORLD_BOSS_CLASS_IDS = new Set(['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight']);

// Reads the current class the same way PK does. Returns '' when it cannot be trusted (Save Mode HUD).
// User (2026-12-17): keep re-checking the job after a World Boss run until it is the return job (every 20s, up to 15 min).
const worldBossJobWatches = new Map();
function startWorldBossJobWatch(profile, classId) {
  clearInterval(worldBossJobWatches.get(profile.id)?.timer);
  const startedAt = Date.now();
  let busy = false; let okStreak = 0;
  const stop = () => { clearInterval(worldBossJobWatches.get(profile.id)?.timer); worldBossJobWatches.delete(profile.id); };
  const timer = setInterval(async () => {
    if (busy) return;
    if (Date.now() - startedAt > 15 * 60_000 || worldBossTransactions.has(profile.id) && !profile.automation?.worldBossConfig?.transaction?.returnStartedAt) { stop(); return; }
    const view = gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
    busy = true;
    try {
      const read = await readWorldBossClass(view).catch(() => null);
      if (!read?.success || !read.classId) return;
      if (read.classId === classId) { okStreak += 1; if (okStreak >= 3) { worldBossStep(profile, 'info', `เช็กอาชีพหลังบอส: ${classId} ถูกต้อง · หยุดเช็ก`); stop(); } return; }
      okStreak = 0;
      worldBossStep(profile, 'warning', `เช็กอาชีพหลังบอส: ตอนนี้ ${read.classId} ไม่ใช่ ${classId} · เปลี่ยนกลับ`);
      await switchWorldBossClass(profile, view, classId, 'เช็กซ้ำหลังบอส').catch(() => null);
    } finally { busy = false; }
  }, 20_000);
  worldBossJobWatches.set(profile.id, { timer, classId });
}
async function readWorldBossClass(view) {
  const read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000);
  if (!read?.success) return { success: false, reason: read?.reason || 'class-read-failed' };
  const readback = pkClassReadback(read.state, null);
  return { success: true, state: read.state, classId: readback.unreliable ? '' : (readback.actualId || '') };
}

// Switch class with the same packet PK uses, then confirm it from the game. Best effort: up to 3 sends.
async function switchWorldBossClass(profile, view, classId, label) {
  // Checklist key in the World Boss drawer: set on entering, restored before leaving.
  const stepKey = label === 'ในห้องบอส' ? 'job-set' : label === 'ก่อนออกจากห้องบอส' ? 'job-restored' : 'job';
  if (!classId || !WORLD_BOSS_CLASS_IDS.has(classId)) return { success: true, skipped: true };
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    let current;
    try { current = await readWorldBossClass(view); } catch (error) { current = { success: false, reason: error.message }; }
    if (current.success && current.classId === classId) {
      worldBossLog(profile, `${label}: อาชีพ ${classId} ยืนยันแล้ว`);
      worldBossStep(profile, 'info', `${label}: เปลี่ยนอาชีพเป็น ${classId} แล้ว (ยืนยันจากเกม)`, stepKey);
      return { success: true };
    }
    if (current.success && current.state?.lifeState === 'dead') {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    let sent;
    try { sent = await requestPkClassPacket(profile.id, classId); } catch (error) { sent = { success: false, reason: error.message }; }
    worldBossLog(profile, `${label}: ส่งคำสั่งเปลี่ยนอาชีพ ${classId} ครั้งที่ ${attempt} · ${sent?.success ? 'ส่งแล้ว' : sent?.reason || 'ส่งไม่ได้'} · ตอนนี้ ${current.classId || '?'}`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  try {
    const final = await readWorldBossClass(view);
    if (final.success && final.classId === classId) {
      worldBossLog(profile, `${label}: อาชีพ ${classId} ยืนยันแล้ว`);
      worldBossStep(profile, 'info', `${label}: เปลี่ยนอาชีพเป็น ${classId} แล้ว (ยืนยันจากเกม)`, stepKey);
      return { success: true };
    }
    if (final.success && !final.classId) {
      worldBossStep(profile, 'warning', `${label}: ส่งคำสั่งเปลี่ยนเป็น ${classId} แล้ว แต่อ่านอาชีพยืนยันไม่ได้ (ไม่แน่ใจ)`, stepKey);
      return { success: false, reason: 'world-boss-class-unverified' };
    }
  } catch {}
  worldBossStep(profile, 'error', `${label}: เปลี่ยนอาชีพเป็น ${classId} ไม่สำเร็จหลังลอง 3 ครั้ง`, stepKey);
  worldBossLog(profile, `${label}: เปลี่ยนอาชีพ ${classId} ไม่สำเร็จหลังลอง 3 ครั้ง · ทำขั้นต่อไปเลย`);
  recordEvent(profile, 'warning', `World Boss: ${label} เปลี่ยนอาชีพ ${classId} ไม่สำเร็จ`);
  return { success: false, reason: 'world-boss-class-unconfirmed' };
}

// Auto / walk-back diagnostics. Dev runs write into the project's builds/ folder so it can be read
// without access to the app data folder; packaged apps write to userData/auto-debug.log.
const autoDebugLast = new Map();
const WORLD_BOSS_RETURN_GIVE_UP_MS = 600_000; // user (2026-12-17): must get back to the farm spot
// A boss transaction persisted longer ago than this is from an earlier app run and is closed without walking.
const WORLD_BOSS_STALE_TRANSACTION_MS = 30 * 60_000;
function autoDebugLog(profile, kind, message) {
  try {
    const key = `${profile?.id || '-'}:${kind}`;
    if (autoDebugLast.get(key) === message) return;
    autoDebugLast.set(key, message);
    const dir = app.isPackaged ? app.getPath('userData') : path.join(__dirname, '..', 'builds');
    const line = `${new Date().toISOString()} [${profile?.name || profile?.id || '-'}] ${kind} ${message}\n`;
    void fs.appendFile(path.join(dir, 'auto-debug.log'), line).catch(() => {});
  } catch {}
}

const WORLD_BOSS_ENTRY_METHODS = ['socket', 'packet', 'button', 'pointer', 'trusted'];
const WORLD_BOSS_ENTRY_LABELS = { packet: 'packet ของเกม', socket: 'websocket ตรง', button: 'กดปุ่มหน้าต่าง', pointer: 'กดปุ่มแบบ pointer event', trusted: 'คลิกเมาส์จริง' };

// "trusted" entry: a real OS-level mouse click on the World Boss enter button (Electron sendInputEvent).
// User request (2026-12-16): in the boss room (on arrival and after revive) click the screen center every 200ms for 4s so the character walks there.
async function worldBossClickScreenCenter(view, isCurrent, profile) {
  // A background tab's canvas is visibility:hidden, and hidden elements take no clicks: show it for the 4s, then restore.
  const currentY = await worldBossReadY(view);
  if (currentY !== null && currentY <= WORLD_BOSS_CENTER_MAX_Y) return { success: true, clicks: 0, startY: currentY, endY: currentY, reason: 'world-boss-already-center' };
  const effects = profile ? ensureFarmEffectsController(profile) : null;
  await Promise.resolve(effects?.setBackgrounded(false)).catch(() => {});
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Auto is the in-room loop's next check (step 5), not part of walking.
    // Mark these clicks as automation: a real mouseDown on a game view closes the feature drawer (bug 2026-12-17:
    // the center-click burst kept closing the drawer, so no panel could be opened during the boss).
    automationMouseDispatches.add(view.webContents);
    let clicked;
    try { clicked = await worldBossClickScreenCenterNow(view, isCurrent); }
    finally { automationMouseDispatches.delete(view.webContents); }
    return clicked;
  } finally { syncBackgroundCanvases(); }
}
// User rule (2026-12-16): in the boss room y > 40 means the character must walk; click the screen center every 200ms until y <= 40 (max 15s).
const WORLD_BOSS_CENTER_MAX_Y = 40;
async function worldBossReadY(view) {
  const pos = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossPosition' }, 3000).catch(() => null);
  return Number.isFinite(pos?.y) ? pos.y : null;
}
async function worldBossClickScreenCenterNow(view, isCurrent) {
  const bounds = view.getBounds();
  if (!(bounds.width > 0) || !(bounds.height > 0)) return { success: false, reason: 'game-view-hidden' };
  const x = Math.round(bounds.width / 2); const y = Math.round(bounds.height / 2);
  const startY = await worldBossReadY(view);
  if (startY !== null && startY <= WORLD_BOSS_CENTER_MAX_Y) return { success: true, clicks: 0, startY, endY: startY, reason: 'world-boss-already-center' };
  let clicks = 0; let endY = startY;
  const started = Date.now();
  while (Date.now() - started < 15000) {
    if (view.webContents.isDestroyed() || (isCurrent && !isCurrent())) break;
    view.webContents.sendInputEvent({ type: 'mouseMove', x, y });
    view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    clicks += 1;
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (clicks % 5 === 0) {
      endY = await worldBossReadY(view);
      if (endY !== null && endY <= WORLD_BOSS_CENTER_MAX_Y) break;
      // Position unreadable: fall back to the plain 4s of clicks.
      if (endY === null && startY === null && clicks >= 20) break;
    }
  }
  return { success: clicks > 0, clicks, startY, endY, arrived: endY !== null && endY <= WORLD_BOSS_CENTER_MAX_Y, reason: 'world-boss-clicked-center' };
}
async function worldBossTrustedEnter(view, force = false) {
  if (!force) {
    const state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000);
    const event = state?.status?.current;
    if (state?.status?.on !== true || event?.area !== 'breach' || Boolean(event?.fell) || event?.outcome) return { success: false, method: 'trusted', reason: 'world-boss-event-inactive' };
    if (state.room === true) return { success: true, method: 'trusted', moved: true, reason: 'world-boss-already-in-room' };
  }
  const rect = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEnterButtonRect' }, 6000);
  if (!rect?.success) return { success: false, method: 'trusted', reason: rect?.reason || 'world-boss-enter-button-missing' };
  const zoom = view.webContents.getZoomFactor?.() || 1;
  const x = Math.round(rect.x * zoom); const y = Math.round(rect.y * zoom);
  view.webContents.sendInputEvent({ type: 'mouseMove', x, y });
  view.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
  view.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  const moved = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossWaitMove', ms: 6000 }, 9000).catch(() => null);
  return { success: true, method: 'trusted', moved: moved?.moved === true, reason: moved?.moved ? 'world-boss-entry-moving' : 'world-boss-entry-sent-unconfirmed' };
}
function worldBossEntryOrder(profile) {
  const config = profile?.automation?.worldBossConfig || {};
  const stats = config.entryStats || {};
  const ranked = [...WORLD_BOSS_ENTRY_METHODS].sort((a, b) => (stats[b]?.ok || 0) - (stats[a]?.ok || 0));
  const preferred = WORLD_BOSS_ENTRY_METHODS.includes(config.preferredEntryMethod) ? config.preferredEntryMethod : null;
  return preferred ? [preferred, ...ranked.filter((method) => method !== preferred)] : ranked;
}

// World Boss step log shown on the drawer's World Boss page: max 200 entries per account, kept on disk.
const WORLD_BOSS_STEP_LIMIT = 200;
const worldBossSteps = new Map();
let worldBossStepsLoaded = false;
let worldBossStepsSaveTimer = null;
const worldBossStepsPath = () => path.join(app.getPath('userData'), 'world-boss-steps.json');
async function loadWorldBossSteps() {
  if (worldBossStepsLoaded) return;
  worldBossStepsLoaded = true;
  try {
    const parsed = JSON.parse(await fs.readFile(worldBossStepsPath(), 'utf8'));
    for (const [accountId, rows] of Object.entries(parsed || {})) if (Array.isArray(rows)) worldBossSteps.set(accountId, [...rows, ...(worldBossSteps.get(accountId) || [])].slice(-WORLD_BOSS_STEP_LIMIT));
  } catch {}
}
function worldBossStep(profile, level, message, key = '') {
  if (!profile) return;
  const rows = worldBossSteps.get(profile.id) || [];
  rows.push({ at: new Date().toISOString(), level: ['info', 'warning', 'error'].includes(level) ? level : 'info', message: String(message), ...(key ? { key: String(key) } : {}) });
  worldBossSteps.set(profile.id, rows.slice(-WORLD_BOSS_STEP_LIMIT));
  worldBossLog(profile, `STEP ${level}: ${message}`);
  if (worldBossStepsSaveTimer) clearTimeout(worldBossStepsSaveTimer);
  worldBossStepsSaveTimer = setTimeout(() => {
    worldBossStepsSaveTimer = null;
    void loadWorldBossSteps().then(() => fs.writeFile(worldBossStepsPath(), JSON.stringify(Object.fromEntries(worldBossSteps)))).catch(() => {});
  }, 1000);
}

function worldBossLog(profile, message) {
  try {
    autoDebugLog(profile, 'world-boss', String(message));
    const line = `${new Date().toISOString()} [${profile?.name || profile?.id || '-'}] ${message}\n`;
    const file = path.join(app.getPath('userData'), 'world-boss.log');
    void fs.appendFile(file, line).catch(() => {});
    // Dev runs also keep a boss-only log inside the project folder (logs/ is git-ignored via *.log).
    if (!app.isPackaged) {
      const devDir = path.join(app.getAppPath(), 'logs');
      void fs.mkdir(devDir, { recursive: true }).then(() => fs.appendFile(path.join(devDir, 'world-boss.log'), line)).catch(() => {});
    }
    if (profile && !/^phase /.test(String(message))) statsRecorder?.recordActivity({ accountId: profile.id, name: statsName(profile), cat: 'worldboss', text: `World Boss: ${message}` });
  } catch {}
}

// Save Mode as the game shows it right now: true/false, or null when the page cannot be read.
async function readLiveSaveMode(profile) {
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return null;
  try {
    const read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000);
    const saver = read?.success ? read.state?.screenSaver : null;
    return saver === true || saver === false ? saver : null;
  } catch { return null; }
}

// Holding a World Boss lease does not mean the screen is unlocked: the game re-enters Save Mode on its own
// after 1 idle minute (battery-saver-idle), and a reload brings it back too. Check the real screen and
// unlock again when Save Mode is back on.
async function ensureWorldBossAccess(profile, ownerPrefix) {
  const held = worldBossAccessLeases.get(profile.id);
  if (held) {
    if (await readLiveSaveMode(profile) !== true) return { success: true, acquired: false };
    if (worldBossAccessLeases.get(profile.id) === held) worldBossAccessLeases.delete(profile.id);
    await held.release().catch(() => {});
    worldBossLog(profile, 'save mode came back on while the boss lease was held, unlocking again');
  }
  const access = await acquireDashboardGameAccess(profile, `${ownerPrefix}:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  const previous = worldBossAccessLeases.get(profile.id);
  worldBossAccessLeases.set(profile.id, access);
  if (previous && previous !== access) await previous.release().catch(() => {});
  return { success: true, acquired: true, relocked: Boolean(held) };
}

// A new main-page document starts with the game's own Save Mode state, so leases taken on the old page
// say nothing about the new one. Drop them (the release restore fails quietly while the page loads).
function dropStaleAccessLeases(profile) {
  for (const leases of [worldBossAccessLeases, farmTravelAccessLeases]) {
    const lease = leases.get(profile.id);
    if (!lease) continue;
    leases.delete(profile.id);
    void Promise.resolve().then(() => lease.release()).catch(() => {});
  }
}

function ensureWorldBossController(profile) {
  if (worldBossControllers.has(profile.id)) return worldBossControllers.get(profile.id);
  if (!worldBossLowRenderTimer) worldBossLowRenderTimer = setInterval(() => { void syncWorldBossLowRender().catch(() => {}); }, 2000);
  {
    // A transaction left in accounts.json from a run long ago (app closed mid-boss) must not walk the
    // character or restart the farm hours later: only put back range/job if they were changed, then close it.
    const stale = profile.automation?.worldBossConfig?.transaction;
    if (stale && stale.skipWalk !== true && Date.now() - (Number(stale.startedAt) || 0) >= WORLD_BOSS_STALE_TRANSACTION_MS) {
      const closed = { ...stale, stage: 'RETURNING', skipWalk: true, previousFarmEnabled: false, returnStartedAt: 0, channelAttempts: 0, classRestoreAttempts: 0 };
      profile.automation = { ...profile.automation, worldBossConfig: { ...profile.automation.worldBossConfig, transaction: closed } };
      recordEvent(profile, 'warning', 'World Boss: พบรายการบอสค้างจากรอบก่อน (เกิน 30 นาที) · ปิดรายการโดยไม่เดินกลับและไม่เปิดฟาร์มเอง');
      worldBossLog(profile, `stale transaction from ${new Date(Number(stale.startedAt) || 0).toISOString()} closed without walking`);
      void saveProfiles().catch(() => {});
    }
  }
  if (profile.automation?.worldBossConfig?.transaction) worldBossTransactions.add(profile.id);
  const controller = createWorldBossController({
    initialState: profile.automation?.worldBossConfig || {},
    log: (message) => worldBossLog(profile, message),
    // World Boss turns Auto on in the room unless the player switched it off with F during this run.
    autoWanted: () => worldBossPlayerAuto.get(profile.id) !== false,
    // Unlock Save Mode (once) for steps that need the game screen: UI entry methods and everything in the room.
    ensureAccess: async (why = '') => {
      const access = await ensureWorldBossAccess(profile, 'world-boss-room');
      if (!access.success || !access.acquired) return access;
      worldBossStep(profile, 'info', access.relocked
        ? `Save Mode กลับมาเปิดเอง · ปลดใหม่แล้ว${why ? ` (${why})` : ''}`
        : `ปลด Save Mode แล้ว${why ? ` (${why})` : ''}`);
      await new Promise((resolve) => setTimeout(resolve, 600));
      return { success: true, acquired: true };
    },
    step: (level, message, key) => worldBossStep(profile, level, message, key),
    // Last method that got into the room goes first; then the others by success count.
    entryOrder: () => worldBossEntryOrder(profile),
    recordEntry: (method, ok, reason) => {
      const config = profile.automation?.worldBossConfig || {};
      const stats = { ...(config.entryStats || {}) };
      const row = { ok: 0, fail: 0, ...(stats[method] || {}) };
      if (ok) { row.ok += 1; row.lastOkAt = new Date().toISOString(); } else { row.fail += 1; row.lastFailAt = new Date().toISOString(); row.lastFailReason = String(reason || ''); }
      stats[method] = row;
      profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), entryStats: stats, ...(ok ? { preferredEntryMethod: method } : {}) } };
      void saveProfiles().catch(() => {});
    },
    configureInRoom: async (transaction) => {
      const bossClassId = profile.automation?.worldBossConfig?.bossClassId || '';
      const view = gameViews.get(profile.id);
      if (!bossClassId || !view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
      // Save Mode was kept on before the room, so read the job to return to now (screen is unlocked here).
      if (!transaction.previousClassId) {
        try { transaction.previousClassId = (await readWorldBossClass(view)).classId || ''; } catch { transaction.previousClassId = ''; }
      }
      await switchWorldBossClass(profile, view, bossClassId, 'ในห้องบอส');
      await saveProfiles().catch(() => {});
    },
    restoreInRoom: async (transaction) => {
      const view = gameViews.get(profile.id);
      if (transaction.classRestored === true || !view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return;
      const configured = profile.automation?.worldBossConfig?.returnClassId || '';
      const returnClassId = configured || (profile.automation?.worldBossConfig?.bossClassId ? transaction.previousClassId || '' : '');
      if (returnClassId) {
        // Only mark the job as restored when the game confirms it; otherwise restore() tries again
        // after leaving the room (screen unlocked, character alive).
        const switched = await switchWorldBossClass(profile, view, returnClassId, 'ก่อนออกจากห้องบอส');
        if (!switched?.success) {
          worldBossLog(profile, `class restore in room unconfirmed (${switched?.reason || 'unknown'}) · retry after leaving`);
          await saveProfiles().catch(() => {});
          return;
        }
      }
      transaction.classRestored = true;
      await saveProfiles().catch(() => {});
    },
    request: async (request) => {
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) throw new Error('game-page-unavailable');
      if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) throw new Error('bridge-unavailable');
      const generation = pageGenerations.get(profile.id) || 0;
      const timeout = ['worldBossExit', 'worldBossRevive', 'worldBossWalkCenter'].includes(request.action) ? 30_000 : 10_000;
      const result = request.action === 'worldBossWalkCenter' ? await worldBossClickScreenCenter(view, request.isCurrent, profile)
        : request.action === 'worldBossEnter' && request.method === 'trusted'
        ? await worldBossTrustedEnter(view, request.force === true)
        : await evaluateBridgeRequest(view.webContents.debugger, request, timeout);
      if ((pageGenerations.get(profile.id) || 0) !== generation) throw new Error('page-changed-during-command');
      if (request.isCurrent && !request.isCurrent()) throw new Error('cancelled');
      return result;
    },
    prepare: async () => {
      if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) return { success: false, reason: 'world-boss-transaction-active' };
      if (buffControllers.get(profile.id)?.snapshot()?.enabled || buffControllers.get(profile.id)?.snapshot()?.stopping) return { success: false, reason: 'buff-active' };
      worldBossPreparations.add(profile.id);
      worldBossPlayerAuto.delete(profile.id);
      try {
        // User rule (2026-12-15): never pull a character out of a dungeon or away from a Party Sync leader for the boss.
        if (accountInDungeon(profile.id)) return { success: false, reason: 'in-dungeon' };
        if (partySync?.isSynced(profile.id)) return { success: false, reason: 'party-sync-active' };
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
        // User's choice (2026-12-16): stay in Save Mode until inside the boss room when the return point is
        // already known (dashboard preset, or the saved farm point while farming). Only a live-position
        // return needs the game screen now.
        const returnPreset = profile.dashboardFarmPresetId ? sharedFarmPresets.find((item) => item.id === profile.dashboardFarmPresetId) : null;
        const presetPointOk = returnPreset?.point?.mapKey && Number.isFinite(Number(returnPreset.point.x)) && Number.isFinite(Number(returnPreset.point.y));
        const farmPoint = profile.automation?.farmPoint;
        // Farm mode still waiting to resume after a login (see farmWaitsForLoginStorage) counts as on.
        const farmOn = farm?.enabled === true || farmResumeAfterReload.has(profile.id);
        // "จุดของบัญชี" chosen on the Dashboard: return to the account's own point even when farm mode is off.
        const accountPointSelected = profile.dashboardFarmPresetId === ACCOUNT_FARM_POINT_ID;
        const farmPointOk = (farmOn || accountPointSelected) && farmPoint?.mapKey && Number.isFinite(Number(farmPoint.x)) && Number.isFinite(Number(farmPoint.y));
        let access = null;
        const releaseAccess = async () => { if (access) await access.release().catch(() => {}); };
        let origin;
        if (presetPointOk) origin = { success: true, point: { ...returnPreset.point, x: Number(returnPreset.point.x), y: Number(returnPreset.point.y) } };
        else if (farmPointOk) origin = { success: true, point: { ...farmPoint, x: Number(farmPoint.x), y: Number(farmPoint.y) } };
        else {
          access = await acquireDashboardGameAccess(profile, `world-boss:${randomUUID()}`);
          if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
          let state;
          try {
            // Save mode freezes the HUD; give it a moment to refresh after access unlocks it.
            await new Promise((resolve) => setTimeout(resolve, 600));
            origin = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'readFarmPoint' }, 5000);
            state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000);
          } catch (error) { await releaseAccess(); throw error; }
          if (!origin?.success || !origin.point?.mapKey || !Number.isFinite(Number(origin.point.x)) || !Number.isFinite(Number(origin.point.y))) { await releaseAccess(); return { success: false, reason: origin?.reason || 'origin-location-unavailable' }; }
          if (!state?.success || state.state?.lifeState !== 'alive') { await releaseAccess(); return { success: false, reason: state?.state?.lifeState === 'dead' ? 'character-dead' : 'farm-origin-not-stable' }; }
        }
        const farmConfig = { ...(profile.automation?.farmConfig || {}), ...(returnPreset?.farmConfig || {}) };
        let bossState;
        try { bossState = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000); }
        catch (error) { await releaseAccess(); throw error; }
        if (!bossState?.success) { await releaseAccess(); return { success: false, reason: 'world-boss-state-unavailable' }; }
        // Range inputs can be unreadable in Save Mode: fall back to the saved farm range.
        if (!Number.isFinite(bossState.rangeRadius)) bossState = { ...bossState, rangeRadius: Number(farmConfig.rangeRadius) || 300, rangeEnabled: farmConfig.rangeEnabled === true };
        const transaction = { originPoint: origin.point, farmPoint: { ...origin.point }, previousFarmEnabled: farmOn && !dashboardFarmOneShot.has(profile.id),
          returnPresetId: returnPreset?.id || '', returnPresetName: returnPreset?.name || '',
          farmConfig, rangeEnabled: returnPreset ? returnPreset.farmConfig?.rangeEnabled === true : bossState.rangeEnabled === true,
          rangeRadius: normalizeRangeRadius(returnPreset && Number.isFinite(Number(returnPreset.farmConfig?.rangeRadius)) ? Number(returnPreset.farmConfig.rangeRadius) : bossState.rangeRadius),
          startedAt: Date.now() };
        worldBossTransactions.add(profile.id);
        // Any failure from here on (farm stop mid-walk, PK release, saving accounts.json) must undo the hold,
        // or Auto/F, farm start and every later boss stay blocked until the app is restarted.
        try {
          dashboardMaintenance?.invalidate(profile.id);
          await autoFarmControllers.get(profile.id)?.stop();
          ensureAutoControlController(profile).setReady(false);
          await releasePkAccess(profile.id);
          profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), enabled: true, transaction } };
          if (access) worldBossAccessLeases.set(profile.id, access);
          await saveProfiles();
          worldBossStep(profile, 'info', access ? 'ปลด Save Mode แล้ว (ต้องอ่านตำแหน่งปัจจุบันเป็นจุดกลับ)' : 'คง Save Mode ไว้ระหว่างเข้าห้อง (ปลดเมื่ออยู่ในห้องบอส)');
          worldBossStep(profile, 'info', `เตรียมเข้าบอสแล้ว · จุดกลับ ${returnPreset?.name ? `Preset ${returnPreset.name}` : `${origin.point.mapName || origin.point.mapKey} ${origin.point.x},${origin.point.y}`}`);
          worldBossLog(profile, `prepared origin=${origin.point.mapKey} ${origin.point.x},${origin.point.y} preset=${returnPreset?.name || '-'} farm=${farm?.enabled === true ? farm.phase : 'off'}`);
          const bossClassId = profile.automation?.worldBossConfig?.bossClassId || '';
          if (bossClassId) {
            // Remember the job now; the switch itself happens inside the boss room.
            try { transaction.previousClassId = (await readWorldBossClass(view)).classId || ''; } catch { transaction.previousClassId = ''; }
            await saveProfiles();
          }
          return transaction;
        } catch (error) {
          const reason = error?.message || String(error);
          worldBossTransactions.delete(profile.id);
          if (access && worldBossAccessLeases.get(profile.id) === access) worldBossAccessLeases.delete(profile.id);
          await releaseAccess();
          if (profile.automation?.worldBossConfig?.transaction === transaction) {
            profile.automation = { ...profile.automation, worldBossConfig: { ...profile.automation.worldBossConfig, transaction: null } };
            await saveProfiles().catch(() => {});
          }
          if (transaction.previousFarmEnabled && autoFarmControllers.get(profile.id)?.snapshot()?.enabled !== true) {
            try { await ensureAutoFarmController(profile).start(transaction.farmPoint, farmConfig); } catch {}
          }
          ensureAutoControlController(profile).setReady(true);
          worldBossStep(profile, 'warning', `เตรียมเข้าบอสไม่สำเร็จ · คืน Auto/ฟาร์มแล้ว (${reason})`);
          worldBossLog(profile, `prepare failed, rolled back: ${reason}`);
          return { success: false, reason: 'world-boss-prepare-failed' };
        }
      } finally { worldBossPreparations.delete(profile.id); }
    },
    restore: async (transaction) => {
      if (transaction?.enteredRoom === true) void Promise.resolve(ensureFarmEffectsController(profile).setBackgrounded(false)).catch(() => {});
      if (!transaction?.originPoint) return { success: false, pending: false, reason: 'world-boss-origin-unavailable' };
      const view = gameViews.get(profile.id);
      const origin = transaction.originPoint;
      // Never got into the room and nothing was changed: the character is still where it was, so there is
      // nothing to walk back to. Just hand the account back (Save Mode, Auto, farm).
      if (transaction.enteredRoom !== true && transaction.rangeChanged !== true && transaction.roomConfigured !== true) {
        const lease = worldBossAccessLeases.get(profile.id);
        if (lease) { await lease.release().catch(() => {}); worldBossAccessLeases.delete(profile.id); }
        worldBossTransactions.delete(profile.id);
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction: null } };
        await saveProfiles().catch(() => {});
        if (transaction.previousFarmEnabled) ensureAutoFarmController(profile).start(transaction.farmPoint || profile.automation?.farmPoint || origin, transaction.farmConfig || {});
        ensureAutoControlController(profile).setReady(true);
        worldBossStep(profile, 'info', 'ไม่ได้เข้าห้องบอส · คืนการควบคุมให้ฟาร์มต่อทันที (ไม่ต้องเดินกลับ)');
        return { success: true, arrived: true };
      }
      // The return must never hold the account forever: while a transaction is open the app keeps game
      // Auto off and ignores the Auto toggle (F). After 3 minutes of trying, or right away when World Boss
      // is switched off for this account, finish anyway and let Auto Farm (if on) walk the rest of the way.
      if (!transaction.returnStartedAt) {
        transaction.returnStartedAt = Date.now();
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction } };
        await saveProfiles().catch(() => {});
      }
      const worldBossOff = profile.automation?.worldBossConfig?.enabled !== true;
      const overdue = worldBossOff || Date.now() - transaction.returnStartedAt >= WORLD_BOSS_RETURN_GIVE_UP_MS;
      const pendingReturn = (reason) => {
        autoDebugLog(profile, 'world-boss-return', reason);
        return overdue ? null : { success: false, pending: true, reason };
      };
      if (overdue) autoDebugLog(profile, 'world-boss-return', worldBossOff ? 'world boss is off, dropping the return hold' : 'gave up waiting, finishing the return');
      // The 3-minute clock above starts before these checks, so an unavailable page or Save Mode cannot dodge it.
      let blocked = null;
      const gameOk = Boolean(view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached());
      if (!gameOk) { blocked = pendingReturn('bridge-unavailable'); if (blocked) return blocked; }
      if (gameOk) {
        // Re-check the real screen every round: the game turns Save Mode back on by itself after 1 idle minute.
        // Bug 2026-12-22: a Save Mode unlock that never answered held this return (and so the transaction and
        // "world-boss-transaction-active" for farm commands) forever, even with World Boss switched off.
        // Once overdue, wait at most 15 s for the screen and carry on without it.
        const access = overdue
          ? await Promise.race([ensureWorldBossAccess(profile, 'world-boss-return').catch((error) => ({ success: false, reason: error?.message })),
            new Promise((resolve) => setTimeout(() => resolve({ success: false, reason: 'game-access-timeout' }), 15_000))])
          : await ensureWorldBossAccess(profile, 'world-boss-return');
        if (!access.success && !overdue) return pendingReturn(access.reason || 'game-access-failed');
      }
      // Bug 2026-12-17 09:00: job/range were only put back after reaching the farm spot, and the walk never started
      // (scene unreadable), so characters farmed in the PK map with the boss job and no range and died. Do them first.
      // User (2026-12-17): getting the old job back matters most. Restore it first, every return round, before walking.
      if (transaction.classRestored !== true && transaction.roomConfigured === true) {
        const configured = profile.automation?.worldBossConfig?.returnClassId || '';
        const returnClassId = configured || (profile.automation?.worldBossConfig?.bossClassId ? transaction.previousClassId || '' : '');
        if (!returnClassId) transaction.classRestored = true;
        else if (gameOk) {
          transaction.classRestoreAttempts = (transaction.classRestoreAttempts || 0) + 1;
          const switched = await switchWorldBossClass(profile, view, returnClassId, 'หลังออกจากบอส');
          if (switched?.success) transaction.classRestored = true;
          else { blocked = pendingReturn(`class-restore-unconfirmed (${transaction.classRestoreAttempts})`); if (blocked) return blocked; }
        }
        if (transaction.classRestored !== true) {
          worldBossStep(profile, 'error', `คืนอาชีพ ${returnClassId} ยังไม่สำเร็จ · จะเช็กและเปลี่ยนซ้ำทุก 20 วินาทีหลังกลับฟาร์ม`);
          recordEvent(profile, 'warning', `World Boss: คืนอาชีพ ${returnClassId} ยังไม่สำเร็จ · กำลังลองซ้ำ`);
          transaction.classRestored = true;
        }
        if (returnClassId) startWorldBossJobWatch(profile, returnClassId);
      }
      // Put the range back only if it was changed in the boss room (user rule: restore only what was changed).
      const range = transaction.rangeChanged !== true || !gameOk || (overdue && worldBossOff) ? { success: true } : await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossSetRange', rangeEnabled: transaction.rangeEnabled === true, rangeRadius: normalizeRangeRadius(transaction.rangeRadius) }, 7000).catch(() => null);
      if (!range?.success) { blocked = pendingReturn(range?.reason || 'farm-range-restore-unconfirmed'); if (blocked) return blocked; }
      if (range?.success) transaction.rangeChanged = false;
      // Stale transaction from an earlier run: no walking, no channel change (see ensureWorldBossController).
      const noWalk = overdue || transaction.skipWalk === true;
      if (transaction.returnPrepared !== true && !noWalk && gameOk) {
        const prepared = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossPrepareReturn' }, 5000).catch((error) => ({ success: false, reason: error.message }));
        if (!prepared?.success) return pendingReturn(prepared?.reason || 'world-boss-return-not-ready');
        autoDebugLog(profile, 'world-boss-return', `prepared: ${prepared.reason || 'ok'}`);
        transaction.returnPrepared = true;
        const config = profile.automation?.worldBossConfig || {};
        profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction } };
        await saveProfiles();
      }
      const nearOrigin = (state) => [state.mapKey, state.uiMapKey, state.sceneMapKey, state.uiMapName].some((value) => sameWorldBossMap(value, origin))
        && Math.abs(Number(state.x) - Number(origin.x)) <= 2 && Math.abs(Number(state.y) - Number(origin.y)) <= 2;
      const travel = noWalk || !gameOk ? { success: true } : await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmTravelStep', anchor: { ...origin, tolerance: 1 } }, 10_000).catch((error) => ({ success: false, reason: error.message }));
      if (!travel?.success && !travel?.deferred) blocked = pendingReturn(travel?.reason || 'return-to-origin-pending');
      if (blocked) return blocked;
      const readback = noWalk || !gameOk ? null : await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000).catch(() => null);
      if (!readback?.success && !noWalk) { blocked = pendingReturn('return-location-unavailable'); if (blocked) return blocked; }
      const state = readback?.state || {};
      if (!noWalk && !nearOrigin(state)) return pendingReturn('returning-to-origin');
      if (!noWalk && gameOk && origin.channel && (state.channel !== Number(origin.channel) || state.channelType !== (origin.channelType || 'normal'))
        && (transaction.channelAttempts || 0) < 3) {
        transaction.channelAttempts = (transaction.channelAttempts || 0) + 1;
        const channel = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'buffSelectChannel', channel: Number(origin.channel), channelType: origin.channelType || 'normal' }, 10_000).catch(() => null);
        if (!channel?.success) return pendingReturn(`return-channel-pending (${transaction.channelAttempts}/3)`);
      }
      if (!noWalk && gameOk) {
        const finalReadback = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmState' }, 5000).catch(() => null);
        if (!finalReadback?.success || finalReadback.state.lifeState !== 'alive' || !nearOrigin(finalReadback.state)) return pendingReturn('return-location-unconfirmed');
      }
      const farmConfig = transaction.farmConfig || {};
      const accessLease = worldBossAccessLeases.get(profile.id);
      if (accessLease) {
        const released = await accessLease.release().catch(() => ({ success: false }));
        if (!released.success) {
          // The lease is gone either way; let the background queue put Save Mode back if it should be on.
          if (dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
          blocked = pendingReturn(released.reason || 'screen-saver-restore-pending'); if (blocked) return blocked;
        }
        worldBossAccessLeases.delete(profile.id);
      }
      worldBossTransactions.delete(profile.id);
      const config = profile.automation?.worldBossConfig || {};
      profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, transaction: null } };
      await saveProfiles();
      if (transaction.returnPresetId && sharedFarmPresets.some((item) => item.id === transaction.returnPresetId)) {
        // Keep the farm point in step with the preset the character came back to.
        try { profile.automation = applyFarmPreset(profile.automation || {}, sharedFarmPresets, transaction.returnPresetId); await saveProfiles(); } catch {}
      }
      worldBossLog(profile, overdue ? `return gave up before reaching ${transaction.returnPresetName || origin.mapKey} ${origin.x},${origin.y}` : `returned to ${transaction.returnPresetName || origin.mapKey} ${origin.x},${origin.y}`);
      if (transaction.previousFarmEnabled) ensureAutoFarmController(profile).start(transaction.farmPoint || profile.automation?.farmPoint || origin, farmConfig);
      ensureAutoControlController(profile).setReady(true);
      syncBackgroundCanvases(); // canvas was shown for the walk back; normal hide rules again
      // The round is over: Save Mode follows the normal dashboard rules again.
      if (dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
      return { success: true, arrived: true, gaveUp: overdue === true && !worldBossOff };
    },
    report: (status) => {
      const prior = profile.automation?.worldBossConfig || {};
      const nextPersistent = { ...prior, enabled: status.enabled, transaction: status.transaction ?? prior.transaction ?? null,
        completedEventKey: status.completedEventKey ?? prior.completedEventKey ?? '', completedAt: status.completedAt ?? prior.completedAt ?? 0 };
      if (Object.hasOwn(status, 'transaction')) nextPersistent.transaction = status.transaction;
      if (Object.hasOwn(status, 'completedEventKey')) nextPersistent.completedEventKey = status.completedEventKey;
      nextPersistent.eventWasActive = status.eventWasActive ?? prior.eventWasActive ?? false;
      const persistSignature = JSON.stringify(nextPersistent);
      const roomKey = `${nextPersistent.transaction?.enteredRoom === true}|${nextPersistent.transaction?.stage || ''}`;
      if (roomKey !== worldBossCanvasRoomKeys.get(profile.id)) { worldBossCanvasRoomKeys.set(profile.id, roomKey); setTimeout(() => syncBackgroundCanvases(), 0); }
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
      else {
        await controller.stop();
        // The app-side hold must never outlive the controller's own transaction (user 2026-12-22: after
        // switching World Boss on and off outside boss time, farm return said world-boss-transaction-active).
        if (!controller.snapshot().transaction && !worldBossPreparations.has(profile.id) && worldBossTransactions.has(profile.id)) {
          worldBossTransactions.delete(profile.id);
          const lease = worldBossAccessLeases.get(profile.id);
          if (lease) { worldBossAccessLeases.delete(profile.id); void lease.release().catch(() => {}); }
          worldBossLog(profile, 'world boss off with no open transaction: dropped the leftover transaction hold');
          ensureAutoControlController(profile).setReady(true);
          syncBackgroundCanvases();
        }
      }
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

// Saved farm points use catalog map ids while the game reports its own key/name, so compare loosely
// (same rule as the farm controller) instead of with strict equality.
function sameWorldBossMap(value, origin) {
  const normalized = String(value || '').trim().toLocaleLowerCase();
  return Boolean(normalized) && [origin?.mapKey, origin?.mapName].some((target) => {
    const wanted = String(target || '').trim().toLocaleLowerCase();
    return Boolean(wanted) && (normalized === wanted || normalized.includes(wanted) || wanted.includes(normalized));
  });
}

// Accounts farming the same preset spot must not share a normal channel. Claims hold the channel an
// account settled on (or is moving to) so two accounts arriving together do not both move.
const farmChannelClaims = new Map();
function sameFarmSpot(a, b) {
  if (!a || !b) return false;
  const mapA = String(a.mapKey || '').trim().toLocaleLowerCase(); const mapB = String(b.mapKey || '').trim().toLocaleLowerCase();
  return Boolean(mapA) && mapA === mapB && Math.floor(Number(a.x)) === Math.floor(Number(b.x)) && Math.floor(Number(a.y)) === Math.floor(Number(b.y));
}
function chooseFarmChannel(profile, current) {
  if (current.channelType !== 'normal') { farmChannelClaims.delete(profile.id); return null; }
  const used = new Set();
  for (const other of profiles) {
    if (other.id === profile.id || !sameFarmSpot(other.automation?.farmPoint, current.point)) continue;
    const snapshot = autoFarmControllers.get(other.id)?.snapshot();
    if (!snapshot?.enabled) { farmChannelClaims.delete(other.id); continue; }
    const claim = farmChannelClaims.get(other.id);
    const channel = claim ?? (snapshot.channelType === 'normal' ? snapshot.channel : null);
    if (Number.isSafeInteger(channel)) used.add(channel);
  }
  const avoid = pkAvoidChannels.get(profile.id);
  if (avoid && avoid.until <= Date.now()) pkAvoidChannels.delete(profile.id);
  // Only a death in a normal channel blocks that normal channel; PK channel N is not normal channel N.
  else if (avoid && Number.isSafeInteger(avoid.channel) && (avoid.channelType || 'normal') === 'normal') used.add(avoid.channel);
  if (!used.has(current.channel)) { farmChannelClaims.set(profile.id, current.channel); return null; }
  // Least crowded free channel first (player counts from the game's channel list), then lowest number.
  const online = Array.isArray(current.channelOnline) ? current.channelOnline : [];
  const count = online.length || Math.max(current.channel, ...used) + 1;
  const candidates = [];
  for (let channel = 1; channel <= count; channel += 1) {
    if (used.has(channel) || channel === current.channel) continue;
    const players = Number(online[channel - 1]);
    candidates.push({ channel, players: Number.isFinite(players) ? players : Number.POSITIVE_INFINITY });
  }
  candidates.sort((a, b) => a.players - b.players || a.channel - b.channel);
  if (!candidates.length) return null;
  farmChannelClaims.set(profile.id, candidates[0].channel);
  return { channel: candidates[0].channel, channelType: 'normal' };
}

function ensureAutoFarmController(profile) {
  if (autoFarmControllers.has(profile.id)) return autoFarmControllers.get(profile.id);
  const controller = createAutoFarmController({
    chooseChannel: async (current) => chooseFarmChannel(profile, current),
    onWalkAuto: async (on) => {
      // On the farm map: let Auto fight while walking to the spot; crossing maps: hold it off again.
      if (on) farmTravelAutoSuppressed.delete(profile.id); else farmTravelAutoSuppressed.add(profile.id);
      // Walking on the farm map: the game drops Auto when the walk command lands; re-forcing it would stop the walk.
      // Hold re-enabling until the walk ends (onTraveling(false) releases it and switches Auto back on).
      autoControlControllers.get(profile.id)?.setHeld(on);
      autoControlControllers.get(profile.id)?.setDesired(effectiveGameAuto(profile));
      autoDebugLog(profile, 'farm', `walk Auto ${on ? 'on (farm map), auto re-enable held while walking' : 'held off'}`);
      const view = gameViews.get(profile.id);
      if (gameAutoDesired(profile) && !worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
        await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
      }
    },
    onTraveling: async (traveling) => {
      if (traveling && !farmTravelAccessLeases.has(profile.id)) {
        const access = await acquireDashboardGameAccess(profile, `farm-travel:${randomUUID()}`);
        if (!access.success) throw new Error(access.reason || 'game-access-failed');
        farmTravelAccessLeases.set(profile.id, access);
      }
      if (traveling && !farmTravelAutoSuppressed.has(profile.id)) {
        farmTravelAutoSuppressed.add(profile.id);
        autoControlControllers.get(profile.id)?.setDesired(effectiveGameAuto(profile));
        // Turn Auto off right away (not on the next Auto-sync tick) so the walk is not interrupted.
        const view = gameViews.get(profile.id);
        if (gameAutoDesired(profile) && !worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
          await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
        }
      }
      if (!traveling && autoControlControllers.get(profile.id)?.snapshot()?.held) {
        // Walk ended: release the hold; setHeld reconciles at once, so Auto comes back on now.
        autoControlControllers.get(profile.id).setHeld(false);
        autoDebugLog(profile, 'farm', 'walk ended, auto re-enable hold released');
      }
      if (!traveling && farmTravelAutoSuppressed.has(profile.id)) {
        farmTravelAutoSuppressed.delete(profile.id);
        autoControlControllers.get(profile.id)?.setDesired(effectiveGameAuto(profile));
        // Arrived (or stopped): switch Auto back on right away instead of waiting for the Auto-sync loop,
        // otherwise the character can stand at the farm spot without fighting back and die.
        const view = gameViews.get(profile.id);
        if (gameAutoDesired(profile) && !worldBossTransactions.has(profile.id) && view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
          await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch(() => {});
        }
      }
      if (!traveling && farmTravelAccessLeases.has(profile.id)) {
        const access = farmTravelAccessLeases.get(profile.id);
        farmTravelAccessLeases.delete(profile.id);
        // Do not throw here: this fails whenever the page is reloading, and a throw used to leave the farm
        // stuck in "stopping" or kill its loop. Dashboard maintenance puts Save Mode back later.
        const result = await access.release().catch((error) => ({ success: false, reason: error?.message }));
        if (!result.success) recordEvent(profile, 'warning', `คืน Save Mode หลังเดินกลับจุดฟามไม่สำเร็จ (จะคืนให้ภายหลัง) · ${result.reason || 'save-mode-restore-failed'}`);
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
      autoDebugLog(profile, 'farm', `${status.enabled ? 'on' : 'off'} ${status.phase} ${status.error || ''} @${status.position || '-'} target=${profile.automation?.farmPoint ? `${profile.automation.farmPoint.mapKey} ${profile.automation.farmPoint.x},${profile.automation.farmPoint.y}` : '-'}`);
      const live = accountStates.get(profile.id) || {};
      live.autoFarm = status;
      accountStates.set(profile.id, live);
      send('accounts:dashboard', dashboardAccountSnapshot(profile));
      const commandAccess = dashboardFarmAccessLeases.get(profile.id);
      if (commandAccess && (status.phase === 'AT_FARM' || status.phase === 'AT_FARM_CHANNEL_MISMATCH' || status.phase === 'ERROR' || status.phase === 'RECOVERING' || status.enabled === false)) {
        dashboardFarmAccessLeases.delete(profile.id);
        void commandAccess.release().then((released) => {
          if (!released.success) {
            dashboardAccessStates.set(profile.id, { accountId: profile.id, phase: 'error', error: released.reason || 'save-mode-restore-failed' });
            send('accounts:dashboard', dashboardAccountSnapshot(profile));
          }
        });
      }
      watchFarmStuckDead(profile, status);
      if (dashboardFarmOneShot.has(profile.id)) {
        if (status.phase === 'AT_FARM') {
          dashboardFarmOneShot.delete(profile.id);
          autoDebugLog(profile, 'farm', 'one-shot walk arrived: stopping walk-back, Auto on');
          setTimeout(() => {
            void (async () => {
              await autoFarmControllers.get(profile.id)?.stop();
              const autoResult = await applyGameAutoPreference(profile, true);
              autoDebugLog(profile, 'farm', `one-shot Auto on: ${autoResult.reason}`);
              if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
            })().catch((error) => autoDebugLog(profile, 'farm', `one-shot stop failed: ${error.message}`));
          }, 0);
        } else if (status.phase === 'RECOVERING') {
          // A one-time walk that failed ends here instead of retrying forever.
          dashboardFarmOneShot.delete(profile.id);
          setTimeout(() => { void autoFarmControllers.get(profile.id)?.stop(); }, 0);
        } else if (status.phase === 'ERROR' || status.enabled === false) dashboardFarmOneShot.delete(profile.id);
      }
      if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    },
  });
  autoFarmControllers.set(profile.id, controller);
  return controller;
}

function ensureFarmEffectsController(profile) {
  if (farmEffectsControllers.has(profile.id)) return farmEffectsControllers.get(profile.id);
  let lastDashLogKey = '';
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
    report: () => {
      // Dash diagnostics: log every change of Dash state/reason so a non-working Auto Dash can be traced.
      try {
        const snap = controller.snapshot();
        const dashKey = snap.dashEnabled ? `${snap.dashStatus}|${snap.dashError || ''}` : 'OFF';
        if (dashKey !== lastDashLogKey) {
          lastDashLogKey = dashKey;
          recordEvent(profile, snap.dashError ? 'warning' : 'info', `Auto Dash: ${snap.dashEnabled ? snap.dashStatus : 'ปิด'}${snap.dashError ? ` · ${snap.dashError}` : ''}`);
        }
      } catch { /* report during controller creation */ }
      if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
    },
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
    // User (2026-12-17): in the boss room Save Mode stays off but the canvas stays hidden; it is shown only during the center-click burst.
    void controller.setBackgrounded(suppressBackground && profile.id !== foregroundAccountId);
  }
  void syncWorldBossLowRender().catch(() => {});
  drawingPauseTimer ??= setInterval(syncBackgroundDrawing, 2000); // pages that opened or reloaded since
  syncBackgroundDrawing();
}

// User rule (2026-12-22): an account that is not on screen never draws its game, also while Save Mode is unlocked
// (reading storage/equipment, Quest/Daily/Arena, World Boss, walking to the farm). Hiding the canvas alone keeps the
// GPU busy. Kept apart from setBackgrounded, which the boss room turns off for a moment to be able to click.
const drawingPauseApplied = new Map(); // accountId -> { paused, generation }
let drawingPauseTimer = null;
function syncBackgroundDrawing() {
  const foregroundAccountId = !dashboardIsOpen ? (dashboardSelectedAccountId || (gameViewport ? visibleAccountId : null)) : null;
  const suppress = dashboardIsOpen || rendererOverlayOpen || Boolean(foregroundAccountId);
  for (const { id } of profiles) {
    const view = gameViews.get(id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())
      || !pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) { drawingPauseApplied.delete(id); continue; }
    const paused = suppress && id !== foregroundAccountId;
    const generation = pageGenerations.get(id) || 0;
    const applied = drawingPauseApplied.get(id);
    if (applied?.generation === generation ? applied.paused === paused : !paused) continue;
    const next = { paused, generation };
    drawingPauseApplied.set(id, next);
    // A failed request is forgotten, so the timer sends it again. A failed resume is remembered as still paused.
    const failed = () => { if (drawingPauseApplied.get(id) === next) drawingPauseApplied.set(id, { paused: !paused, generation }); };
    evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'setDrawingPaused', paused }, 5000)
      .then((result) => { if (!result?.success) failed(); }, failed);
  }
}

// Boss room accounts that are not on screen run the game at a low frame rate (user 2026-12-22: open boss
// screens lag the machine). The account whose tab is open always runs at full speed.
const WORLD_BOSS_BACKGROUND_FPS = 15;
const worldBossLowRenderApplied = new Map(); // accountId -> { enabled, generation }
let worldBossLowRenderTimer = null;
let worldBossLowRenderBusy = false;
// In the boss room the game must not drop into its own idle Save Mode (user 2026-12-22); the canvas stays
// hidden instead (background canvas rules). Idle Save Mode is set back to 1 minute after the round.
const worldBossIdleApplied = new Map(); // accountId -> { mode, generation }
async function syncWorldBossIdleSaver(profile, view) {
  const generation = pageGenerations.get(profile.id) || 0;
  const inBoss = worldBossTransactions.has(profile.id);
  const applied = worldBossIdleApplied.get(profile.id);
  if (!inBoss && (!applied || applied.mode !== 'never')) return;
  if (inBoss && applied?.mode === 'never' && applied.generation === generation) return;
  // Dungeon and the party tab own the idle setting while they apply.
  const keepOff = accountInDungeon(profile.id) || (partySyncViewOpen && partySyncConfig.members.includes(profile.id));
  const mode = inBoss || keepOff ? 'never' : '1';
  try {
    const result = await view.webContents.executeJavaScript(batterySaverIdleScript(mode), true);
    if (result?.success) {
      if (inBoss) worldBossIdleApplied.set(profile.id, { mode, generation }); else worldBossIdleApplied.delete(profile.id);
      if (result.changed) worldBossLog(profile, `game idle Save Mode ${mode === 'never' ? 'off (boss room)' : 'back to 1 minute'}`);
    }
  } catch {}
}
async function syncWorldBossLowRender() {
  if (worldBossLowRenderBusy) return;
  worldBossLowRenderBusy = true;
  try {
    const foregroundAccountId = !dashboardIsOpen ? (dashboardSelectedAccountId || (gameViewport ? visibleAccountId : null)) : null;
    for (const profile of profiles) {
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
        || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) { worldBossLowRenderApplied.delete(profile.id); continue; }
      await syncWorldBossIdleSaver(profile, view);
      const want = worldBossTransactions.has(profile.id) && profile.id !== foregroundAccountId;
      const generation = pageGenerations.get(profile.id) || 0;
      const applied = worldBossLowRenderApplied.get(profile.id);
      if (applied && applied.generation !== generation) { worldBossLowRenderApplied.delete(profile.id); if (!want) continue; }
      else if (!applied && !want) continue;
      else if (applied && applied.enabled === want) continue;
      try {
        const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossLowRender', enabled: want, fps: WORLD_BOSS_BACKGROUND_FPS }, 3000);
        // Remember the attempt even when it failed, so an unsupported game build is not retried every 2 s.
        worldBossLowRenderApplied.set(profile.id, { enabled: want, generation });
        worldBossLog(profile, want
          ? (result?.success ? `background low render on (${result.fps} fps)` : `background low render unavailable (${result?.reason || 'unknown'})`)
          : 'background low render off');
      } catch (error) { worldBossLog(profile, `background low render failed: ${error?.message || error}`); }
    }
  } finally { worldBossLowRenderBusy = false; }
}

function partitionFor(profile) {
  return `persist:lumivara-account-${profile.id}`;
}

// Writes cookies and page storage (logins) to disk now, so a forced exit during an update cannot lose them.
async function flushAccountSessions() {
  const sessions = [session.defaultSession, ...profiles.map((profile) => session.fromPartition(partitionFor(profile)))];
  await Promise.allSettled(sessions.flatMap((item) => [item.cookies.flushStore(), Promise.resolve(item.flushStorageData())]));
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

// While the app drags the Save Mode slider, the user's real mouse resting over the game sends
// its own mouse moves (no button held) into the page, which makes the slider drop the knob
// partway. A transparent view laid over the game view swallows real mouse input for the
// duration of the drag; debugger-dispatched events go straight to the game page.
let inputShieldView = null;
function showInputShield(view) {
  if (!windowRef || windowRef.isDestroyed?.() || !view || !view.getVisible()) return () => {};
  try {
    if (!inputShieldView || inputShieldView.webContents.isDestroyed()) {
      inputShieldView = new WebContentsView({ webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      inputShieldView.setBackgroundColor('#00000000');
      void inputShieldView.webContents.loadURL('data:text/html,<html><body style="margin:0;background:transparent;cursor:default"></body></html>').catch(() => {});
    }
    inputShieldView.setBounds(view.getBounds());
    windowRef.contentView.addChildView(inputShieldView); // (re)adding puts it on top
    inputShieldView.setVisible(true);
  } catch { return () => {}; }
  return () => {
    try {
      if (!inputShieldView || inputShieldView.webContents.isDestroyed()) return;
      inputShieldView.setVisible(false);
      windowRef?.contentView.removeChildView(inputShieldView);
    } catch { /* window closing */ }
  };
}

// One Save Mode swipe at a time across all accounts (user 2026-12-22: entering the boss room or opening
// several game screens at once left the tab unlock stuck). The ESC shortcut (fast) does not wait.
let saveModeSwipeChain = Promise.resolve();
function unlockScreenSaverWithDebugger(profile, stillCurrent = () => true, options = {}) {
  if (options.fast) return unlockScreenSaverWithDebuggerNow(profile, stillCurrent, options);
  const run = saveModeSwipeChain.then(() => unlockScreenSaverWithDebuggerNow(profile, stillCurrent, options));
  // A swipe that never settles must not hold every later swipe: the queue moves on after 8 s.
  saveModeSwipeChain = Promise.race([run, new Promise((resolve) => setTimeout(resolve, 8000))]).catch(() => {});
  return run;
}

async function unlockScreenSaverWithDebuggerNow(profile, stillCurrent = () => true, options = {}) {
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
  if (!options.fast && visibleAccountId === profile.id) {
    // Right after a tab switch the view is still being shown/resized; a drag measured before
    // the resize lands short of the slider end. Wait (max ~1s) for two equal bounds reads.
    let previous = '';
    for (let i = 0; i < 10; i += 1) {
      const bounds = JSON.stringify(view.getBounds());
      if (bounds === previous && view.getVisible()) break;
      previous = bounds;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
  }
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
  const hideInputShield = showInputShield(view);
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
    // Push the knob onto the very end of the track and hold there so the slider registers
    // a full swipe before the button is released.
    const trackEnd = Number(geometry.track?.right);
    const finalX = Number.isFinite(trackEnd) ? Math.min(width - 1, Math.max(endX, trackEnd - 1)) : endX;
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    if (finalX > lastX) {
      lastX = finalX;
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lastX, y, button: 'left', buttons: 1 });
    }
    await new Promise((resolve) => setTimeout(resolve, options.fast ? 32 : 150));
    if (!isCurrent()) return { success: false, reason: 'page-changed-during-command' };
    return { success: true, reason: 'save-mode-drag-dispatched' };
  } catch (error) {
    return { success: false, reason: error.message || 'save-mode-drag-failed' };
  } finally {
    if (pressed && !webContents.isDestroyed()) {
      await webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lastX, y, button: 'left', buttons: 0, clickCount: 1 }).catch(() => {});
    }
    hideInputShield();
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
  if (accountInDungeon(accountId)) return false;
  if (partySync?.isSynced(accountId)) return false;
  if (partySyncViewOpen && partySyncConfig.members.includes(accountId)) return false;
  return dashboardBaseWantedSave(accountId);
}

// Per-account option: when false, leaving this account's tab (or opening the
// dashboard) does not put it into Save Mode.
function saveModeOnTabSwitch(accountId) {
  return profiles.find((profile) => profile.id === accountId)?.automation?.saveModeOnTabSwitch !== false;
}

// Dungeon maps: no account ever goes into Save Mode there (background tabs hide their canvas instead).
const DUNGEON_MAP_PATTERN = /forgotten\s*depths|the\s*last\s*lantern/i;
function accountInDungeon(accountId) {
  return DUNGEON_MAP_PATTERN.test(String(dashboardData.get(accountId)?.location?.mapName || ''));
}
const dungeonPresence = new Map();
function watchDungeonPresence(profile) {
  const inside = accountInDungeon(profile.id);
  const previous = dungeonPresence.get(profile.id);
  if (previous === inside) return;
  dungeonPresence.set(profile.id, inside);
  if (inside && autoFarmControllers.get(profile.id)?.snapshot()?.enabled) {
    dashboardFarmOneShot.delete(profile.id);
    void autoFarmControllers.get(profile.id).stop();
    recordEvent(profile, 'warning', 'อยู่ในดันเจี้ยน: ปิดโหมดกลับจุดฟาม (ไม่ให้เดินออกจากดันเจี้ยน)');
  }
  if (previous === undefined && !inside) return;
  recordEvent(profile, 'info', inside ? 'อยู่ในดันเจี้ยน: ไม่เข้า Save Mode (ซ่อน canvas แทน)' : 'ออกจากดันเจี้ยน: กลับมาใช้ Save Mode ตามปกติ');
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed()) return;
  dashboardMaintenance?.request(profile.id, 'mode-sync');
  // The game's own idle Save Mode (1 minute) is turned off inside the dungeon too.
  const keepOff = inside || (partySyncViewOpen && partySyncConfig.members.includes(profile.id));
  void view.webContents.executeJavaScript(batterySaverIdleScript(keepOff ? 'never' : '1'), true).catch(() => {});
}

function dashboardBaseWantedSave(accountId) {
  if (accountInDungeon(accountId)) return false;
  // User 2026-12-22: an account in a World Boss round is never put (back) into Save Mode; its canvas is hidden
  // instead. Before this, a failed or renewed unlock in the room restored Save Mode because the dashboard was open.
  if (worldBossTransactions.has(accountId)) return false;
  if (partySync?.isSynced(accountId)) return false;
  // While the "ปาร์ตี้ sync" tab is shown, list accounts never go into Save Mode: their canvas is
  // hidden instead (background canvas suppression), so mirrored clicks are never blocked.
  if (partySyncViewOpen && partySyncConfig.members.includes(accountId)) return false;
  const wanted = dashboardMaintenanceDesiredSave.has(accountId) ? dashboardMaintenanceDesiredSave.get(accountId) : dashboardIsOpen;
  return wanted === true && saveModeOnTabSwitch(accountId);
}

function publishDashboardMaintenance(status) {
  dashboardMaintenanceStates.set(status.accountId, status);
  send('accounts:dashboard-maintenance', status);
  if (status.loginCheck || status.reason === 'storage-count-unavailable' || (status.status === 'complete' && status.task === 'storage-refresh')) {
    autoDebugLog(profiles.find((item) => item.id === status.accountId), 'storage', `${status.status} ${status.reason || ''} ${status.storage ?? ''}`.trim());
  }
}

// First storage read after a login: unlock with the app's normal swipe, then open storage with the game's own V key.
// User 2026-12-22: V costs 500 silver and may be pressed once per login, so it is never pressed again after that; later tries use
// the menu button in the page script. `opened` = storage is open because of this press, and the page script must close it.
async function openStorageAtLogin(profile, view, generation, signal) {
  const samePage = () => gameViews.get(profile.id) === view && !view.webContents.isDestroyed() && (pageGenerations.get(profile.id) || 0) === generation;
  const current = () => samePage() && !signal.aborted;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const readAccess = async () => {
    if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return null;
    const access = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'dashboardAccessState' }, 5000).catch(() => null);
    return access?.success ? access : null;
  };
  let access = await readAccess();
  if (!current()) return { success: false, reason: 'cancelled' };
  if (!access) return { success: false, reason: 'game-page-not-ready' };
  if (access.state?.screenSaver === true) {
    if (!dashboardIsOpen && visibleAccountId === profile.id) return { success: false, reason: 'account-in-use' }; // the tab unlocks itself
    const swiped = await unlockScreenSaverWithDebugger(profile, current);
    if (!swiped?.success) return { success: false, reason: swiped?.reason || 'save-mode-unlock-failed' };
    const deadline = Date.now() + 5000;
    do { await pause(200); access = await readAccess(); } while (current() && access?.state?.screenSaver !== false && Date.now() < deadline);
    if (!current()) return { success: false, reason: 'cancelled' };
    if (access?.state?.screenSaver !== false) return { success: false, reason: 'save-mode-unlock-unconfirmed' };
  }
  if (access.gameReady !== true) return { success: false, reason: 'game-not-ready' };
  // A Party Sync leader's keys are copied to every member, and a shortcut set to V would run instead of opening storage.
  if (dashboardStorageKeyUsed.has(profile.id) || partySync?.isSynced(profile.id) || Object.values(farmShortcutBindings).includes('V')) return { success: true, opened: false };
  const readPage = () => view.webContents.executeJavaScript(`(() => {
    const box = document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');
    const style = box ? getComputedStyle(box) : null;
    const active = document.activeElement;
    return { open: Boolean(box && !box.hidden && box.getAttribute('aria-hidden') !== 'true' && style.display !== 'none' && style.visibility !== 'hidden'),
      typing: Boolean(active && (active.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName))) };
  })()`, true).catch(() => null);
  const page = await readPage();
  if (!current()) return { success: false, reason: 'cancelled' };
  if (!page) return { success: false, reason: 'game-page-not-ready' };
  if (page.open) return { success: true, opened: false };
  if (page.typing) return { success: false, reason: 'player-typing' };
  dashboardStorageKeyUsed.add(profile.id);
  const key = { key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86 };
  try {
    await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: 'v', unmodifiedText: 'v', ...key });
    await pause(60);
  } finally {
    if (samePage()) await view.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...key }).catch(() => {});
  }
  // The silver is spent now, so a cancel no longer stops the read: it only takes a moment and must close the window again.
  const deadline = Date.now() + 5000;
  let opened = false;
  while (samePage() && !opened && Date.now() < deadline) { await pause(100); opened = (await readPage())?.open === true; }
  autoDebugLog(profile, 'storage-key', `V pressed ${new Date().toISOString()} opened=${opened}`);
  return { success: true, opened };
}

function createDashboardMaintenance() {
  dashboardMaintenance?.stop();
  dashboardMaintenance = createDashboardMaintenanceController({
    getAccounts: () => profiles.filter((profile) => !profile.gameOff),
    isEligible: async (profile, reason, { login = false } = {}) => {
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { eligible: false, reason: 'page-unavailable' };
      if (!isAllowedGameUrl(view.webContents.getURL()) || view.webContents.isLoadingMainFrame()) return { eligible: false, reason: 'page-not-ready' };
      const backgroundModeSync = reason === 'mode-sync' && dashboardBaseWantedSave(profile.id) === true
        && (dashboardIsOpen || dashboardSelectedAccountId !== profile.id)
        && !dashboardGameAccess?.isActive(profile.id) && !worldBossTransactions.has(profile.id)
        && !worldBossPreparations.has(profile.id) && !dashboardFarmPreflightInFlight.has(profile.id)
        && !dashboardFarmCommandInFlight.has(profile.id);
      if (dashboardAutomationBusy(profile.id, reason) && !backgroundModeSync) return { eligible: false, reason: 'automation-active' };
      const selectedUnlock = reason === 'mode-sync' && dashboardSelectedAccountId === profile.id && !dashboardWantedSave(profile.id);
      const visible = !dashboardIsOpen && visibleAccountId === profile.id;
      if (login && reason === 'storage-refresh') {
        if (dashboardStorageRefreshGeneration.get(profile.id) !== (pageGenerations.get(profile.id) || 0)) return { eligible: false, reason: 'not-in-game' };
        if (settingsInFlight.has(profile.id)) return { eligible: false, reason: 'game-settings-active' };
        // The login read also runs on the account being shown (it was just logged in there), but never swipes its Save Mode:
        // the tab's own unlock does that, and two swipes at once leave the slider stuck.
        if (visible && (selectedUnlockInFlight.has(profile.id) || dashboardData.get(profile.id)?.screenSaver === true)) return { eligible: false, reason: 'account-in-use' };
        return { eligible: true };
      }
      if (visible && !selectedUnlock) return { eligible: false, reason: 'account-in-use' };
      return { eligible: true };
    },
    runAccount: async (profile, { signal, reason, login = false }) => {
      if (dashboardFarmCommandInFlight.has(profile.id)) return { success: false, reason: 'automation-active' };
      const view = gameViews.get(profile.id);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'page-unavailable' };
      const generation = pageGenerations.get(profile.id) || 0;
      const token = ++dashboardOperationToken;
      let openedByKey = false;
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
        if (login && reason === 'storage-refresh') {
          const prepared = await openStorageAtLogin(profile, view, generation, signal);
          if (!prepared.success) return prepared;
          openedByKey = prepared.opened;
          if (signal.aborted && !openedByKey) return { success: false, reason: 'cancelled' };
        }
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript(reason, dashboardWantedSave(profile.id), token, openedByKey), true);
        if ((signal.aborted && !openedByKey) || view.webContents.isDestroyed() || gameViews.get(profile.id) !== view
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
          if (signal.aborted) dashboardMaintenance?.markStorageRead(profile.id); // cancelled after V was paid for, but the count was read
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
  // After a reset, steps of the old instance must not touch the reopened pages.
  const epoch = resetEpoch;
  const stale = () => epoch !== resetEpoch;
  dashboardGameAccess = createDashboardGameAccess({
    // Swipes wait their turn in saveModeSwipeChain (one account at a time). The unlock limit must cover that
    // wait: with 6 accounts entering the boss room together, 15 s ran out in the queue and the failure path
    // restored Save Mode on accounts that were about to be unlocked.
    stepTimeoutMs: { maintenance: 20_000, readState: 10_000, unlock: 90_000, restore: 20_000 },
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
      if (stale()) return { success: false, reason: 'app-reset' };
      const profile = profiles.find((item) => item.id === accountId);
      const view = gameViews.get(accountId);
      if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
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
      if (stale()) return { success: false, reason: 'app-reset' };
      const view = gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed()) return { success: false, reason: 'game-page-unavailable' };
      return unlockScreenSaverWithDebugger(profiles.find((item) => item.id === accountId) || { id: accountId });
    },
    restore: async (accountId, desiredSave) => {
      if (stale()) return { success: false, reason: 'app-reset' };
      const view = gameViews.get(accountId);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'game-page-unavailable' };
      const token = ++dashboardOperationToken;
      try {
        const raw = await view.webContents.executeJavaScript(dashboardMaintenanceScript('mode-sync', desiredSave, token), true);
        return raw?.success === true && raw.saveMode === desiredSave ? { success: true } : { success: false, reason: raw?.reason || 'save-mode-restore-not-confirmed' };
      } catch (error) { return { success: false, reason: error.message || 'save-mode-restore-not-confirmed' }; }
    },
    onStatus: (status) => {
      if (stale()) return;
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

// Quest / Daily / Arena (daily-tasks.cjs): one account at a time, each with its own Save Mode unlock.
const DAILY_TASK_TIMEOUT_MS = 200_000;
let dailyTasks = null;
let dailyTaskToken = 0;
function dailyTaskEligibility(profile) {
  const id = profile.id;
  if (profile.gameOff) return { eligible: false, reason: 'ปิดเกมของบัญชีนี้อยู่' };
  const view = partySyncView(id);
  if (!view || view.webContents.isCrashed()) return { eligible: false, reason: 'รอเปิดหน้าเกมของบัญชีนี้' };
  if (view.webContents.isLoadingMainFrame() || !pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) return { eligible: false, reason: 'รอเกมโหลด' };
  if (worldBossTransactions.has(id) || worldBossPreparations.has(id)) return { eligible: false, reason: 'รอ World Boss จบ' };
  if (accountInDungeon(id)) return { eligible: false, reason: 'รอออกจากดันเจี้ยน' };
  if (partySync?.isSynced(id)) return { eligible: false, reason: 'รอปิดปาร์ตี้ sync' };
  if (equipmentReads.has(id) || gearReads.has(id)) return { eligible: false, reason: 'รออ่านของสวมใส่' };
  if (mailClaims.has(id)) return { eligible: false, reason: 'รอรับของจากจดหมาย' };
  if (pkAccessReleases.has(id)) return { eligible: false, reason: 'รอหลบ PK เสร็จ' };
  if (dashboardFarmPreflightInFlight.has(id) || dashboardFarmCommandInFlight.has(id)) return { eligible: false, reason: 'รอคำสั่งกลับจุดฟาร์ม' };
  const buff = buffControllers.get(id)?.snapshot();
  if (buff?.enabled === true && buff.config?.characterRotationEnabled === true) return { eligible: false, reason: 'รอปิดบัพสลับตัวละคร' };
  return { eligible: true };
}
async function openDailyTaskSession(profile) {
  let access = null;
  const ensureUnlocked = async () => {
    // The game goes back into Save Mode by itself after an idle minute, also while the lease is held.
    if (access && await readLiveSaveMode(profile) === false) return;
    const held = access; access = null;
    if (held) await held.release().catch(() => {});
    const next = await acquireDashboardGameAccess(profile, `daily-tasks:${randomUUID()}`);
    if (!next.success) throw new Error(`ปลด Save Mode ไม่ได้ (${next.reason || 'unknown'})`);
    access = next;
  };
  const run = async (kind) => {
    const view = partySyncView(profile.id);
    if (!view) throw new Error('หน้าเกมถูกปิด');
    const token = ++dailyTaskToken;
    let timeout = null;
    try {
      return await Promise.race([
        view.webContents.executeJavaScript(dailyTaskScript(kind, token), true),
        new Promise((_resolve, reject) => { timeout = setTimeout(() => {
          if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraDailyTaskToken = null;').catch(() => {});
          reject(new Error('หน้าเกมไม่ตอบสนอง'));
        }, DAILY_TASK_TIMEOUT_MS); }),
      ]);
    } finally { clearTimeout(timeout); }
  };
  const close = async () => {
    const held = access; access = null;
    if (!held) return;
    const released = await held.release();
    if (!released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
  };
  return { ensureUnlocked, run, close };
}
function ensureDailyTasks() {
  if (dailyTasks) return dailyTasks;
  dailyTasks = createDailyTasksController({
    getAccounts: () => profiles,
    getTasks: (profile) => profile.automation?.dailyTasks || {},
    saveTask: async (profile, kind, patch) => {
      const tasks = profile.automation?.dailyTasks || {};
      profile.automation = { ...(profile.automation || {}), dailyTasks: { ...tasks, [kind]: { ...(tasks[kind] || {}), ...patch } } };
      await saveProfiles();
    },
    isEligible: async (profile) => dailyTaskEligibility(profile),
    openSession: openDailyTaskSession,
    onChange: (profile) => { if (profiles.includes(profile)) send('accounts:dashboard', dashboardAccountSnapshot(profile)); },
    log: recordEvent,
  });
  return dailyTasks;
}

async function unlockSelectedAccount(profile) {
  if (!profile || selectedUnlockInFlight.has(profile.id) || worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)) return;
  const selectedView = gameViews.get(profile.id);
  if (!selectedView || selectedView.webContents.isDestroyed() || selectedView.webContents.isLoadingMainFrame()
    || !isAllowedGameUrl(selectedView.webContents.getURL()) || !pageBridgeLifecycles.has(profile.id)) return;
  selectedUnlockInFlight.add(profile.id);
  const generation = pageGenerations.get(profile.id) || 0;
  try {
    // User's choice: let the tab settle ~1s after the click before swiping Save Mode open.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (dashboardIsOpen || dashboardSelectedAccountId !== profile.id || (pageGenerations.get(profile.id) || 0) !== generation) return;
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
    gameOff: profile.gameOff === true,
  };
}

// First time an account is in game, apply the ⚙ low-resource game settings once by itself
// (opens/closes the game's settings window). Marked done on the profile only after it worked,
// so a failed try is retried on the next entry (at most 3 tries in one app run).
const autoGameSettingsTries = new Map();
// Bumped when the auto-applied settings change, so accounts done before run once more
// (v2, 2026-12-16: target frame turned back on for World Boss).
const AUTO_GAME_SETTINGS_VERSION = 2;
async function autoApplyGameSettingsOnce(profile) {
  if (!profile || (profile.gameSettingsAutoAppliedAt && (Number(profile.gameSettingsAutoAppliedVersion) || 1) >= AUTO_GAME_SETTINGS_VERSION)) return;
  const tries = autoGameSettingsTries.get(profile.id) || 0;
  if (tries >= 3 || settingsInFlight.has(profile.id)) return;
  autoGameSettingsTries.set(profile.id, tries + 1);
  settingsInFlight.add(profile.id);
  try {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const view = gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) return;
    if (visibleAccountId !== profile.id) { autoGameSettingsTries.set(profile.id, tries); return; }
    // Opening the game's settings window mid World Boss or mid farm walk could block the room/walk UI:
    // skip without using up a try; the next entry into the game tries again.
    const farmPhase = autoFarmControllers.get(profile.id)?.snapshot();
    if (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id)
      || (farmPhase?.enabled === true && farmPhase.phase !== 'AT_FARM') || farmTravelAutoSuppressed.has(profile.id)) {
      autoGameSettingsTries.set(profile.id, tries);
      autoDebugLog(profile, 'game-settings', 'auto settings skipped: world boss or farm walk in progress');
      return;
    }
    const result = await view.webContents.executeJavaScript(autoLowResourceSettingsScript(), true);
    if (!result || typeof result !== 'object') throw new Error('no-result');
    if (result.error) {
      recordEvent(profile, 'warning', `ตั้งค่าเกมอัตโนมัติครั้งแรกไม่สำเร็จ: ${result.error} (จะลองใหม่ตอนเข้าเกมครั้งถัดไป)`);
      return;
    }
    const skipped = (result.missing?.length || 0) + (result.unsupported?.length || 0);
    recordEvent(profile, skipped ? 'warning' : 'info',
      `ตั้งค่าเกมอัตโนมัติครั้งแรก: เปลี่ยน ${result.changedCount} รายการ, ตรงอยู่แล้ว ${result.alreadySetCount} รายการ${skipped ? `, ข้าม ${skipped} รายการ` : ''}`);
    profile.gameSettingsAutoAppliedAt = new Date().toISOString();
    profile.gameSettingsAutoAppliedVersion = AUTO_GAME_SETTINGS_VERSION;
    await saveProfiles().catch(() => {});
  } catch (error) {
    recordEvent(profile, 'warning', `ตั้งค่าเกมอัตโนมัติครั้งแรกไม่สำเร็จ (${error?.message || 'unknown'})`);
  } finally {
    settingsInFlight.delete(profile.id);
  }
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
  if (identityRefreshInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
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

// Farm effects (Auto Dash, Canvas, range) wait for pageAvailable(), which only runs on did-finish-load.
// did-start-loading also fires for sub-frame loads, which marked the page unavailable with no
// matching finish event, leaving Auto Dash stuck on "รอหน้าเกม". Re-arm when the page is clearly up.
const farmEffectsRearmAt = new Map();
function rearmFarmEffects(profile) {
  const farmConfig = profile.automation?.farmConfig || {};
  const controller = farmEffectsControllers.get(profile.id)
    || (farmConfig.dashEnabled === true || farmConfig.canvasDisabled === true ? ensureFarmEffectsController(profile) : null);
  if (!controller || controller.snapshot().pageReady) return;
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  if (Date.now() - (farmEffectsRearmAt.get(profile.id) || 0) < 3000) return;
  farmEffectsRearmAt.set(profile.id, Date.now());
  recordEvent(profile, 'info', 'Farm effects: หน้าเกมพร้อมแล้ว เริ่ม Auto Dash/Canvas ใหม่');
  void controller.pageAvailable().catch(() => {});
}

// The storage read at login goes before the farm walk: once the walk starts, storage has to wait until it arrives.
// Held for at most 20 s after entering the game, so a storage read that keeps failing never stops the farm.
const FARM_WAITS_FOR_STORAGE_MS = 20_000;
function farmWaitsForLoginStorage(profile) {
  if (dashboardStorageRefreshGeneration.get(profile.id) !== (pageGenerations.get(profile.id) || 0)) return true; // not in game yet
  return dashboardMaintenance?.isLoginPending(profile.id) === true
    && Date.now() - (dashboardStorageLoginAt.get(profile.id) || 0) < FARM_WAITS_FOR_STORAGE_MS;
}

function resumeFarmAfterReload(profile) {
  if (!farmResumeAfterReload.has(profile.id)) return;
  const view = gameViews.get(profile.id);
  if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !isAllowedGameUrl(view.webContents.getURL())
    || !pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return;
  if (farmWaitsForLoginStorage(profile)) return;
  farmResumeAfterReload.delete(profile.id);
  const controller = autoFarmControllers.get(profile.id);
  if (!controller || controller.snapshot().enabled || !profile.automation?.farmPoint) return;
  if (worldBossTransactions.has(profile.id) || accountInDungeon(profile.id) || accountFollowsPartyLeader(profile.id)) return;
  const started = controller.start(profile.automation.farmPoint, profile.automation.farmConfig || {});
  // The stop from the reload may still be finishing: try again on the next 1 s round instead of giving up.
  if (started.reason === 'auto-farm-stopping') { farmResumeAfterReload.add(profile.id); return; }
  recordEvent(profile, started.success ? 'info' : 'warning', `หน้าเกมโหลดใหม่: เปิดโหมดกลับจุดฟามต่อ · ${started.reason}`);
}

// Background loop savings: nobody sees the account-tab HP/SP while the window is hidden or minimized,
// and a game page that already probed as ready only needs a re-check every PROBE_READY_RECHECK_MS.
const ACCOUNT_INFO_HIDDEN_MS = 5000;
const PROBE_READY_RECHECK_MS = 9000;
let accountInfoLastAt = 0;
const probeLastAt = new Map();
function windowIsSeen() {
  return Boolean(windowRef && !windowRef.isDestroyed() && windowRef.isVisible() && !windowRef.isMinimized());
}
function refreshAccountInfos() {
  const now = Date.now();
  const refreshInfo = windowIsSeen() || now - accountInfoLastAt >= ACCOUNT_INFO_HIDDEN_MS;
  if (refreshInfo) accountInfoLastAt = now;
  for (const profile of profiles) {
    if (refreshInfo) void refreshCharacter(profile);
    rearmFarmEffects(profile); watchDungeonPresence(profile); resumeFarmAfterReload(profile);
  }
}

function refreshCharacters() {
  const now = Date.now();
  for (const profile of profiles) {
    const view = gameViews.get(profile.id);
    if (!view || view.webContents.isLoadingMainFrame()) continue;
    const settled = accountReadiness.get(profile.id)?.game?.state === 'ready'
      && (pageGenerations.get(profile.id) || 0) === probeLastGeneration.get(profile.id);
    if (settled && now - (probeLastAt.get(profile.id) || 0) < PROBE_READY_RECHECK_MS) continue;
    probeLastAt.set(profile.id, now);
    probeLastGeneration.set(profile.id, pageGenerations.get(profile.id) || 0);
    void probeGamePage(profile, view);
  }
}
const probeLastGeneration = new Map();

async function loadProfiles() {
  profileStorePath = path.join(app.getPath('userData'), 'accounts.json');
  farmPresetStorePath = path.join(app.getPath('userData'), 'farm-presets.json');
  farmShortcutStorePath = path.join(app.getPath('userData'), 'farm-shortcuts.json');
  partySyncConfigPath = path.join(app.getPath('userData'), 'party-sync.json');
  try {
    const savedParty = JSON.parse(await fs.readFile(partySyncConfigPath, 'utf8'));
    partySyncConfig = normalizePartySyncConfig(savedParty, false);
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Party Sync list could not be read'); }
  try {
    const saved = JSON.parse(await fs.readFile(farmShortcutStorePath, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const validBinding = (_action, value) => isValidFarmShortcutBinding(value);
      const bindings = Object.fromEntries(Object.keys(FARM_SHORTCUT_DEFAULTS).map((action) => [action,
        validBinding(action, saved[action]) ? saved[action]
          : ['toggleGameAuto', 'togglePartySync', ...PASSIVE_SET_ACTIONS].includes(action) && saved[action] === undefined
            && !Object.values(saved).includes(FARM_SHORTCUT_DEFAULTS[action]) ? FARM_SHORTCUT_DEFAULTS[action] : '']));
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
  passiveStorePath = path.join(app.getPath('userData'), 'passive-sets.json');
  try {
    const saved = JSON.parse(await fs.readFile(passiveStorePath, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) passiveStore = saved;
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Passive sets could not be read'); }
  dashboardStorePath = path.join(app.getPath('userData'), 'dashboard-deaths.json');
  pkStorePath = path.join(app.getPath('userData'), 'pk-watch.json');
  statsRecorder = createStatsRecorder({ dir: path.join(app.getPath('userData'), 'stats'), fs });
  void statsRecorder.prune();
  junkLoot = createJunkLoot({ dir: path.join(app.getPath('userData'), 'junk'), fs, defaults: junkDefaultPrices, catalog: junkCatalog, maps: junkMaps });
  try {
    const savedPk = JSON.parse(await fs.readFile(pkStorePath, 'utf8'));
    const savedEntries = Array.isArray(savedPk.entries) ? savedPk.entries.filter((row) => row && typeof row.key === 'string' && typeof row.name === 'string').slice(0, 1000) : [];
    pkLedger = normalizePkLedger(savedEntries);
    if (pkLedger.length !== savedEntries.length || pkLedger.some((row, index) => row.name !== savedEntries[index]?.name)) void savePkLedger().catch(() => {});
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
  statsRecordEvent(profile, level, message);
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
    if (view.webContents.isLoadingMainFrame()) return { success: false, reason: 'page-loading' };
    if (!pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
    try {
      return await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountEntryState' }, 5000);
    } catch { return { success: false, reason: 'bridge-unavailable' }; }
  };
  publishAccountEntryStatus(profile, 'checking', '', 'กำลังตรวจสอบหน้าเกม');
  const result = await runAccountEntryFlow({
    readState,
    lastManualCharacterIndex: Number.isSafeInteger(profile.lastManualCharacterIndex) ? profile.lastManualCharacterIndex : null,
    canSelectCharacter: () => (resetEntryAccounts.has(profile.id) || (!worldBossTransactions.has(profile.id) && !worldBossPreparations.has(profile.id)))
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
  // In the game now, even if the user has already moved to another tab.
  if (result.success && result.reason !== 'selector-awaiting-manual-choice') resumeAfterReset(profile);
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (result.success && result.reason === 'selector-awaiting-manual-choice') {
    publishAccountEntryStatus(profile, 'manual-choice-needed', result.reason, 'หน้าเลือกตัวละครพร้อมแล้ว กรุณาเลือกตัวละครเองครั้งแรก');
  } else if (result.success && result.reason === 'already-in-game') {
    publishAccountEntryStatus(profile, 'already-in-game', result.reason, 'บัญชีนี้เข้าเกมอยู่แล้ว');
    void autoApplyGameSettingsOnce(profile);
  } else if (result.success) {
    publishAccountEntryStatus(profile, 'entered', result.reason, 'เข้าเกมแล้ว');
    void autoApplyGameSettingsOnce(profile);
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

// A page call still running when its page closes may never answer, which would hold up the queues shared by all
// accounts (storage read, Quest/Daily/Arena, equipment/mail). Such calls fail as soon as the page is gone.
function rejectPageCallsOnClose(contents) {
  const pending = new Set();
  const execute = contents.executeJavaScript.bind(contents);
  contents.executeJavaScript = (...args) => new Promise((resolve, reject) => {
    pending.add(reject);
    Promise.resolve().then(() => execute(...args)).then(resolve, reject).finally(() => pending.delete(reject));
  });
  contents.once('destroyed', () => {
    for (const reject of pending) reject(new Error('หน้าเกมถูกปิด'));
    pending.clear();
  });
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
  rejectPageCallsOnClose(view.webContents);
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

  // Only a new main-page document resets the account. did-start-loading also fires whenever an iframe
  // inside the game starts loading, which used to stop Auto Farm/buffs mid-walk, cancel commands
  // ("page changed") and leave the page "not ready" for dashboard commands.
  view.webContents.on('did-start-navigation', (details, legacyUrl, legacyInPlace, legacyMainFrame) => {
    const isMainFrame = details?.isMainFrame ?? legacyMainFrame;
    const isSameDocument = details?.isSameDocument ?? legacyInPlace;
    if (isMainFrame !== true || isSameDocument === true) return;
    view.webContents.send('accounts:farm-shortcut-bindings', {});
    partySync?.accountGone(profile.id);
    setTimeout(refreshPartyAutoDesired, 0);
    if (packetCaptureAccountId === profile.id) packetCaptureAccountId = null;
    pageGenerations.set(profile.id, (pageGenerations.get(profile.id) || 0) + 1);
    void releasePkAccess(profile.id);
    dropStaleAccessLeases(profile);
    pkRuntime.delete(profile.id);
    ensureAutoControlController(profile).setReady(false);
    farmMinimapFrames.delete(profile.id);
    farmEffectsControllers.get(profile.id)?.pageUnavailable();
    if (autoFarmControllers.get(profile.id)?.snapshot()?.enabled && !dashboardFarmOneShot.has(profile.id)) farmResumeAfterReload.add(profile.id);
    void autoFarmControllers.get(profile.id)?.stop()?.catch(() => {});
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
  view.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (code !== -3 && isMainFrame !== false) {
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
    // A newer page of this account (opened after a reset) owns the state below.
    if (gameViews.has(profile.id) && gameViews.get(profile.id) !== view) return;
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

// Game pages are not opened at app launch (opening one logs the character in). A page is
// opened the first time its account tab is selected.
function ensureGameView(profile) {
  if (!profile || profile.gameOff || !windowRef) return null;
  const existing = gameViews.get(profile.id);
  if (existing && !existing.webContents.isDestroyed()) return existing;
  recordEvent(profile, 'info', 'เปิดหน้าเกมจากการกดแท็บ');
  reportProfileState(profile, 'loading', 'กำลังโหลด');
  const view = makeGameView(profile);
  if (rendererOverlayOpen && view) view.setVisible(false);
  return view;
}

function applyViewport(viewport) {
  const { accountId, x, y, width, height } = viewport || {};
  const valid = profiles.some((profile) => profile.id === accountId && !profile.gameOff)
    && [x, y, width, height].every(Number.isFinite)
    && Math.abs(x) <= 100_000 && Math.abs(y) <= 100_000
    && width >= MIN_VIEW_WIDTH && height >= MIN_VIEW_HEIGHT
    && width <= 10_000 && height <= 10_000;
  const nextVisibleId = valid ? accountId : null;
  gameViewport = valid ? { x, y, width, height } : null;
  if (nextVisibleId && !dashboardIsOpen) ensureGameView(profiles.find((profile) => profile.id === nextVisibleId));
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
    // Do not open (and so log in) any game page yet; ensureGameView opens it on tab select.
    dashboardManagedSavers.add(profile.id);
    dashboardMaintenanceDesiredSave.set(profile.id, true);
    reportProfileState(profile, 'offline', 'ออฟไลน์ · รอกดแท็บเพื่อเข้าเกม');
  }
  createDashboardMaintenance();
  ensureDailyTasks().start();
  characterRefreshTimer = setInterval(refreshCharacters, CHARACTER_REFRESH_MS);
  const accountInfoTimer = setInterval(refreshAccountInfos, ACCOUNT_INFO_REFRESH_MS);
  const partyInfoTimer = setInterval(() => {
    if (!partySyncViewOpen) return;
    if (Date.now() - partyIdleSaverLastSweepAt > 5000) {
      partyIdleSaverLastSweepAt = Date.now();
      void applyPartyIdleSaver(true, true);
    }
    if (Date.now() - lanternLastSweepAt > 2000) {
      lanternLastSweepAt = Date.now();
      void syncLanternBoons();
    }
    for (const id of partySyncConfig.members) {
      const profile = profiles.find((item) => item.id === id);
      if (profile && gameViews.has(id)) void refreshCharacter(profile);
    }
  }, PARTY_INFO_REFRESH_MS);
  pollDashboard();
  const dashboardTimer = setInterval(pollDashboard, CHARACTER_REFRESH_MS);
  const pkFastScanTimer = setInterval(pkFastScan, PK_FAST_SCAN_MS);
  const statsTimer = setInterval(statsTick, STATS_TICK_MS);
  const statsRamTimer = setInterval(statsRamSample, STATS_RAM_MS);
  const junkTimer = setInterval(junkPoll, JUNK_POLL_MS);
  const passiveTimer = setInterval(() => { void passiveTick(); }, 1500);
  setTimeout(junkPoll, 20_000);
  windowRef.once('closed', () => { dailyTasks?.stop(); clearInterval(dashboardTimer); clearInterval(accountInfoTimer); clearInterval(partyInfoTimer); clearInterval(pkFastScanTimer); clearInterval(statsTimer); clearInterval(statsRamTimer); clearInterval(junkTimer); clearInterval(passiveTimer); void statsRecorder?.flush(); void junkLoot?.flush(); });
  createDrawerView();
  notifyAccounts();
}


let updateInProgress = false;
ipcMain.handle('app:get-version', () => app.getVersion());
ipcMain.handle('app:check-update', async (event) => {
  if (event.sender !== windowRef?.webContents || updateInProgress) return { status: 'busy' };
  updateInProgress = true;
  try {
    // Only an NSIS install carries app-update.yml; zip copies and dev runs can only point at the download page.
    const installed = app.isPackaged && process.platform === 'win32' && fsSync.existsSync(path.join(process.resourcesPath, 'app-update.yml'));
    if (!installed) {
      const result = await checkForUpdate(app.getVersion());
      if (result.status === 'available' || result.status === 'no-asset') {
        const choice = await dialog.showMessageBox(windowRef, {
          type: 'question', message: `มีเวอร์ชันใหม่ ${result.latest} (ปัจจุบัน ${app.getVersion()})`,
          detail: 'โปรแกรมนี้ลงแบบแตกไฟล์ zip จึงอัปเดตเองไม่ได้\nดาวน์โหลด Lumivara-Setup แล้วติดตั้งครั้งเดียว หลังจากนั้นกดอัปเดตได้ตามปกติ ข้อมูลบัญชีไม่หาย',
          buttons: ['เปิดหน้าดาวน์โหลด', 'ภายหลัง'], defaultId: 0, cancelId: 1,
        });
        if (choice.response === 0) await shell.openExternal(result.url);
      } else {
        await dialog.showMessageBox(windowRef, { type: 'info', message: result.status === 'current' ? `ใช้เวอร์ชันล่าสุดแล้ว (${app.getVersion()})` : 'ยังไม่พบเวอร์ชันใหม่', buttons: ['ตกลง'] });
      }
      return result;
    }
    const { autoUpdater } = require('electron-updater');
    const logFile = path.join(app.getPath('userData'), 'updater.log');
    const write = (level) => (message) => { fsSync.appendFile(logFile, `${new Date().toISOString()} ${level} ${message}\n`, () => {}); };
    autoUpdater.logger = { info: write('info'), warn: write('warn'), error: write('error'), debug: () => {} };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    const check = await autoUpdater.checkForUpdates();
    const latest = check?.updateInfo?.version;
    if (!latest || (compareVersions(latest, app.getVersion()) ?? 0) <= 0) {
      await dialog.showMessageBox(windowRef, { type: 'info', message: `ใช้เวอร์ชันล่าสุดแล้ว (${app.getVersion()})`, buttons: ['ตกลง'] });
      return { status: 'current' };
    }
    const notes = typeof check.updateInfo.releaseNotes === 'string' ? check.updateInfo.releaseNotes.replace(/<[^>]+>/g, '').slice(0, 1500) : '';
    const choice = await dialog.showMessageBox(windowRef, {
      type: 'question', message: `มีเวอร์ชันใหม่ ${latest} (ปัจจุบัน ${app.getVersion()})`,
      detail: `${notes}\n\nแอปจะปิด ติดตั้ง แล้วเปิดใหม่เอง ข้อมูลบัญชีไม่หาย`.trim(),
      buttons: ['อัปเดตเลย', 'ภายหลัง'], defaultId: 0, cancelId: 1,
    });
    if (choice.response !== 0) return { status: 'available', latest };
    const onProgress = (progress) => windowRef?.setProgressBar(Math.max(0, Math.min(1, (progress.percent || 0) / 100)));
    autoUpdater.on('download-progress', onProgress);
    windowRef?.setProgressBar(0);
    try {
      await autoUpdater.downloadUpdate();
    } finally {
      autoUpdater.removeListener('download-progress', onProgress);
      windowRef?.setProgressBar(-1);
    }
    await flushAccountSessions();
    // Release game leases now so before-quit does not hold the app open while the installer replaces its files.
    await Promise.allSettled([
      ...[...pkAccessReleases.keys()].map((accountId) => releasePkAccess(accountId)),
      ...[...worldBossAccessLeases.entries()].map(async ([accountId, lease]) => { worldBossAccessLeases.delete(accountId); await lease.release(); }),
    ]);
    waitingForPkLeasesBeforeQuit = true;
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return { status: 'installing', latest };
  } catch (error) {
    await dialog.showMessageBox(windowRef, { type: 'error', message: 'อัปเดตไม่สำเร็จ', detail: String(error?.message || error), buttons: ['ตกลง'] });
    return { status: 'error' };
  } finally {
    updateInProgress = false;
  }
});

// ---- Reset button: clear every stuck in-memory state without closing the program ----
// The window and the process stay. All game pages are closed, their controllers, locks and queues are dropped, the
// app's own page reloads, and the accounts that were open are opened again.
let resetInProgress = false;
let resetRestore = null;
// Accounts reopened by a reset. Their saved World Boss round must not block picking the character on the way in.
const resetEntryAccounts = new Set();
const resetFarmAccounts = new Set();
const settleWithin = (promises, ms) => Promise.race([Promise.allSettled(promises), new Promise((resolve) => setTimeout(resolve, ms))]);
// Called once the account is in the game again: farm mode that was on before the reset goes back on.
function resumeAfterReset(profile) {
  resetEntryAccounts.delete(profile.id);
  if (!resetFarmAccounts.delete(profile.id)) return;
  ensureAutoFarmController(profile);
  farmResumeAfterReload.add(profile.id);
}
ipcMain.handle('app:reset-restore', (event) => {
  if (event.sender !== windowRef?.webContents) return null;
  const pending = resetRestore;
  resetRestore = null;
  return pending;
});
async function resetRuntimeState() {
  resetEpoch += 1; // answers still on their way for the old pages are ignored from here on
  accountEntryGeneration += 1;
  activeEntryAccountId = null;
  dailyTasks?.stop(); dailyTasks = null;
  dashboardMaintenance?.stop();
  partySync = null;
  for (const watch of worldBossJobWatches.values()) clearInterval(watch.timer);
  // Pages are closing, so there is no Save Mode to hand back: drop the leases instead of waiting for them.
  for (const leases of [pkAccessReleases, worldBossAccessLeases, dashboardFarmAccessLeases, farmTravelAccessLeases]) leases.clear();
  for (const controller of worldBossControllers.values()) controller.dispose();
  for (const controller of autoControlControllers.values()) controller.dispose();
  for (const controller of buffControllers.values()) controller.stop();
  const stopping = [...autoFarmControllers.values(), ...farmEffectsControllers.values()]
    .map((controller) => Promise.resolve().then(() => controller.dispose()));
  const views = [...gameViews.values()];
  gameViews.clear();
  for (const view of views) {
    const contents = view.webContents;
    try { windowRef?.contentView.removeChildView(view); } catch { /* already removed */ }
    if (!contents || contents.isDestroyed()) continue;
    stopping.push(new Promise((resolve) => contents.once('destroyed', resolve)));
    contents.close();
  }
  await settleWithin(stopping, 2000);
  if (inputShieldView) { try { windowRef?.contentView.removeChildView(inputShieldView); } catch { /* not shown */ } }

  for (const profile of profiles) pageGenerations.set(profile.id, (pageGenerations.get(profile.id) || 0) + 1);
  for (const state of [
    worldBossControllers, autoControlControllers, buffControllers, autoFarmControllers, farmEffectsControllers,
    pkAccessReleases, worldBossAccessLeases, dashboardFarmAccessLeases, farmTravelAccessLeases,
    pageBridgeLifecycles, pageBridgeInstalls, accountStates, accountInfos, accountReadiness, accountEntryStatuses,
    worldBossTransactions, worldBossPreparations, worldBossPersistSignatures, worldBossToggleQueues, worldBossPlayerAuto,
    worldBossCanvasRoomKeys, worldBossJobWatches, worldBossLowRenderApplied, drawingPauseApplied, equipmentReads, gearReads, mailClaims,
    autoControlToggleGenerations, autoControlToggleInFlight, selectedUnlockInFlight, saveModeShortcutUnlockInFlight,
    dashboardFarmPreflightInFlight, dashboardFarmCommandInFlight, dashboardFarmMeterResetInFlight, dashboardFarmOneShot,
    farmResumeAfterReload, farmDeadSince, farmStuckReloadAt, farmTravelAutoSuppressed, farmChannelClaims, farmEffectsRearmAt,
    farmShortcutActionsInFlight, farmShortcutLastAtByAccount, farmMinimapFrames, partyMemberAutoOverride, partyIdleSaverApplied,
    pkRuntime, pkFarmDeaths, pkAvoidChannels, pkGuardRefreshAt, pkGuardRefreshCheck, pkGuardRefreshOffUntil,
    pkBuffItemsInFlight, pkBuffItemsLastCheck, pkFastScanInFlight, recentFoesByAccount,
    buffLogs, buffPointSessionBaselines, buffSurfaceByAccount, buffOverlayByAccount,
    settingsInFlight, identityRefreshInFlight, manualSlotPersistInFlight, marketSearchInFlight,
    dashboardAccessStates, dashboardData, dashboardErrors, dashboardPolls, dashboardMaintenanceStates,
    dashboardStorageRefreshGeneration, dashboardStorageLoginAt, dashboardStorageKeyUsed, dashboardMaintenanceDesiredSave, dashboardManagedSavers, backgroundSaveSyncRequestedAt,
    passiveInFlight, passivePushed, passiveEpochs,
    dungeonPresence, lanternStatus, autoGameSettingsTries, probeLastAt, probeLastGeneration,
  ]) state.clear();
  dashboardGameAccess = null;
  saveModeSwipeChain = Promise.resolve();
  worldBossLowRenderBusy = false;
  memoryTrimInFlight = null;
  equipmentReadChain = Promise.resolve();
  dungeonSetupInFlight = false;
  packetCaptureAccountId = null;
  visibleAccountId = null;
  gameViewport = null;
  farmMinimapPreviewAccountId = null;
  dashboardIsOpen = true;
  dashboardSelectedAccountId = null;
  drawerExpanded = false;
  rendererOverlayOpen = false;
  pkListOverlayOpen = false;
  partySyncViewOpen = false;
  selectionVersion += 1;
  // New profile objects: work left over from the old pages keeps the old ones and cannot change the settings any more.
  profiles = structuredClone(profiles);
  for (const profile of profiles) {
    dashboardManagedSavers.add(profile.id);
    dashboardMaintenanceDesiredSave.set(profile.id, true);
    reportProfileState(profile, 'offline', 'รีเซ็ตแอปแล้ว · ออฟไลน์');
  }
  createDashboardMaintenance();
  ensureDailyTasks().start();
}
ipcMain.handle('app:reset', async (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'ไม่ได้รับอนุญาต' };
  if (resetInProgress || updateInProgress) return { success: false, message: updateInProgress ? 'กำลังอัปเดตโปรแกรมอยู่' : 'กำลังรีเซ็ตอยู่' };
  resetInProgress = true;
  try {
    const open = profiles.filter((profile) => {
      if (profile.gameOff) return false;
      const view = gameViews.get(profile.id);
      return (view && !view.webContents.isDestroyed()) || resetEntryAccounts.has(profile.id);
    }).map((profile) => profile.id);
    // The account on screen goes last, so the user ends up back on it.
    const current = dashboardIsOpen ? null : visibleAccountId || dashboardSelectedAccountId;
    const accountIds = [...open.filter((id) => id !== current), ...open.filter((id) => id === current)];
    const farmIds = accountIds.filter((id) => farmResumeAfterReload.has(id) || resetFarmAccounts.has(id)
      || (autoFarmControllers.get(id)?.snapshot()?.enabled && !dashboardFarmOneShot.has(id)));
    // Accounts switched off keep "farm mode was on" for when they are switched on again.
    farmIds.push(...profiles.filter((profile) => profile.gameOff && resetFarmAccounts.has(profile.id)).map((profile) => profile.id));
    const dashboard = dashboardIsOpen;
    await settleWithin([flushAccountSessions()], 3000); // logins on disk before the pages close
    await resetRuntimeState();
    resetEntryAccounts.clear(); resetFarmAccounts.clear();
    for (const id of accountIds) resetEntryAccounts.add(id);
    for (const id of farmIds) resetFarmAccounts.add(id);
    resetRestore = { accountIds, dashboard };
    // The app's own pages start clean too; the main page then asks for resetRestore and reopens the accounts.
    if (drawerView && !drawerView.webContents.isDestroyed()) { updateDrawerBounds(); drawerView.webContents.reload(); }
    setImmediate(() => { if (windowRef && !windowRef.isDestroyed()) windowRef.webContents.reload(); });
    return { success: true };
  } catch (error) {
    console.warn('[App Lumivara] Reset failed:', error);
    return { success: false, message: `รีเซ็ตแอปไม่สำเร็จ: ${error.message}` };
  } finally { resetInProgress = false; }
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
const inventoryDir = () => path.join(app.getPath('userData'), 'inventory');
const savedSnapshot = async (characterName) => (await readAllSnapshots(inventoryDir())).find((item) => item.characterName.toLowerCase() === characterName.toLowerCase());
// One press of "ซิงก์ข้อมูล": storage + bag from Explorer, then worn gear and Preset marks from the game page if it is open.
ipcMain.handle('inventory:sync', async (event, accountId = null) => {
  if (event.sender !== windowRef?.webContents) return { success: false, results: [] };
  const targets = profiles.filter((profile) => profile.characterName && (!accountId || profile.id === accountId));
  const results = [];
  for (const profile of targets) {
    const result = { characterName: profile.characterName, ok: false };
    // User (2026-12-22): an account switched to Offline is not read, and its saved items are removed so old data does not mix in.
    if (profile.gameOff) {
      const sameName = (item) => item.characterName?.toLowerCase() === profile.characterName.toLowerCase();
      try { Object.assign(result, { ok: true, offline: true, cleared: !profiles.some((item) => !item.gameOff && sameName(item)) && await deleteSnapshot(inventoryDir(), profile.characterName) }); }
      catch (error) {
        Object.assign(result, { offline: true, error: String(error.message || error).slice(0, 80) });
        console.warn(`[inventory:sync] clearing ${profile.characterName} failed: ${result.error}`);
      }
      results.push(result);
      continue;
    }
    const onStep = (step) => { if (!event.sender.isDestroyed()) event.sender.send('inventory:sync-progress', { accountId: profile.id, step }); };
    let snapshot = null;
    onStep('explorer');
    try { snapshot = buildSnapshot(profile.characterName, await fetchCharacter(profile.characterName)); }
    catch (error) {
      result.error = String(error.message || error).slice(0, 80);
      console.warn(`[inventory:sync] Explorer read failed for ${profile.characterName}: ${result.error}`);
    }
    onStep('worn');
    // Saved inside the game-window queue, so another read of the same character cannot be overwritten in between.
    result.game = await queueGearRead(profile, async () => {
      if (!snapshot) return;
      try {
        const previous = await savedSnapshot(profile.characterName);
        for (const key of ['equipment', 'bagGear', 'bagReadAt']) if (previous?.[key]) snapshot[key] = previous[key];
        await writeSnapshot(inventoryDir(), snapshot);
        const count = (source) => snapshot.gear.filter((item) => item.source === source).length;
        Object.assign(result, { ok: true, gear: snapshot.gear.length, storage: count('storage'), bag: count('bag') + count('worn'), gearHidden: snapshot.gearHidden });
      } catch (error) {
        result.error = String(error.message || error).slice(0, 80);
        console.warn(`[inventory:sync] saving ${profile.characterName} failed: ${result.error}`);
      }
    }, onStep);
    results.push(result);
    if (targets.length > 1) await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  return { success: true, results };
});
ipcMain.handle('inventory:read-gear', async (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = profiles.find((item) => item.id === accountId);
  return profile ? queueGearRead(profile) : { success: false, message: 'ไม่พบบัญชีนี้' };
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
// Worn equipment, read from the game's own equipment window: unlock Save Mode if it is on, press E, read, close, lock again.
// One account at a time; opening the panel again while a read is running shares that read.
const equipmentReads = new Map(); // accountId -> promise
let equipmentReadChain = Promise.resolve();
const EQUIPMENT_READ_TIMEOUT_MS = 15_000;
const EQUIPMENT_READ_REASONS = {
  'save-mode-on': 'เกมกลับเข้า Save Mode ก่อนอ่านเสร็จ', 'equipment-window-missing': 'ตัวละครยังไม่เข้าเกม', 'equipment-window-not-opened': 'เปิดหน้าอุปกรณ์ในเกมไม่ได้',
  'equipment-not-ready': 'หน้าอุปกรณ์ในเกมยังไม่มีข้อมูล', cancelled: 'หน้าเกมไม่ตอบสนอง',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม', 'game-not-ready': 'ตัวละครยังไม่เข้าเกม',
};
function equipmentReadBlock(profile) {
  const id = profile.id;
  const view = partySyncView(id);
  if (!view || view.webContents.isCrashed()) return 'ยังไม่ได้เปิดหน้าเกมของบัญชีนี้';
  if (view.webContents.isLoadingMainFrame() || !pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) return 'เกมกำลังโหลด';
  if (worldBossTransactions.has(id) || worldBossPreparations.has(id)) return 'กำลังทำ World Boss';
  if (partySync?.isSynced(id)) return 'กำลังใช้ปาร์ตี้ sync';
  if (pkAccessReleases.has(id)) return 'กำลังหลบ PK';
  const farm = autoFarmControllers.get(id)?.snapshot();
  if (dashboardFarmPreflightInFlight.has(id) || dashboardFarmCommandInFlight.has(id) || farm?.stopping
    || (farm?.enabled && !['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(farm.phase))) return 'กำลังกลับจุดฟาร์ม';
  const buff = buffControllers.get(id)?.snapshot();
  if (buff?.enabled === true && buff.config?.characterRotationEnabled === true) return 'กำลังบัพสลับตัวละคร';
  if (dailyTasks && Object.values(dailyTasks.snapshot(profile)).some((task) => task.status === 'running')) return 'กำลังทำ Quest / Daily / Arena';
  if (passiveInFlight.has(id) || settingsInFlight.has(id) || marketSearchInFlight.has(id)) return 'กำลังทำคำสั่งอื่นในเกมอยู่';
  return '';
}
async function readEquipmentFromGame(profile) {
  const epoch = resetEpoch;
  const failed = (reason) => ({ success: false, message: EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120) });
  const blocked = equipmentReadBlock(profile);
  if (blocked) return failed(blocked);
  const access = await acquireDashboardGameAccess(profile, `equipment-read:${randomUUID()}`);
  if (!access.success) return failed(EQUIPMENT_READ_REASONS[access.reason] ? access.reason : `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})`);
  let timeout = null;
  try {
    const view = partySyncView(profile.id);
    if (!view || epoch !== resetEpoch) return failed('หน้าเกมถูกปิด');
    const raw = await Promise.race([
      view.webContents.executeJavaScript(equipmentReadScript(randomUUID()), true),
      new Promise((resolve) => { timeout = setTimeout(() => {
        if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraEquipmentReadToken = null;').catch(() => {});
        resolve({ success: false, reason: 'cancelled' });
      }, EQUIPMENT_READ_TIMEOUT_MS); }),
    ]);
    if (epoch !== resetEpoch) return failed('แอปถูกรีเซ็ต');
    if (!raw?.success) return failed(raw?.reason);
    const characterName = String(raw.characterName || profile.characterName || '').trim().slice(0, 48);
    if (!characterName) return failed('อ่านชื่อตัวละครไม่ได้');
    const equipment = normalizeEquipment(raw);
    // An empty read never replaces saved worn gear.
    if (equipment.items.length || !(await savedSnapshot(characterName))?.equipment?.items?.length) await saveGameGear(characterName, { equipment });
    return { success: true, snapshot: { characterName, equipment } };
  } catch (error) { return failed(error.message || error); }
  finally {
    clearTimeout(timeout);
    const released = await access.release().catch(() => null);
    if (epoch === resetEpoch && !released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
async function saveGameGear(characterName, patch) {
  const blank = { version: 1, characterName, classId: patch.equipment?.classId || '', level: 0, syncedAt: 0, gearHidden: false, gear: [] };
  await writeSnapshot(inventoryDir(), { ...(await savedSnapshot(characterName) || blank), ...patch });
}
// Worn gear (equipment window) and Preset marks (bag window) of one account, both in one Save Mode unlock.
// A window that fails or comes back empty keeps what was saved before and is reported in `warnings`.
const gearReads = new Set(); // account ids being read; holds back other in-game work like equipmentReads does
const BAG_READ_TIMEOUT_MS = 45_000;
const BAG_READ_REASONS = { 'bag-open-control-unavailable': 'ไม่พบปุ่มเปิดกระเป๋าในเกม', 'bag-window-not-opened': 'เปิดกระเป๋าในเกมไม่ได้', 'bag-window-closed': 'กระเป๋าถูกปิดก่อนอ่านเสร็จ' };
// Runs a page script that watches window[tokenName]; after the time limit the token is cleared, which makes the script stop.
async function runGameScript(profile, epoch, script, tokenName, timeoutMs) {
  const view = partySyncView(profile.id);
  if (!view || epoch !== resetEpoch) return { success: false, reason: 'หน้าเกมถูกปิด' };
  let timer = null;
  try {
    return await Promise.race([
      view.webContents.executeJavaScript(script, true),
      new Promise((resolve) => { timer = setTimeout(() => {
        if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript(`window.${tokenName} = null;`).catch((error) => console.warn(`[gear-read] could not cancel ${tokenName}:`, error.message));
        resolve({ success: false, reason: 'cancelled' });
      }, timeoutMs); }),
    ]);
  } catch (error) { return { success: false, reason: error.message || String(error) }; }
  finally { clearTimeout(timer); }
}
async function readGearFromGame(profile, onStep = () => {}) {
  const epoch = resetEpoch;
  const reasonText = (reason) => BAG_READ_REASONS[reason] || EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120);
  if (!partySyncView(profile.id)) return { success: false, skipped: true, message: 'ไม่ได้เปิดหน้าเกม' };
  const blocked = equipmentReadBlock(profile);
  if (blocked) return { success: false, message: blocked };
  const access = await acquireDashboardGameAccess(profile, `gear-read:${randomUUID()}`);
  if (!access.success) return { success: false, message: EQUIPMENT_READ_REASONS[access.reason] || `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})` };
  const run = (script, tokenName, timeoutMs) => runGameScript(profile, epoch, script, tokenName, timeoutMs);
  const warnings = [];
  const warn = (text) => { warnings.push(text); console.warn(`[gear-read] ${profile.characterName}: ${text}`); };
  const result = { success: false, characterName: '', worn: null, preset: null, bagGear: null, warnings };
  const nameOf = (raw) => String(raw.characterName || profile.characterName || '').trim().slice(0, 48);
  try {
    const worn = await run(equipmentReadScript(randomUUID()), '__lumivaraEquipmentReadToken', EQUIPMENT_READ_TIMEOUT_MS);
    if (epoch !== resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    if (!worn?.success) warn(`อ่านของสวมใส่ไม่ได้: ${reasonText(worn?.reason)}`);
    else {
      const equipment = normalizeEquipment(worn);
      if (!equipment.items.length) warn('อ่านของสวมใส่ได้ 0 ชิ้น ใช้ข้อมูลเดิม');
      else { result.characterName = nameOf(worn); await saveGameGear(result.characterName, { equipment }); result.worn = equipment.items.length; }
    }
    onStep('preset');
    const bag = await run(gearReadScript(randomUUID()), '__lumivaraGearReadToken', BAG_READ_TIMEOUT_MS);
    if (epoch !== resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    if (!bag?.success) warn(`อ่าน Preset ในกระเป๋าไม่ได้: ${reasonText(bag?.reason)}`);
    else {
      const bagGear = (Array.isArray(bag.items) ? bag.items : []).map(normalizeBagGear).filter(Boolean);
      if (!bagGear.length) warn('อ่านกระเป๋าในเกมได้ 0 ชิ้น ใช้ข้อมูลเดิม');
      else {
        if (!bag.complete) warn('อาจอ่านกระเป๋าไม่ครบทุกแถว');
        result.characterName = nameOf(bag); await saveGameGear(result.characterName, { bagGear, bagReadAt: Date.now(), bagComplete: bag.complete === true });
        result.bagGear = bagGear.length; result.bagComplete = bag.complete === true; result.preset = bagGear.filter((item) => item.preset).length;
      }
    }
    result.success = result.worn !== null || result.bagGear !== null;
    return result;
  } catch (error) {
    warn(`บันทึกของในเกมไม่สำเร็จ: ${String(error.message || error).slice(0, 120)}`);
    return result;
  } finally {
    const released = await access.release().catch((error) => { console.warn(`[gear-read] ${profile.characterName}: Save Mode release failed:`, error.message); return null; });
    if (epoch === resetEpoch && !released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
// `before` runs first in the same turn of the queue. Never rejects.
function queueGearRead(profile, before = async () => {}, onStep = undefined) {
  const reading = equipmentReadChain.then(async () => {
    await before();
    gearReads.add(profile.id);
    try { return await readGearFromGame(profile, onStep); } finally { gearReads.delete(profile.id); }
  }).catch((error) => {
    console.warn(`[gear-read] ${profile.characterName}:`, error);
    return { success: false, message: String(error.message || error).slice(0, 120) };
  });
  equipmentReadChain = reading;
  return reading;
}
ipcMain.handle('equipment:read', (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (equipmentReads.has(accountId)) return equipmentReads.get(accountId);
  const reading = equipmentReadChain.then(() => readEquipmentFromGame(profile))
    .catch((error) => ({ success: false, message: String(error.message || error).slice(0, 120) }))
    .finally(() => { if (equipmentReads.get(accountId) === reading) equipmentReads.delete(accountId); });
  equipmentReads.set(accountId, reading);
  equipmentReadChain = reading;
  return reading;
});
// Mailbox: one click claims everything once (mail-claim.cjs). Shares the equipment queue, so only one of these
// opens a game window at a time.
const mailClaims = new Map(); // accountId -> promise
const MAIL_CLAIM_TIMEOUT_MS = 40_000;
const MAIL_CLAIM_REASONS = {
  'save-mode-on': 'เกมกลับเข้า Save Mode ก่อนรับเสร็จ', 'mail-window-not-opened': 'เปิดหน้าจดหมายในเกมไม่ได้',
  'mail-claim-not-confirmed': 'กดรับแล้ว แต่ปุ่มยังกดได้อยู่ อาจรับไม่หมด (เช็กช่องกระเป๋า)', cancelled: 'หน้าเกมไม่ตอบสนอง',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม', 'game-not-ready': 'ตัวละครยังไม่เข้าเกม',
};
async function claimMailInGame(profile) {
  const epoch = resetEpoch;
  const failed = (reason) => ({ success: false, message: MAIL_CLAIM_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120) });
  const blocked = equipmentReadBlock(profile);
  if (blocked) return failed(blocked);
  const access = await acquireDashboardGameAccess(profile, `mail-claim:${randomUUID()}`);
  if (!access.success) return failed(MAIL_CLAIM_REASONS[access.reason] ? access.reason : `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})`);
  let timeout = null;
  try {
    const view = partySyncView(profile.id);
    if (!view || epoch !== resetEpoch) return failed('หน้าเกมถูกปิด');
    const result = await Promise.race([
      view.webContents.executeJavaScript(mailClaimScript(randomUUID()), true),
      new Promise((resolve) => { timeout = setTimeout(() => {
        if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraMailClaimToken = null;').catch(() => {});
        resolve({ success: false, reason: 'cancelled' });
      }, MAIL_CLAIM_TIMEOUT_MS); }),
    ]);
    if (epoch !== resetEpoch) return failed('แอปถูกรีเซ็ต');
    if (!result?.success) return failed(result?.reason);
    const message = result.claimed ? 'รับของทั้งหมดแล้ว' : 'ไม่มีของให้รับ';
    return result.closed ? { success: true, message } : failed(`${message} แต่ปิดหน้าจดหมายไม่ได้`);
  } catch (error) { return failed(error.message || error); }
  finally {
    clearTimeout(timeout);
    const released = await access.release().catch(() => null);
    if (epoch === resetEpoch && !released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
ipcMain.handle('accounts:claim-mail', (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (mailClaims.has(accountId)) return mailClaims.get(accountId);
  const claiming = equipmentReadChain.then(() => claimMailInGame(profile))
    .catch((error) => ({ success: false, message: String(error.message || error).slice(0, 120) }))
    .then((result) => {
      if (profiles.includes(profile)) {
        recordEvent(profile, result.success ? 'info' : 'warning', `จดหมาย: ${result.message}`);
        partySyncView(accountId)?.webContents.send('accounts:passive-toast', { text: `จดหมาย: ${result.message}`, error: !result.success });
      }
      return result;
    })
    .finally(() => { if (mailClaims.get(accountId) === claiming) mailClaims.delete(accountId); });
  mailClaims.set(accountId, claiming);
  equipmentReadChain = claiming;
  return claiming;
});
// Frame, empty-slot and class pictures of the worn-equipment panel: downloaded once from the game's site, then read from disk.
ipcMain.handle('equipment:assets', async (event, ids = []) => {
  if (event.sender !== windowRef?.webContents || !Array.isArray(ids)) return {};
  const dir = path.join(app.getPath('userData'), 'equipment-assets');
  const out = {};
  await Promise.all([...new Set(ids)].filter((id) => typeof id === 'string' && Object.hasOwn(EQUIPMENT_ASSETS, id)).map(async (id) => {
    const file = path.join(dir, EQUIPMENT_ASSETS[id].replaceAll('/', '_'));
    try {
      let bytes;
      try { bytes = await fs.readFile(file); } catch { bytes = await downloadEquipmentAsset(id); if (bytes) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file, bytes); } }
      if (bytes) out[id] = `data:image/webp;base64,${bytes.toString('base64')}`;
    } catch { /* picture unavailable; the panel has plain fallbacks */ }
  }));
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
// Categories the user changed by hand on the "จัดของ" page. The sorting itself runs in the renderer (triage-core.mjs).
let triageStore = null;
const triageChoices = () => (triageStore ||= createTriageStore(app.getPath('userData')));
ipcMain.handle('triage:choices', async (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, choices: {} };
  try { return { success: true, choices: await triageChoices().read() }; }
  catch (error) { console.warn(`[triage] reading choices failed: ${error.message || error}`); return { success: false, choices: {} }; }
});
ipcMain.handle('triage:save-choice', async (event, change) => {
  if (event.sender !== windowRef?.webContents) return { success: false };
  try { await triageChoices().save(change); return { success: true }; }
  catch (error) { console.warn(`[triage] saving a choice failed: ${error.message || error}`); return { success: false }; }
});
ipcMain.handle('triage:save-price', async (event, change) => {
  if (event.sender !== windowRef?.webContents) return { success: false };
  try { await triageChoices().savePrice(change); return { success: true }; }
  catch (error) { console.warn(`[triage] saving a price failed: ${error.message || error}`); return { success: false }; }
});
// Sells, salvages and lists the bag pieces the user confirmed, then reads the bag again: a piece counts as done when it has left the bag.
const BAG_ACTION_REASONS = {
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'bag-not-opened': 'เปิดกระเป๋าในเกมไม่ได้',
  'shop-not-available': 'เปิดร้าน Silver ไม่ได้', 'shop-basket-not-empty': 'ล้างรายการขายในร้านไม่ได้', 'shop-basket-mismatch': 'รายการในร้านไม่ตรงกับที่ยืนยัน จึงไม่ขาย', 'shop-sale-failed': 'ร้านไม่ยืนยันการขาย',
  'salvage-not-available': 'เปิดโหมดเลือกหลายชิ้นไม่ได้', 'salvage-count-mismatch': 'จำนวนที่จะย่อยไม่ตรงกับที่ยืนยัน จึงไม่ย่อย', 'salvage-confirm-missing': 'หน้าต่างยืนยันย่อยไม่ขึ้น',
  'market-not-available': 'เปิดตลาดไม่ได้', 'market-price-mismatch': 'ราคาในตลาดไม่ตรงกับที่ตั้งไว้ จึงไม่ลงขาย', 'market-confirm-missing': 'หน้าต่างยืนยันลงตลาดไม่ขึ้น', 'market-confirm-failed': 'กดยืนยันลงตลาดไม่ติด', 'market-no-answer': 'ตลาดไม่ตอบกลับ จึงหยุดลงขาย',
};
async function runBagActions(profile, jobs, facts) {
  const epoch = resetEpoch;
  const reasonText = (reason) => BAG_ACTION_REASONS[reason] || EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 160);
  const blocked = equipmentReadBlock(profile);
  if (blocked) return { success: false, message: blocked };
  const access = await acquireDashboardGameAccess(profile, `bag-actions:${randomUUID()}`);
  if (!access.success) return { success: false, message: EQUIPMENT_READ_REASONS[access.reason] || `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})` };
  try {
    const result = await runGameScript(profile, epoch, bagActionScript(randomUUID(), jobs), '__lumivaraBagActionToken', actionTimeoutMs(jobs));
    if (epoch !== resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    const notes = (result?.notes || []).map(reasonText);
    if (!result?.success) notes.push(reasonText(result?.reason));
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const bag = await runGameScript(profile, epoch, gearReadScript(randomUUID()), '__lumivaraGearReadToken', BAG_READ_TIMEOUT_MS);
    if (epoch !== resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    const read = bag?.success && bag.complete === true && Array.isArray(bag.items);
    if (!read) return { success: false, unverified: true, notes, message: 'ทำแล้วแต่อ่านกระเป๋าซ้ำไม่ครบ จึงยังนับผลไม่ได้ ให้อ่านกระเป๋าใหม่', skipped: result?.skipped || [] };
    const bagGear = bag.items.map(normalizeBagGear).filter(Boolean);
    const characterName = String(bag.characterName || profile.characterName || '').trim().slice(0, 48);
    await saveGameGear(characterName, { bagGear, bagReadAt: Date.now(), bagComplete: true });
    const left = new Set(bag.items.map((item) => item.id));
    // Without the script's own list (it timed out) every confirmed piece is checked.
    const tried = result?.tried || Object.entries(jobs).flatMap(([action, entries]) => entries.map((entry) => ({ action, id: entry.id })));
    const done = tried.filter((entry) => !left.has(entry.id));
    if (done.length) await triageChoices().logDone(characterName, done.map((entry) => ({ ...facts.get(entry.id), ...jobs[entry.action].find((item) => item.id === entry.id), ...entry }))).catch((error) => console.warn(`[triage] saving the result failed: ${error.message || error}`));
    return { success: true, done, failed: tried.filter((entry) => left.has(entry.id)).length, skipped: result?.skipped || [], notes };
  } finally {
    const released = await access.release().catch(() => null);
    if (epoch === resetEpoch && !released?.success && dashboardBaseWantedSave(profile.id)) dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
ipcMain.handle('triage:run', (event, accountId, raw) => {
  if (event.sender !== windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = profiles.find((item) => item.id === accountId); const jobs = normalizeJobs(raw);
  if (!profile || !jobs) return { success: false, message: profile ? 'รายการไม่ถูกต้อง' : 'ไม่พบบัญชีนี้' };
  const facts = new Map(Object.keys(jobs).flatMap((action) => raw[action] || []).map((entry) => [String(entry?.id), { auto: entry?.auto, item: entry?.item }])); // only for the history file
  // Same queue as the gear reads: one account's game windows are used at a time.
  const running = equipmentReadChain.then(async () => {
    gearReads.add(profile.id);
    try { return await runBagActions(profile, jobs, facts); } finally { gearReads.delete(profile.id); }
  }).catch((error) => ({ success: false, message: String(error.message || error).slice(0, 160) })).then((result) => {
    const count = (action) => (result.done || []).filter((entry) => entry.action === action).length;
    recordEvent(profile, result.success ? 'info' : 'warning', result.success ? `จัดของ: ขายร้าน ${count('shop')} ย่อย ${count('salvage')} ลงตลาด ${count('market')}${result.notes?.length ? ` · ${result.notes.join(' · ')}` : ''}` : `จัดของ: ${result.message}`);
    return result;
  });
  equipmentReadChain = running;
  return running;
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
  // User rule (2026-12-16): F / the Auto toggle must always work, World Boss included. During a World Boss run
  // the player's choice is applied to the game straight away and World Boss stops forcing Auto on.
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) {
    setGameAutoDesired(profile, enabled);
    worldBossPlayerAuto.set(accountId, enabled);
    await saveProfiles().catch(() => {});
    const view = gameViews.get(accountId);
    let applied = null;
    if (view && !view.webContents.isDestroyed() && view.webContents.debugger.isAttached()) {
      applied = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'farmSetAuto' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    }
    worldBossStep(profile, 'info', `ผู้เล่นกด ${enabled ? 'เปิด' : 'ปิด'} Auto ระหว่าง World Boss · ${applied?.success ? 'ใช้แล้ว' : `ส่งไม่สำเร็จ (${applied?.reason || 'game-page-unavailable'})`}`);
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: applied?.success === true, reason: applied?.success ? 'game-auto-synced' : (applied?.reason || 'game-page-not-ready'), enabled: gameAutoDesired(profile) };
  }
  // Party Sync member: F still works (user rule 2026-12-16). The member's own choice wins until the leader toggles Auto or Sync changes.
  if (accountFollowsPartyLeader(accountId)) partyMemberAutoOverride.set(accountId, enabled);
  // The player's own toggle wins over the walk-back hold (Auto off while walking to the farm spot).
  farmTravelAutoSuppressed.delete(accountId);
  autoControlToggleInFlight.add(accountId);
  try {
  const generation = (autoControlToggleGenerations.get(accountId) || 0) + 1;
  autoControlToggleGenerations.set(accountId, generation);
  const previous = gameAutoDesired(profile);
  setGameAutoDesired(profile, enabled);
  const controller = ensureAutoControlController(profile);
  controller.setDesired(effectiveGameAuto(profile));
  if (partySync?.isLeader(accountId)) refreshPartyAutoDesired();
  if (['enabled', 'stopping'].some((key) => buffControllers.get(accountId)?.snapshot()?.[key])) {
    buffControllers.get(accountId)?.stop();
  }
  send('accounts:dashboard', dashboardAccountSnapshot(profile));
  try {
    await saveProfiles();
    const applied = await waitForGameAutoPolicy(profile, effectiveGameAuto(profile));
    const gameAuto = { desired: gameAutoDesired(profile), ...controller.snapshot() };
    if (!applied.success && applied.reason !== 'game-page-not-ready') {
      return { success: false, reason: 'game-auto-not-applied', detail: applied.reason, enabled: gameAutoDesired(profile), gameAuto };
    }
    return { success: true, reason: applied.success ? 'game-auto-synced' : 'preference-saved-waiting-for-game', enabled: gameAutoDesired(profile), gameAuto };
  } catch (error) {
    if (autoControlToggleGenerations.get(accountId) === generation) {
      setGameAutoDesired(profile, previous);
      controller.setDesired(effectiveGameAuto(profile));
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
ipcMain.handle('accounts:set-daily-task', async (event, accountId, kind, enabled) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean' || !DAILY_TASK_KINDS.includes(kind)) return { success: false, reason: 'invalid-daily-task' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  try { await ensureDailyTasks().setEnabled(profile, kind, enabled); }
  catch (error) { return { success: false, reason: error?.message || 'daily-task-save-failed' }; }
  return { success: true, dailyTasks: ensureDailyTasks().snapshot(profile) };
});
// Other players shown (cheap look) or hidden: the game keeps the choice itself, so nothing is saved on the profile.
ipcMain.handle('accounts:set-player-display', async (event, accountId, shown) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof shown !== 'boolean') return { success: false, reason: 'invalid-player-display' };
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !isAllowedGameUrl(view.webContents.getURL())) return { success: false, reason: 'หน้าเกมยังไม่พร้อม' };
  try {
    const result = await view.webContents.executeJavaScript(playerDisplayScript(shown), true);
    if (!result?.success) return { success: false, reason: result?.reason || 'ตั้งค่าไม่สำเร็จ' };
    const data = dashboardData.get(accountId);
    if (data) dashboardData.set(accountId, { ...data, playerDisplay: result.value });
    recordEvent(profile, 'info', `ผู้เล่นคนอื่น: ${shown ? 'แสดงแบบประหยัด' : 'ซ่อน'}`);
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: true, value: result.value };
  } catch (error) { return { success: false, reason: error?.message || 'ตั้งค่าไม่สำเร็จ' }; }
});
ipcMain.handle('accounts:set-pk-enabled', async (event, accountId, enabled) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof enabled !== 'boolean') return { success: false, reason: 'invalid-pk-preference' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, reason: 'account-unavailable' };
  if (enabled && ['enabled', 'stopping'].some((key) => buffControllers.get(accountId)?.snapshot()?.[key])) return { success: false, reason: 'buff-controller-active' };
  const existing = profile.automation?.pkWatch || {};
  profile.automation = { ...(profile.automation || {}), pkWatch: { ...existing, enabled } };
  await releasePkAccess(accountId); pkRuntime.delete(accountId);
  await saveProfiles();
  recordEvent(profile, 'info', `PK: ${enabled ? 'เปิด' : 'ปิด'}การสลับอาชีพจาก Dashboard`);
  const pkWatch = pkWatchDashboardState(profile);
  send('accounts:dashboard', dashboardAccountSnapshot(profile));
  return { success: true, pkWatch };
});
ipcMain.handle('accounts:dashboard-farm-meter-reset', async (event, accountId) => {
  if (event.sender !== windowRef?.webContents) return { accountId, success: false, reason: 'unauthorized-dashboard-command' };
  if (typeof accountId !== 'string' || !accountId) return { accountId, success: false, reason: 'account-unavailable' };
  const profile = profiles.find((item) => item.id === accountId);
  // Junk counting restarts from 0 on every reset press, even when the game's own meter cannot be found or reset.
  if (profile?.characterName) junkLoot?.resetSession(profile.characterName);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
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
  if (presetId && presetId !== ACCOUNT_FARM_POINT_ID && !sharedFarmPresets.some((item) => item.id === presetId)) return { success: false, reason: 'farm-preset-not-found' };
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
// ---- Passive sets: three for each game Preset of a character + job, one shortcut key per set (rules in passive-sets.cjs) ----
let passiveStorePath = '';
let passiveStore = {}; // { accountId: { 'name|classId': record } }
let passiveSaveChain = Promise.resolve();
const passiveInFlight = new Set();
const passivePushed = new Map(); // accountId -> last snapshot sent to the drawer
const passiveEpochs = new Map(); // bumped by every switch, so a read started before it is not used
const passiveKey = (state) => `${state.name}|${state.classId}`;
const PASSIVE_REASONS = {
  'passive-state-unavailable': 'ยังอ่าน passive จากเกมไม่ได้ เข้าเกมหรือโหลดหน้าใหม่ก่อน', 'bridge-unavailable': 'ยังเชื่อมกับหน้าเกมไม่ได้',
  'passive-class-changed': 'อาชีพเปลี่ยนระหว่างสลับ ลองกดใหม่', 'passives-not-confirmed': 'ส่งแล้วแต่เกมยังไม่เปลี่ยน', 'game-socket-unavailable': 'เกมหลุดการเชื่อมต่อ',
};
function savePassiveStore() {
  const text = JSON.stringify(passiveStore, null, 2);
  passiveSaveChain = passiveSaveChain.then(() => fs.writeFile(passiveStorePath, text))
    .catch((error) => console.warn('[App Lumivara] Passive sets could not be saved:', error.message));
  return passiveSaveChain;
}
function passiveRecord(accountId, state) {
  const records = Object.hasOwn(passiveStore, accountId) ? passiveStore[accountId] : (passiveStore[accountId] = {});
  const key = passiveKey(state);
  records[key] = passiveSets.normalizeRecord(Object.hasOwn(records, key) ? records[key] : null);
  return records[key];
}
async function readPassiveState(accountId) {
  const view = partySyncView(accountId);
  if (!view || view.webContents.isLoadingMainFrame() || !pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return null;
  const read = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'passiveState' }, 5000).catch(() => null);
  return read?.success ? read.state : null;
}
function passiveSnapshot(accountId, state) {
  if (!state) return { accountId, available: false };
  const record = passiveRecord(accountId, state);
  return { accountId, available: true, key: passiveKey(state), name: state.name, classId: state.classId, preset: state.preset,
    current: passiveSets.cleanSet(state.loadout), presets: record.presets.map(({ sets, active }) => ({ sets, active })), shortcuts: PASSIVE_SET_ACTIONS.map((action) => farmShortcutBindings[action] || ''),
    choices: Object.keys(passiveSets.catalog.passives).filter((id) => passiveSets.canWear(id, state)) };
}
function pushPassives(accountId, state) {
  const snapshot = passiveSnapshot(accountId, state);
  const text = JSON.stringify(snapshot);
  if (accountId === visibleAccountId && passivePushed.get(accountId) !== text) { passivePushed.set(accountId, text); sendDrawer('drawer:passives', snapshot); }
  return snapshot;
}
// Reads the game and lets the sets follow a Preset switch or a change made in the game's own window.
async function refreshPassives(accountId) {
  const epoch = passiveEpochs.get(accountId) || 0;
  const state = await readPassiveState(accountId);
  if (passiveInFlight.has(accountId) || (passiveEpochs.get(accountId) || 0) !== epoch) return null;
  // Right after a change the packets may still be arriving, so the sets are only updated once it has settled.
  if (state?.settled && passiveSets.syncRecord(passiveRecord(accountId, state), state)) void savePassiveStore();
  return pushPassives(accountId, state);
}
let passiveTickBusy = false;
let passiveTickAccount = null;
async function passiveTick() {
  const accountId = visibleAccountId;
  if (!accountId || passiveTickBusy || passiveInFlight.has(accountId)) return;
  passiveTickBusy = true;
  // Another account came to the front: send its state again even when it has not changed.
  if (passiveTickAccount !== accountId) { passiveTickAccount = accountId; passivePushed.clear(); }
  try { await refreshPassives(accountId); } catch { /* page busy; next tick */ } finally { passiveTickBusy = false; }
}
// Wears one set (0-2) of the Preset in use; the shortcut keys give no expected job or Preset.
async function applyPassiveSet(profile, target, expectedKey = '', expectedPreset = null) {
  const accountId = profile.id;
  if (passiveInFlight.has(accountId)) return { success: false, message: 'กำลังเปลี่ยน passive อยู่' };
  passiveInFlight.add(accountId);
  const finish = (success, message) => {
    recordEvent(profile, success ? 'info' : 'warning', `Passive: ${message}`);
    const view = partySyncView(accountId);
    if (view) view.webContents.send('accounts:passive-toast', { text: message, error: !success });
    return { success, message };
  };
  try {
    const view = partySyncView(accountId);
    const state = await readPassiveState(accountId);
    if (!view || !state) return finish(false, PASSIVE_REASONS['passive-state-unavailable']);
    if (expectedKey && expectedKey !== passiveKey(state)) return finish(false, PASSIVE_REASONS['passive-class-changed']);
    if (expectedPreset !== null && expectedPreset !== state.preset) return finish(false, `ในเกมใช้ Preset ${state.preset + 1} อยู่ สลับ Preset ในเกมก่อน`);
    const record = passiveRecord(accountId, state);
    if (state.settled && passiveSets.syncRecord(record, state)) void savePassiveStore();
    const sets = record.presets[state.preset].sets;
    const label = (set) => `Preset ${state.preset + 1} · Set ${set + 1}`;
    const skills = passiveSets.wearable(sets[target], state);
    if (!skills.length) return finish(false, `${label(target)} ยังไม่มี passive ที่ใส่ได้ ตั้งในแผง Passive ก่อน`);
    if (passiveSets.sameSet(skills, passiveSets.cleanSet(state.loadout))) {
      record.presets[state.preset].active = target;
      void savePassiveStore();
      pushPassives(accountId, state);
      return finish(true, `${label(target)} ใช้อยู่แล้ว`);
    }
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'passiveApply', skills, classId: state.classId }, 6000)
      .catch((error) => ({ success: false, reason: error.message }));
    if (!result.success) return finish(false, `เปลี่ยนเป็น ${label(target)} ไม่สำเร็จ · ${PASSIVE_REASONS[result.reason] || result.reason || 'ไม่ทราบสาเหตุ'}`);
    // The Preset can be switched in the game while waiting; then the next read sorts it out.
    if (result.state.preset === state.preset) {
      Object.assign(passiveRecord(accountId, result.state).presets[state.preset], { active: target, current: [...skills] });
      void savePassiveStore();
    }
    pushPassives(accountId, result.state);
    const skipped = sets[target].length - skills.length;
    return finish(true, `${label(target)} · ${skills.map((id) => passiveSets.catalog.passives[id].name).join(', ')}${skipped ? ` (ข้าม ${skipped} ตัวที่ใส่ไม่ได้)` : ''}`);
  } finally {
    passiveEpochs.set(accountId, (passiveEpochs.get(accountId) || 0) + 1);
    passiveInFlight.delete(accountId);
  }
}
ipcMain.handle('passives:catalog', (event) => {
  if (event.sender !== drawerView?.webContents) return null;
  return { classes: passiveSets.catalog.classes, passives: passiveSets.catalog.passives, slots: passiveSets.SLOT_COUNT };
});
ipcMain.handle('passives:images', async (event, ids = []) => {
  if (event.sender !== drawerView?.webContents || !Array.isArray(ids)) return {};
  const dir = path.join(app.getPath('userData'), 'passive-icons');
  const out = {};
  await Promise.all([...new Set(ids)].filter((id) => typeof id === 'string' && Object.hasOwn(passiveSets.catalog.passives, id)).map(async (id) => {
    const file = path.join(dir, path.basename(passiveSets.catalog.passives[id].image));
    try {
      let bytes;
      try { bytes = await fs.readFile(file); } catch { bytes = await passiveSets.downloadPassiveImage(id); if (bytes) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(file, bytes); } }
      if (bytes) out[id] = `data:image/webp;base64,${bytes.toString('base64')}`;
    } catch { /* picture unavailable; the name is shown instead */ }
  }));
  return out;
});
ipcMain.handle('passives:get', async (event, accountId) => {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) return null;
  return refreshPassives(accountId);
});
ipcMain.handle('passives:save-set', async (event, accountId, key, preset, index, ids) => {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) return { success: false, message: 'บัญชีที่เปิดอยู่เปลี่ยนไปแล้ว' };
  if (!passiveSets.inRange(preset, passiveSets.PRESET_COUNT) || !passiveSets.inRange(index, passiveSets.SET_COUNT)) return { success: false, message: 'ไม่พบ set นี้' };
  const state = await readPassiveState(accountId);
  if (!state) return { success: false, message: PASSIVE_REASONS['passive-state-unavailable'] };
  if (key !== passiveKey(state)) return { success: false, message: PASSIVE_REASONS['passive-class-changed'] };
  const record = passiveRecord(accountId, state);
  record.presets[preset].sets[index] = passiveSets.cleanSet(ids).filter((id) => passiveSets.catalog.passives[id].classId !== state.classId);
  if (state.settled) passiveSets.syncRecord(record, state);
  await savePassiveStore();
  return { success: true, snapshot: pushPassives(accountId, state) };
});
ipcMain.handle('passives:apply', async (event, accountId, key, preset, index) => {
  const profile = profiles.find((item) => item.id === accountId);
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId || !profile) return { success: false, message: 'บัญชีที่เปิดอยู่เปลี่ยนไปแล้ว' };
  if (!passiveSets.inRange(preset, passiveSets.PRESET_COUNT) || !passiveSets.inRange(index, passiveSets.SET_COUNT)) return { success: false, message: 'ไม่พบ set นี้' };
  return applyPassiveSet(profile, index, String(key || ''), preset);
});
// ---- Party Sync (basic mirror of the leader's clicks and keys) ----
function partySyncView(accountId) {
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !isAllowedGameUrl(view.webContents.getURL())) return null;
  return view;
}
function partySyncName(profile) {
  return String(dashboardData.get(profile.id)?.characterName || profile.characterName || profile.name || '').trim();
}
let partySyncConfig = { members: [], leaderId: '' };
let partySyncConfigPath = '';
function normalizePartySyncConfig(raw, requireKnown = true) {
  const known = (id) => !requireKnown || profiles.some((profile) => profile.id === id);
  const members = [...new Set((Array.isArray(raw?.members) ? raw.members : []).filter((id) => typeof id === 'string' && id && known(id)))];
  const leaderId = typeof raw?.leaderId === 'string' && members.includes(raw.leaderId) ? raw.leaderId : '';
  // Saves that do not mention lanternEnabled (e.g. adding a member) keep the current value.
  const lanternEnabled = typeof raw?.lanternEnabled === 'boolean' ? raw.lanternEnabled : partySyncConfig?.lanternEnabled === true;
  return { members, leaderId, lanternEnabled };
}
function partySyncPublicState() {
  const state = partySync?.snapshot() || { active: false, leaderId: null, members: [] };
  return { members: [...partySyncConfig.members], leaderId: partySyncConfig.leaderId, active: state.active,
    activeLeaderId: state.leaderId, activeMembers: state.members.map((member) => member.accountId),
    lanternEnabled: partySyncConfig.lanternEnabled === true, lantern: Object.fromEntries(lanternStatus) };
}
// The Last Lantern auto boon pick: runs in each list account's page while the party tab is shown
// and the option is on; the page loop itself only acts while the map is The Last Lantern.
const lanternStatus = new Map();
async function syncLanternBoons() {
  const want = partySyncViewOpen && partySyncConfig.lanternEnabled === true;
  let changed = false;
  for (const profile of profiles) {
    const view = partySyncView(profile.id);
    const inList = partySyncConfig.members.includes(profile.id);
    if (!view || view.webContents.isLoadingMainFrame()) { if (lanternStatus.delete(profile.id)) changed = true; continue; }
    if (!inList && !lanternStatus.has(profile.id)) continue;
    try {
      const status = await view.webContents.executeJavaScript(lanternBoonsScript(want && inList), true);
      const previous = lanternStatus.get(profile.id);
      if (want && inList) {
        const next = { name: partySyncName(profile), count: Number(status?.count) || 0, lastChoice: String(status?.lastChoice || ''), inLantern: status?.inLantern === true };
        if (previous && next.count > previous.count) recordEvent(profile, 'info', `พรตะเกียง: เลือก ${next.lastChoice}`);
        if (JSON.stringify(previous) !== JSON.stringify(next)) changed = true;
        lanternStatus.set(profile.id, next);
      } else if (lanternStatus.delete(profile.id)) changed = true;
    } catch { /* page busy; next sweep */ }
  }
  if (changed) publishPartySync();
}
function publishPartySync() { send('accounts:party-sync', partySyncPublicState()); }
async function savePartySyncConfig(next) {
  const previousMembers = partySyncConfig.members;
  partySyncConfig = normalizePartySyncConfig(next);
  // Taken out of the list: give the account its 1-minute idle Save Mode back.
  for (const id of previousMembers.filter((member) => !partySyncConfig.members.includes(member))) {
    partyIdleSaverApplied.delete(id);
    const view = partySyncView(id);
    if (view && !view.webContents.isLoadingMainFrame()) void view.webContents.executeJavaScript(batterySaverIdleScript('1'), true).catch(() => {});
  }
  await fs.writeFile(partySyncConfigPath, JSON.stringify(partySyncConfig, null, 2));
  publishPartySync();
  void syncLanternBoons();
}
const CLOSE_GAME_WINDOWS_SCRIPT = `(async () => {
  const hidden = (element) => {
    if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return true;
    const style = getComputedStyle(element);
    return style.display === 'none' || style.visibility === 'hidden' || element.getClientRects().length === 0;
  };
  const closed = [];
  for (let pass = 0; pass < 3; pass += 1) {
    const buttons = [...document.querySelectorAll('button[data-close]')].filter((button) => !hidden(button) && !button.disabled);
    if (!buttons.length) break;
    for (const button of buttons) {
      const name = button.getAttribute('data-close') || '';
      if (/battery|saver|settings-confirm/i.test(name)) continue;
      button.click();
      closed.push(name);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  return { closed: [...new Set(closed)] };
})()`;
function createPartySyncController() {
  return createPartySync({
    // Members come from the saved "ปาร์ตี้ sync" list; accounts whose game tab is not open are skipped.
    listCandidates: (leaderId) => {
      const leader = profiles.find((item) => item.id === leaderId);
      const chosen = partySyncConfig.members.filter((id) => id !== leaderId).map((id) => profiles.find((item) => item.id === id)).filter(Boolean);
      // An account in a World Boss transaction (preparing, in the room, walking back) must never get the leader's clicks.
      const inBoss = chosen.filter((profile) => worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id));
      if (leader && inBoss.length) recordEvent(leader, 'warning', `Party Sync: ข้ามบัญชีที่กำลังทำ World Boss · ${inBoss.map((profile) => partySyncName(profile)).join(', ')}`);
      const ready = chosen.filter((profile) => !inBoss.includes(profile) && partySyncView(profile.id) && pageBridgeLifecycles.has(profile.id)
        && gameViews.get(profile.id).webContents.debugger.isAttached());
      const skipped = chosen.filter((profile) => !ready.includes(profile) && !inBoss.includes(profile));
      if (leader && skipped.length) recordEvent(leader, 'warning', `Party Sync: ข้ามบัญชีที่ยังไม่ได้เปิดแท็บเกม · ${skipped.map((profile) => partySyncName(profile)).join(', ')}`);
      return ready.map((profile) => ({ id: profile.id, name: partySyncName(profile) || profile.id }));
    },
    prepareMember: async (memberId, leaderId) => {
      const view = partySyncView(memberId);
      const leaderView = partySyncView(leaderId);
      const memberProfile = profiles.find((item) => item.id === memberId);
      if (!view || !memberProfile || !pageBridgeLifecycles.has(memberId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'game-page-unavailable' };
      if (worldBossTransactions.has(memberId) || worldBossPreparations.has(memberId)) return { success: false, reason: 'world-boss-transaction-active' };
      const debuggerApi = view.webContents.debugger;
      if (autoFarmControllers.get(memberId)?.snapshot()?.enabled) {
        dashboardFarmOneShot.delete(memberId);
        await autoFarmControllers.get(memberId).stop();
        recordEvent(memberProfile, 'warning', 'Party Sync: ปิดโหมดกลับจุดฟามของสมาชิก (สมาชิกเดินตามหัวหน้า)');
      }
      // Same size as the leader, so a click at (x, y) hits the same spot (hidden views keep their own bounds).
      if (leaderView && memberId !== visibleAccountId) view.setBounds(leaderView.getBounds());
      // Canvas stays hidden on synced members, but with opacity:0 instead of visibility:hidden,
      // because a visibility:hidden canvas cannot receive the mirrored clicks.
      await evaluateBridgeRequest(debuggerApi, { requestId: randomUUID(), action: 'partySyncCanvasInput', enabled: true }, 5000).catch(() => {});
      // (Background hiding itself is owned by syncBackgroundCanvases(); setting it here raced with
      // tab selection and left the selected tab's canvas hidden.)
      if (memberProfile.automation?.farmConfig?.canvasDisabled === true) {
        recordEvent(memberProfile, 'warning', 'Party Sync: Canvas ถูกปิดแบบถอดออก (Ctrl+C) คลิกบนแผนที่จะไม่ทำงาน');
      }
      // Canvas only (user 2026-12-15): no blocking Save Mode unlock and no Esc. If the account is
      // still in Save Mode, the maintenance queue is asked to take it out in the background.
      dashboardMaintenance?.request(memberId, 'mode-sync');
      // Close every open game window by its own close button (Esc would open game settings).
      const closed = await view.webContents.executeJavaScript(CLOSE_GAME_WINDOWS_SCRIPT, true).catch(() => null);
      if (closed?.closed?.length) recordEvent(memberProfile, 'info', `Party Sync: ปิดหน้าต่าง ${closed.closed.join(', ')}`);
      return { success: true };
    },
    releaseMember: async (memberId) => {
      const view = partySyncView(memberId);
      if (!view) return;
      if (pageBridgeLifecycles.has(memberId) && view.webContents.debugger.isAttached()) {
        await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'partySyncCanvasInput', enabled: false }, 5000).catch(() => {});
      }
      // Sync off: no forced Save Mode any more; while the party tab is open the accounts stay out of
      // Save Mode (canvas hidden), and switching back to "บัญชี" restores the normal Save Mode rules.
      dashboardMaintenance?.request(memberId, 'mode-sync');
    },
    notifyLeader: (leaderId, payload) => {
      const view = partySyncView(leaderId);
      if (view) view.webContents.send('accounts:party-sync:state', payload);
    },
    viewSize: (accountId) => {
      const view = partySyncView(accountId);
      if (!view) return null;
      const bounds = view.getBounds();
      return bounds.width > 0 && bounds.height > 0 ? { width: bounds.width, height: bounds.height } : null;
    },
    send: async (accountId, method, params) => {
      const view = partySyncView(accountId);
      if (!view || !view.webContents.debugger.isAttached()) throw new Error('debugger-unavailable');
      automationMouseDispatches.add(view.webContents);
      try { await view.webContents.debugger.sendCommand(method, params); }
      finally { automationMouseDispatches.delete(view.webContents); }
    },
    log: (accountId, level, message) => {
      const profile = profiles.find((item) => item.id === accountId);
      if (profile) recordEvent(profile, level, message);
    },
  });
}
async function togglePartySync(pressedBy) {
  if (!partySync) partySync = createPartySyncController();
  // The leader is the account marked 👑 in the list; without one, the account the hotkey was pressed in.
  const configuredLeader = profiles.find((item) => item.id === partySyncConfig.leaderId);
  const profile = partySync.snapshot().active ? (profiles.find((item) => item.id === partySync.snapshot().leaderId) || pressedBy)
    : (configuredLeader || pressedBy);
  if (!profile) return { success: false, reason: 'no-party-sync-leader' };
  // Never start Sync from a leader that is in a World Boss transaction: its clicks would drive everyone into the boss flow.
  const leaderInBoss = !partySync.snapshot().active && (worldBossTransactions.has(profile.id) || worldBossPreparations.has(profile.id));
  const result = leaderInBoss ? { success: false, reason: 'หัวหน้ากำลังทำ World Boss · เปิด Sync หลังจบบอส' } : await partySync.toggle(profile.id);
  refreshPartyAutoDesired();
  publishPartySync();
  const state = partySync.snapshot();
  const label = state.active ? `เปิด · ${result.reason} · ${(result.members || []).join(', ')}` : `ปิด · ${result.reason}`;
  recordEvent(profile, result.success ? 'info' : 'warning', `Party Sync: ${result.success ? label : result.reason}`);
  if (!result.success) {
    const view = partySyncView(profile.id);
    if (view) view.webContents.send('accounts:party-sync:state', { leader: false, count: 0, names: [], error: result.reason });
  }
  return result;
}
ipcMain.handle('accounts:party-sync:get', (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  return { success: true, ...partySyncPublicState() };
});
ipcMain.handle('accounts:party-sync:save', async (event, raw) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  try { await savePartySyncConfig(raw); return { success: true, ...partySyncPublicState() }; }
  catch (error) { return { success: false, reason: error.message || 'party-sync-save-failed' }; }
});
ipcMain.handle('accounts:party-sync:toggle', async (event) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-party-sync' };
  const pressedBy = profiles.find((item) => item.id === visibleAccountId) || null;
  try { const result = await togglePartySync(pressedBy); return { ...result, ...partySyncPublicState() }; }
  catch (error) { return { success: false, reason: error.message || 'party-sync-toggle-failed', ...partySyncPublicState() }; }
});
// Packet capture: records the selected (or 👑 leader) account's outgoing packets + clicks/keys,
// then saves a JSON report with repeating packets summarised and likely action packets in full.
let packetCaptureAccountId = null;
ipcMain.handle('accounts:packet-capture', async (event, command) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-packet-capture' };
  if (command === 'status') return { success: true, active: Boolean(packetCaptureAccountId), accountId: packetCaptureAccountId };
  if (command === 'start') {
    if (packetCaptureAccountId) return { success: false, reason: 'กำลังดักอยู่แล้ว' };
    const accountId = (visibleAccountId && !dashboardIsOpen ? visibleAccountId : null) || partySyncConfig.leaderId || visibleAccountId;
    const view = accountId ? partySyncView(accountId) : null;
    if (!view || !pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดแท็บเกมของตัวที่จะดักก่อน' };
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'packetCaptureStart' }, 5000).catch((error) => ({ success: false, reason: error.message }));
    if (!result?.success) return { success: false, reason: result?.reason || 'เริ่มดักไม่สำเร็จ' };
    packetCaptureAccountId = accountId;
    const profile = profiles.find((item) => item.id === accountId);
    return { success: true, active: true, accountId, name: profile ? partySyncName(profile) : '' };
  }
  if (command === 'stop') {
    const accountId = packetCaptureAccountId;
    if (!accountId) return { success: false, reason: 'ยังไม่ได้เริ่มดัก' };
    packetCaptureAccountId = null;
    const view = partySyncView(accountId);
    if (!view || !view.webContents.debugger.isAttached()) return { success: false, reason: 'หน้าเกมปิดหรือรีโหลดไปแล้ว ข้อมูลที่ดักหาย' };
    const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'packetCaptureStop' }, 30000).catch((error) => ({ success: false, reason: error.message }));
    if (!result?.success || !result.captured) return { success: false, reason: result?.reason || 'อ่านข้อมูลที่ดักไม่ได้' };
    const profile = profiles.find((item) => item.id === accountId);
    const location = dashboardData.get(accountId) || {};
    const report = analyzeCapture(result.captured, { character: profile ? partySyncName(profile) : '', map: location.mapName || location.map || '' });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `capture-${stamp}.json`;
    const dirs = [path.join(app.getPath('userData'), 'packet-captures')];
    if (!app.isPackaged) dirs.push(path.join(app.getAppPath(), 'packet-captures'));
    const saved = [];
    for (const dir of dirs) {
      try { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, fileName), JSON.stringify(report, null, 2)); saved.push(path.join(dir, fileName)); }
      catch (error) { console.warn('[App Lumivara] Packet capture could not be saved:', error.message); }
    }
    if (!saved.length) return { success: false, reason: 'บันทึกไฟล์ไม่สำเร็จ' };
    if (profile) recordEvent(profile, 'info', `ดัก packet: ${report.totals.packets} packet · action ${report.totals.actionPackets} · ${saved[0]}`);
    return { success: true, active: false, file: saved.at(-1), totals: report.totals, types: report.types.map(({ type, count, kind }) => ({ type, count, kind })) };
  }
  return { success: false, reason: 'unknown-command' };
});

// Dungeon setup for every account in the ปาร์ตี้ sync list, one account at a time.
let dungeonSetupInFlight = false;
ipcMain.handle('accounts:dungeon-setup', async (event, payload = {}) => {
  if (event.sender !== windowRef?.webContents) return { success: false, reason: 'unauthorized-dungeon-setup' };
  const restore = payload.restore === true;
  const amount = restore ? 0 : normalizeTicketAmount(payload.amount);
  if (!restore && !amount) return { success: false, reason: 'ใส่จำนวนใบดันเป็นจำนวนเต็ม 1-999' };
  if (!partySyncConfig.members.length) return { success: false, reason: 'ยังไม่มีบัญชีใน list ปาร์ตี้ sync' };
  if (dungeonSetupInFlight) return { success: false, reason: 'กำลังตั้งค่าอยู่' };
  dungeonSetupInFlight = true;
  const results = [];
  try {
    for (const id of partySyncConfig.members) {
      const profile = profiles.find((item) => item.id === id);
      if (!profile) continue;
      const name = partySyncName(profile) || profile.id;
      const view = partySyncView(id);
      if (!view || view.webContents.isLoadingMainFrame() || !pageBridgeLifecycles.has(id)) { results.push({ accountId: id, name, success: false, message: 'ยังไม่ได้เปิดแท็บเกม' }); continue; }
      if (worldBossTransactions.has(id) || worldBossPreparations.has(id)) { results.push({ accountId: id, name, success: false, message: 'กำลังเข้า World Boss' }); continue; }
      let access = null;
      try {
        access = await acquireDashboardGameAccess(profile, `dungeon-setup:${randomUUID()}`);
        if (!access.success) { results.push({ accountId: id, name, success: false, message: `ปลด Save Mode ไม่ได้ · ${access.reason || ''}` }); continue; }
        const raw = await view.webContents.executeJavaScript(dungeonSetupScript(restore, amount), true);
        const result = { accountId: id, name, success: raw?.success === true, message: String(raw?.message || 'ไม่ทราบผล').slice(0, 300) };
        results.push(result);
        recordEvent(profile, result.success ? 'info' : 'warning', `ลงดัน ${restore ? 'คืนค่า' : 'เตรียม'}: ${result.message}`);
      } catch (error) {
        results.push({ accountId: id, name, success: false, message: error.message || 'dungeon-setup-failed' });
      } finally {
        if (access?.success) await access.release().catch(() => {});
      }
    }
  } finally { dungeonSetupInFlight = false; }
  return { success: results.length > 0 && results.every((row) => row.success), results };
});
// Switching the sidebar to "ปาร์ตี้ sync" sets the game's idle Save Mode to off for every list
// account; switching back to "บัญชี" sets it back to 1 minute and turns Party Sync off.
// accountId -> { mode, generation } of the last successful apply; lets the party refresh loop
// also catch accounts whose game page opens or reloads while the party tab is shown.
const partyIdleSaverApplied = new Map();
let partyIdleSaverLastSweepAt = 0;
async function applyPartyIdleSaver(partyOpen, onlyMissing = false) {
  const mode = partyOpen ? 'never' : '1';
  for (const id of partySyncConfig.members) {
    const profile = profiles.find((item) => item.id === id);
    const view = partySyncView(id);
    if (!profile || !view || view.webContents.isLoadingMainFrame()) continue;
    const generation = pageGenerations.get(id) || 0;
    const applied = partyIdleSaverApplied.get(id);
    if (onlyMissing && applied?.mode === mode && applied.generation === generation) continue;
    try {
      const result = await view.webContents.executeJavaScript(batterySaverIdleScript(mode), true);
      if (result?.success) partyIdleSaverApplied.set(id, { mode, generation });
      else if (onlyMissing) continue;
      if (!result?.success) recordEvent(profile, 'warning', `Save Mode อัตโนมัติ (${mode}): ${result?.reason || 'ตั้งค่าไม่สำเร็จ'}`);
      else if (result.changed) recordEvent(profile, 'info', `Save Mode อัตโนมัติ: ${partyOpen ? 'ปิด' : '1 นาที'}`);
    } catch (error) { if (!onlyMissing) recordEvent(profile, 'warning', `Save Mode อัตโนมัติ: ${error.message || 'failed'}`); }
  }
}
ipcMain.on('accounts:party-sync:view', (event, open) => {
  if (event.sender !== windowRef?.webContents) return;
  const next = open === true;
  if (next === partySyncViewOpen) return;
  partySyncViewOpen = next;
  void applyPartyIdleSaver(next);
  void syncLanternBoons();
  // Party tab open -> list accounts leave Save Mode (canvas hidden instead); back -> normal Save Mode rules.
  for (const id of partySyncConfig.members) if (gameViews.has(id)) dashboardMaintenance?.request(id, 'mode-sync');
  if (!next && partySync?.snapshot().active) {
    void partySync.disable('sidebar-accounts').then(() => {
      refreshPartyAutoDesired();
      publishPartySync();
      const leader = profiles.find((item) => item.id === partySync.snapshot().leaderId) || profiles.find((item) => item.id === visibleAccountId);
      if (leader) recordEvent(leader, 'info', 'Party Sync: ปิด · สลับกลับไปหน้าบัญชี');
    });
  }
});
ipcMain.on('accounts:party-sync:input', (event, raw) => {
  if (!partySync) return;
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents === event.sender);
  if (!entry || !partySync.isLeader(entry[0]) || !isAllowedGameUrl(event.sender.getURL())) return;
  partySync.handleInput(entry[0], raw);
});

ipcMain.on('accounts:farm-shortcut:key', (event, action) => {
  const entry = [...gameViews.entries()].find(([, view]) => view.webContents === event.sender);
  if (action === 'toggleGameAuto') autoDebugLog(entry ? profiles.find((item) => item.id === entry[0]) : null, 'key-F-ipc', `visible=${entry?.[0] === visibleAccountId} overlay=${rendererOverlayOpen} focused=${event.sender.isFocused()} ${Date.now()}`);
  if (!entry || entry[0] !== visibleAccountId || rendererOverlayOpen || !event.sender.isFocused()
    || !isAllowedGameUrl(event.sender.getURL())) return;
  if (!['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'commandPreset', 'savePoint', 'toggleScreenSaver', 'toggleGameAuto', 'unlockSaveMode', 'togglePartySync', ...PASSIVE_SET_ACTIONS].includes(action)) return;
  const accountId = entry[0];
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return;
  if (action === 'togglePartySync') {
    void togglePartySync(profile).catch((error) => recordEvent(profile, 'warning', `Party Sync: ${error.message || 'toggle-failed'}`));
    return;
  }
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
  // Before the shared 500 ms limit, so one set can follow another quickly; a switch still running blocks the next one.
  if (PASSIVE_SET_ACTIONS.includes(action)) {
    void applyPassiveSet(profile, PASSIVE_SET_ACTIONS.indexOf(action)).catch((error) => recordEvent(profile, 'warning', `Passive: ${error.message || 'เปลี่ยนไม่สำเร็จ'}`));
    return;
  }
  const lastAt = farmShortcutLastAtByAccount.get(accountId) || 0;
  if (Date.now() - lastAt < 500) return;
  farmShortcutLastAtByAccount.set(accountId, Date.now());
  if (action === 'toggleGameAuto') {
    autoDebugLog(profile, 'key-F', `pressed pref=${gameAutoDesired(profile)} -> ${!gameAutoDesired(profile)} ${Date.now()}`);
    void applyGameAutoPreference(profile, !gameAutoDesired(profile)).then((result) => {
      autoDebugLog(profile, 'key-F-result', `${result.success} ${result.reason || ''} ${result.detail || ''} ${Date.now()}`);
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
    } else if (action === 'toggleCanvas' && accountId === visibleAccountId && !dashboardIsOpen) {
      // Open tab: Ctrl+C hides/shows this tab's canvas right now (not saved).
      const toggled = await ensureFarmEffectsController(profile).toggleForegroundCanvas();
      sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
      result = { success: toggled.success !== false, reason: toggled.enabled ? 'canvas-hidden-on-open-tab' : 'canvas-shown-on-open-tab', enabled: toggled.enabled };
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
      ensureGameView(selectedProfile);
      // Only one swipe at a time: a parallel in-page mode-sync drag that gets cancelled halfway
      // leaves the slider bouncing and the debugger swipe stops short.
      void accessRelease.then(() => unlockSelectedAccount(selectedProfile));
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
    dailyTasks: ensureDailyTasks().snapshot(profile),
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
  // A drawer refresh started just before switching accounts is stale, not an attack: answer nothing quietly.
  if (!pkListOverlayOpen && accountId !== visibleAccountId) return null;
  if (!pkListOverlayOpen) assertDrawerAccountRequest(event, accountId);
  else if (accountId !== null && accountId !== undefined && !profiles.some((item) => item.id === accountId)) return null;
  const profile = profiles.find((item) => item.id === accountId); const view = gameViews.get(accountId);
  let slots = []; let rawSlots = []; let liveClassName = ''; let liveScreenSaver = null; let livePkState = null; let classReadAt = null;
  if (view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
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
  const settings = { enabled: storedSettings.enabled === true, threatClassId: storedSettings.threatClassId || '', safeClassId: storedSettings.safeClassId || '', useDivineScroll: storedSettings.useDivineScroll === true, useBerserk: storedSettings.useBerserk === true, watchLeader: storedSettings.watchLeader === true, legacyClassKeys: Boolean((storedSettings.threatKey || storedSettings.safeKey) && !(storedSettings.threatClassId || storedSettings.safeClassId)) };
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
    entries: pkLedger.map(pkPublicEntry), runtime };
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
  if (hasClasses && view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && isAllowedGameUrl(view.webContents.getURL()) && view.webContents.debugger.isAttached()) {
    try { const result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'pkState' }, 5000); if (result.success) { liveState = result.state; rememberPkJobs(accountId, result.state); } } catch {}
  }
  const jobs = liveState?.jobMenuPresent ? liveState.jobs : cachedPkJobs(accountId, liveState?.characterName);
  if (hasClasses && !jobs.length) return { success: false, reason: 'pk-job-list-unavailable' };
  if (hasClasses && (!jobs.some((job) => job.classId === threatClassId) || !jobs.some((job) => job.classId === safeClassId))) return { success: false, reason: 'pk-class-unavailable' };
  profile.automation = { ...(profile.automation || {}), pkWatch: { enabled: raw.enabled === true, threatClassId, safeClassId, useDivineScroll: existing.useDivineScroll === true, useBerserk: existing.useBerserk === true, watchLeader: existing.watchLeader === true } };
  await releasePkAccess(accountId); pkRuntime.delete(accountId); await saveProfiles(); return { success: true };
});
// Boss-only log for the drawer's World Boss page: last 150 lines of world-boss.log for this account.
ipcMain.handle('world-boss:get-log', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false, steps: [] };
  await loadWorldBossSteps();
  const config = profile.automation?.worldBossConfig || {};
  return { success: true, steps: worldBossSteps.get(accountId) || [], entryStats: config.entryStats || {}, entryTests: config.entryTests || {}, entryOrder: worldBossEntryOrder(profile) };
});
// Test one entry method for real (boss up or not). If it gets into the room, leave straight away.
ipcMain.handle('world-boss:test-enter', async (event, accountId, method) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  if (!WORLD_BOSS_ENTRY_METHODS.includes(method)) return { success: false, reason: 'unknown-method' };
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return { success: false, reason: 'World Boss กำลังทำงานอยู่ · รอให้จบก่อน' };
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดหน้าเกมของบัญชีนี้ก่อน' };
  const label = WORLD_BOSS_ENTRY_LABELS[method];
  const access = await acquireDashboardGameAccess(profile, `world-boss-test:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  let outcome = 'fail'; let detail = '';
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    const before = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000).catch(() => null);
    const bossOn = before?.status?.on === true;
    if (before?.room === true) return { success: false, reason: 'อยู่ในห้องบอสอยู่แล้ว' };
    const sent = method === 'trusted' ? await worldBossTrustedEnter(view, true)
      : await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEnter', method, force: true }, 10_000);
    if (!sent?.success) { detail = `ส่งไม่ได้ (${sent?.reason || 'unknown'})`; }
    else {
      // Wait for the breach scene to finish loading, then confirm.
      let inRoom = false;
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const state = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossState' }, 8000).catch(() => null);
        if (state?.room === true && state.sceneReady === true) { inRoom = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (inRoom) {
        outcome = 'ok';
        const exited = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossExit' }, 30_000).catch(() => null);
        detail = exited?.exited ? 'เข้าห้องได้ ✓ · ออกให้แล้ว' : `เข้าห้องได้ ✓ · แต่ออกเองไม่สำเร็จ (${exited?.reason || 'unknown'}) กรุณาออกเอง`;
      } else detail = bossOn ? 'ส่งแล้วแต่ไม่ได้เข้าห้อง' : 'ส่งได้ แต่ไม่ได้เข้าห้อง (บอสยังไม่เกิด เซิร์ฟเวอร์ไม่ให้เข้าอยู่แล้ว)';
    }
    const config = profile.automation?.worldBossConfig || {};
    const tests = { ...(config.entryTests || {}), [method]: { at: new Date().toISOString(), outcome, detail, bossOn } };
    profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...config, entryTests: tests,
      ...(outcome === 'ok' ? { preferredEntryMethod: method } : {}) } };
    await saveProfiles().catch(() => {});
    worldBossStep(profile, outcome === 'ok' ? 'info' : sent?.success ? 'warning' : 'error', `ทดสอบวิธี "${label}": ${detail}`);
    return { success: true, outcome, detail };
  } catch (error) {
    worldBossStep(profile, 'error', `ทดสอบวิธี "${label}": ผิดพลาด (${error.message})`);
    return { success: false, reason: error.message };
  } finally { await access.release().catch(() => {}); }
});

// Dry run of every World Boss entry method: does not enter, so it can be tested any time (no boss needed).
ipcMain.handle('world-boss:check-entry', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !view.webContents.debugger.isAttached()) return { success: false, reason: 'เปิดหน้าเกมของบัญชีนี้ก่อน' };
  const access = await acquireDashboardGameAccess(profile, `world-boss-check:${randomUUID()}`);
  if (!access.success) return { success: false, reason: access.reason || 'game-access-failed' };
  let result;
  try {
    await new Promise((resolve) => setTimeout(resolve, 600));
    result = await evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'worldBossEntryCheck' }, 10_000);
  } catch (error) { result = { success: false, reason: error.message }; }
  finally { await access.release().catch(() => {}); }
  if (!result?.success) { worldBossStep(profile, 'error', `ทดสอบวิธีเข้าห้อง: อ่านไม่ได้ (${result?.reason || 'unknown'})`); return { success: false, reason: result?.reason }; }
  const labels = WORLD_BOSS_ENTRY_LABELS;
  const parts = Object.entries(result.methods || {}).map(([method, row]) => `${labels[method] || method} ${row.ready ? '✓' : `✗ (${row.reason || '-'})`}`);
  const ready = Object.values(result.methods || {}).some((row) => row.ready);
  worldBossStep(profile, ready ? 'info' : 'warning', `ทดสอบวิธีเข้าห้อง: ${parts.join(' · ')} · บอส ${result.event?.on ? 'เปิดอยู่' : 'ยังไม่เกิด'} · โควตา ${result.quota || '?'} · แมพ ${result.scene?.uiMap || '-'}`);
  return { success: true, ...result };
});
ipcMain.handle('world-boss:save-jobs', async (event, accountId, raw = {}) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const bossClassId = String(raw.bossClassId || '');
  const returnClassId = String(raw.returnClassId || '');
  if ((bossClassId && !WORLD_BOSS_CLASS_IDS.has(bossClassId)) || (returnClassId && !WORLD_BOSS_CLASS_IDS.has(returnClassId))) return { success: false, reason: 'class-id-unsupported' };
  profile.automation = { ...(profile.automation || {}), worldBossConfig: { ...(profile.automation?.worldBossConfig || {}), bossClassId, returnClassId } };
  await saveProfiles();
  if (profile.id === visibleAccountId) sendDrawer('drawer:automation', emptyAutomationSnapshot(profile.id, profile));
  return { success: true, bossClassId, returnClassId };
});
ipcMain.handle('pk:save-buff-items', async (event, accountId, raw = {}) => {
  assertDrawerAccountRequest(event, accountId); const profile = profiles.find((item) => item.id === accountId); if (!profile) return { success: false };
  const existing = profile.automation?.pkWatch || {};
  profile.automation = { ...(profile.automation || {}), pkWatch: { ...existing, useDivineScroll: raw.useDivineScroll === true, useBerserk: raw.useBerserk === true, ...(typeof raw.watchLeader === 'boolean' ? { watchLeader: raw.watchLeader } : {}) } };
  await saveProfiles(); return { success: true };
});
ipcMain.handle('pk:add', async (event, raw = '') => {
  if (event.sender !== drawerView?.webContents) throw new Error('คำสั่งไม่ถูกต้อง');
  const name = cleanPkName(raw); if (!name) return { success: false };
  const key = name.toLocaleLowerCase(); let row = pkLedger.find((item) => item.key === key);
  if (row) { row.manual = true; row.watched = true; }
  else { row = { key, name, kills: 0, watched: true, manual: true }; pkLedger.push(row); }
  const adder = profiles.find((item) => item.id === visibleAccountId);
  if (adder && !row.firstBy) row.firstBy = { accountId: adder.id, name: adder.characterName || adder.name || adder.id, at: new Date().toISOString(), how: 'manual' };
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
    // Saving the account's own point switches the Dashboard / strip selection to it.
    profile.dashboardFarmPresetId = ACCOUNT_FARM_POINT_ID;
    await saveProfiles();
    await autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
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
    // Saving the account's own farm point switches the Dashboard / strip selection to it.
    if (key === 'farmPoint') profile.dashboardFarmPresetId = ACCOUNT_FARM_POINT_ID;
    await saveProfiles();
    if (key === 'farmPoint') await autoFarmControllers.get(accountId)?.update(point, profile.automation?.farmConfig || {});
    sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
    if (key === 'farmPoint') send('accounts:dashboard', dashboardAccountSnapshot(profile));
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
  if (presetId === ACCOUNT_FARM_POINT_ID) {
    if (!profile.automation?.farmPoint) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'account-farm-point-missing' });
  } else if (!sharedFarmPresets.some((item) => item.id === presetId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'farm-preset-not-found' });
  if (accountFollowsPartyLeader(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'party-sync-member-follows-leader' });
  if (accountInDungeon(accountId)) return respond({ accountId, action: 'dashboardFarmCommand', success: false, reason: 'in-dungeon' });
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
        if (wasRunning) dashboardFarmOneShot.delete(target.id); else dashboardFarmOneShot.add(target.id);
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
// Drawer button "เดินไปจุดฟาร์มครั้งเดียว": walk once to this account's saved farm point, then stop and switch Auto on.
ipcMain.handle('automation:walk-to-farm-once', async (event, accountId) => {
  assertDrawerAccountRequest(event, accountId);
  const profile = profiles.find((item) => item.id === accountId);
  const fail = (reason) => ({ accountId, action: 'walkToFarmOnce', success: false, reason, timestamp: new Date().toISOString(), ...(profile ? emptyAutomationSnapshot(accountId, profile) : {}) });
  if (!profile) return fail('account-unavailable');
  if (!profile.automation?.farmPoint) return fail('farm-point-not-saved');
  if (worldBossTransactions.has(accountId) || worldBossPreparations.has(accountId)) return fail('world-boss-transaction-active');
  if (accountInDungeon(accountId)) return fail('in-dungeon');
  if (accountFollowsPartyLeader(accountId)) return fail('party-sync-member-follows-leader');
  if (dashboardFarmCommandInFlight.has(accountId)) return fail('dashboard-command-in-progress');
  if (buffControllers.get(accountId)?.snapshot()?.enabled) return fail('buff-controller-active');
  const controller = ensureAutoFarmController(profile);
  const live = controller.snapshot();
  if (live.stopping) return fail('auto-farm-stopping');
  if (live.enabled) return fail(dashboardFarmOneShot.has(accountId) ? 'farm-walk-already-running' : 'farm-mode-already-on');
  const view = gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed() || !pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return fail('game-page-not-ready');
  dashboardFarmOneShot.add(accountId);
  const started = controller.start(profile.automation.farmPoint, profile.automation.farmConfig || {});
  if (!started.success) { dashboardFarmOneShot.delete(accountId); return fail(started.reason); }
  autoDebugLog(profile, 'farm', 'one-shot walk started from drawer');
  send('accounts:dashboard', dashboardAccountSnapshot(profile));
  return { accountId, action: 'walkToFarmOnce', success: true, reason: 'farm-walk-started', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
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
      farmResumeAfterReload.delete(accountId);
      const stopped = await controller.stop();
      sendDrawer('drawer:automation', emptyAutomationSnapshot(accountId, profile));
      return { accountId, action: 'toggleAutomation', phase: 'stop', ...stopped, timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    }
    if (dashboardMaintenance?.isRunning(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'dashboard-maintenance-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    if (buffControllers.get(accountId)?.snapshot()?.enabled) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'buff-controller-active', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    if (accountFollowsPartyLeader(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'party-sync-member-follows-leader', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    if (accountInDungeon(accountId)) return { accountId, action: 'toggleAutomation', phase: 'preflight', success: false, reason: 'in-dungeon', timestamp: new Date().toISOString(), ...emptyAutomationSnapshot(accountId, profile) };
    dashboardFarmOneShot.delete(accountId);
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
  partySync?.accountGone(profile.id);
  setTimeout(refreshPartyAutoDesired, 0);
  if (partySyncConfig.members.includes(profile.id)) void savePartySyncConfig(partySyncConfig).catch(() => {});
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
// Game on/off switch per account (user 2026-12-22). Off closes the game page, so it uses no memory or CPU, and stays off
// after a restart or an app reset. Nothing reopens it: ensureGameView refuses while profile.gameOff is set.
const gameSwitchInFlight = new Set();
async function closeAccountGame(profile) {
  const id = profile.id;
  if (activeEntryAccountId === id) { accountEntryGeneration += 1; activeEntryAccountId = null; }
  publishAccountEntryStatus(profile, 'cancelled', 'game-switched-off', 'ปิดเกมของบัญชีนี้แล้ว');
  partySync?.accountGone(id);
  if (packetCaptureAccountId === id) packetCaptureAccountId = null;
  // Farm mode that was on goes back on when the game is switched on again, same as after an app reset.
  if (farmResumeAfterReload.has(id) || (autoFarmControllers.get(id)?.snapshot()?.enabled && !dashboardFarmOneShot.has(id))) resetFarmAccounts.add(id);
  farmResumeAfterReload.delete(id);
  resetEntryAccounts.delete(id);
  clearInterval(worldBossJobWatches.get(id)?.timer);
  // An open World Boss round stays in accounts.json; its controller finishes it when the game is opened again.
  worldBossControllers.get(id)?.dispose();
  worldBossControllers.delete(id);
  buffControllers.get(id)?.stop();
  const farm = autoFarmControllers.get(id);
  const effects = farmEffectsControllers.get(id);
  await settleWithin([
    Promise.resolve().then(() => farm?.dispose()), Promise.resolve().then(() => effects?.dispose()), flushAccountSessions(),
  ], 2000);
  autoFarmControllers.delete(id);
  farmEffectsControllers.delete(id);
  const view = gameViews.get(id);
  gameViews.delete(id);
  pageGenerations.set(id, (pageGenerations.get(id) || 0) + 1);
  if (view) {
    const contents = view.webContents;
    try { windowRef?.contentView.removeChildView(view); } catch { /* already removed */ }
    if (contents && !contents.isDestroyed()) {
      const gone = new Promise((resolve) => contents.once('destroyed', resolve));
      contents.close();
      await settleWithin([gone], 2000);
    }
  }
  autoControlControllers.get(id)?.setReady(false);
  // Hand back the Save Mode leases so none is left counted for the next page; there is no page to restore any more.
  void releasePkAccess(id);
  for (const leases of [worldBossAccessLeases, dashboardFarmAccessLeases, farmTravelAccessLeases]) {
    const lease = leases.get(id);
    leases.delete(id);
    if (lease) void Promise.resolve().then(() => lease.release()).catch(() => {});
  }
  for (const state of [
    pageBridgeLifecycles, pageBridgeInstalls, accountReadiness, pkRuntime, pkFarmDeaths,
    worldBossTransactions, worldBossPreparations, worldBossPersistSignatures, worldBossPlayerAuto, worldBossCanvasRoomKeys,
    worldBossJobWatches, worldBossLowRenderApplied, drawingPauseApplied,
    dashboardFarmOneShot, farmDeadSince, farmTravelAutoSuppressed, farmChannelClaims, farmEffectsRearmAt, farmMinimapFrames,
    dashboardData, dashboardErrors, dashboardAccessStates, dashboardStorageRefreshGeneration, dashboardStorageLoginAt, dashboardStorageKeyUsed,
    backgroundSaveSyncRequestedAt, partyMemberAutoOverride, partyIdleSaverApplied, dungeonPresence, probeLastAt, probeLastGeneration,
  ]) state.delete(id);
  clearLiveAccountInfo(id);
  clearBuffSurface(profile);
  setTimeout(() => { refreshPartyAutoDesired(); publishPartySync(); }, 0);
  if (visibleAccountId === id) applyViewport(null);
  reportProfileState(profile, 'offline', 'ปิดเกมจากสวิตช์ในแถบบัญชี');
}
ipcMain.handle('accounts:set-game-open', async (event, accountId, open) => {
  if (event.sender !== windowRef?.webContents || typeof open !== 'boolean') return { success: false, message: 'คำสั่งไม่ถูกต้อง' };
  const profile = profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (resetInProgress) return { success: false, message: 'กำลังรีเซ็ตแอปอยู่' };
  if (gameSwitchInFlight.has(accountId)) return { success: false, message: 'กำลังเปิด/ปิดเกมอยู่' };
  if ((profile.gameOff !== true) === open) return { success: true };
  gameSwitchInFlight.add(accountId);
  try {
    if (open) delete profile.gameOff; else profile.gameOff = true;
    try { await saveProfiles(); }
    catch (error) {
      if (open) profile.gameOff = true; else delete profile.gameOff;
      return { success: false, message: `บันทึกสถานะเกมไม่สำเร็จ: ${error.message}` };
    }
    if (open) {
      // A World Boss round left open must not block picking the character on the way in (same as after a reset).
      resetEntryAccounts.add(accountId);
      recordEvent(profile, 'info', 'เปิดเกมจากสวิตช์ในแถบบัญชี');
    }
    dashboardMaintenance?.reconcile();
    notifyAccounts(); // the main page takes the game area away, or puts it back
    if (!open) await closeAccountGame(profile);
    send('accounts:dashboard', dashboardAccountSnapshot(profile));
    return { success: true };
  } finally { gameSwitchInFlight.delete(accountId); }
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
// ---- Local statistics (stats page). Nothing leaves the computer. ----
const STATS_TICK_MS = 10_000;
const STATS_RAM_MS = 30_000;
let statsRecorder = null;
let statsLastTickAt = 0;
let statsLastFlushAt = 0;
const statsName = (profile) => profile?.characterName || profile?.name || profile?.id || '';
function statsRecordEvent(profile, level, message) {
  if (!statsRecorder || !profile) return;
  const cat = classifyStatsEvent(message, level);
  if (cat) statsRecorder.recordActivity({ accountId: profile.id, name: statsName(profile), cat, level, text: message });
}
function statsTick() {
  if (!statsRecorder) return;
  const now = Date.now();
  const elapsedSec = statsLastTickAt ? Math.min(60, (now - statsLastTickAt) / 1000) : STATS_TICK_MS / 1000;
  statsLastTickAt = now;
  void (async () => {
    for (const profile of profiles) {
      const view = gameViews.get(profile.id);
      const raw = dashboardData.get(profile.id) || null;
      const fresh = raw && now - Date.parse(raw.sampledAt) <= 15_000;
      const online = Boolean(view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame() && isAllowedGameUrl(view.webContents.getURL()) && fresh);
      const farm = autoFarmControllers.get(profile.id)?.snapshot();
      const phase = farm && farm.enabled !== false ? farm.phase || 'OFF' : 'OFF';
      try { await statsRecorder.observeAccount({ accountId: profile.id, name: statsName(profile), online, data: fresh ? raw : null, phase, elapsedSec }); } catch { /* best effort */ }
      const info = accountInfos.get(profile.id);
      const exact = statsParseAmount(info?.silverFull);
      const shown = /[kmb]/i.test(String(info?.silver || '')) ? NaN : statsParseAmount(info?.silver);
      const amount = Number.isFinite(exact) ? exact : shown;
      if (online && Number.isFinite(amount)) { try { await statsRecorder.observeWallet({ accountId: profile.id, name: statsName(profile), amount }); } catch { /* best effort */ } }
    }
    if (now - statsLastFlushAt >= 60_000) { statsLastFlushAt = now; await statsRecorder.flush(); }
  })();
}
function statsRamSample() {
  if (!statsRecorder) return;
  try {
    const metrics = app.getAppMetrics();
    const owners = new Map();
    const pidOf = (webContents) => { try { return webContents && !webContents.isDestroyed() ? webContents.getOSProcessId() : 0; } catch { return 0; } };
    if (windowRef && !windowRef.isDestroyed()) owners.set(pidOf(windowRef.webContents), { key: 'dashboard', label: 'หน้าโปรแกรม (Dashboard)', kind: 'ui' });
    if (drawerView) owners.set(pidOf(drawerView.webContents), { key: 'drawer', label: 'แถบเครื่องมือข้างเกม', kind: 'ui' });
    for (const profile of profiles) {
      const pid = pidOf(gameViews.get(profile.id)?.webContents);
      if (pid) owners.set(pid, { key: `acc:${profile.id}`, label: `เกม: ${statsName(profile)}`, kind: 'game', accountId: profile.id });
    }
    const grouped = new Map();
    let totalMb = 0;
    for (const metric of metrics) {
      const mb = statsProcessMb(metric) || 0; totalMb += mb;
      const owner = owners.get(metric.pid) || (metric.type === 'Browser' ? { key: 'main', label: 'โปรแกรมหลัก (main)', kind: 'main' }
        : metric.type === 'GPU' ? { key: 'gpu', label: 'GPU', kind: 'gpu' }
        : metric.type === 'Tab' ? { key: 'other-tab', label: 'หน้าอื่น', kind: 'ui' } : { key: 'helper', label: 'บริการเสริม (network/audio ฯลฯ)', kind: 'helper' });
      const row = grouped.get(owner.key) || { ...owner, mb: 0, cpu: 0 };
      row.mb += mb; row.cpu += Number(metric.cpu?.percentCPUUsage) || 0;
      grouped.set(owner.key, row);
    }
    const processes = [...grouped.values()].map((row) => ({ ...row, cpu: Math.round(row.cpu * 10) / 10 }));
    const unlocked = profiles.filter((profile) => dashboardData.get(profile.id)?.screenSaver === false).map((profile) => profile.id);
    const names = Object.fromEntries(profiles.map((profile) => [profile.id, statsName(profile)]));
    statsRecorder.recordRam({ totalMb, processes, visible: dashboardIsOpen ? 'dashboard' : visibleAccountId || '', unlocked, names });
  } catch (error) { console.warn('[App Lumivara] RAM stats sample failed:', error.message); }
}
// ---- Junk loot value (items picked up per hour, valued with the user's price table) ----
const JUNK_POLL_MS = 5 * 60_000;
let junkLoot = null;
let junkPolling = false;
const junkBagReadAt = new Map(); // accountId -> last time the game's bag grid was read
const junkBagObservedAt = new Map();
const JUNK_BAG_MS = 5000; // bag check every 5 s (finer than 1 min so sales mid-minute do not hide pickups); a reading counts once the next page read confirms it
// Reads the ETC counts straight from the game's bag grid (already in the page; nothing is clicked or sent).
// Dev-only debug log (logs/junk-debug.log in the project folder): what the socket sent and what was counted, to check the numbers.
function junkDebug(profile, data, counted) {
  if (app.isPackaged) return;
  const lines = [];
  const stamp = new Date().toISOString();
  for (const row of data.bagTrace || []) lines.push(`${stamp} [${profile.characterName}] packet ${JSON.stringify(row)}`);
  if ((data.killTimes || []).length) lines.push(`${stamp} [${profile.characterName}] kills +${data.killTimes.length}`);
  for (const gain of data.bagGains || []) lines.push(`${stamp} [${profile.characterName}] gain ${gain.id} +${gain.n} (${gain.before} -> ${gain.after}, via ${gain.via}) at ${new Date(gain.at).toISOString()} map=${data.location?.mapKey || '-'} counted=${counted && counted[gain.id] ? 'yes' : 'no'}`);
  if (!lines.length) return;
  const dir = path.join(app.getAppPath(), 'logs');
  void fs.mkdir(dir, { recursive: true }).then(() => fs.appendFile(path.join(dir, 'junk-debug.log'), `${lines.join('\n')}\n`)).catch(() => {});
}
function junkObserveBag(profile, data) {
  if (!junkLoot || !data?.bagItems || !profile.characterName) return;
  // (data.bagItems exists once the page has seen a full inventory on the socket)
  const now = Date.now();
  junkBagReadAt.set(profile.id, now);
  // Real time: the page records every increase it sees on the socket (with its own time); each dashboard poll hands them over.
  void junkLoot.addGains({ name: profile.characterName, gains: data.bagGains || [], kills: data.killTimes || [], bag: data.bagItems, now, mapKey: data.location?.mapKey, mapName: data.location?.mapName }).then((counted) => junkDebug(profile, data, counted)).catch(() => {});
}
async function junkPoll() {
  if (!junkLoot || junkPolling) return;
  junkPolling = true;
  try {
    for (const profile of profiles) {
      if (!profile.characterName || Date.now() - (junkBagReadAt.get(profile.id) || 0) < 120_000) continue; // the game's own bag is read every few seconds; Explorer is only the fallback
      try { await junkLoot.observe({ name: profile.characterName, holdings: holdingsFromPlayer(await fetchCharacter(profile.characterName)), source: 'explorer' }); } catch { /* Explorer busy or character hidden: try next round */ }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    await junkLoot.flush();
  } finally { junkPolling = false; }
}
ipcMain.handle('junk:summary', async (event, days = 1) => {
  if (event.sender !== windowRef?.webContents || !junkLoot) return null;
  return { ...(await junkLoot.summary({ days: [1, 7, 30].includes(days) ? days : 1 })), catalog: await junkLoot.catalog() };
});
ipcMain.handle('junk:rates', async (event) => {
  if (event.sender !== windowRef?.webContents || !junkLoot) return null;
  const rates = await junkLoot.rates();
  // Say where each character's bag data comes from, so the card can explain a missing number.
  const now = Date.now();
  for (const profile of profiles) {
    if (!profile.characterName) continue;
    const key = profile.characterName.toLowerCase();
    const source = now - (junkBagReadAt.get(profile.id) || 0) < 30_000 ? 'game' : 'none';
    rates[key] = { perMin: null, ...(rates[key] || {}), source };
  }
  return rates;
});
ipcMain.handle('junk:export-prices', async (event) => {
  if (event.sender !== windowRef?.webContents || !junkLoot) return null;
  return JSON.stringify(await junkLoot.exportPrices());
});
ipcMain.handle('junk:import-prices', async (event, text) => {
  if (event.sender !== windowRef?.webContents || !junkLoot || typeof text !== 'string' || text.length > 100_000) return -1;
  try { return await junkLoot.importPrices(JSON.parse(text)); } catch { return -1; }
});
ipcMain.handle('junk:set-price', async (event, id, value) => {
  if (event.sender !== windowRef?.webContents || !junkLoot) return false;
  return junkLoot.setPrice(String(id), value);
});
ipcMain.handle('junk:refresh', async (event) => {
  if (event.sender !== windowRef?.webContents || !junkLoot) return false;
  await junkPoll(); return true;
});
ipcMain.handle('stats:summary', async (event, days = 1) => {
  if (event.sender !== windowRef?.webContents || !statsRecorder) return null;
  return statsRecorder.summary({ days: [1, 7, 30].includes(days) ? days : 1 });
});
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
// Market search presets (drawer tab "ตลาด"): runs only when the user presses a preset or reset button.
let marketObservations = null;
// Dev runs keep the file in the project (builds/, gitignored) so it can be read without the system app-data folder.
const marketObservationsFile = () => (app.isPackaged ? path.join(app.getPath('userData'), 'market-observations.json') : path.join(__dirname, '..', 'builds', 'market-observations.json'));
const marketSearchInFlight = new Set();
async function runMarketCommand(event, accountId, kind, input) {
  if (event.sender !== drawerView?.webContents || accountId !== visibleAccountId) return { error: 'คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก' };
  const profile = profiles.find((item) => item.id === accountId);
  const view = gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed()) return { error: 'ไม่พบบัญชีที่เลือก' };
  if (!isAllowedGameUrl(view.webContents.getURL())) return { error: 'กรุณาเปิดหน้าเกมของบัญชีนี้ก่อน' };
  const config = kind === 'search' ? marketSearch.normalizeSearch(input) : null;
  if (kind === 'search' && !config) return { error: 'ไม่พบ preset นี้' };
  if (marketSearchInFlight.has(accountId)) return { error: 'กำลังค้นหาอยู่' };
  marketSearchInFlight.add(accountId);
  try {
    const state = await view.webContents.executeJavaScript(marketSearch.stateScript(), true).catch(() => null);
    if (!state?.open) {
      // Open the market with the game's own key (Z) only when it is not open yet.
      view.webContents.focus();
      view.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Z' });
      view.webContents.sendInputEvent({ type: 'char', keyCode: 'z' });
      view.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Z' });
      await new Promise((resolve) => setTimeout(resolve, 900));
    }
    const script = kind === 'search' ? marketSearch.searchScript(config) : marketSearch.resetScript();
    const result = await view.webContents.executeJavaScript(script, true);
    if (!result || typeof result !== 'object') throw new Error('no result');
    if (result.error || kind !== 'search') return result;
    marketObservations ||= marketSearch.createMarketObservations({ file: marketObservationsFile(), fs: require('node:fs/promises') });
    await marketObservations.record(config, result.rows).catch(() => {});
    const summary = await marketObservations.summary(config.presetId, config.set).catch(() => null);
    recordEvent(profile, 'info', `ค้นหาตลาด ${config.label}: ${result.rows.length} รายการ`);
    return { ...result, label: config.label, summary };
  } catch (error) {
    return { error: `ค้นหาตลาดไม่สำเร็จ: ${error.message || error}` };
  } finally {
    marketSearchInFlight.delete(accountId);
  }
}
ipcMain.handle('market:presets', () => ({ presets: marketSearch.PRESETS, labels: marketSearch.STAT_LABELS, sets: marketSearch.SET_NAMES, rarity: marketSearch.SET_RARITY }));
ipcMain.handle('market:observations', async () => {
  marketObservations ||= marketSearch.createMarketObservations({ file: marketObservationsFile(), fs: require('node:fs/promises') });
  const items = await marketObservations.list().catch(() => []);
  return { items, sets: marketSearch.SET_NAMES, rarity: marketSearch.SET_RARITY, presets: marketSearch.PRESETS };
});
ipcMain.handle('market:search', (event, accountId, input) => runMarketCommand(event, accountId, 'search', input));
ipcMain.handle('market:reset', (event, accountId) => runMarketCommand(event, accountId, 'reset'));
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
  const profile = profiles.find((item) => item.id === accountId && !item.gameOff);
  activeEntryAccountId = profile?.id || null;
  if (!profile) return { success: true, reason: 'account-entry-cancelled' };
  void runAccountEntryForProfile(profile, generation).catch((error) => {
    if (accountEntryIsCurrent(profile, generation)) publishAccountEntryStatus(profile, 'error', error.message || 'entry-failed', `เข้าเกมอัตโนมัติไม่สำเร็จ (${error.message || 'unknown'})`);
  });
  return { success: true, reason: 'account-entry-started', accountId };
});
// The drawer's buttons hand keyboard focus back to the visible game too (same rule as the main window's account page).
ipcMain.on('drawer:focus-game', (event) => {
  if (event.sender !== drawerView?.webContents || !visibleAccountId || !gameViewport) return;
  const view = gameViews.get(visibleAccountId);
  if (view && !view.webContents.isDestroyed() && !view.webContents.isLoadingMainFrame()) setImmediate(() => { if (!view.webContents.isDestroyed()) view.webContents.focus(); });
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
  if (view.webContents.isLoadingMainFrame()) view.webContents.once('did-finish-load', focusWhenReady);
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
  dailyTasks?.stop();
  void statsRecorder?.flush();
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
