// Accounts: saved profiles, live info, entry, add / remove / on / off.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { accountTabDataScript, normalizeAccountTabData, updateSavedAccountTabData, liveAccountTabInfo } = require('./account-tab-data.cjs');
const { dispatchLoginAndConfirm } = require('./game-page-bridge.cjs');
const { normalizeFarmPoint, storedFarmPoint } = require('./farm-point-data.cjs');
const { normalizeSharedFarmPresets, readSharedFarmPresets, writeSharedFarmPresets } = require('./farm-presets-store.cjs');
const { runAccountEntryFlow } = require('./account-entry-flow.cjs');
const { writeProfileStore, readProfileStore } = require('./profile-store.cjs');
const { gameAutoDesired, setGameAutoDesired } = require('./game-auto-preferences.cjs');
const { updateDeathRecord } = require('./dashboard-data.cjs');
const { createStatsRecorder } = require('./stats-recorder.cjs');
const { createJunkLoot } = require('./junk-loot.cjs');
const junkDefaultPrices = require('./junk-default-prices.json');
const junkCatalog = require('./junk-catalog.json');
const junkMaps = require('./junk-maps.json');
const { core, appState, handle, define } = require('./main-core.cjs');

const MAX_EVENTS_PER_ACCOUNT = 500;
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
async function saveProfiles() {
  const save = appState.profileSaveQueue.catch(() => {}).then(async () => {
    await writeProfileStore(appState.profileStorePath, appState.profiles, fs);
  });
  appState.profileSaveQueue = save;
  return save;
}
async function saveSharedFarmPresets(presets = appState.sharedFarmPresets) {
  const save = appState.farmPresetSaveQueue.catch(() => {}).then(async () => {
    await writeSharedFarmPresets(appState.farmPresetStorePath, presets, fs);
  });
  appState.farmPresetSaveQueue = save;
  return save;
}
function clearLiveAccountInfo(accountId) {
  if (!appState.accountInfos.delete(accountId)) return;
  core.send('accounts:info', { accountId, level: '', silver: '', silverFull: '', hpPercent: null, spPercent: null });
}
async function refreshCharacter(profile) {
  const view = appState.gameViews.get(profile.id);
  if (appState.identityRefreshInFlight.has(profile.id) || !view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame()
    || !core.isAllowedGameUrl(view.webContents.getURL())) return;
  appState.identityRefreshInFlight.add(profile.id);
  try {
    const data = normalizeAccountTabData(await view.webContents.executeJavaScript(accountTabDataScript));
    if (!appState.profiles.includes(profile)) return;
    if (!data) {
      core.clearLiveAccountInfo(profile.id);
      return;
    }
    const changed = updateSavedAccountTabData(profile, data);
    const info = liveAccountTabInfo(profile.id, data);
    if (info) {
      const previous = appState.accountInfos.get(profile.id);
      if (data.saveMode && previous) {
        for (const key of ['level', 'silver', 'silverFull']) {
          if (!info[key]) info[key] = previous[key] || '';
        }
      }
      if (!previous || Object.keys(info).some((key) => info[key] !== previous[key])) {
        appState.accountInfos.set(profile.id, info);
        core.send('accounts:info', info);
      }
    } else core.clearLiveAccountInfo(profile.id);
    if (!changed) return;
    await core.saveProfiles();
    core.notifyAccounts();
    if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:state', core.drawerSnapshot());
  } catch (error) {
    console.warn('[App Lumivara] Could not refresh character:', error.message);
  } finally {
    appState.identityRefreshInFlight.delete(profile.id);
  }
}
// Background loop savings: nobody sees the account-tab HP/SP while the window is hidden or minimized,
// and a game page that already probed as ready only needs a re-check every PROBE_READY_RECHECK_MS.
const ACCOUNT_INFO_HIDDEN_MS = 5000;
const PROBE_READY_RECHECK_MS = 9000;
function windowIsSeen() {
  return Boolean(appState.windowRef && !appState.windowRef.isDestroyed() && appState.windowRef.isVisible() && !appState.windowRef.isMinimized());
}
function refreshAccountInfos() {
  const now = Date.now();
  const refreshInfo = core.windowIsSeen() || now - appState.accountInfoLastAt >= ACCOUNT_INFO_HIDDEN_MS;
  if (refreshInfo) appState.accountInfoLastAt = now;
  for (const profile of appState.profiles) {
    if (refreshInfo) void core.refreshCharacter(profile);
    core.rearmFarmEffects(profile); void core.watchLabLoop(profile); core.watchDungeonPresence(profile); core.resumeFarmAfterReload(profile);
  }
}
function refreshCharacters() {
  const now = Date.now();
  for (const profile of appState.profiles) {
    const view = appState.gameViews.get(profile.id);
    if (!view || view.webContents.isLoadingMainFrame()) continue;
    const settled = appState.accountReadiness.get(profile.id)?.game?.state === 'ready'
      && (appState.pageGenerations.get(profile.id) || 0) === appState.probeLastGeneration.get(profile.id);
    if (settled && now - (appState.probeLastAt.get(profile.id) || 0) < PROBE_READY_RECHECK_MS) continue;
    appState.probeLastAt.set(profile.id, now);
    appState.probeLastGeneration.set(profile.id, appState.pageGenerations.get(profile.id) || 0);
    void core.probeGamePage(profile, view);
  }
}
async function loadProfiles() {
  appState.profileStorePath = path.join(app.getPath('userData'), 'accounts.json');
  appState.farmPresetStorePath = path.join(app.getPath('userData'), 'farm-presets.json');
  appState.farmShortcutStorePath = path.join(app.getPath('userData'), 'farm-shortcuts.json');
  appState.partySyncConfigPath = path.join(app.getPath('userData'), 'party-sync.json');
  try {
    const savedParty = JSON.parse(await fs.readFile(appState.partySyncConfigPath, 'utf8'));
    appState.partySyncConfig = core.normalizePartySyncConfig(savedParty, false);
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Party Sync list could not be read'); }
  try {
    const saved = JSON.parse(await fs.readFile(appState.farmShortcutStorePath, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const validBinding = (_action, value) => core.isValidFarmShortcutBinding(value);
      const bindings = Object.fromEntries(Object.keys(appState.FARM_SHORTCUT_DEFAULTS).map((action) => [action,
        validBinding(action, saved[action]) ? saved[action]
          : ['toggleGameAuto', 'togglePartySync', ...core.PASSIVE_SET_ACTIONS].includes(action) && saved[action] === undefined
            && !Object.values(saved).includes(appState.FARM_SHORTCUT_DEFAULTS[action]) ? appState.FARM_SHORTCUT_DEFAULTS[action] : '']));
      const migrations = Object.keys(appState.FARM_SHORTCUT_DEFAULTS).filter((action) => appState.FARM_SHORTCUT_DEFAULTS[action] !== core.FARM_SHORTCUT_LEGACY_DEFAULTS[action]
        && saved[action] === core.FARM_SHORTCUT_LEGACY_DEFAULTS[action]);
      const customBindings = new Set(Object.keys(appState.FARM_SHORTCUT_DEFAULTS).filter((action) => saved[action]
        && saved[action] !== core.FARM_SHORTCUT_LEGACY_DEFAULTS[action] && validBinding(action, saved[action])).map((action) => saved[action]));
      for (const action of migrations) {
        const nextBinding = appState.FARM_SHORTCUT_DEFAULTS[action];
        bindings[action] = customBindings.has(nextBinding) ? '' : nextBinding;
      }
      appState.farmShortcutBindings = bindings;
      if (migrations.length) {
        try { await fs.writeFile(appState.farmShortcutStorePath, JSON.stringify(bindings, null, 2)); }
        catch (error) { console.warn('[App Lumivara] Migrated Farm shortcuts could not be saved:', error.message); }
      }
    }
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Farm shortcuts could not be read'); }
  appState.passiveStorePath = path.join(app.getPath('userData'), 'passive-sets.json');
  try {
    const saved = JSON.parse(await fs.readFile(appState.passiveStorePath, 'utf8'));
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) appState.passiveStore = saved;
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Passive sets could not be read'); }
  appState.dashboardStorePath = path.join(app.getPath('userData'), 'dashboard-deaths.json');
  appState.pkStorePath = path.join(app.getPath('userData'), 'pk-watch.json');
  appState.statsRecorder = createStatsRecorder({ dir: path.join(app.getPath('userData'), 'stats'), fs, others: (day) => core.syncOtherTotals(day) });
  void appState.statsRecorder.prune();
  appState.junkLoot = createJunkLoot({ dir: path.join(app.getPath('userData'), 'junk'), fs, others: () => core.syncOtherJunk(), defaults: junkDefaultPrices, catalog: junkCatalog, maps: junkMaps });
  try {
    const savedPk = JSON.parse(await fs.readFile(appState.pkStorePath, 'utf8'));
    const savedEntries = Array.isArray(savedPk.entries) ? savedPk.entries.filter((row) => row && typeof row.key === 'string' && typeof row.name === 'string').slice(0, 1000) : [];
    appState.pkLedger = core.normalizePkLedger(savedEntries);
    if (appState.pkLedger.length !== savedEntries.length || appState.pkLedger.some((row, index) => row.name !== savedEntries[index]?.name)) void core.savePkLedger().catch(() => {});
    if (savedPk.latches && typeof savedPk.latches === 'object') for (const [key, value] of Object.entries(savedPk.latches)) if (value === true || value?.dead === true) appState.pkLatches.set(key, value === true ? { dead: true, counted: true } : value);
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] PK records could not be read'); }
  appState.telegramSettingsPath = path.join(app.getPath('userData'), 'telegram-settings.json');
  try {
    const savedTelegram = JSON.parse(await fs.readFile(appState.telegramSettingsPath, 'utf8'));
    if (savedTelegram && typeof savedTelegram === 'object') appState.telegramSettings = {
      botToken: typeof savedTelegram.botToken === 'string' ? savedTelegram.botToken : '',
      chatId: typeof savedTelegram.chatId === 'string' ? savedTelegram.chatId : '',
      inventoryFull: savedTelegram.inventoryFull === true, characterDeath: savedTelegram.characterDeath === true,
    };
  } catch (error) { if (error.code !== 'ENOENT') console.warn('[App Lumivara] Telegram settings could not be read'); }
  try {
    const savedDeaths = JSON.parse(await fs.readFile(appState.dashboardStorePath, 'utf8'));
    if (savedDeaths && typeof savedDeaths === 'object' && !Array.isArray(savedDeaths)) {
      for (const [id, row] of Object.entries(savedDeaths)) appState.dashboardDeaths.set(id, updateDeathRecord(row, null));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[App Lumivara] Could not read dashboard history:', error.message);
  }
  try {
    const storedProfiles = await readProfileStore(appState.profileStorePath, fs);
    appState.profiles = storedProfiles
      .filter((profile) => typeof profile.id === 'string' && typeof profile.name === 'string');
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[App Lumivara] Could not read account profiles:', error.message);
    appState.profiles = [];
  }
  for (const profile of appState.profiles) {
    setGameAutoDesired(profile, gameAutoDesired(profile));
    if (!Number.isSafeInteger(profile.lastManualCharacterIndex) || profile.lastManualCharacterIndex < 0 || profile.lastManualCharacterIndex >= 50) {
      delete profile.lastManualCharacterIndex;
    }
  }
  let storedFarmPresets = null;
  try {
    storedFarmPresets = await readSharedFarmPresets(appState.farmPresetStorePath, fs);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.warn('[App Lumivara] Could not read shared farm presets:', error.message);
      throw error;
    }
  }
  const usedNames = new Set();
  for (const profile of appState.profiles) {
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
  for (const profile of appState.profiles) {
    if (profile.name) continue;
    let number = 1;
    while (usedNames.has(`account-${number}`)) number += 1;
    profile.name = `account-${number}`;
    usedNames.add(profile.name);
  }
  const legacyPresets = appState.profiles.flatMap((profile) => Array.isArray(profile.automation?.farmPresets) ? profile.automation.farmPresets : []);
  appState.sharedFarmPresets = await normalizeSharedFarmPresets([...(storedFarmPresets || []), ...legacyPresets], normalizeFarmPoint);
  await core.saveSharedFarmPresets();
  for (const profile of appState.profiles) {
    if (profile.automation && Object.hasOwn(profile.automation, 'farmPresets')) delete profile.automation.farmPresets;
  }
  await core.saveProfiles();
}
function recordEvent(profile, level, message) {
  const event = {
    accountId: profile.id,
    sequence: ++appState.eventSequence,
    at: new Date().toISOString(),
    level,
    message,
  };
  const events = appState.accountEvents.get(profile.id) || [];
  events.push(event);
  if (events.length > MAX_EVENTS_PER_ACCOUNT) events.shift();
  appState.accountEvents.set(profile.id, events);
  core.statsRecordEvent(profile, level, message);
  core.send('accounts:event', event);
  if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:event', event);
  return event;
}
function reportProfileState(profile, state, message, details = {}) {
  const event = core.recordEvent(profile, state === 'error' || state === 'crashed' ? 'error' : 'info', message);
  const status = { accountId: profile.id, state, sequence: event.sequence, ...details };
  appState.accountStates.set(profile.id, status);
  core.send('accounts:state', status);
}
function setAccountReadiness(profile, page, game, reason = null) {
  const readiness = {
    accountId: profile.id,
    page: { state: page, at: new Date().toISOString(), ...(reason ? { reason } : {}) },
    game: { state: game, at: new Date().toISOString(), ...(reason ? { reason } : {}) },
  };
  appState.accountReadiness.set(profile.id, readiness);
  core.send('accounts:readiness', readiness);
  return readiness;
}
function accountEntryIsCurrent(profile, generation) {
  return appState.profiles.includes(profile) && generation === appState.accountEntryGeneration && appState.activeEntryAccountId === profile.id;
}
function accountEntryIsVisible(profile, generation) {
  return core.accountEntryIsCurrent(profile, generation) && appState.visibleAccountId === profile.id && Boolean(appState.gameViewport);
}
function publishAccountEntryStatus(profile, phase, reason = '', message = '') {
  const status = { accountId: profile.id, phase, reason, message, updatedAt: new Date().toISOString() };
  appState.accountEntryStatuses.set(profile.id, status);
  core.send('accounts:entry-status', status);
}
// `background` ({ isCurrent }) enters the game without showing the account (main-ram-return.cjs).
async function runAccountEntryForProfile(profile, generation, { background = null } = {}) {
  const isCurrent = background ? background.isCurrent : () => core.accountEntryIsCurrent(profile, generation);
  const isShown = background ? isCurrent : () => core.accountEntryIsVisible(profile, generation);
  const visibleDeadline = Date.now() + 30_000;
  core.publishAccountEntryStatus(profile, 'waiting-page', '', 'กำลังแสดงบัญชีและรอหน้าเกมพร้อม');
  while (!background && isCurrent() && (!appState.gameViewport || appState.visibleAccountId !== profile.id) && Date.now() < visibleDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (!background && (!appState.gameViewport || appState.visibleAccountId !== profile.id)) {
    core.publishAccountEntryStatus(profile, 'error', 'account-not-visible', 'แสดงบัญชีนี้ไม่สำเร็จ กรุณาลองเลือกอีกครั้ง');
    return { success: false, reason: 'account-not-visible' };
  }
  const readState = async () => {
    if (!isCurrent()) return { success: false, reason: 'cancelled' };
    if (!isShown()) return { success: false, reason: 'account-not-visible' };
    const view = appState.gameViews.get(profile.id);
    if (!view || view.webContents.isDestroyed() || view.webContents.isCrashed()) return { success: false, reason: 'account-unavailable' };
    const url = view.webContents.getURL();
    if (core.isAllowedAuthUrl(url)) return { success: false, reason: 'authentication-required' };
    if (!core.isAllowedGameUrl(url)) return { success: false, reason: 'page-loading' };
    if (view.webContents.isLoadingMainFrame()) return { success: false, reason: 'page-loading' };
    if (!appState.pageBridgeLifecycles.has(profile.id) || !view.webContents.debugger.isAttached()) return { success: false, reason: 'bridge-unavailable' };
    try {
      return await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountEntryState' }, 5000);
    } catch { return { success: false, reason: 'bridge-unavailable' }; }
  };
  core.publishAccountEntryStatus(profile, 'checking', '', 'กำลังตรวจสอบหน้าเกม');
  const result = await runAccountEntryFlow({
    readState,
    lastManualCharacterIndex: Number.isSafeInteger(profile.lastManualCharacterIndex) ? profile.lastManualCharacterIndex : null,
    canSelectCharacter: () => (appState.resetEntryAccounts.has(profile.id) || (!appState.worldBossTransactions.has(profile.id) && !appState.worldBossPreparations.has(profile.id)))
      && !['enabled', 'stopping'].some((key) => appState.buffControllers.get(profile.id)?.snapshot()?.[key]),
    isCurrent,
    timeoutMs: 90_000,
    loginTimeoutMs: 30_000,
    clickStart: async () => {
      const view = appState.gameViews.get(profile.id);
      if (!isShown() || !view || view.webContents.isDestroyed()) return { success: false, reason: 'cancelled' };
      const response = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountClickStart' }, 5000).catch((error) => ({
        success: false,
        reason: /context.*destroyed|navigat|target.*closed/i.test(error.message || '') ? 'page-changed-during-command' : error.message || 'bridge-unavailable',
      }));
      if (response.success) core.publishAccountEntryStatus(profile, 'start-clicked', response.reason, 'เริ่มเกมแล้ว กำลังรอหน้าเลือกตัวละคร');
      return response;
    },
    selectCharacter: async (index, timeoutMs) => {
      const view = appState.gameViews.get(profile.id);
      if (!isShown() || !view || view.webContents.isDestroyed()) return { success: false, reason: 'cancelled' };
      core.publishAccountEntryStatus(profile, 'selecting-character', '', `กำลังเข้าเกมด้วยช่องตัวละคร ${index + 1}`);
      return dispatchLoginAndConfirm({
        dispatch: async () => {
          const picked = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'accountSelectCharacter', index }, 5000);
          // The game loads by itself from here, on screen or not: "เริ่มฟาร์ม" opens the next account now (renderer/open-set.js).
          if (picked?.success && isCurrent()) core.publishAccountEntryStatus(profile, 'character-picked', '', 'เลือกตัวละครแล้ว กำลังโหลดเข้าเกม');
          return picked;
        },
        readState: async () => { const response = await readState(); return response?.success ? response.state : null; },
        isCurrent,
        timeoutMs,
      });
    },
  });
  // In the game now, even if the user has already moved to another tab.
  if (result.success && result.reason !== 'selector-awaiting-manual-choice') core.resumeAfterReset(profile);
  if (!isCurrent()) return { success: false, reason: 'cancelled' };
  if (result.success && result.reason === 'selector-awaiting-manual-choice') {
    core.publishAccountEntryStatus(profile, 'manual-choice-needed', result.reason, 'หน้าเลือกตัวละครพร้อมแล้ว กรุณาเลือกตัวละครเองครั้งแรก');
  } else if (result.success && result.reason === 'already-in-game') {
    core.publishAccountEntryStatus(profile, 'already-in-game', result.reason, 'บัญชีนี้เข้าเกมอยู่แล้ว');
    void core.autoApplyGameSettingsOnce(profile);
  } else if (result.success) {
    core.publishAccountEntryStatus(profile, 'entered', result.reason, 'เข้าเกมแล้ว');
    void core.autoApplyGameSettingsOnce(profile);
  } else if (result.reason !== 'cancelled') {
    const message = result.reason === 'authentication-required' ? 'ต้องเข้าสู่ระบบในหน้าล็อกอินที่เปิดอยู่ก่อน'
      : result.reason === 'saved-character-slot-unavailable' ? 'ช่องตัวละครที่บันทึกไว้ไม่มีแล้ว กรุณาเลือกตัวละครด้วยตัวเอง'
        : result.reason === 'character-entry-controller-active' ? 'มีระบบเปลี่ยนตัวละครทำงานอยู่ จึงไม่ได้กดเลือกตัวละครซ้ำ'
        : result.reason === 'start-button-ambiguous' ? 'พบปุ่มเริ่มเกมหลายปุ่ม จึงไม่ได้กดปุ่มใด'
          : `เข้าเกมอัตโนมัติไม่สำเร็จ (${result.reason || 'unknown'})`;
    core.publishAccountEntryStatus(profile, 'error', result.reason || 'entry-failed', message);
  }
  return result;
}
handle('accounts:list', () => appState.profiles.map(core.publicProfile));
handle('accounts:add', async () => {
  const usedNames = new Set(appState.profiles.map((profile) => profile.name.toLowerCase()));
  let number = 1;
  while (usedNames.has(`account-${number}`)) number += 1;
  const name = `account-${number}`;
  const profile = { id: randomUUID(), name, createdAt: new Date().toISOString() };
  appState.profiles.push(profile);
  try {
    await core.saveProfiles();
  } catch (error) {
    appState.profiles.pop();
    throw error;
  }
  core.recordEvent(profile, 'info', 'เพิ่มบัญชี');
  if (appState.windowRef) core.makeGameView(profile);
  appState.dashboardManagedSavers.add(profile.id);
  appState.dashboardMaintenanceDesiredSave.set(profile.id, appState.dashboardIsOpen);
  appState.dashboardMaintenance?.reconcile();
  appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  core.notifyAccounts();
  return core.publicProfile(profile);
});
handle('accounts:remove', async (_event, accountId) => {
  const index = appState.profiles.findIndex((profile) => profile.id === accountId);
  if (index < 0) return false;
  const profile = appState.profiles[index];
  appState.buffControllers.get(profile.id)?.stop();
  appState.buffControllers.delete(profile.id);
  appState.buffLogs.delete(profile.id);
  appState.buffPointSessionBaselines.delete(profile.id);
  const result = await dialog.showMessageBox(appState.windowRef, {
    type: 'warning',
    buttons: ['ยกเลิก', 'ลบบัญชี'],
    defaultId: 0,
    cancelId: 0,
    title: 'ลบบัญชีออกจากรายการ',
    message: `ลบ ${profile.characterName || profile.name} ออกจากรายการหรือไม่?`,
    detail: 'ข้อมูล login ของ WebView จะยังอยู่ในเครื่องและไม่ได้ถูกลบใน prototype นี้',
  });
  if (result.response === 0) return false;
  appState.autoControlControllers.get(profile.id)?.dispose();
  appState.autoControlControllers.delete(profile.id);
  appState.worldBossControllers.get(profile.id)?.dispose();
  appState.worldBossControllers.delete(profile.id);
  appState.worldBossTransactions.delete(profile.id);
  appState.worldBossPreparations.delete(profile.id);
  appState.worldBossPersistSignatures.delete(profile.id);
  const bossLease = appState.worldBossAccessLeases.get(profile.id);
  appState.worldBossAccessLeases.delete(profile.id);
  if (bossLease) await bossLease.release();
  await appState.autoFarmControllers.get(profile.id)?.stop();
  appState.autoFarmControllers.delete(profile.id);
  await appState.farmEffectsControllers.get(profile.id)?.dispose();
  appState.farmEffectsControllers.delete(profile.id);
  core.recordEvent(profile, 'info', 'ลบบัญชีออกจากรายการ');
  appState.profiles.splice(index, 1);
  const view = appState.gameViews.get(profile.id);
  if (view) {
    appState.windowRef.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    appState.gameViews.delete(profile.id);
  }
  appState.partySync?.accountGone(profile.id);
  setTimeout(core.refreshPartyAutoDesired, 0);
  if (appState.partySyncConfig.members.includes(profile.id)) void core.savePartySyncConfig(appState.partySyncConfig).catch(() => {});
  appState.accountStates.delete(profile.id);
  appState.buffSurfaceByAccount.delete(profile.id);
  appState.buffOverlayByAccount.delete(profile.id);
  appState.accountEvents.delete(profile.id);
  appState.accountInfos.delete(profile.id);
  appState.accountReadiness.delete(profile.id);
  appState.dashboardData.delete(profile.id);
  appState.dashboardErrors.delete(profile.id);
  appState.dashboardDeaths.delete(profile.id);
  appState.dashboardMaintenanceDesiredSave.delete(profile.id);
  appState.dashboardManagedSavers.delete(profile.id);
  appState.dashboardMaintenanceStates.delete(profile.id);
  appState.dashboardMaintenance?.reconcile();
  appState.pageGenerations.delete(profile.id);
  await core.releasePkAccess(profile.id);
  appState.pkRuntime.delete(profile.id);
  for (const key of appState.pkLatches.keys()) if (key.startsWith(`${profile.id}:`)) appState.pkLatches.delete(key);
  await core.savePkLedger();
  if (appState.visibleAccountId === profile.id) appState.visibleAccountId = null;
  await core.saveProfiles();
  core.notifyAccounts();
  return true;
});
async function closeAccountGame(profile, message = 'ปิดเกมจากสวิตช์ในแถบบัญชี') {
  const id = profile.id;
  if (appState.activeEntryAccountId === id) { appState.accountEntryGeneration += 1; appState.activeEntryAccountId = null; }
  core.publishAccountEntryStatus(profile, 'cancelled', 'game-switched-off', 'ปิดเกมของบัญชีนี้แล้ว');
  appState.partySync?.accountGone(id);
  if (appState.packetCaptureAccountId === id) appState.packetCaptureAccountId = null;
  // Farm mode that was on goes back on when the game is switched on again, same as after an app reset.
  if (appState.farmResumeAfterReload.has(id) || (appState.autoFarmControllers.get(id)?.snapshot()?.enabled && !appState.dashboardFarmOneShot.has(id))) appState.resetFarmAccounts.add(id);
  appState.farmResumeAfterReload.delete(id);
  appState.resetEntryAccounts.delete(id);
  clearInterval(appState.worldBossJobWatches.get(id)?.timer);
  // An open World Boss round stays in accounts.json; its controller finishes it when the game is opened again.
  appState.worldBossControllers.get(id)?.dispose();
  appState.worldBossControllers.delete(id);
  appState.buffControllers.get(id)?.stop();
  const farm = appState.autoFarmControllers.get(id);
  const effects = appState.farmEffectsControllers.get(id);
  await core.settleWithin([
    Promise.resolve().then(() => farm?.dispose()), Promise.resolve().then(() => effects?.dispose()), core.flushAccountSessions(),
  ], 2000);
  appState.autoFarmControllers.delete(id);
  appState.farmEffectsControllers.delete(id);
  const view = appState.gameViews.get(id);
  appState.gameViews.delete(id);
  appState.pageGenerations.set(id, (appState.pageGenerations.get(id) || 0) + 1);
  if (view) {
    const contents = view.webContents;
    try { appState.windowRef?.contentView.removeChildView(view); } catch { /* already removed */ }
    if (contents && !contents.isDestroyed()) {
      const gone = new Promise((resolve) => contents.once('destroyed', resolve));
      contents.close();
      await core.settleWithin([gone], 2000);
    }
  }
  appState.autoControlControllers.get(id)?.setReady(false);
  // Hand back the Save Mode leases so none is left counted for the next page; there is no page to restore any more.
  void core.releasePkAccess(id);
  for (const leases of [appState.worldBossAccessLeases, appState.dashboardFarmAccessLeases, appState.farmTravelAccessLeases]) {
    const lease = leases.get(id);
    leases.delete(id);
    if (lease) void Promise.resolve().then(() => lease.release()).catch(() => {});
  }
  for (const state of [
    appState.pageBridgeLifecycles, appState.pageBridgeInstalls, appState.accountReadiness, appState.pkRuntime, appState.pkFarmDeaths,
    appState.worldBossTransactions, appState.worldBossPreparations, appState.worldBossPersistSignatures, appState.worldBossPlayerAuto, appState.worldBossCanvasRoomKeys,
    appState.worldBossJobWatches, appState.worldBossLowRenderApplied, appState.drawingPauseApplied,
    appState.dashboardFarmOneShot, appState.farmDeadSince, appState.farmTravelAutoSuppressed, appState.farmChannelClaims, appState.farmEffectsRearmAt, appState.farmMinimapFrames,
    appState.dashboardData, appState.dashboardErrors, appState.dashboardAccessStates, appState.dashboardStorageRefreshGeneration, appState.dashboardStorageLoginAt, appState.dashboardStorageKeyUsed,
    appState.backgroundSaveSyncRequestedAt, appState.partyMemberAutoOverride, appState.partyIdleSaverApplied, appState.dungeonPresence, appState.labLoopBusy, appState.labLoopChecks, appState.probeLastAt, appState.probeLastGeneration,
  ]) state.delete(id);
  core.clearLiveAccountInfo(id);
  core.clearBuffSurface(profile);
  setTimeout(() => { core.refreshPartyAutoDesired(); core.publishPartySync(); }, 0);
  if (appState.visibleAccountId === id) core.applyViewport(null);
  core.reportProfileState(profile, 'offline', message);
}
handle('accounts:set-game-open', async (event, accountId, open) => {
  if (event.sender !== appState.windowRef?.webContents || typeof open !== 'boolean') return { success: false, message: 'คำสั่งไม่ถูกต้อง' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (appState.resetInProgress) return { success: false, message: 'กำลังรีเซ็ตแอปอยู่' };
  if (appState.gameSwitchInFlight.has(accountId)) return { success: false, message: 'กำลังเปิด/ปิดเกมอยู่' };
  if ((profile.gameOff !== true) === open) return { success: true };
  appState.gameSwitchInFlight.add(accountId);
  try {
    if (open) delete profile.gameOff; else profile.gameOff = true;
    try { await core.saveProfiles(); }
    catch (error) {
      if (open) profile.gameOff = true; else delete profile.gameOff;
      return { success: false, message: `บันทึกสถานะเกมไม่สำเร็จ: ${error.message}` };
    }
    if (open) {
      // A World Boss round left open must not block picking the character on the way in (same as after a reset).
      appState.resetEntryAccounts.add(accountId);
      core.recordEvent(profile, 'info', 'เปิดเกมจากสวิตช์ในแถบบัญชี');
    }
    appState.dashboardMaintenance?.reconcile();
    core.notifyAccounts(); // the main page takes the game area away, or puts it back
    if (!open) await core.closeAccountGame(profile);
    core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
    return { success: true };
  } finally { appState.gameSwitchInFlight.delete(accountId); }
});
handle('accounts:reload', async (_event, accountId) => {
  const view = appState.gameViews.get(accountId);
  if (!view || view.webContents.isDestroyed()) return false;
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (profile) core.recordEvent(profile, 'info', 'สั่งโหลดหน้าใหม่');
  try {
    if (profile) await core.ensurePageBridge(profile, view.webContents);
  } catch (error) {
    if (profile) core.recordEvent(profile, 'error', `โหลดใหม่โดยไม่มี Game Bridge (${error.message})`);
    return false;
  }
  if (view.webContents.getURL() === 'about:blank') {
    try {
      await view.webContents.loadURL(core.GAME_URL);
      return true;
    } catch (error) {
      const reason = core.safeNetworkError(error.message);
      if (profile) core.reportProfileState(profile, 'error', `เปิดหน้าเกมไม่สำเร็จ (${reason})`, { error: reason });
      return false;
    }
  }
  view.webContents.reload();
  return true;
});

define({
  publicProfile, saveProfiles, saveSharedFarmPresets, clearLiveAccountInfo, refreshCharacter, windowIsSeen,
  refreshAccountInfos, refreshCharacters, loadProfiles, recordEvent, reportProfileState, setAccountReadiness,
  accountEntryIsCurrent, accountEntryIsVisible, publishAccountEntryStatus, runAccountEntryForProfile,
  closeAccountGame,
});
