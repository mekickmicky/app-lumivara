// Bag, storage, worn equipment and mail.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { fetchCharacter, buildSnapshot, downloadItemIcon, ICON_ID, EQUIPMENT_ASSETS, downloadEquipmentAsset } = require('./inventory-sync.cjs');
const { writeSnapshot, readAllSnapshots, deleteSnapshot } = require('./inventory-store.cjs');
const { bagDoubt, gearReadScript, normalizeBagGear } = require('./gear-reader.cjs');
const { equipmentReadScript, normalizeEquipment } = require('./equipment-reader.cjs');
const { mailClaimScript } = require('./mail-claim.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

handle('inventory:list', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return [];
  return readAllSnapshots(path.join(app.getPath('userData'), 'inventory'));
});
const inventoryDir = () => path.join(app.getPath('userData'), 'inventory');
const savedSnapshot = async (characterName) => (await readAllSnapshots(core.inventoryDir())).find((item) => item.characterName.toLowerCase() === characterName.toLowerCase());
// One press of "ซิงก์ข้อมูล": storage + bag from Explorer, then worn gear and Preset marks from the game page if it is open.
handle('inventory:sync', async (event, accountId = null) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, results: [] };
  const targets = appState.profiles.filter((profile) => profile.characterName && (!accountId || profile.id === accountId));
  const results = [];
  for (const profile of targets) {
    const result = { characterName: profile.characterName, ok: false };
    // User (2026-12-22): an account switched to Offline is not read, and its saved items are removed so old data does not mix in.
    if (profile.gameOff) {
      const sameName = (item) => item.characterName?.toLowerCase() === profile.characterName.toLowerCase();
      try { Object.assign(result, { ok: true, offline: true, cleared: !appState.profiles.some((item) => !item.gameOff && sameName(item)) && await deleteSnapshot(core.inventoryDir(), profile.characterName) }); }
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
    result.game = await core.queueGearRead(profile, async () => {
      if (!snapshot) return;
      try {
        const previous = await core.savedSnapshot(profile.characterName);
        for (const key of ['equipment', 'bagGear', 'bagReadAt']) if (previous?.[key]) snapshot[key] = previous[key];
        await writeSnapshot(core.inventoryDir(), snapshot);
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
handle('inventory:read-gear', async (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  return profile ? core.queueGearRead(profile) : { success: false, message: 'ไม่พบบัญชีนี้' };
});
handle('inventory:icons', async (event, ids = []) => {
  if (event.sender !== appState.windowRef?.webContents || !Array.isArray(ids)) return {};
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
const EQUIPMENT_READ_TIMEOUT_MS = 15_000;
const EQUIPMENT_READ_REASONS = {
  'save-mode-on': 'เกมกลับเข้า Save Mode ก่อนอ่านเสร็จ', 'equipment-window-missing': 'ตัวละครยังไม่เข้าเกม', 'equipment-window-not-opened': 'เปิดหน้าอุปกรณ์ในเกมไม่ได้',
  'equipment-not-ready': 'หน้าอุปกรณ์ในเกมยังไม่มีข้อมูล', cancelled: 'หน้าเกมไม่ตอบสนอง',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม', 'game-not-ready': 'ตัวละครยังไม่เข้าเกม',
};
function equipmentReadBlock(profile) {
  const id = profile.id;
  const view = core.partySyncView(id);
  if (!view || view.webContents.isCrashed()) return 'ยังไม่ได้เปิดหน้าเกมของบัญชีนี้';
  if (view.webContents.isLoadingMainFrame() || !appState.pageBridgeLifecycles.has(id) || !view.webContents.debugger.isAttached()) return 'เกมกำลังโหลด';
  if (appState.worldBossTransactions.has(id) || appState.worldBossPreparations.has(id)) return 'กำลังทำ World Boss';
  if (appState.partySync?.isSynced(id)) return 'กำลังใช้ปาร์ตี้ sync';
  if (appState.pkAccessReleases.has(id)) return 'กำลังหลบ PK';
  const farm = appState.autoFarmControllers.get(id)?.snapshot();
  if (appState.dashboardFarmPreflightInFlight.has(id) || appState.dashboardFarmCommandInFlight.has(id) || farm?.stopping
    || (farm?.enabled && !['AT_FARM', 'AT_FARM_CHANNEL_MISMATCH'].includes(farm.phase))) return 'กำลังกลับจุดฟาร์ม';
  const buff = appState.buffControllers.get(id)?.snapshot();
  if (buff?.enabled === true && buff.config?.characterRotationEnabled === true) return 'กำลังบัพสลับตัวละคร';
  if (appState.dailyTasks && Object.values(appState.dailyTasks.snapshot(profile)).some((task) => task.status === 'running')) return 'กำลังทำ Quest / Daily / Arena';
  if (appState.passiveInFlight.has(id) || appState.settingsInFlight.has(id) || appState.marketSearchInFlight.has(id)) return 'กำลังทำคำสั่งอื่นในเกมอยู่';
  return '';
}
async function readEquipmentFromGame(profile) {
  const epoch = appState.resetEpoch;
  const failed = (reason) => ({ success: false, message: EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120) });
  const blocked = core.equipmentReadBlock(profile);
  if (blocked) return failed(blocked);
  const access = await core.acquireDashboardGameAccess(profile, `equipment-read:${randomUUID()}`);
  if (!access.success) return failed(EQUIPMENT_READ_REASONS[access.reason] ? access.reason : `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})`);
  let timeout = null;
  try {
    const view = core.partySyncView(profile.id);
    if (!view || epoch !== appState.resetEpoch) return failed('หน้าเกมถูกปิด');
    const raw = await Promise.race([
      view.webContents.executeJavaScript(equipmentReadScript(randomUUID()), true),
      new Promise((resolve) => { timeout = setTimeout(() => {
        if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraEquipmentReadToken = null;').catch(() => {});
        resolve({ success: false, reason: 'cancelled' });
      }, EQUIPMENT_READ_TIMEOUT_MS); }),
    ]);
    if (epoch !== appState.resetEpoch) return failed('แอปถูกรีเซ็ต');
    if (!raw?.success) return failed(raw?.reason);
    const characterName = String(raw.characterName || profile.characterName || '').trim().slice(0, 48);
    if (!characterName) return failed('อ่านชื่อตัวละครไม่ได้');
    const equipment = normalizeEquipment(raw);
    // An empty read never replaces saved worn gear.
    if (equipment.items.length || !(await core.savedSnapshot(characterName))?.equipment?.items?.length) await core.saveGameGear(characterName, { equipment });
    return { success: true, snapshot: { characterName, equipment } };
  } catch (error) { return failed(error.message || error); }
  finally {
    clearTimeout(timeout);
    const released = await access.release().catch(() => null);
    if (epoch === appState.resetEpoch && !released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
async function saveGameGear(characterName, patch) {
  const blank = { version: 1, characterName, classId: patch.equipment?.classId || '', level: 0, syncedAt: 0, gearHidden: false, gear: [] };
  await writeSnapshot(core.inventoryDir(), { ...(await core.savedSnapshot(characterName) || blank), ...patch });
}
const BAG_READ_TIMEOUT_MS = 45_000;
const BAG_READ_REASONS = { 'bag-open-control-unavailable': 'ไม่พบปุ่มเปิดกระเป๋าในเกม', 'bag-window-not-opened': 'เปิดกระเป๋าในเกมไม่ได้', 'bag-window-closed': 'กระเป๋าถูกปิดก่อนอ่านเสร็จ', 'bag-tab-not-switched': 'เปลี่ยนกระเป๋าไปแท็บอุปกรณ์ไม่ได้' };
// Runs a page script that watches window[tokenName]; after the time limit the token is cleared, which makes the script stop.
async function runGameScript(profile, epoch, script, tokenName, timeoutMs) {
  const view = core.partySyncView(profile.id);
  if (!view || epoch !== appState.resetEpoch) return { success: false, reason: 'หน้าเกมถูกปิด' };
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
  const epoch = appState.resetEpoch;
  const reasonText = (reason) => BAG_READ_REASONS[reason] || EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120);
  if (!core.partySyncView(profile.id)) return { success: false, skipped: true, message: 'ไม่ได้เปิดหน้าเกม' };
  const blocked = core.equipmentReadBlock(profile);
  if (blocked) return { success: false, message: blocked };
  const access = await core.acquireDashboardGameAccess(profile, `gear-read:${randomUUID()}`);
  if (!access.success) return { success: false, message: EQUIPMENT_READ_REASONS[access.reason] || `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})` };
  const run = (script, tokenName, timeoutMs) => core.runGameScript(profile, epoch, script, tokenName, timeoutMs);
  const warnings = [];
  const warn = (text) => { warnings.push(text); console.warn(`[gear-read] ${profile.characterName}: ${text}`); };
  const result = { success: false, characterName: '', worn: null, preset: null, bagGear: null, warnings };
  const nameOf = (raw) => String(raw.characterName || profile.characterName || '').trim().slice(0, 48);
  try {
    const worn = await run(equipmentReadScript(randomUUID()), '__lumivaraEquipmentReadToken', EQUIPMENT_READ_TIMEOUT_MS);
    if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    if (!worn?.success) warn(`อ่านของสวมใส่ไม่ได้: ${reasonText(worn?.reason)}`);
    else {
      const equipment = normalizeEquipment(worn);
      if (!equipment.items.length) warn('อ่านของสวมใส่ได้ 0 ชิ้น ใช้ข้อมูลเดิม');
      else { result.characterName = nameOf(worn); await core.saveGameGear(result.characterName, { equipment }); result.worn = equipment.items.length; }
    }
    onStep('preset');
    const bag = await run(gearReadScript(randomUUID()), '__lumivaraGearReadToken', BAG_READ_TIMEOUT_MS);
    if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    if (!bag?.success) warn(`อ่าน Preset ในกระเป๋าไม่ได้: ${reasonText(bag?.reason)}`);
    else {
      const bagGear = (Array.isArray(bag.items) ? bag.items : []).map(normalizeBagGear).filter(Boolean);
      if (!bagGear.length) warn('อ่านกระเป๋าในเกมได้ 0 ชิ้น ใช้ข้อมูลเดิม');
      else {
        result.characterName = nameOf(bag); const doubt = bagDoubt(bag, await core.savedSnapshot(result.characterName)); if (doubt) bag.complete = false;
        if (!bag.complete) warn(doubt ? `อ่านกระเป๋าไม่ครบ: ${doubt}` : 'อาจอ่านกระเป๋าไม่ครบทุกแถว');
        await core.saveGameGear(result.characterName, { bagGear, bagReadAt: Date.now(), bagComplete: bag.complete === true, bagVerified: bag.complete === true });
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
    if (epoch === appState.resetEpoch && !released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
// `before` runs first in the same turn of the queue. Never rejects.
function queueGearRead(profile, before = async () => {}, onStep = undefined) {
  const reading = appState.equipmentReadChain.then(async () => {
    await before();
    appState.gearReads.add(profile.id);
    try { return await core.readGearFromGame(profile, onStep); } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => {
    console.warn(`[gear-read] ${profile.characterName}:`, error);
    return { success: false, message: String(error.message || error).slice(0, 120) };
  });
  appState.equipmentReadChain = reading;
  return reading;
}
handle('equipment:read', (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (appState.equipmentReads.has(accountId)) return appState.equipmentReads.get(accountId);
  const reading = appState.equipmentReadChain.then(() => core.readEquipmentFromGame(profile))
    .catch((error) => ({ success: false, message: String(error.message || error).slice(0, 120) }))
    .finally(() => { if (appState.equipmentReads.get(accountId) === reading) appState.equipmentReads.delete(accountId); });
  appState.equipmentReads.set(accountId, reading);
  appState.equipmentReadChain = reading;
  return reading;
});
const MAIL_CLAIM_TIMEOUT_MS = 40_000;
const MAIL_CLAIM_REASONS = {
  'save-mode-on': 'เกมกลับเข้า Save Mode ก่อนรับเสร็จ', 'mail-window-not-opened': 'เปิดหน้าจดหมายในเกมไม่ได้',
  'mail-claim-not-confirmed': 'กดรับแล้ว แต่ปุ่มยังกดได้อยู่ อาจรับไม่หมด (เช็กช่องกระเป๋า)', cancelled: 'หน้าเกมไม่ตอบสนอง',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม', 'game-not-ready': 'ตัวละครยังไม่เข้าเกม',
};
async function claimMailInGame(profile) {
  const epoch = appState.resetEpoch;
  const failed = (reason) => ({ success: false, message: MAIL_CLAIM_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 120) });
  const blocked = core.equipmentReadBlock(profile);
  if (blocked) return failed(blocked);
  const access = await core.acquireDashboardGameAccess(profile, `mail-claim:${randomUUID()}`);
  if (!access.success) return failed(MAIL_CLAIM_REASONS[access.reason] ? access.reason : `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})`);
  let timeout = null;
  try {
    const view = core.partySyncView(profile.id);
    if (!view || epoch !== appState.resetEpoch) return failed('หน้าเกมถูกปิด');
    const result = await Promise.race([
      view.webContents.executeJavaScript(mailClaimScript(randomUUID()), true),
      new Promise((resolve) => { timeout = setTimeout(() => {
        if (!view.webContents.isDestroyed()) void view.webContents.executeJavaScript('window.__lumivaraMailClaimToken = null;').catch(() => {});
        resolve({ success: false, reason: 'cancelled' });
      }, MAIL_CLAIM_TIMEOUT_MS); }),
    ]);
    if (epoch !== appState.resetEpoch) return failed('แอปถูกรีเซ็ต');
    if (!result?.success) return failed(result?.reason);
    const message = result.claimed ? 'รับของทั้งหมดแล้ว' : 'ไม่มีของให้รับ';
    return result.closed ? { success: true, message } : failed(`${message} แต่ปิดหน้าจดหมายไม่ได้`);
  } catch (error) { return failed(error.message || error); }
  finally {
    clearTimeout(timeout);
    const released = await access.release().catch(() => null);
    if (epoch === appState.resetEpoch && !released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
handle('accounts:claim-mail', (event, accountId) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  if (!profile) return { success: false, message: 'ไม่พบบัญชีนี้' };
  if (appState.mailClaims.has(accountId)) return appState.mailClaims.get(accountId);
  const claiming = appState.equipmentReadChain.then(() => core.claimMailInGame(profile))
    .catch((error) => ({ success: false, message: String(error.message || error).slice(0, 120) }))
    .then((result) => {
      if (appState.profiles.includes(profile)) {
        core.recordEvent(profile, result.success ? 'info' : 'warning', `จดหมาย: ${result.message}`);
        core.partySyncView(accountId)?.webContents.send('accounts:passive-toast', { text: `จดหมาย: ${result.message}`, error: !result.success });
      }
      return result;
    })
    .finally(() => { if (appState.mailClaims.get(accountId) === claiming) appState.mailClaims.delete(accountId); });
  appState.mailClaims.set(accountId, claiming);
  appState.equipmentReadChain = claiming;
  return claiming;
});
// Frame, empty-slot and class pictures of the worn-equipment panel: downloaded once from the game's site, then read from disk.
handle('equipment:assets', async (event, ids = []) => {
  if (event.sender !== appState.windowRef?.webContents || !Array.isArray(ids)) return {};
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

define({
  inventoryDir, savedSnapshot, EQUIPMENT_READ_REASONS, equipmentReadBlock, readEquipmentFromGame, saveGameGear,
  BAG_READ_TIMEOUT_MS, BAG_READ_REASONS, runGameScript, readGearFromGame, queueGearRead, claimMailInGame,
});
