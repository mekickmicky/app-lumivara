// Ticked accounts that the Dashboard button opens one after another (the walking through them is in renderer/open-set.js).
// An account opened that way walks to its farm point once and farms there.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { applyFarmPreset } = require('./farm-presets-store.cjs');
const { setGameAutoDesired } = require('./game-auto-preferences.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

// Below this much free memory the next game waits (Windows). macOS says itself when it is short of memory: only its last
// level counts, as with 7 games open it already warns while the machine still runs well.
const WINDOWS_FREE_MB = 1500;
const LOADING_GAME_MB = 600;
const storePath = () => path.join(app.getPath('userData'), 'open-set.json');
const idSet = (value) => new Set(Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []);

// First start with this list, on the developer's machine only: character names to tick, written there by hand.
async function firstTicks() {
  if (app.isPackaged) return new Set();
  const names = new Set(JSON.parse(await fs.readFile(path.join(__dirname, '..', 'builds', 'start-list.json'), 'utf8')));
  return idSet(appState.profiles.filter((profile) => names.has(profile.characterName)).map((profile) => profile.id));
}
function loadOpenSet() {
  appState.openSetLoading ??= (async () => {
    try { appState.openSet = { ticked: idSet(JSON.parse(await fs.readFile(storePath(), 'utf8'))?.ticked) }; } catch (error) {
      // An unreadable file must not be replaced by an empty list: later saves would lose the ticks for good.
      if (error.code !== 'ENOENT') { appState.openSetLoading = null; throw error; }
      appState.openSet = { ticked: await firstTicks().catch(() => new Set()) };
      if (appState.openSet.ticked.size) await core.saveOpenSet().catch((saveError) => console.warn('[App Lumivara] Open list could not be saved:', saveError.message));
    }
    return appState.openSet;
  })();
  return appState.openSetLoading;
}
async function saveOpenSet() {
  const save = appState.openSetSaveQueue.catch(() => {}).then(async () => {
    const ticked = [...appState.openSet.ticked].filter((id) => appState.profiles.some((profile) => profile.id === id));
    const file = storePath();
    await fs.writeFile(`${file}.tmp`, JSON.stringify({ ticked }), 'utf8');
    await fs.rename(`${file}.tmp`, file);
  });
  appState.openSetSaveQueue = save;
  return save;
}
// true: wait before opening another game. null: this system does not say (Android asks by itself when memory is low).
async function memoryIsTight() {
  // Games that are still loading have not taken their memory yet.
  if (process.platform === 'win32') return require('node:os').freemem() / 1048576 < WINDOWS_FREE_MB + LOADING_GAME_MB * appState.openSetWalks.size;
  if (process.platform !== 'darwin') return null;
  return new Promise((resolve) => {
    require('node:child_process').execFile('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level'], { timeout: 5000 }, (error, stdout) => {
      const level = Number(String(stdout || '').trim()); // 1 normal, 2 warning, 4 critical
      resolve(error || !level ? null : level >= 4);
    });
  });
}
// The automatic RAM return (main-ram-return.cjs) closes and reopens pages too. It asks this before it starts, and an account is
// only opened here once its run is over. The page repeats "opening" every few seconds, so a reload of it cannot leave this on.
const OPENING_FRESH_MS = 15_000;
const openSetIsOpening = () => Date.now() - appState.openSetOpeningAt < OPENING_FRESH_MS;
const fromMainPage = (event) => event.sender === appState.windowRef?.webContents;
handle('accounts:open-set:get', async (event) => (fromMainPage(event) ? [...(await core.loadOpenSet()).ticked] : null));
handle('accounts:open-set:save', async (event, ids) => {
  if (!fromMainPage(event) || !Array.isArray(ids)) return { success: false, message: 'คำสั่งไม่ถูกต้อง' };
  try {
    const set = await core.loadOpenSet();
    set.ticked = idSet(ids);
    await core.saveOpenSet();
    return { success: true };
  } catch (error) { return { success: false, message: `บันทึกรายการที่ติ๊กไม่สำเร็จ: ${error.message}` }; }
});
// One walk to the farm point after entering, then Auto goes on; farm mode (walking back again and again) stays off.
// Same as the drawer's "เดินไปจุดฟาร์มครั้งเดียว" button. The storage read at login goes first (farmWaitsForLoginStorage).
const WALK_WAIT_MS = 240_000;
const walkBlocked = (id) => appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id) || core.accountInDungeon(id)
  || core.accountFollowsPartyLeader(id) || appState.buffControllers.get(id)?.snapshot()?.enabled === true;
async function walkToFarmAfterEntry(profile) {
  const { id } = profile;
  const waiting = appState.openSetWalks.has(id); // its loop goes on with the new deadline
  appState.openSetWalks.set(id, Date.now() + WALK_WAIT_MS);
  if (waiting) return;
  let reason = 'not-in-game-in-time';
  try {
    while (appState.profiles.includes(profile) && Date.now() < (appState.openSetWalks.get(id) || 0)) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const view = appState.gameViews.get(id);
      if (!view || view.webContents.isDestroyed() || view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(id)
        || !view.webContents.debugger.isAttached() || core.farmWaitsForLoginStorage(profile) || appState.dashboardFarmCommandInFlight.has(id)) continue;
      appState.resetEntryAccounts.delete(id); // the entry itself ended when the next account was opened
      if (!profile.automation?.farmPoint) { reason = 'no-farm-point'; break; }
      const controller = core.ensureAutoFarmController(profile);
      const live = controller.snapshot();
      if (live.stopping) continue;
      if (live.enabled || walkBlocked(id)) { reason = live.enabled ? 'farm-walk-already-on' : 'account-busy'; break; }
      appState.dashboardFarmOneShot.add(id);
      const started = controller.start(profile.automation.farmPoint, profile.automation.farmConfig || {});
      if (!started.success) appState.dashboardFarmOneShot.delete(id);
      else appState.openSetWalkedPages.set(id, appState.pageGenerations.get(id) || 0);
      reason = started.reason;
      core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
      break;
    }
  } catch (error) { reason = `failed: ${error.message}`; }
  appState.openSetWalks.delete(id);
  core.autoDebugLog(profile, 'open-set', `walk once: ${reason} at ${new Date().toISOString()}`);
}
// Called just before the page is opened, and again when the entry ended with an error. After entry the account walks to the
// farm point chosen on the Dashboard, else to its own. Without a farm point it only enters the game.
handle('accounts:open-set:prepare', async (event, accountId) => {
  const profile = fromMainPage(event) ? appState.profiles.find((item) => item.id === accountId) : null;
  if (!profile) return { farmPoint: false, firstTime: false };
  if (!appState.gameViews.has(accountId)) appState.resetEntryAccounts.add(accountId);
  core.autoDebugLog(profile, 'open-set', `opening at ${new Date().toISOString()}`);
  const entry = appState.accountEntryStatuses.get(accountId);
  if (entry?.phase === 'error') core.autoDebugLog(profile, 'open-set', `entry error=${entry.reason} at ${entry.updatedAt}`);
  const presetId = profile.dashboardFarmPresetId;
  if (appState.sharedFarmPresets.some((preset) => preset.id === presetId)) profile.automation = applyFarmPreset(profile.automation, appState.sharedFarmPresets, presetId);
  const farmPoint = Boolean(profile.automation?.farmPoint);
  if (farmPoint) {
    setGameAutoDesired(profile, true);
    appState.autoControlControllers.get(accountId)?.setDesired(core.effectiveGameAuto(profile));
  }
  appState.resetFarmAccounts.delete(accountId); // farm mode from before does not come back
  const walked = appState.gameViews.has(accountId) && appState.openSetWalkedPages.get(accountId) === (appState.pageGenerations.get(accountId) || 0);
  if (!walked) void core.walkToFarmAfterEntry(profile);
  if (farmPoint) await core.saveProfiles().catch((error) => console.warn('[App Lumivara] Farm point could not be saved:', error.message));
  // The light game settings of a new account are set once, just after entering, while it is on screen (main-game-settings.cjs).
  return { farmPoint, firstTime: !profile.gameSettingsAutoAppliedAt };
});
on('accounts:open-set:opening', (event, opening) => { if (fromMainPage(event)) appState.openSetOpeningAt = opening === true ? Date.now() : 0; });
// 'busy': another page is being closed or opened right now. 'tight': short of memory. '': go ahead.
handle('accounts:open-set:gate', async (event) => {
  if (!fromMainPage(event)) return '';
  if (appState.ramReturnBusy) return 'busy';
  const tight = await core.memoryIsTight();
  return appState.ramReturnBusy ? 'busy' : tight === true ? 'tight' : '';
});

define({ walkToFarmAfterEntry, loadOpenSet, saveOpenSet, memoryIsTight, openSetIsOpening });
