// Passive sets.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const passiveSets = require('./passive-sets.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

const passiveKey = (state) => `${state.name}|${state.classId}`;
const PASSIVE_REASONS = {
  'passive-state-unavailable': 'ยังอ่าน passive จากเกมไม่ได้ เข้าเกมหรือโหลดหน้าใหม่ก่อน', 'bridge-unavailable': 'ยังเชื่อมกับหน้าเกมไม่ได้',
  'passive-class-changed': 'อาชีพเปลี่ยนระหว่างสลับ ลองกดใหม่', 'passives-not-confirmed': 'ส่งแล้วแต่เกมยังไม่เปลี่ยน', 'game-socket-unavailable': 'เกมหลุดการเชื่อมต่อ',
};
function savePassiveStore() {
  const text = JSON.stringify(appState.passiveStore, null, 2);
  appState.passiveSaveChain = appState.passiveSaveChain.then(() => fs.writeFile(appState.passiveStorePath, text))
    .catch((error) => console.warn('[App Lumivara] Passive sets could not be saved:', error.message));
  return appState.passiveSaveChain;
}
function passiveRecord(accountId, state) {
  const records = Object.hasOwn(appState.passiveStore, accountId) ? appState.passiveStore[accountId] : (appState.passiveStore[accountId] = {});
  const key = core.passiveKey(state);
  records[key] = passiveSets.normalizeRecord(Object.hasOwn(records, key) ? records[key] : null);
  return records[key];
}
async function readPassiveState(accountId) {
  const view = core.partySyncView(accountId);
  if (!view || view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(accountId) || !view.webContents.debugger.isAttached()) return null;
  const read = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'passiveState' }, 5000).catch(() => null);
  return read?.success ? read.state : null;
}
function passiveSnapshot(accountId, state) {
  if (!state) return { accountId, available: false };
  const record = core.passiveRecord(accountId, state);
  return { accountId, available: true, key: core.passiveKey(state), name: state.name, classId: state.classId, preset: state.preset,
    current: passiveSets.cleanSet(state.loadout), presets: record.presets.map(({ sets, active }) => ({ sets, active })), shortcuts: core.PASSIVE_SET_ACTIONS.map((action) => appState.farmShortcutBindings[action] || ''),
    choices: Object.keys(passiveSets.catalog.passives).filter((id) => passiveSets.canWear(id, state)) };
}
function pushPassives(accountId, state) {
  const snapshot = core.passiveSnapshot(accountId, state);
  const text = JSON.stringify(snapshot);
  if (accountId === appState.visibleAccountId && appState.passivePushed.get(accountId) !== text) { appState.passivePushed.set(accountId, text); core.sendDrawer('drawer:passives', snapshot); }
  return snapshot;
}
// Reads the game and lets the sets follow a Preset switch or a change made in the game's own window.
async function refreshPassives(accountId) {
  const epoch = appState.passiveEpochs.get(accountId) || 0;
  const state = await core.readPassiveState(accountId);
  if (appState.passiveInFlight.has(accountId) || (appState.passiveEpochs.get(accountId) || 0) !== epoch) return null;
  // Right after a change the packets may still be arriving, so the sets are only updated once it has settled.
  if (state?.settled && passiveSets.syncRecord(core.passiveRecord(accountId, state), state)) void core.savePassiveStore();
  return core.pushPassives(accountId, state);
}
async function passiveTick() {
  const accountId = appState.visibleAccountId;
  if (!accountId || appState.passiveTickBusy || appState.passiveInFlight.has(accountId)) return;
  appState.passiveTickBusy = true;
  // Another account came to the front: send its state again even when it has not changed.
  if (appState.passiveTickAccount !== accountId) { appState.passiveTickAccount = accountId; appState.passivePushed.clear(); }
  try { await core.refreshPassives(accountId); } catch { /* page busy; next tick */ } finally { appState.passiveTickBusy = false; }
}
// Wears one set (0-2) of the Preset in use; the shortcut keys give no expected job or Preset.
async function applyPassiveSet(profile, target, expectedKey = '', expectedPreset = null) {
  const accountId = profile.id;
  if (appState.passiveInFlight.has(accountId)) return { success: false, message: 'กำลังเปลี่ยน passive อยู่' };
  appState.passiveInFlight.add(accountId);
  const finish = (success, message) => {
    core.recordEvent(profile, success ? 'info' : 'warning', `Passive: ${message}`);
    const view = core.partySyncView(accountId);
    if (view) view.webContents.send('accounts:passive-toast', { text: message, error: !success });
    return { success, message };
  };
  try {
    const view = core.partySyncView(accountId);
    const state = await core.readPassiveState(accountId);
    if (!view || !state) return finish(false, PASSIVE_REASONS['passive-state-unavailable']);
    if (expectedKey && expectedKey !== core.passiveKey(state)) return finish(false, PASSIVE_REASONS['passive-class-changed']);
    if (expectedPreset !== null && expectedPreset !== state.preset) return finish(false, `ในเกมใช้ Preset ${state.preset + 1} อยู่ สลับ Preset ในเกมก่อน`);
    const record = core.passiveRecord(accountId, state);
    if (state.settled && passiveSets.syncRecord(record, state)) void core.savePassiveStore();
    const sets = record.presets[state.preset].sets;
    const label = (set) => `Preset ${state.preset + 1} · Set ${set + 1}`;
    const skills = passiveSets.wearable(sets[target], state);
    if (!skills.length) return finish(false, `${label(target)} ยังไม่มี passive ที่ใส่ได้ ตั้งในแผง Passive ก่อน`);
    if (passiveSets.sameSet(skills, passiveSets.cleanSet(state.loadout))) {
      record.presets[state.preset].active = target;
      void core.savePassiveStore();
      core.pushPassives(accountId, state);
      return finish(true, `${label(target)} ใช้อยู่แล้ว`);
    }
    const result = await core.evaluateBridgeRequest(view.webContents.debugger, { requestId: randomUUID(), action: 'passiveApply', skills, classId: state.classId }, 6000)
      .catch((error) => ({ success: false, reason: error.message }));
    if (!result.success) return finish(false, `เปลี่ยนเป็น ${label(target)} ไม่สำเร็จ · ${PASSIVE_REASONS[result.reason] || result.reason || 'ไม่ทราบสาเหตุ'}`);
    // The Preset can be switched in the game while waiting; then the next read sorts it out.
    if (result.state.preset === state.preset) {
      Object.assign(core.passiveRecord(accountId, result.state).presets[state.preset], { active: target, current: [...skills] });
      void core.savePassiveStore();
    }
    core.pushPassives(accountId, result.state);
    const skipped = sets[target].length - skills.length;
    return finish(true, `${label(target)} · ${skills.map((id) => passiveSets.catalog.passives[id].name).join(', ')}${skipped ? ` (ข้าม ${skipped} ตัวที่ใส่ไม่ได้)` : ''}`);
  } finally {
    appState.passiveEpochs.set(accountId, (appState.passiveEpochs.get(accountId) || 0) + 1);
    appState.passiveInFlight.delete(accountId);
  }
}
handle('passives:catalog', (event) => {
  if (event.sender !== appState.drawerView?.webContents) return null;
  return { classes: passiveSets.catalog.classes, passives: passiveSets.catalog.passives, slots: passiveSets.SLOT_COUNT };
});
handle('passives:images', async (event, ids = []) => {
  if (event.sender !== appState.drawerView?.webContents || !Array.isArray(ids)) return {};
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
handle('passives:get', async (event, accountId) => {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) return null;
  return core.refreshPassives(accountId);
});
handle('passives:save-set', async (event, accountId, key, preset, index, ids) => {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) return { success: false, message: 'บัญชีที่เปิดอยู่เปลี่ยนไปแล้ว' };
  if (!passiveSets.inRange(preset, passiveSets.PRESET_COUNT) || !passiveSets.inRange(index, passiveSets.SET_COUNT)) return { success: false, message: 'ไม่พบ set นี้' };
  const state = await core.readPassiveState(accountId);
  if (!state) return { success: false, message: PASSIVE_REASONS['passive-state-unavailable'] };
  if (key !== core.passiveKey(state)) return { success: false, message: PASSIVE_REASONS['passive-class-changed'] };
  const record = core.passiveRecord(accountId, state);
  record.presets[preset].sets[index] = passiveSets.cleanSet(ids).filter((id) => passiveSets.catalog.passives[id].classId !== state.classId);
  if (state.settled) passiveSets.syncRecord(record, state);
  await core.savePassiveStore();
  return { success: true, snapshot: core.pushPassives(accountId, state) };
});
handle('passives:apply', async (event, accountId, key, preset, index) => {
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId || !profile) return { success: false, message: 'บัญชีที่เปิดอยู่เปลี่ยนไปแล้ว' };
  if (!passiveSets.inRange(preset, passiveSets.PRESET_COUNT) || !passiveSets.inRange(index, passiveSets.SET_COUNT)) return { success: false, message: 'ไม่พบ set นี้' };
  return core.applyPassiveSet(profile, index, String(key || ''), preset);
});

define({
  passiveKey, savePassiveStore, passiveRecord, readPassiveState, passiveSnapshot, pushPassives, refreshPassives,
  passiveTick, applyPassiveSet,
});
