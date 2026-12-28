// Sync between the user's computers through their own Cloudflare Worker (cloud/worker.js).
// This file says which data is shared and how it maps to this computer; the joining is in sync-engine.cjs and sync-merge.cjs.
// Never sent: game logins (they live in the browser session, not here), Telegram settings, the key of this computer.
// The store itself is made by main-cloud.cjs.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, safeStorage } = require('electron');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { createSyncEngine, newState } = require('./sync-engine.cjs');
const { mergeMaps, mergePkEntry, mergeDeaths, mergeChoice, mergeAccountField, canonical, isMap } = require('./sync-merge.cjs');
const { normalizeFarmPoint } = require('./farm-point-data.cjs');
const { normalizeSharedFarmPresets, readSharedFarmPresets } = require('./farm-presets-store.cjs');
const { readProfileStore } = require('./profile-store.cjs');
const { updateDeathRecord } = require('./dashboard-data.cjs');
const passiveSets = require('./passive-sets.cjs');
const { loadHistory } = require('./market-history.cjs');
const { WORKER_VERSION } = require('./cloud-setup.cjs');
const { core, appState, handle, on, define } = require('./main-core.cjs');

const TICK_MS = 10_000;
const PULL_MS = 60_000;
const OWN_MS = 5 * 60_000; // statistics
const START_WAIT_MS = 8000; const QUIT_WAIT_MS = 5000;
const KEEP_DAYS = 30;
const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const OWN_KEY = /^(stats|junk)\/([A-Za-z0-9-]{8,64})\/(\d{4}-\d{2}-\d{2})$/;
// Lists the app's own page keeps in its localStorage. The rest there (sidebar, window sizes, RAM timer) belongs to one computer.
const LOCAL = { sellPrices: 'lumivara-sell-prices', triagePrices: 'lumivara-triage-prices', filterPresets: 'lumivara-inventory-filter-presets',
  accountColors: 'lumivara-inventory-account-colors', setBuilder: 'lumivara-set-builder', accountOrder: 'lumivara.accountOrder' };
// These the page reads again every time it uses them, so they can be put in while it runs. The others wait until it loads.
const LIVE_LOCAL = ['sellPrices', 'triagePrices', 'filterPresets'];
const SALES_KEY = /^sales\/[A-Za-z0-9-]{8,64}$/; const SALES_MAX = 30_000; // market sales, for the prices on the web page
const MESSAGES = { unauthorized: 'Cloudflare ไม่รู้จักเครื่องนี้แล้ว กดเชื่อมต่อใหม่', offline: 'ต่ออินเทอร์เน็ตหรือ Cloudflare ไม่ได้', quota: 'Cloudflare ไม่รับข้อมูลชั่วคราว (อาจครบโควตาฟรีของวัน เริ่มใหม่ 07:00)',
  conflict: 'อีกเครื่องกำลังแก้ข้อมูลเดียวกัน จะลองใหม่เอง', server: 'Cloudflare ตอบผิดพลาด', empty: 'บน Cloudflare ยังไม่มีค่าที่ตั้งไว้ จึงไม่ได้เปลี่ยนอะไร' };

const inUserData = (...parts) => path.join(app.getPath('userData'), ...parts);
async function readJson(file) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function writeJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}
const localDay = (time) => { const d = new Date(time); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---- Accounts: the same account has another id on each computer, so shared data uses profile.syncId ----
const profileBySync = (syncId) => appState.profiles.find((profile) => (profile.syncId || profile.id) === syncId);
const toSync = (id) => appState.profiles.find((profile) => profile.id === id)?.syncId || id;
const fromSync = (syncId) => profileBySync(syncId)?.id || syncId;
const renameKeys = (map, rename) => Object.fromEntries(Object.entries(map || {}).map(([key, value]) => [rename(key), value]));
const baseOf = (key) => appState.syncState?.base[key]?.value || {};
// Entries of accounts that are not on this computer stay as they are, instead of looking deleted.
const withForeign = (key, map, syncIdOf = (entry) => entry) => {
  const foreign = Object.entries(baseOf(key)).filter(([entry]) => syncIdOf(entry) && !profileBySync(syncIdOf(entry)));
  return { ...Object.fromEntries(foreign), ...map };
};
function knownNames(profile) {
  const names = [profile.characterName, ...Object.keys(appState.passiveStore[profile.id] || {}).map((key) => key.slice(0, key.lastIndexOf('|')))];
  return [...new Set(names.filter(Boolean))].sort();
}
const sharesName = (names, profile) => knownNames(profile).some((name) => names.some((other) => other.toLowerCase() === name.toLowerCase()));

// The times in a point change when a file is loaded, so they are left out.
const plainPoint = (point) => { if (!point) return undefined; const { savedAt: _saved, observedAt: _observed, ...rest } = point; return rest; };
const GROUPS = { farm: 'farmConfig', buff: 'buffConfig', pk: 'pkWatch' };
const BOSS_FIELDS = ['bossClassId', 'returnClassId']; // the rest of worldBossConfig is the running round
function accountDoc(profile) {
  const automation = profile.automation || {};
  const base = baseOf(`acct/${profile.syncId}`);
  const doc = { main: base.main || profile.characterName, mainClass: base.mainClass || profile.className || '', names: [...new Set([...(base.names || []), ...knownNames(profile)])].sort(),
    farmPoint: plainPoint(automation.farmPoint), buffPoint: plainPoint(automation.buffPoint),
    buffPresets: automation.buffPresets?.map((item) => ({ ...item, point: plainPoint(item.point) })),
    saveModeOnTabSwitch: automation.saveModeOnTabSwitch, preset: profile.dashboardFarmPresetId || undefined, slot: profile.lastManualCharacterIndex };
  for (const [group, field] of Object.entries(GROUPS)) for (const [key, value] of Object.entries(automation[field] || {})) doc[`${group}/${key}`] = value;
  for (const key of BOSS_FIELDS) doc[`boss/${key}`] = automation.worldBossConfig?.[key];
  return JSON.parse(JSON.stringify(doc)); // drops the undefined ones
}
function accountBusy(profile) {
  const id = profile.id;
  const working = (controller) => ['enabled', 'stopping'].some((key) => controller?.snapshot()?.[key]);
  return appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id) || appState.dashboardFarmCommandInFlight.has(id) || appState.dashboardFarmPreflightInFlight.has(id)
    || appState.farmResumeAfterReload.has(id) || Boolean(appState.pkRuntime.get(id)?.safeReturnTxn) || working(appState.autoFarmControllers.get(id)) || working(appState.buffControllers.get(id));
}
const loadedPoint = (point) => normalizeFarmPoint(point, point.source === 'game-read' ? 'game-read' : 'manual');
async function applyAccountFields(profile, doc) {
  const next = { ...(profile.automation || {}) };
  for (const key of ['farmPoint', 'buffPoint']) {
    if (!doc[key]) delete next[key];
    else if (canonical(doc[key]) !== canonical(plainPoint(next[key]))) next[key] = await loadedPoint(doc[key]);
  }
  if (doc.buffPresets) next.buffPresets = await Promise.all(doc.buffPresets.map(async (item) => ({ ...item, point: await loadedPoint(item.point) }))); else delete next.buffPresets;
  if (typeof doc.saveModeOnTabSwitch === 'boolean') next.saveModeOnTabSwitch = doc.saveModeOnTabSwitch; else delete next.saveModeOnTabSwitch;
  for (const [group, field] of Object.entries(GROUPS)) {
    const values = Object.entries(doc).filter(([key]) => key.startsWith(`${group}/`)).map(([key, value]) => [key.slice(group.length + 1), value]);
    if (values.length) next[field] = Object.fromEntries(values); else delete next[field];
  }
  const boss = Object.fromEntries(BOSS_FIELDS.filter((key) => doc[`boss/${key}`] !== undefined).map((key) => [key, doc[`boss/${key}`]]));
  const pkChanged = canonical(next.pkWatch) !== canonical(profile.automation?.pkWatch);
  // Nothing above may be left half done, and the running round of World Boss is read again after the waiting.
  if (Object.keys(boss).length || profile.automation?.worldBossConfig) next.worldBossConfig = { ...(profile.automation?.worldBossConfig || {}), ...boss };
  if (profile.automation?.dailyTasks) next.dailyTasks = profile.automation.dailyTasks;
  profile.automation = next;
  if (doc.preset) profile.dashboardFarmPresetId = doc.preset; else delete profile.dashboardFarmPresetId;
  if (Number.isSafeInteger(doc.slot) && doc.slot >= 0 && doc.slot < 50) profile.lastManualCharacterIndex = doc.slot;
  if (pkChanged) { await core.releasePkAccess(profile.id); appState.pkRuntime.delete(profile.id); }
}
function showAccount(profile) {
  if (!appState.windowRef) return;
  core.send('accounts:dashboard', core.dashboardAccountSnapshot(profile));
  if (profile.id === appState.visibleAccountId) core.sendDrawer('drawer:automation', core.emptyAutomationSnapshot(profile.id, profile));
}
// The account made on this computer that has the same character as a shared one, before the two are linked.
function unlinkedMatch(doc) {
  const names = Array.isArray(doc?.names) ? doc.names : [];
  const free = appState.profiles.filter((item) => !item.syncId && sharesName(names, item));
  return free.find((item) => item.characterName === doc.main) || free[0];
}
async function applyAccount(syncId, doc, whole) {
  let profile = profileBySync(syncId);
  if (!profile) {
    profile = unlinkedMatch(doc);
    if (profile) {
      // First meeting of the two: what only this computer had set stays, what both had set follows the store.
      if (!whole) doc = mergeMaps({ local: accountDoc(profile), remote: doc, mergeField: mergeAccountField });
      profile.syncId = syncId;
    } else {
      // Not on this computer yet: it is added switched off, so no game opens by itself. The user logs in once here.
      const used = new Set(appState.profiles.map((item) => item.name.toLowerCase()));
      let number = 1; while (used.has(`account-${number}`)) number += 1;
      profile = { id: appState.profiles.some((item) => item.id === syncId) ? randomUUID() : syncId, syncId, name: `account-${number}`, createdAt: new Date().toISOString(),
        characterName: String(doc.main || ''), className: String(doc.mainClass || ''), gameOff: true, syncAdded: true };
      appState.profiles.push(profile);
      if (appState.windowRef) {
        appState.dashboardManagedSavers.add(profile.id);
        appState.dashboardMaintenanceDesiredSave.set(profile.id, true);
        core.reportProfileState(profile, 'offline', 'เพิ่มบัญชีจากอีกเครื่อง · เปิดสวิตช์แล้วล็อกอินหนึ่งครั้ง');
      }
    }
  }
  await putAccountFields(profile, doc, whole);
}
async function putAccountFields(profile, doc, whole) {
  if (whole && profile.automation?.worldBossConfig) for (const key of BOSS_FIELDS) delete profile.automation.worldBossConfig[key];
  await applyAccountFields(profile, doc);
  await core.saveProfiles();
  if (appState.windowRef) core.notifyAccounts();
  await appState.farmEffectsControllers.get(profile.id)?.configure(profile.automation?.farmConfig || {});
  appState.autoFarmControllers.get(profile.id)?.updateConfig(profile.automation?.farmConfig || {});
  showAccount(profile);
}
// An account becomes shared once its character is known. If the other computer's copy was already added here (switched off) and
// the user then added and logged in to the same account by hand, the hand-made one takes its place.
async function shareNewAccounts() {
  let changed = false;
  for (const profile of [...appState.profiles]) {
    if (profile.syncAdded && !profile.gameOff) { delete profile.syncAdded; changed = true; }
    if (profile.syncId || !profile.characterName) continue;
    const copy = appState.profiles.find((item) => item.syncAdded && item.gameOff && !appState.gameViews.has(item.id) && sharesName(knownNames(item), profile));
    if (copy && accountBusy(profile)) continue;
    changed = true;
    if (!copy) { profile.syncId = profile.id; continue; }
    const doc = accountDoc(copy);
    appState.profiles = appState.profiles.filter((item) => item !== copy);
    profile.syncId = copy.syncId;
    if (appState.passiveStore[copy.id]) appState.passiveStore[profile.id] = { ...appState.passiveStore[copy.id], ...(appState.passiveStore[profile.id] || {}) };
    await applyAccountFields(profile, doc);
    showAccount(profile);
  }
  if (!changed) return;
  await core.saveProfiles();
  if (appState.windowRef) core.notifyAccounts();
}

// ---- Shared lists ----
const presetDoc = (preset) => ({ name: preset.name, point: plainPoint(preset.point), farmConfig: preset.farmConfig });
async function presetsDoc() {
  const doc = Object.fromEntries(appState.sharedFarmPresets.map((preset) => [preset.id, presetDoc(preset)]));
  // A preset this version cannot read (a map it does not know) is dropped from the list here, but it was not deleted.
  for (const [id, preset] of Object.entries(baseOf('presets'))) {
    if (!doc[id] && !(await normalizeSharedFarmPresets([{ ...preset, id }], normalizeFarmPoint)).length) doc[id] = preset;
  }
  return doc;
}
async function applyPresets(doc) {
  const current = appState.sharedFarmPresets;
  const arrived = Object.entries(doc).filter(([id]) => !current.some((preset) => preset.id === id));
  const kept = [];
  const moved = new Map(); // the same preset made on both computers before the first sync
  for (const preset of current) {
    if (!doc[preset.id]) continue;
    const twin = arrived.find(([, other]) => canonical(other) === canonical(presetDoc(preset)));
    if (twin) moved.set(preset.id, twin[0]);
    else kept.push(canonical(doc[preset.id]) === canonical(presetDoc(preset)) ? preset : { ...doc[preset.id], id: preset.id });
  }
  const next = await normalizeSharedFarmPresets([...kept, ...arrived.map(([id, preset]) => ({ ...preset, id }))], normalizeFarmPoint);
  await core.saveSharedFarmPresets(next);
  appState.sharedFarmPresets = next;
  let changed = false;
  for (const profile of appState.profiles) if (moved.has(profile.dashboardFarmPresetId)) { profile.dashboardFarmPresetId = moved.get(profile.dashboardFarmPresetId); changed = true; }
  if (changed) await core.saveProfiles();
  for (const profile of appState.profiles) showAccount(profile);
}

const pkEntry = (row, rename) => ({ name: row.name, kills: Number(row.kills) || 0, watched: row.watched === true, manual: row.manual === true,
  firstBy: row.firstBy ? { ...row.firstBy, accountId: rename(row.firstBy.accountId) } : null, byAccount: renameKeys(row.byAccount, rename) });
async function applyPk(doc) {
  const rows = new Map(appState.pkLedger.map((row) => [row.key, row]));
  // Rows are changed in place: the PK watcher can be holding one of them.
  appState.pkLedger = Object.entries(doc).map(([key, entry]) => Object.assign(rows.get(key) || {}, { key, ...pkEntry(entry, fromSync) }));
  await core.savePkLedger();
}
async function applyDeaths(doc, whole) {
  if (whole) for (const [id, row] of appState.dashboardDeaths) if (!doc[toSync(id)]) appState.dashboardDeaths.set(id, updateDeathRecord({ ...row, count: 0, log: [] }, null));
  for (const [syncId, row] of Object.entries(doc)) {
    const id = fromSync(syncId);
    appState.dashboardDeaths.set(id, updateDeathRecord({ ...(appState.dashboardDeaths.get(id) || {}), count: row.count, log: row.log }, null));
    const profile = profileBySync(syncId);
    if (profile) showAccount(profile);
  }
  await core.saveDashboardDeaths();
}
function partyDoc() {
  const { members, leaderId, lanternEnabled } = appState.partySyncConfig;
  return withForeign('party', { ...Object.fromEntries(members.map((id) => [`m/${toSync(id)}`, true])), leaderId: leaderId ? toSync(leaderId) : '', lanternEnabled: lanternEnabled === true },
    (entry) => (entry.startsWith('m/') ? entry.slice(2) : ''));
}
const isHere = (id) => appState.profiles.some((profile) => profile.id === id);
async function applyParty(doc) {
  const wanted = Object.keys(doc).filter((key) => key.startsWith('m/')).map((key) => fromSync(key.slice(2))).filter(isHere);
  const members = [...appState.partySyncConfig.members.filter((id) => wanted.includes(id)), ...wanted.filter((id) => !appState.partySyncConfig.members.includes(id))];
  await core.savePartySyncConfig({ members, leaderId: doc.leaderId ? fromSync(doc.leaderId) : '', lanternEnabled: doc.lanternEnabled === true });
}
async function applyTicks(doc) {
  const set = await core.loadOpenSet();
  set.ticked = new Set(Object.keys(doc).map(fromSync).filter(isHere));
  await core.saveOpenSet();
  if (appState.windowRef) core.send('sync:ticks', null);
}
async function applyShortcuts(doc) {
  const used = new Set();
  const bindings = Object.fromEntries(Object.keys(appState.FARM_SHORTCUT_DEFAULTS).map((action) => {
    const value = Object.hasOwn(doc, action) ? doc[action] : appState.farmShortcutBindings[action];
    const free = value && core.isValidFarmShortcutBinding(value) && !used.has(value); // the same key changed to two actions on two computers: the first keeps it
    if (free) used.add(value);
    return [action, free ? value : ''];
  }));
  await fs.writeFile(appState.farmShortcutStorePath, JSON.stringify(bindings, null, 2));
  appState.farmShortcutBindings = bindings;
  if (appState.windowRef) core.publishFarmShortcutBindings();
}
function passiveDoc(accountId) {
  const doc = {};
  for (const [key, raw] of Object.entries(appState.passiveStore[accountId] || {})) {
    passiveSets.normalizeRecord(raw).presets.forEach((group, index) => { if (group.current || group.sets.some((set) => set.length)) doc[`${key}/${index}`] = group; });
  }
  return doc;
}
async function applyPassives(accountId, doc, whole) {
  if (whole) appState.passiveStore[accountId] = {};
  const records = appState.passiveStore[accountId] ||= {};
  const raw = {};
  for (const [entry, group] of Object.entries(doc)) {
    const at = entry.lastIndexOf('/');
    (raw[entry.slice(0, at)] ||= { presets: [] }).presets[Number(entry.slice(at + 1))] = group;
  }
  for (const [key, record] of Object.entries(raw)) records[key] = passiveSets.normalizeRecord(record);
  appState.passiveEpochs.set(accountId, (appState.passiveEpochs.get(accountId) || 0) + 1);
  await core.savePassiveStore();
}

// ---- Files that change rarely are only read again when their time changed ----
async function readCached(file) {
  let stat;
  try { stat = await fs.stat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const known = appState.syncFiles.get(file);
  if (known?.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.value;
  const value = JSON.parse(await fs.readFile(file, 'utf8'));
  appState.syncFiles.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, value });
  return value;
}
async function inventoryDocs() {
  const docs = new Map();
  const dir = core.inventoryDir();
  let names = [];
  try { names = await fs.readdir(dir); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const name of names) {
    const match = name.match(/^([0-9a-f]{1,120})\.json$/);
    if (!match) continue;
    try {
      const snapshot = await readCached(path.join(dir, name));
      if (snapshot?.characterName) docs.set(`inventory/${match[1]}`, { kind: 'newest', value: { stamp: Math.max(Number(snapshot.syncedAt) || 0, Number(snapshot.bagReadAt) || 0), snapshot } });
    } catch { /* being written or damaged: next round */ }
  }
  return docs;
}

// ---- Statistics: each computer sends its own days, and shows them together with the days of the others ----
function mapTotals(totals, rename) {
  return { ...totals, accounts: renameKeys(totals.accounts, rename), wallet: renameKeys(totals.wallet, rename), timeline: renameKeys(totals.timeline, rename), deathLog: renameKeys(totals.deathLog, rename),
    episodes: (totals.episodes || []).map((episode) => ({ ...episode, accountId: rename(episode.accountId) })) };
}
// The completed market sales this computer has read, so the web page can work out the same prices. Tier VI only, like the
// "ขายของ" page. The file changes only when the user presses "อัปเดตราคาตลาด", so it is not packed and compared every time.
async function salesDoc(docs, known) {
  const state = appState.syncState; const key = `sales/${state.device}`; const file = core.marketHistoryFile();
  let mtime;
  try { mtime = (await fs.stat(file)).mtimeMs; } catch { return; }
  const base = state.base[key];
  if (state.sales?.mtime === mtime && known(key) && base.hash !== '?' && base.rev > state.sales.rev) return; // the store has it
  const { sales, updatedAt } = await loadHistory(file);
  if (!sales.length) return;
  if (state.sales?.mtime !== mtime) state.sales = { mtime, rev: base?.rev || 0 };
  docs.set(key, { kind: 'own', value: { stamp: updatedAt || 0, total: sales.length,
    sales: sales.filter((sale) => sale.tier === 6).slice(0, SALES_MAX).map(({ price, slot, refine, set, bonuses }) => [price, slot, refine, set, bonuses]) } });
}
async function ownDocs(known) {
  const docs = new Map();
  const device = appState.syncState.device;
  await appState.statsRecorder?.flush();
  const now = Date.now();
  for (let back = 0; back < KEEP_DAYS; back += 1) {
    const day = localDay(now - back * DAY_MS);
    const wanted = (key) => back < 2 || !known(key); // older days do not change any more
    const statsKey = `stats/${device}/${day}`; const junkKey = `junk/${device}/${day}`;
    if (wanted(statsKey)) {
      const totals = await readJson(inUserData('stats', `totals-${day}.json`)).catch(() => null);
      if (totals) docs.set(statsKey, { kind: 'own', value: mapTotals(totals, toSync) });
    }
    if (wanted(junkKey) && appState.junkLoot?.hoursOf) {
      const hours = await appState.junkLoot.hoursOf(day);
      if (Object.keys(hours).length) docs.set(junkKey, { kind: 'own', value: hours });
    }
  }
  await salesDoc(docs, known);
  const oldest = localDay(now - (KEEP_DAYS + 1) * DAY_MS);
  for (const key of Object.keys(appState.syncState.base)) { const match = key.match(OWN_KEY); if (match && match[2] === device && match[3] < oldest) docs.set(key, { kind: 'own', value: null }); }
  return docs;
}
const remoteFile = (key) => { const [, kind, device, day] = key.match(OWN_KEY); return inUserData('sync-remote', `${kind}_${device}_${day}.json`); };
async function storeRemote(key, value) {
  if (!OWN_KEY.test(key)) return;
  if (value) await writeJson(remoteFile(key), value); else await fs.rm(remoteFile(key), { force: true });
}
async function remoteDays(kind, wantedDay = '') {
  let names = [];
  try { names = await fs.readdir(inUserData('sync-remote')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const out = [];
  for (const name of names) {
    const [type, , day] = name.replace(/\.json$/, '').split('_');
    if (type !== kind || !DAY.test(day || '') || (wantedDay && day !== wantedDay)) continue;
    try { const value = await readJson(inUserData('sync-remote', name)); if (value) out.push(value); } catch { /* being written */ }
  }
  return out;
}
const syncOtherTotals = async (day) => (await remoteDays('stats', day)).map((totals) => mapTotals(totals, fromSync));
const syncOtherJunk = () => remoteDays('junk');

// ---- The page's localStorage lists. What arrives is handed over when the page loads: a running page holds old copies in memory. ----
const parseLocal = (name, text) => { let value; try { value = JSON.parse(text); } catch { return null; } return name === 'accountOrder' ? (Array.isArray(value) ? { ids: value.map(toSync) } : null) : isMap(value) ? value : null; };
const localText = (name, doc) => JSON.stringify(name === 'accountOrder' ? (doc.ids || []).map(fromSync) : doc);
function syncLocalSeen(values) {
  const state = appState.syncState;
  if (!state || !isMap(values)) return;
  state.localSeen ||= {};
  for (const [name, storageKey] of Object.entries(LOCAL)) {
    const text = values[storageKey];
    const seen = typeof text === 'string' ? parseLocal(name, text) : {};
    if (!seen) continue;
    if (state.localPending[name]) state.localPending[name] = mergeMaps({ base: state.localSeen[name] || {}, local: seen, remote: state.localPending[name], localIsLater: true });
    state.localSeen[name] = seen;
  }
  void core.saveSyncState();
}
// running: only what a running page can take.
function syncLocalTake(running = false) {
  const state = appState.syncState;
  if (!state) return {};
  const out = {};
  for (const [name, doc] of Object.entries(state.localPending)) {
    if (!LOCAL[name] || (running && !LIVE_LOCAL.includes(name))) continue;
    out[LOCAL[name]] = localText(name, doc); (state.localSeen ||= {})[name] = doc;
    delete state.localPending[name];
  }
  if (!running) state.localPending = {};
  appState.syncNeedsReload = Object.keys(state.localPending).length > 0;
  void core.saveSyncState();
  return out;
}

// ---- What the engine asks for ----
const MERGE_DOCS = ['presets', 'pk', 'deaths', 'party', 'ticks', 'shortcuts', 'triage', 'junk-prices'];
function syncKindOf(key) {
  if (OWN_KEY.test(key) || SALES_KEY.test(key)) return 'own';
  if (/^inventory\/[0-9a-f]{1,120}$/.test(key)) return 'newest';
  if (/^(acct|passive)\/[A-Za-z0-9-]{8,64}$/.test(key) || MERGE_DOCS.includes(key) || (key.startsWith('local/') && Object.hasOwn(LOCAL, key.slice(6)))) return 'merge';
  return null;
}
// Lists that a person never empties at once. Ticks and party members can be cleared with one press, so they are not here.
const syncGuarded = (key) => ['presets', 'pk', 'junk-prices', 'triage'].includes(key) || key.startsWith('local/');
// Lists all computers share; what belongs to an account that only this computer has is not one of them.
const syncEmptied = (key) => (MERGE_DOCS.includes(key) && key !== 'shortcuts') || key.startsWith('local/');
const syncMergeField = (key) => (key === 'pk' ? mergePkEntry : key === 'deaths' ? mergeDeaths : key === 'triage' ? mergeChoice : key.startsWith('acct/') ? mergeAccountField : null);
async function syncCollect({ own = false, ready = false, known = () => false, only = '' } = {}) {
  const docs = new Map();
  const put = async (key, read) => { if (only && only !== key) return; const value = await read(); if (value) docs.set(key, { kind: 'merge', value: JSON.parse(JSON.stringify(value)) }); };
  if (ready && !Object.keys(appState.syncState.inbox).some((key) => key.startsWith('acct/'))) await shareNewAccounts();
  for (const profile of appState.profiles) {
    if (!profile.syncId) continue;
    await put(`acct/${profile.syncId}`, () => accountDoc(profile));
    await put(`passive/${profile.syncId}`, () => passiveDoc(profile.id));
  }
  // Accounts taken off this computer stay in the store for the other one, and are not added here again.
  if (ready) {
    const ignored = new Set(appState.syncState.ignored);
    for (const key of Object.keys(appState.syncState.base)) if (key.startsWith('acct/')) { const id = key.slice(5); if (profileBySync(id)) ignored.delete(id); else ignored.add(id); }
    appState.syncState.ignored = [...ignored];
  }
  await put('presets', presetsDoc);
  await put('pk', () => Object.fromEntries(appState.pkLedger.map((row) => [row.key, pkEntry(row, toSync)])));
  await put('deaths', () => withForeign('deaths', Object.fromEntries([...appState.dashboardDeaths].filter(([, row]) => row.count > 0).map(([id, row]) => [toSync(id), { count: row.count, log: row.log }]))));
  await put('party', partyDoc);
  await put('ticks', async () => withForeign('ticks', Object.fromEntries([...(await core.loadOpenSet()).ticked].filter(isHere).map((id) => [toSync(id), true]))));
  await put('shortcuts', () => appState.farmShortcutBindings);
  await put('triage', () => core.triageChoices().read());
  await put('junk-prices', () => appState.junkLoot?.exportPrices());
  for (const name of Object.keys(LOCAL)) await put(`local/${name}`, () => appState.syncState.localPending[name] || appState.syncState.localSeen?.[name]);
  if (!only || only.startsWith('inventory/')) for (const [key, item] of await inventoryDocs()) if (!only || only === key) docs.set(key, item);
  if (own) for (const [key, item] of await ownDocs(known)) docs.set(key, item);
  return docs;
}
function syncBusy(key) {
  const [type, id] = key.split('/');
  if (type === 'acct') {
    let profile = profileBySync(id);
    if (!profile) {
      // First meeting while it is farming: the values wait, but the two are linked now. The lists that name accounts need it.
      const match = unlinkedMatch(appState.syncState.inbox[key]?.value);
      if (match && accountBusy(match)) { profile = match; profile.syncId = id; void core.saveProfiles().catch((error) => console.warn('[App Lumivara] Accounts could not be saved:', error.message)); }
    }
    return Boolean(profile) && accountBusy(profile);
  }
  if (type === 'passive') { const profile = profileBySync(id); return !profile ? !appState.syncState.ignored.includes(id) : appState.passiveInFlight.has(profile.id); }
  if (type === 'party') return appState.partySync?.snapshot()?.active === true;
  if (type === 'local') return !appState.syncState.localSeen?.[id];
  return false;
}
async function syncApply(key, doc, whole = false) {
  const at = key.indexOf('/'); const type = at < 0 ? key : key.slice(0, at); const id = at < 0 ? '' : key.slice(at + 1);
  if (type === 'acct') return appState.syncState.ignored.includes(id) ? undefined : applyAccount(id, doc, whole);
  if (type === 'passive') { const profile = profileBySync(id); return profile ? applyPassives(profile.id, doc, whole) : undefined; }
  if (type === 'inventory') { if (!isMap(doc.snapshot) || !Array.isArray(doc.snapshot.gear)) throw new Error('invalid snapshot'); return writeJson(path.join(core.inventoryDir(), `${id}.json`), doc.snapshot); }
  if (type === 'local') {
    appState.syncState.localPending[id] = doc;
    if (appState.windowRef) { if (LIVE_LOCAL.includes(id)) core.send('sync:local-arrived'); else appState.syncNeedsReload = true; }
    return undefined;
  }
  return { presets: applyPresets, pk: applyPk, deaths: applyDeaths, party: applyParty, ticks: applyTicks, shortcuts: applyShortcuts,
    triage: (value) => core.triageChoices().replace(value), 'junk-prices': (value) => appState.junkLoot.replacePrices(value) }[type](doc, whole);
}

// ---- Connection ----
const settingsFile = () => inUserData('sync-settings.json');
const stateFile = () => inUserData('sync-state.json');
function saveSyncState() {
  const save = appState.syncSaveQueue.catch(() => {}).then(() => (appState.syncState ? writeJson(stateFile(), appState.syncState) : undefined));
  appState.syncSaveQueue = save;
  return save;
}
// The key of this computer is locked with the system's own store (Keychain on Mac, DPAPI on Windows) where there is one.
// pending: the store is ready, but the user has not started the first sync yet.
async function writeSyncSettings({ url, key, device, pending = false }) {
  let sealed = '';
  try { if (await safeStorage?.isAsyncEncryptionAvailable?.()) sealed = (await safeStorage.encryptStringAsync(key)).toString('base64'); }
  catch (error) { console.warn('[App Lumivara] The sync key could not be locked, it is kept in the settings file:', error.message); }
  await writeJson(settingsFile(), { url, device, pending, ...(sealed ? { sealed } : { key }) });
}
async function readSyncSettings() {
  const saved = await readJson(settingsFile());
  if (!saved?.url) return null;
  if (!saved.sealed) return saved;
  const opened = await safeStorage.decryptStringAsync(Buffer.from(saved.sealed, 'base64'));
  return { ...saved, key: opened.result };
}
const deviceName = () => os.hostname().replace(/\.local$/, '');
function openSyncEngine({ url, key }) {
  appState.syncEngine?.close();
  appState.syncEngine = createSyncEngine({ url, key, state: appState.syncState, saveState: () => core.saveSyncState(),
    // Through core, so a running engine uses the newest code after a reload.
    docs: { collect: (options) => core.syncCollect(options), kindOf: (docKey) => core.syncKindOf(docKey), mergeField: (docKey) => core.syncMergeField(docKey), guarded: (docKey) => core.syncGuarded(docKey),
      busy: (docKey) => core.syncBusy(docKey), emptied: (docKey) => core.syncEmptied(docKey), apply: (docKey, doc, whole) => core.syncApply(docKey, doc, whole), store: (docKey, doc) => core.storeRemote(docKey, doc) } });
}
function syncStatus() {
  const state = appState.syncState;
  return { connected: Boolean(appState.syncEngine), url: appState.syncUrl, running: appState.syncRunning, lastAt: appState.syncLastAt, error: appState.syncError, needsReload: appState.syncNeedsReload,
    viewers: appState.webViewers, web: core.webReady(), webPin: appState.webPin, webPins: appState.syncStoreVersion >= 4,
    storeOld: Boolean(appState.syncEngine) && appState.syncStoreVersion > 0 && appState.syncStoreVersion < WORKER_VERSION,
    waiting: Object.keys(state?.inbox || {}).filter((key) => key.startsWith('acct/')).map((key) => profileBySync(key.slice(5))?.characterName).filter(Boolean),
    needLogin: appState.profiles.filter((profile) => profile.syncAdded).map((profile) => profile.characterName || profile.name),
    devices: appState.syncDevices.map((device) => ({ name: device.name, platform: device.platform, seen: device.seen, here: device.id === state?.device })) };
}
const publishSync = () => { if (appState.windowRef) core.send('sync:status', core.syncStatus()); };
async function runSync(options = {}) {
  if (!appState.syncEngine || appState.resetInProgress) return false;
  appState.syncRunning = true;
  core.publishSync();
  try {
    if (options.own) {
      const answer = await appState.syncEngine.hello(deviceName(), process.platform);
      appState.syncDevices = answer.devices || []; appState.syncStoreVersion = answer.version || 0; appState.webViewers = answer.viewers || 0; appState.webPin = answer.pin === true;
    }
    await appState.syncEngine.run(options);
    if (options.own) void core.sendPictures();
    appState.syncLastAt = Date.now(); appState.syncError = ''; appState.syncFailures = 0; appState.syncRetryAt = 0;
    return true;
  } catch (error) {
    appState.syncFailures += 1;
    appState.syncRetryAt = Date.now() + Math.min(15 * 60_000, 30_000 * 2 ** Math.min(appState.syncFailures, 6));
    appState.syncError = MESSAGES[error.code] || `sync ไม่สำเร็จ: ${error.message}`;
    console.warn('[App Lumivara] Sync failed:', error.code || '', error.message);
    return false;
  } finally { appState.syncRunning = false; core.publishSync(); }
}
async function syncTick() {
  const now = Date.now();
  if (!appState.syncEngine || appState.syncRunning || now < appState.syncRetryAt) return;
  const pullFirst = now - appState.syncPulledAt >= PULL_MS; const own = now - appState.syncOwnAt >= OWN_MS;
  if (pullFirst) appState.syncPulledAt = now;
  if (own) appState.syncOwnAt = now;
  if (!(await core.runSync({ pullFirst, own }))) appState.syncOwnAt = 0;
}
// Before the window opens, so the lists are already the newest ones. A slow connection does not hold the app back.
async function startSync() {
  let settings = null;
  try { settings = await readSyncSettings(); }
  catch (error) { appState.syncError = 'เปิดกุญแจ sync ของเครื่องนี้ไม่ได้ กดเชื่อมต่อใหม่'; console.warn('[App Lumivara] Sync settings could not be read:', error.message); }
  if (settings?.key && !settings.pending) {
    try { appState.syncState = await readJson(stateFile()) || { ...newState(settings.device || randomUUID()), url: settings.url }; }
    catch (error) { appState.syncError = 'อ่านไฟล์สถานะ sync ไม่ได้ จึงหยุด sync ไว้ก่อน'; console.warn('[App Lumivara] Sync state could not be read:', error.message); }
    if (appState.syncState) {
      appState.syncUrl = settings.url;
      openSyncEngine(settings);
      appState.syncPulledAt = Date.now();
      await core.settleWithin([core.runSync()], START_WAIT_MS);
    }
  }
  // Lists put back by "คืนค่าก่อน sync" wait for the page to load, also when this computer is not connected any more.
  if (!appState.syncState) {
    const left = await readJson(stateFile()).catch(() => null);
    if (Object.keys(left?.localPending || {}).length) appState.syncState = left;
  }
  core.startLive();
  appState.syncTimer ||= setInterval(() => { void core.syncTick().catch((error) => console.warn('[App Lumivara] Sync:', error.message)); }, TICK_MS);
}
// Once per quit. An update must not be held up, it installs right after.
function syncWantsQuit() {
  if (appState.syncQuitDone || !appState.syncEngine || appState.updateInProgress) return false;
  appState.syncQuitDone = true;
  return true;
}
async function syncBeforeQuit() {
  clearInterval(appState.syncTimer);
  const goodbye = core.stopLive();
  await core.settleWithin([Promise.allSettled([appState.statsRecorder?.flush(), appState.junkLoot?.flush()]).then(() => core.runSync({ own: true, force: true })), goodbye], QUIT_WAIT_MS);
}
// Asks the page for its lists, so they are in the backup and the next round.
async function freshLocalLists() {
  core.send('sync:local-request');
  await new Promise((resolve) => setTimeout(resolve, 500));
}
// reason: connect, cloud (before "ใช้ข้อมูลจาก Cloudflare ทั้งหมด") or restore (before "คืนค่าก่อน sync").
async function backupBeforeSync(reason) {
  const target = inUserData('sync-backup', new Date().toISOString().replace(/[:.]/g, '-'));
  await fs.mkdir(target, { recursive: true });
  for (const name of ['accounts.json', 'farm-presets.json', 'farm-shortcuts.json', 'party-sync.json', 'passive-sets.json', 'dashboard-deaths.json', 'pk-watch.json', 'open-set.json', 'triage-choices.json', 'stats', 'junk', 'inventory']) {
    try { await fs.cp(inUserData(name), path.join(target, name), { recursive: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (appState.syncState?.localSeen) await writeJson(path.join(target, 'page-lists.json'), { ...appState.syncState.localSeen, ...appState.syncState.localPending });
  await writeJson(path.join(target, 'about.json'), { reason }); // last: a folder without it was made by an older version or is not complete
}
const BACKUP = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;
// Oldest first: that one is from before the first sync.
async function syncBackups() {
  const names = (await fs.readdir(inUserData('sync-backup')).catch(() => [])).filter((name) => BACKUP.test(name)).sort();
  return Promise.all(names.map(async (id, index) => ({ id, at: Date.parse(id.replace(BACKUP, '$1T$2:$3:$4.$5Z')), first: index === 0,
    reason: (await readJson(inUserData('sync-backup', id, 'about.json')).catch(() => null))?.reason || 'connect' })));
}
// What a backup holds, in the form the documents have. Everything is read before anything is changed.
async function readBackup(id) {
  const file = (...parts) => inUserData('sync-backup', id, ...parts);
  const orNothing = async (read, fallback) => { try { return await read(); } catch (error) { if (error.code === 'ENOENT') return fallback; throw error; } };
  const [accounts, presets, shortcuts, party, passives, deaths, pk, openSet, triage, prices, lists] = await Promise.all([
    readProfileStore(file('accounts.json'), fs), orNothing(() => readSharedFarmPresets(file('farm-presets.json'), fs), []),
    ...['farm-shortcuts.json', 'party-sync.json', 'passive-sets.json', 'dashboard-deaths.json', 'pk-watch.json', 'open-set.json', 'triage-choices.json', path.join('junk', 'prices.json'), 'page-lists.json'].map((name) => readJson(file(name)))]);
  const docs = { presets: Object.fromEntries((await normalizeSharedFarmPresets(presets, normalizeFarmPoint)).map((preset) => [preset.id, presetDoc(preset)])),
    pk: Object.fromEntries((pk?.entries || []).map((row) => [row.key, pkEntry(row, toSync)])),
    deaths: Object.fromEntries(Object.entries(deaths || {}).filter(([, row]) => row.count > 0).map(([account, row]) => [toSync(account), { count: row.count, log: row.log || [] }])),
    party: { ...Object.fromEntries((party?.members || []).map((account) => [`m/${toSync(account)}`, true])), leaderId: party?.leaderId ? toSync(party.leaderId) : '', lanternEnabled: party?.lanternEnabled === true },
    shortcuts: shortcuts || appState.FARM_SHORTCUT_DEFAULTS, triage: triage?.choices || {}, 'junk-prices': prices || {},
    ticks: Object.fromEntries((openSet?.ticked || []).map((account) => [toSync(account), true])) };
  return { accounts, passives: passives || {}, docs, lists: lists || {} };
}
// Puts the settings of this computer back to a backup and stops its sync, so the old values are not sent to the others.
// Accounts and their logins stay; only accounts the sync added and nobody opened here are taken off again.
async function restoreBackup(id) {
  if (!(await syncBackups()).some((backup) => backup.id === id)) return { success: false, message: 'ไม่พบข้อมูลสำรองชุดนี้' };
  if (appState.syncRunning || appState.resetInProgress || appState.updateInProgress) return { success: false, message: 'แอปกำลัง sync หรือทำงานอื่นอยู่ รอสักครู่แล้วลองใหม่' };
  let backup;
  try { backup = await readBackup(id); } catch (error) { return { success: false, message: `อ่านข้อมูลสำรองไม่ได้ จึงไม่ได้เปลี่ยนอะไร: ${error.message}` }; }
  const kept = backup.accounts.map((saved) => ({ saved, profile: appState.profiles.find((profile) => profile.id === saved.id) })).filter(({ profile }) => profile);
  const working = kept.filter(({ profile }) => accountBusy(profile) || appState.passiveInFlight.has(profile.id)).map(({ profile }) => profile.characterName || profile.name);
  if (working.length) return { success: false, message: `หยุดฟาร์ม บัฟ หรือ World Boss ของตัวเหล่านี้ก่อน: ${working.join(', ')}` };
  if (appState.partySync?.snapshot()?.active) return { success: false, message: 'ปิดปาร์ตี้ sync ก่อน แล้วลองใหม่' };
  const url = appState.syncUrl || appState.syncState?.url || '';
  const device = await syncDeviceId();
  try {
    await freshLocalLists();
    if (appState.syncRunning) return { success: false, message: 'แอปกำลัง sync อยู่ รอสักครู่แล้วลองใหม่' };
    await backupBeforeSync('restore');
  } catch (error) { return { success: false, message: `สำรองข้อมูลปัจจุบันไม่ได้ จึงไม่ได้เปลี่ยนอะไร: ${error.message}` }; }
  await core.disconnectSync();
  try {
    // Nothing agreed before counts any more. The page takes its lists when it loads.
    const before = appState.syncState;
    appState.syncState = { ...newState(device), url, ignored: before?.ignored || [], localSeen: before?.localSeen || {}, localPending: Object.fromEntries(Object.entries(backup.lists).filter(([name]) => LOCAL[name])) };
    const unused = appState.profiles.filter((profile) => profile.syncAdded && profile.gameOff && !appState.gameViews.has(profile.id) && !kept.some((item) => item.profile === profile));
    appState.profiles = appState.profiles.filter((profile) => !unused.includes(profile));
    for (const { saved, profile } of kept) {
      await putAccountFields(profile, accountDoc({ ...saved, syncId: profile.syncId }), true);
      const records = backup.passives[profile.id] || {};
      appState.passiveStore[profile.id] = Object.fromEntries(Object.entries(records).map(([key, record]) => [key, passiveSets.normalizeRecord(record)]));
      appState.passiveEpochs.set(profile.id, (appState.passiveEpochs.get(profile.id) || 0) + 1);
    }
    await core.saveProfiles();
    await core.savePassiveStore();
    for (const [key, doc] of Object.entries(backup.docs)) await core.syncApply(key, doc, true);
    await fs.rm(inUserData('sync-remote'), { recursive: true, force: true }); // days of the other computers; they come again with the next connection
    // When this computer is connected again, a value that is still the restored one follows the store, and one changed after this is sent.
    for (const [key, item] of await core.syncCollect()) if (item.kind === 'merge') appState.syncState.base[key] = { rev: 0, hash: '?', value: item.value };
    await core.saveSyncState();
    appState.syncNeedsReload = Object.keys(appState.syncState.localPending).length > 0;
    if (appState.windowRef) core.notifyAccounts();
  } catch (error) {
    console.warn('[App Lumivara] The backup could not be put back completely:', error);
    return { success: false, message: `คืนค่าได้ไม่ครบ: ${error.message} หยุด sync ของเครื่องนี้ไว้แล้ว ลองกดคืนค่าอีกครั้งได้` };
  } finally { core.publishSync(); }
  return { success: true, message: `คืนค่าแล้ว และหยุด sync ของเครื่องนี้${appState.syncNeedsReload ? ' · ราคาที่ตั้ง ตัวกรอง และลำดับบัญชีจะกลับเมื่อเปิดแอปครั้งถัดไป' : ''}` };
}
// Puts what the store has in place of the settings of this computer. The store and the other computers are only read.
async function useCloudData() {
  if (!appState.syncEngine) return { success: false, message: 'ยังไม่ได้เชื่อมต่อ' };
  if (!appState.syncEngine.canTakeAll) return { success: false, message: 'ปิดแล้วเปิดแอปใหม่หนึ่งครั้งก่อน จึงจะใช้ปุ่มนี้ได้' }; // the engine from before an update while the app runs
  if (appState.syncRunning) return { success: false, message: 'กำลัง sync อยู่ รอสักครู่' };
  try { await freshLocalLists(); await backupBeforeSync('cloud'); } catch (error) { return { success: false, message: `สำรองข้อมูลไม่ได้ จึงไม่ได้เปลี่ยนอะไร: ${error.message}` }; }
  appState.syncPulledAt = appState.syncOwnAt = Date.now();
  const success = await core.runSync({ takeAll: true, own: true, force: true });
  return { success, message: success ? 'ใช้ข้อมูลจาก Cloudflare แล้ว' : appState.syncError };
}

const fromMainPage = (event) => event.sender === appState.windowRef?.webContents;
handle('sync:get', (event) => (fromMainPage(event) ? core.syncStatus() : null));
// The id this computer has in the store; it stays the same when the store is set up again.
async function syncDeviceId() {
  if (appState.syncState?.device) return appState.syncState.device;
  const [state, settings] = await Promise.all([readJson(stateFile()).catch(() => null), readJson(settingsFile()).catch(() => null)]);
  return state?.device || settings?.device || randomUUID();
}
// First sync with a store that main-cloud.cjs has set up and checked.
// takeAll: this computer starts with what the store has, instead of joining the two.
async function connectSync(settings, { takeAll = false } = {}) {
  if (appState.syncRunning) return { success: false, message: 'กำลัง sync อยู่ รอสักครู่' };
  const previous = { state: appState.syncState, url: appState.syncUrl };
  try {
    // The same store again: what was agreed before still counts. Another store starts from nothing.
    const old = previous.state || await readJson(stateFile());
    appState.syncState = old && old.url === settings.url ? old : { ...newState(settings.device), url: settings.url };
    await freshLocalLists();
    await backupBeforeSync('connect');
    if (takeAll) appState.syncState.takeAll = true; // kept until it worked, also when the connection fails now
    await core.saveSyncState();
    await writeSyncSettings({ ...settings, pending: false });
    appState.syncUrl = settings.url; appState.syncError = '';
    openSyncEngine(settings);
    appState.syncPulledAt = appState.syncOwnAt = Date.now();
  } catch (error) {
    appState.syncState = previous.state; appState.syncUrl = previous.url;
    return { success: false, message: MESSAGES[error.code] || `เริ่ม sync ไม่สำเร็จ: ${error.message}` };
  }
  const success = await core.runSync({ own: true, force: true });
  return { success, message: success ? '' : appState.syncError };
}
handle('sync:now', async (event) => {
  if (!fromMainPage(event) || !appState.syncEngine) return { success: false, message: 'ยังไม่ได้เชื่อมต่อ' };
  appState.syncPulledAt = appState.syncOwnAt = Date.now();
  const success = await core.runSync({ own: true, force: true });
  return { success, message: success ? '' : appState.syncError };
});
async function disconnectSync() {
  appState.syncEngine?.close(); // no round may start any more
  await appState.syncEngine?.leave().catch((error) => console.warn('[App Lumivara] This computer could not be taken off the store:', error.message));
  await fs.rm(settingsFile(), { force: true });
  Object.assign(appState, { syncEngine: null, syncStoreVersion: 0, syncUrl: '', syncError: '', syncFailures: 0, syncRetryAt: 0 });
  core.publishSync();
}
handle('sync:disconnect', async (event) => {
  if (!fromMainPage(event)) return { success: false };
  await core.disconnectSync();
  return { success: true };
});
handle('sync:use-cloud', (event) => (fromMainPage(event) ? core.useCloudData() : { success: false }));
handle('sync:backups', (event) => (fromMainPage(event) ? syncBackups() : []));
handle('sync:restore', (event, id) => (fromMainPage(event) ? core.restoreBackup(id) : { success: false }));
on('sync:local', (event, values) => { if (fromMainPage(event)) core.syncLocalSeen(values); });
on('sync:local-take', (event, running) => {
  let lists = {};
  try { if (fromMainPage(event)) { lists = core.syncLocalTake(running === true); } } finally { event.returnValue = lists; } // the page waits for this answer
});

define({
  syncCollect, syncKindOf, syncMergeField, syncGuarded, syncEmptied, syncBusy, syncApply, storeRemote, syncOtherTotals, syncOtherJunk, syncLocalSeen, syncLocalTake, saveSyncState,
  writeSyncSettings, readSyncSettings, syncDeviceId, connectSync, disconnectSync, useCloudData, restoreBackup, syncDeviceName: deviceName,
  syncStatus, publishSync, runSync, syncTick, startSync, syncWantsQuit, syncBeforeQuit,
});
