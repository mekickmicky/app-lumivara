// Sell list, sorting (triage) and market search.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { readAllSnapshots } = require('./inventory-store.cjs');
const { updateHistory, loadHistory } = require('./market-history.cjs');
const marketSearch = require('./market-search.cjs');
const { gameAutoDesired } = require('./game-auto-preferences.cjs');
const { sellList } = require('./price-estimator.cjs');
const { createTriageStore } = require('./triage-store.cjs');
const { normalizeJobs, actionTimeoutMs, bagActionScript } = require('./bag-actions.cjs');
const { bagDoubt, gearReadScript, normalizeBagGear, parseStats } = require('./gear-reader.cjs');
const { normalizeStorageJobs, visitTimeoutMs, storageVisitScript } = require('./storage-actions.cjs');
const { FILTER_IDS, FILTER_TIMEOUT_MS, WINDOW_REASONS, validFilter, isRecommended, fitFilter, gameFilterScript } = require('./game-filters.cjs');
const { MINE_TIMEOUT_MS, marketMineScript, mergeOwn, noteListing, noteTaken, ownForPage, TAKE_TIMEOUT_MS, TAKE_TEXT, MAX_TAKE, marketTakeScript, normalizeTake, sameName } = require('./market-own.cjs');
const { MAX_BATCH, LIST_TIMEOUT_MS, CHECK_TIMEOUT_MS, TRIAL_STAGES, TRIAL_REASONS, CARD_PROBLEM, nextStep, normalizeTrialPieces, trialProblem, trialTools, OWN_PROBLEM, marketOpenScript, marketCheckScript, checkMissing, trialListScript } = require('./market-trial.cjs');
const { nextSizes, learnRound, idleScript, closeStorageScript, normalizeSilver, silverProblem, spaceScript, passFrom, mayOpen, settle, bagProblem, VISIT } = require('./silver-run.cjs');
const { dashboardMaintenanceScript } = require('./dashboard-maintenance-controller.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

// Sell list: gear in each account's bag with a price estimated from recent completed market sales (Explorer data, not the in-game market).
const marketHistoryFile = () => path.join(app.getPath('userData'), 'market-history.json');
handle('market:update-history', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, reason: 'invalid-request' };
  if (appState.marketHistoryRunning) return { success: false, reason: 'busy' };
  appState.marketHistoryRunning = true;
  try {
    const result = await updateHistory(core.marketHistoryFile(), {
      onProgress: (progress) => { if (!event.sender.isDestroyed()) event.sender.send('market:history-progress', progress); },
    });
    return { success: true, ...result };
  } catch (error) {
    return { success: false, reason: String(error.message || error).slice(0, 80) };
  } finally {
    appState.marketHistoryRunning = false;
  }
});
handle('market:sell-list', async (event, options = {}) => {
  if (event.sender !== appState.windowRef?.webContents) return { items: [], sales: 0 };
  const allowed = new Set((Array.isArray(options?.sources) ? options.sources : ['bag']).filter((value) => value === 'bag' || value === 'storage'));
  const history = await loadHistory(core.marketHistoryFile());
  const snapshots = await readAllSnapshots(path.join(app.getPath('userData'), 'inventory'));
  return { items: sellList(snapshots, history.sales, allowed), sales: history.sales.length, updatedAt: history.updatedAt || 0, oldestTime: history.oldestTime || 0 };
});
// A store made before its file was loaded again lacks the newer functions, so it is replaced.
const triageChoices = () => (appState.triageStore?.saveAll ? appState.triageStore : (appState.triageStore = createTriageStore(app.getPath('userData'))));
handle('triage:choices', async (event) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, choices: {} };
  try { return { success: true, choices: await core.triageChoices().read() }; }
  catch (error) { console.warn(`[triage] reading choices failed: ${error.message || error}`); return { success: false, choices: {} }; }
});
handle('triage:save-choice', async (event, change) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false };
  // change is one piece, { many: [pieces] } for a whole filtered group, or { restore } to undo such a group.
  try {
    if (change?.restore && typeof change.restore === 'object') { await core.triageChoices().restore(change.restore); return { success: true }; }
    if (Array.isArray(change?.many)) return { success: true, before: await core.triageChoices().saveAll(change.many.slice(0, 20_000)) };
    await core.triageChoices().save(change); return { success: true };
  }
  catch (error) { console.warn(`[triage] saving a choice failed: ${error.message || error}`); return { success: false }; }
});
handle('triage:save-price', async (event, change) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false };
  try { await core.triageChoices().savePrice(change); return { success: true }; }
  catch (error) { console.warn(`[triage] saving a price failed: ${error.message || error}`); return { success: false }; }
});
// Sells, salvages and lists the bag pieces the user confirmed, then reads the bag again: a piece counts as done when it has left the bag.
const BAG_ACTION_REASONS = {
  'two-problems': 'เจอของไม่ตรงสองชิ้นติดกัน จึงหยุด',
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'bag-not-opened': 'เปิดกระเป๋าในเกมไม่ได้',
  'shop-not-available': 'เปิดร้าน Silver ไม่ได้', 'shop-basket-not-empty': 'ล้างรายการขายในร้านไม่ได้', 'shop-basket-mismatch': 'รายการในร้านไม่ตรงกับที่ยืนยัน จึงไม่ขาย', 'shop-sale-failed': 'ร้านไม่ยืนยันการขาย',
  'salvage-not-available': 'เปิดโหมดเลือกหลายชิ้นไม่ได้', 'salvage-count-mismatch': 'จำนวนที่จะย่อยไม่ตรงกับที่ยืนยัน จึงไม่ย่อย', 'salvage-confirm-missing': 'หน้าต่างยืนยันย่อยไม่ขึ้น',
  'market-not-available': 'เปิดตลาดไม่ได้', 'market-price-mismatch': 'ราคาในตลาดไม่ตรงกับที่ตั้งไว้ จึงไม่ลงขาย', 'market-confirm-missing': 'หน้าต่างยืนยันลงตลาดไม่ขึ้น', 'market-confirm-failed': 'กดยืนยันลงตลาดไม่ติด', 'market-no-answer': 'ตลาดไม่ตอบกลับ จึงหยุดลงขาย',
  'storage-not-opened': 'เปิดคลังในเกมไม่ได้', 'storage-far': 'ตอนนี้ใช้คลังไม่ได้ (ไม่มี Premium อยู่ไกล หรือตัวละครตาย)', 'storage-closed': 'คลังถูกปิดระหว่างทำ จึงหยุด', 'storage-empty': 'คลังไม่แสดงของ', 'storage-full': 'คลังเต็ม จึงหยุดเก็บ', 'storage-count-unknown': 'อ่านที่ว่างของคลังไม่ได้ จึงไม่เก็บ',
  'deposit-button-missing': 'ไม่พบปุ่มเก็บอุปกรณ์ในหน้าคลัง จึงไม่ได้เก็บ', 'store-asks': 'เกมถามก่อนเก็บอุปกรณ์ แอปไม่ตอบแทน ดูในเกมแล้วตอบเอง',
  'storage-filter-stuck': 'ล้างตัวกรองในคลังไม่ได้ จึงยังไม่แตะของ', 'bag-space-unknown': 'อ่านน้ำหนักกระเป๋าไม่ได้ จึงไม่ถอนของ', 'withdraw-no-answer': 'เกมไม่ตอบตอนถอนของ จึงหยุดถอน', 'deposit-no-answer': 'เกมไม่ตอบตอนฝากของกลับ',
  'salvage-changed': 'หน้ารายละเอียดเปลี่ยนก่อนกดยืนยัน จึงไม่ย่อย', 'salvage-no-answer': 'เกมไม่ตอบตอนย่อย จึงหยุดย่อย', 'filter-restore-failed': 'ใส่ตัวกรองในเกมกลับให้ไม่ครบ',
};
const reasonText = (reason) => BAG_ACTION_REASONS[reason] || core.EQUIPMENT_READ_REASONS[reason] || String(reason || 'ไม่ทราบสาเหตุ').slice(0, 160);
// Runs work(epoch) with Save Mode off and gives the page back afterwards.
async function withGamePage(profile, label, work) {
  const epoch = appState.resetEpoch;
  const blocked = core.equipmentReadBlock(profile);
  if (blocked) return { success: false, message: blocked };
  const access = await core.acquireDashboardGameAccess(profile, `${label}:${randomUUID()}`);
  if (!access.success) return { success: false, message: core.EQUIPMENT_READ_REASONS[access.reason] || `ปลด Save Mode ไม่ได้ (${access.reason || 'unknown'})` };
  try { return await work(epoch); } finally {
    const released = await access.release().catch(() => null);
    if (epoch === appState.resetEpoch && !released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
  }
}
// The whole bag as it is now, saved for the pages too. null when it could not be read in full, or when what was read cannot be all of it; the
// callers then neither pay nor sell, and nothing is saved. leaving: how many pieces the app has just sold or stored, so that an empty bag is believed.
const bagWhy = new Map(); const whyNot = (profile) => (bagWhy.get(profile.id) ? ` (${bagWhy.get(profile.id)})` : '');
async function readBagNow(profile, epoch, leaving = 0) {
  bagWhy.delete(profile.id);
  const bag = await core.runGameScript(profile, epoch, gearReadScript(randomUUID()), '__lumivaraGearReadToken', core.BAG_READ_TIMEOUT_MS);
  if (epoch !== appState.resetEpoch) return null;
  const refuse = (why) => { bagWhy.set(profile.id, why); console.warn(`[gear-read] the bag of ${profile.characterName} is not used: ${why} tab=${bag?.tab || '-'}>${bag?.tabNow || '-'} slots=${bag?.slotsSeen ?? '-'} space=${JSON.stringify(bag?.space ?? null)}`); core.recordEvent(profile, 'warning', `อ่านกระเป๋าไม่ครบ: ${why}`); return null; };
  if (!bag?.success) return refuse(core.BAG_READ_REASONS[bag?.reason] || reasonText(bag?.reason));
  if (bag.complete !== true || !Array.isArray(bag.items)) return refuse('เห็นไม่ครบทุกแถว');
  const characterName = String(bag.characterName || profile.characterName || '').trim().slice(0, 48); const doubt = bagDoubt(bag, await core.savedSnapshot(characterName), leaving); if (doubt) return refuse(doubt);
  await core.saveGameGear(characterName, { bagGear: bag.items.map(normalizeBagGear).filter(Boolean), bagReadAt: Date.now(), bagComplete: true, bagVerified: true });
  return { characterName, ids: new Set(bag.items.map((item) => item.id)), items: bag.items };
}
const logTriageDone = (characterName, facts, jobs, done) => (done.length ? core.triageChoices().logDone(characterName, done.map((entry) => ({ ...facts.get(entry.id), ...jobs[entry.action].find((item) => item.id === entry.id), ...entry })))
  .catch((error) => console.warn(`[triage] saving the result failed: ${error.message || error}`)) : undefined);
async function actOnBag(profile, epoch, jobs, facts) {
  const result = await core.runGameScript(profile, epoch, bagActionScript(randomUUID(), jobs), '__lumivaraBagActionToken', actionTimeoutMs(jobs));
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
  const notes = (result?.notes || []).map(reasonText);
  if (!result?.success) notes.push(reasonText(result?.reason));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const bag = await core.readBagNow(profile, epoch, Object.values(jobs).flat().length);
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
  if (!bag) return { success: false, unverified: true, notes, message: 'ทำแล้วแต่อ่านกระเป๋าซ้ำไม่ครบ จึงยังนับผลไม่ได้ ให้อ่านกระเป๋าใหม่', skipped: result?.skipped || [] };
  // Without the script's own list (it timed out) every confirmed piece is checked.
  const tried = result?.tried || Object.entries(jobs).flatMap(([action, entries]) => entries.map((entry) => ({ action, id: entry.id })));
  const done = tried.filter((entry) => !bag.ids.has(entry.id));
  await core.logTriageDone(bag.characterName, facts, jobs, done);
  return { success: true, done, failed: tried.length - done.length, skipped: result?.skipped || [], notes };
}
// ---- "เคลียร์ Silver": one round for one account, from the bag or from storage. What an account has done before is in silver-rounds.json.
const silverFile = () => path.join(app.getPath('userData'), 'silver-rounds.json');
async function readSilver() {
  try { return JSON.parse(await fs.readFile(silverFile(), 'utf8')) || {}; }
  catch (error) { if (error.code !== 'ENOENT') console.warn(`[silver] ${silverFile()} is unreadable, every account starts with a small round again: ${error.message || error}`); return {}; }
}
const silverOk = async (profile) => { const entry = (await readSilver())[profile.id] || {}; return { bag: Boolean(entry.bag), storage: Boolean(entry.storage), sizes: nextSizes(entry), idleOff: Boolean(entry.idle), pass: passOf(profile), takeMs: entry.takeMs || 0, msPer: entry.msPer || 0 }; };
async function writeJson(file, value, what) {
  try { await fs.writeFile(`${file}.tmp`, JSON.stringify(value)); await fs.rename(`${file}.tmp`, file); return true; } catch (error) { console.warn(`[silver] ${what} was not saved in ${file}: ${error.message || error}`); return false; }
}
async function noteSilver(id, change) { const all = await readSilver(); all[id] = change(all[id] || {}); await writeJson(silverFile(), all, 'the round'); }
// The last reading of storage and what was taken out but not sold, per account: { character, at, complete, pieces, pending }. Kept so that nobody pays twice for it.
const readingsFile = () => path.join(app.getPath('userData'), 'silver-readings.json');
const characterKey = (profile) => String(profile.characterName || '').trim().toLowerCase();
async function readReadings() {
  try { return JSON.parse(await fs.readFile(readingsFile(), 'utf8')) || {}; }
  catch (error) { if (error.code !== 'ENOENT') console.warn(`[silver] ${readingsFile()} is unreadable, storage has to be read again: ${error.message || error}`); return {}; }
}
const readingOf = async (profile) => { const entry = (await readReadings())[profile.id]; return entry?.character === characterKey(profile) ? entry : null; };
async function keepReading(profile, change) {
  const all = await readReadings(); const old = all[profile.id]?.character === characterKey(profile) ? all[profile.id] : { at: 0, pieces: [], pending: [] };
  all[profile.id] = { ...old, ...change(old), character: characterKey(profile) }; return writeJson(readingsFile(), all, 'the reading');
}
const savedSilver = async (profile) => { const entry = await readingOf(profile); return { reading: entry?.at ? { at: entry.at, complete: entry.complete !== false, pieces: entry.pieces || [] } : null, pending: entry?.pending || [] }; };
// The game page for a paid job. It starts from a fresh unlock, also when the page was already open and its idle minute partly gone, and the game's own idle Save Mode is off
// until the whole flow ends (idleBack). page.awake() unlocks once more when Save Mode is back all the same.
// Between the steps and rounds of a flow the page stays open: giving it back is what lets the app put it into Save Mode again ("เข้า Save Mode เมื่อสลับ Tab").
// The user's own switch for that is not touched. The page's `end` gives the page back, or this time without another step.
const keptPages = new Map(); const KEEP_PAGE_MS = 5 * 60_000;
async function giveBack(profile, access, epoch) {
  const released = await access.release().catch((error) => { console.warn(`[silver] the page was not given back: ${error.message || error}`); return null; });
  if (epoch === appState.resetEpoch && !released?.success && core.dashboardBaseWantedSave(profile.id)) appState.dashboardMaintenance?.request(profile.id, 'mode-sync');
}
function takeKept(profile) { const kept = keptPages.get(profile.id); if (!kept) return null; clearTimeout(kept.timer); keptPages.delete(profile.id); return kept; }
const letGo = async (profile) => { const kept = takeKept(profile); if (kept) await giveBack(profile, kept.access, kept.epoch); };
function keepPage(profile, access, epoch) { keptPages.set(profile.id, { access, epoch, timer: setTimeout(() => { void letGo(profile); }, KEEP_PAGE_MS) }); }
// "พักหน้าจอ" of the game stays off from the first step of the Silver flow to its end. The user's own value is kept in the game page and in
// silver-rounds.json, and is put back by the page's `end`, or by the timer below when the page was closed, the run broke off or the app was started again.
const idleUsed = new Map(); const IDLE_LEFT_MS = 5 * 60_000; const loadedAt = Date.now();
async function idleOff(profile) {
  idleUsed.set(profile.id, Date.now()); const held = await core.runGameScript(profile, appState.resetEpoch, idleScript(true), '__lumivaraSilverIdleToken', 5000);
  if (!held?.success) console.warn(`[silver] the game's idle Save Mode could not be turned off (#battery-saver-idle): ${held?.reason || 'unknown'}`);
  else if (!held.wasOff) await noteSilver(profile.id, (entry) => ({ ...entry, idle: entry.idle || { before: held.before, at: Date.now() } })); // the first value is the user's own; a reload in between may have changed it
  return held;
}
// A World Boss round, a dungeon and the party tab keep the same setting off themselves. It is put back after them.
const idleTaken = (id) => appState.worldBossTransactions.has(id) || core.accountInDungeon(id) || Boolean(appState.partySyncViewOpen && appState.partySyncConfig.members.includes(id));
async function idleBack(profile) {
  const idle = (await readSilver())[profile.id]?.idle; if (!idle) return true; if (idleTaken(profile.id)) return false;
  const back = await core.runGameScript(profile, appState.resetEpoch, idleScript(false, idle.before), '__lumivaraSilverIdleToken', 5000);
  if (!back?.success) { console.warn(`[silver] the game's idle Save Mode did not get its value "${idle.before}" back yet (#battery-saver-idle): ${back?.reason || 'unknown'}`); return false; }
  await noteSilver(profile.id, ({ idle: done, ...entry }) => entry); return true;
}
async function idleTick() {
  for (const [id, entry] of Object.entries(await readSilver())) {
    if (!entry?.idle || appState.gearReads.has(id) || keptPages.has(id) || Date.now() - (idleUsed.get(id) ?? loadedAt - IDLE_LEFT_MS + 60_000) < IDLE_LEFT_MS) continue;
    const profile = appState.profiles.find((item) => item.id === id); const view = profile && core.partySyncView(id); if (!view || view.webContents.isLoadingMainFrame()) continue; // the game is closed, later
    await idleBack(profile);
  }
}
const IDLE_TIMER = Symbol.for('lumivara.silver.idleTimer'); clearInterval(globalThis[IDLE_TIMER]); // this file can be loaded again while the app runs
globalThis[IDLE_TIMER] = setInterval(() => { void idleTick().catch((error) => console.warn('[silver] putting the idle Save Mode back failed:', error)); }, 20_000);
async function silverPage(profile, work) {
  const epoch = appState.resetEpoch; const kept = takeKept(profile); const blocked = core.equipmentReadBlock(profile); if (blocked) { if (kept) await giveBack(profile, kept.access, kept.epoch); return { success: false, fee: 'none', halt: true, message: blocked }; }
  const fail = (reason) => ({ success: false, fee: 'none', message: core.EQUIPMENT_READ_REASONS[reason] || `ปลด Save Mode ไม่ได้ (${reason || 'unknown'})` });
  const take = () => core.acquireDashboardGameAccess(profile, `silver:${randomUUID()}`); const wasOpen = await core.readLiveSaveMode(profile) === false;
  let access = kept?.access || await take(); if (!access.success) return fail(access.reason);
  const again = async () => { const next = await take(); if (!next.success) { console.warn(`[silver] unlocking again failed: ${next.reason}`); return false; } const old = access; access = next; await old.release().catch((error) => console.warn(`[silver] the old lease stayed: ${error.message || error}`)); return true; };
  const page = { epoch, relocks: 0, async awake() {
    const saver = await core.readLiveSaveMode(profile); if (saver === false) return true; if (saver === null) return false;
    page.relocks += 1; console.warn('[silver] Save Mode came back during the job, unlocking again'); return page.relocks <= 3 && await again() && await core.readLiveSaveMode(profile) === false;
  } };
  let keep = false;
  try {
    const held = await idleOff(profile);
    if (!kept && wasOpen && !held?.wasOff) {
      const view = core.partySyncView(profile.id); const on = await view?.webContents.executeJavaScript(dashboardMaintenanceScript('mode-sync', true, ++appState.dashboardOperationToken), true).catch((error) => ({ success: false, reason: error.message }));
      if (!on?.success) console.warn(`[silver] no fresh unlock, going on with the open page: ${on?.reason || 'unknown'}`); else if (!await again()) return fail('save-mode-unlock-unconfirmed');
    }
    if (await core.readLiveSaveMode(profile) !== false && !(kept && await page.awake())) return fail('save-mode-reentered');
    const result = await work(page); keep = result?.halt !== true; return result;
  } finally {
    idleUsed.set(profile.id, Date.now()); if (keep && epoch === appState.resetEpoch) keepPage(profile, access, epoch); else await giveBack(profile, access, epoch);
  }
}
// A market run: the game's own idle Save Mode is off while it lasts. When a Silver flow has it off already, that flow puts it back.
const marketPage = (profile, label, work) => core.withGamePage(profile, label, async (epoch) => {
  const held = await idleOff(profile); try { return await work(epoch); } finally { if (held?.wasOff !== true) await idleBack(profile); }
});
// One storage visit. When Save Mode comes back midway it is unlocked once more, and the work goes on only in the window that is still open.
async function silverVisit(page, profile, work) {
  const run = (extra) => core.visitStorage(profile, page.epoch, { ...work, ...extra }); let out = await run({ keepOpen: true }); const pass = passOf(profile);
  if (out?.reason === 'save-mode-on' && out.fee === 'none') { if (await page.awake()) out = await run({ keepOpen: true }); } // nothing was paid yet
  if (out?.reason === 'save-mode-on' && out.fee !== 'none') {
    const seen = new Set([...out.withdrawn, ...out.unsure, ...out.skipped.map((entry) => entry.id)]); const first = out;
    const more = await page.awake() ? await run({ reuse: true, depositAll: work.depositAll === true && !first.pressed, deposit: (work.deposit || []).filter((entry) => !first.deposited.includes(entry.id)), withdraw: (work.withdraw || []).filter((entry) => !seen.has(entry.id)) }) : null;
    if (!more) await core.runGameScript(profile, page.epoch, closeStorageScript(), '__lumivaraSilverCloseToken', 5000);
    else out = { ...first, ...more, fee: first.fee, cost: first.cost, charged: first.charged, openedAt: first.openedAt, pressed: first.pressed || more.pressed, moved: (first.moved || 0) + (more.moved || 0), deposited: [...first.deposited, ...(more.deposited || [])], withdrawn: [...first.withdrawn, ...(more.withdrawn || [])], unsure: [...first.unsure, ...(more.unsure || [])], skipped: [...first.skipped, ...(more.skipped || [])], notes: [...first.notes, ...(more.notes || [])] };
    console.log(`[silver] Save Mode came back in storage, went on=${Boolean(more?.success)} reason=${out.reason || '-'}`);
  }
  const told = { deposited: [], withdrawn: [], unsure: [], skipped: [], notes: [], fee: 'maybe', cost: VISIT, ...out }; // a visit that timed out says nothing
  if (told.fee !== 'none' && told.cost === 0) told.fee = told.charged === false ? 'unseen' : 'free';  console.log(`[silver] opened fee=${told.fee} cost=${told.cost} shown=${told.charged} places=${JSON.stringify(told.places ?? null)} late=${told.late === true} pass=${pass ? Math.round((pass.until - Date.now()) / 1000) : '-'}s`);
  return told;
}
const READ_MS = 45_000; const STORE_MS = 2_000; const OPEN_MS = 10_000; const TAKE_MS = 3_000; // how long a visit may take, before this account has been measured
const feeText = (fee) => ({ free: 'เปิดคลังฟรี ยังไม่ครบ 5 นาที', paid: 'เสียค่าเปิดคลัง 500 Silver แล้ว', none: 'ยังไม่เสียค่าเปิดคลัง', maybe: 'อาจเสียค่าเปิดคลัง 500 Silver แล้ว', unseen: 'เปิดคลังแล้ว เกมไม่ได้หัก Silver' }[fee] || '');
// Why storage is not opened now, null when it may be. Nothing is paid that the page did not name.
function shut(profile, need, maxFee) {
  const may = mayOpen({ pass: passOf(profile), need, maxFee }); if (may.ok) return null;
  return may.wait ? { wait: may.wait, message: `เวลาที่จ่ายค่าเปิดคลังไว้เหลือไม่พอ รออีก ${Math.ceil(may.wait / 1000)} วินาทีแล้วกดใหม่ ${feeText('none')}` } : { message: `หมดเวลา 5 นาทีที่จ่ายไว้แล้ว เปิดคลังใหม่ต้องเสีย ${VISIT} Silver ดูยอดแล้วกดอีกครั้ง ${feeText('none')}` };
}
// Reads storage. all: the game's own button stores the equipment of the bag first, in the same opening. The bag before is compared with the bag and the
// reading afterwards, so that every piece has a place or is named as missing.
const silverRead = (profile, all, maxFee) => silverPage(profile, async (page) => {
  const none = (message, extra = {}) => ({ success: false, fee: 'none', message, ...extra });
  const bag = await core.readBagNow(profile, page.epoch); if (!bag) return none(`อ่านกระเป๋าไม่ครบ${whyNot(profile)} จึงยังไม่เปิดคลัง ${feeText('none')}`);
  if (!sameCharacter(profile, bag)) return none(`ในเกมเป็นตัวละครอื่น ${feeText('none')}`);
  const good = all ? bag.items.map(normalizeBagGear).filter((gear) => gear && !gear.preset).map((gear) => ({ id: gear.serial, name: gear.name })) : [];
  if (all && !good.length) return none(`ไม่มีอุปกรณ์ในกระเป๋าที่ต้องเก็บ ${feeText('none')}`);
  if (!await page.awake()) return none(`Save Mode กลับมา จึงยังไม่เปิดคลัง ${feeText('none')}`);
  const closed = shut(profile, READ_MS + (all ? STORE_MS : 0), maxFee); if (closed) return none(closed.message, { wait: closed.wait });
  const started = Date.now(); const result = await silverVisit(page, profile, { read: true, timed: true, depositAll: all, expect: good.map(({ id }) => id) }); const list = result.success ? storagePieces(result) : [];
  const took = Date.now() - started; console.log(`[silver] storage read pieces=${list.length} stored=${result.moved ?? '?'}/${good.length} ms=${took} fee=${result.fee} relocks=${page.relocks} reason=${result.reason || '-'} notes=${JSON.stringify(result.notes)}`);
  const notes = result.notes.map(reasonText); let where = {}; const at = Date.now(); const complete = result.complete === true; const inStore = new Set(list.map((piece) => piece.id));
  if (good.length) {
    await new Promise((resolve) => setTimeout(resolve, 800)); await page.awake(); const after = page.epoch === appState.resetEpoch ? await core.readBagNow(profile, page.epoch, good.length) : null;
    const went = after ? good.filter(({ id }) => !after.ids.has(id)).length : -1; // when storage could not be read in full, its count must have grown by as many as left the bag
    const placeOf = ({ id }) => (inStore.has(id) ? 'stored' : after?.ids.has(id) ? 'left' : !after ? 'unsure' : complete ? 'missing' : result.moved === went ? 'stored' : 'unsure');
    where = { stored: [], left: [], missing: [], unsure: [] }; for (const piece of good) where[placeOf(piece)].push(piece.id);
    console.log(`[silver] places after storing ${Object.entries(where).map(([key, ids]) => `${key}=${ids.length}`).join(' ')}`);
  }
  const base = { fee: result.fee, cost: result.cost, ...where, names: Object.fromEntries(good.map(({ id, name }) => [id, name])), places: result.places || null, space: page.epoch === appState.resetEpoch ? await bagSpace(profile, page.epoch) : null };
  if (!list.length) return { ...base, success: false, message: `${[reasonText(result.reason || 'storage-empty'), ...notes].join(' · ')} · ${feeText(result.fee)}` };
  const saved = await keepReading(profile, (old) => ({ at, complete, pieces: list, pending: (old.pending || []).filter((piece) => !inStore.has(piece.id)) })); // a piece that is back in storage waits no longer
  if (!saved) notes.push('เก็บผลอ่านลงเครื่องไม่ได้ ถ้าปิดแอปต้องอ่านใหม่');
  return { ...base, success: true, reading: { at, complete, pieces: list }, notes: notes.filter(Boolean) };
});
const sameCharacter = (profile, bag) => !profile.characterName || bag.characterName.toLowerCase() === String(profile.characterName).trim().slice(0, 48).toLowerCase();
const spaceSeen = new Map(); // what the game showed when the places could not be read
const bagSpace = async (profile, epoch) => {
  const space = await core.runGameScript(profile, epoch, spaceScript(), '__lumivaraBagSpaceToken', 5000); if (space?.success) return space;
  spaceSeen.set(profile.id, String(space?.seen || '').slice(0, 160)); console.warn(`[silver] the free places of the bag could not be read (#bag-weight): "${spaceSeen.get(profile.id)}"`); return null;
};
// labels: the pieces are in storage and are taken out first, in one visit (500 Silver). What is taken out and not sold stays in the bag.
const silverRound = (profile, op, pieces, facts, maxFee) => silverPage(profile, async (page) => {
  const { epoch } = page; const started = Date.now(); let fee = 'none'; let cost = 0; let takeMs = 0; const count = pieces.length;
  let bag = await core.readBagNow(profile, epoch); const end = (message, extra = {}) => ({ success: false, message, sold: [], left: [], skipped: [], fee, cost, relocks: page.relocks, ...extra });
  if (!bag) return end(`อ่านกระเป๋าไม่ครบ${whyNot(profile)} จึงยังไม่ขาย`);
  if (!sameCharacter(profile, bag)) return end('ในเกมเป็นตัวละครอื่น จึงยังไม่ขาย', { halt: true });
  if (op === 'bag') return { success: true, space: await bagSpace(profile, epoch) };
  const skipped = []; let problem = ''; let halt = false; // halt: the run must not go on by itself
  if (op === 'round') {
    if (!await page.awake()) return end('Save Mode กลับมา จึงยังไม่เปิดคลัง');
    // Without the places and the weight nothing may be taken out, so that is known before storage is opened.
    if (!await bagSpace(profile, epoch)) { await new Promise((resolve) => setTimeout(resolve, 1500)); if (!await bagSpace(profile, epoch)) return end(`อ่านที่ว่างในกระเป๋าไม่ได้ เกมแสดงว่า "${spaceSeen.get(profile.id) || 'ไม่มีข้อความ'}" จึงยังไม่เปิดคลัง`); }
    // In the order of the storage list, so that each one is found near the one before.
    const order = new Map(((await readingOf(profile))?.pieces || []).map((piece, at) => [piece.id, at])); pieces = [...pieces].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    // The visit itself ends in time and leaves the rest in storage, so room for some pieces is enough to begin.
    const known = (await readSilver())[profile.id]?.takeMs || TAKE_MS; const closed = shut(profile, OPEN_MS + Math.min(count, 5) * known, maxFee); if (closed) return end(closed.message, { wait: closed.wait });
    const opened = Date.now(); const visit = await silverVisit(page, profile, { timed: true, withdraw: pieces.map(({ id, label }) => ({ id, label, strict: true })) }); const took = Date.now() - opened; ({ fee, cost } = visit); if (visit.withdrawn.length >= 10) takeMs = took / visit.withdrawn.length;
    await new Promise((resolve) => setTimeout(resolve, 800)); await page.awake();
    bag = epoch === appState.resetEpoch ? await core.readBagNow(profile, epoch) : null;
    console.log(`[silver] storage taken=${visit?.withdrawn?.length ?? '?'}/${pieces.length} reason=${visit?.reason || '-'} full=${visit?.full === true} fee=${fee} ms=${took} msPerPiece=${visit.withdrawn.length ? Math.round(took / visit.withdrawn.length) : '-'} notes=${JSON.stringify(visit?.notes || [])}`);
    if (!bag) return end(`อ่านกระเป๋าหลังถอนไม่ครบ${whyNot(profile)} จึงยังไม่ขาย ของที่ถอนแล้วอยู่ในกระเป๋า`, { left: [...visit.withdrawn, ...visit.unsure] });
    for (const entry of visit?.skipped || []) skipped.push({ id: entry.id, reason: entry.reason });
    halt = visit.success !== true || visit.notes.includes('two-problems'); problem = visit?.success ? (visit.notes || []).map(reasonText).join(' · ') : reasonText(visit?.reason);
    const out = pieces.filter((piece) => bag.ids.has(piece.id));
    if (!out.length) return end(visit?.withdrawn?.length ? 'ถอนแล้วแต่หาของในกระเป๋าไม่เจอ จึงยังไม่ขาย' : problem || (visit?.full ? 'กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงไม่ถอน' : visit?.late ? 'เวลา 5 นาทีใกล้หมด จึงยังไม่ถอน' : 'ไม่ได้ถอนของ'), { halt, left: visit.withdrawn, skipped, space: await bagSpace(profile, epoch) });
    if (visit?.full || visit?.late) skipped.push(...pieces.filter((piece) => !bag.ids.has(piece.id) && !skipped.some((entry) => entry.id === piece.id)).map((piece) => ({ id: piece.id, reason: visit.late ? 'เวลา 5 นาทีใกล้หมด ยังอยู่ในคลัง' : 'กระเป๋าเกือบเต็มหรือหนัก ยังอยู่ในคลัง' })));
    pieces = out;
  }
  // Each one as it is in the bag now. One that changed is left alone; two in a row end the round before anything is sold.
  const good = []; let bad = 0; const gearOf = new Map(bag.items.map((item) => [item.id, item]));
  for (const piece of pieces) {
    const why = (op === 'sell' ? bagProblem : silverProblem)(normalizeBagGear(gearOf.get(piece.id)), piece);
    if (!why) { good.push(piece); bad = 0; continue; }
    skipped.push({ id: piece.id, reason: why }); bad += 1; if (bad >= 2) { problem = reasonText('two-problems'); halt = true; good.length = 0; break; }
  }
  const held = () => (op === 'round' ? pieces.filter((piece) => bag?.ids.has(piece.id)).map((piece) => piece.id) : []);
  if (!good.length) return end(problem || 'ไม่มีชิ้นที่ตรงกับที่ยืนยัน จึงยังไม่ขาย', { halt, left: held(), skipped, space: await bagSpace(profile, epoch) });
  if (epoch !== appState.resetEpoch) return end('แอปถูกรีเซ็ต จึงยังไม่ขาย', { left: held(), skipped });
  if (!await page.awake()) return end('Save Mode กลับมา จึงยังไม่ขาย', { left: held(), skipped });
  const acted = await core.actOnBag(profile, epoch, { shop: good.map(({ id }) => ({ id, name: '', strict: true })), salvage: [], market: [] }, facts);
  skipped.push(...(acted.skipped || []).map((entry) => ({ id: entry.id, reason: entry.reason })));
  const sold = (acted.done || []).map((entry) => entry.id); const gone = new Set(sold); const left = op === 'round' ? pieces.filter((piece) => !gone.has(piece.id)).map((piece) => piece.id) : [];
  const notes = (acted.notes || []).join(' · '); const success = acted.success === true && !problem && sold.length === good.length; const ms = Date.now() - started;
  if (op === 'sell' && sold.length) await noteSilver(profile.id, (entry) => ({ ...entry, bag: entry.bag || Date.now() }));
  if (op === 'round') await noteSilver(profile.id, (entry) => learnRound(entry, { clean: success, sold: sold.length, ms, relocks: page.relocks, takeMs }));
  console.log(`[silver] ${op} sold=${sold.length}/${count} ms=${ms} msPerPiece=${sold.length ? Math.round(ms / sold.length) : '-'} relocks=${page.relocks} fee=${fee}`);
  return { success, halt: halt || acted.success !== true || (acted.notes || []).includes(reasonText('two-problems')), sold, left, skipped, fee, cost, relocks: page.relocks, message: [problem, acted.message, notes].filter(Boolean).join(' · '), space: epoch === appState.resetEpoch ? await bagSpace(profile, epoch) : null };
});
// Pieces that are out of storage leave the reading; those not sold yet wait as `pending` and are sold from the bag without another visit.
async function afterRound(profile, op, raw, result) {
  const sold = new Set(result.sold || []); const skipped = new Map((result.skipped || []).map((entry) => [entry.id, entry.reason])); const left = new Set(result.left || []);
  if (!sold.size && !skipped.size && !left.size) return;
  const text = (value, most) => String(value || '').slice(0, most);
  const kept = raw.filter((entry) => left.has(entry.id) && !skipped.has(entry.id)).map((entry) => ({ id: entry.id, name: text(entry.name, 120), tier: entry.tier, refine: entry.refine, set: text(entry.set, 24), stats: entry.stats, auto: text(entry.auto, 12), item: entry.item, text: text(entry.text, 300), worth: Number(entry.worth) || 0 }));
  const stays = new Set((result.skipped || []).filter((entry) => /ยังอยู่ในคลัง/.test(entry.reason)).map((entry) => entry.id)); // no room this time
  await keepReading(profile, (old) => ({
    pieces: op === 'round' ? old.pieces.filter((piece) => !sold.has(piece.id) && !left.has(piece.id) && (!skipped.has(piece.id) || stays.has(piece.id))) : old.pieces,
    pending: [...(old.pending || []).filter((piece) => !sold.has(piece.id) && !skipped.has(piece.id) && !left.has(piece.id)), ...kept],
  }));
}
async function runSilver(profile, raw) {
  const op = ['bag', 'storage', 'store', 'sell', 'round', 'saved', 'counts', 'end'].includes(raw?.op) ? raw.op : ''; const sells = ['sell', 'round'].includes(op); const maxFee = Number.isFinite(raw?.maxFee) ? raw.maxFee : VISIT; const pieces = sells ? normalizeSilver(raw.pieces, op === 'round') : [];
  if (!op || !pieces) return { success: false, message: 'รายการไม่ถูกต้อง จึงยังไม่ขาย' };
  // The flow is over: the page and the user's own "พักหน้าจอ" go back. Waits for a job that still runs.
  if (op === 'end') { const ending = appState.equipmentReadChain.then(async () => { await letGo(profile); return { success: await idleBack(profile), ok: await silverOk(profile) }; }).catch((error) => { console.warn('[silver] ending failed:', error); return { success: false }; }); appState.equipmentReadChain = ending; return ending; }
  if (op === 'saved') return { success: true, ok: await silverOk(profile), ...await savedSilver(profile) };
  if (op === 'counts') { const n = (key) => Math.max(0, Math.round(Number(raw[key]) || 0)); core.recordEvent(profile, 'info', `เคลียร์ Silver: จับคู่ได้ ${n('matched')} ชิ้น · จับคู่ไม่ได้ ${n('lost')} · รอคุณตรวจ ${n('held')}`); return { success: true }; }
  const ok = await silverOk(profile); const most = ok.sizes[0];
  if (op === 'round' && pieces.length > most) return { success: false, message: `รอบนี้ของตัวนี้ทำได้ไม่เกิน ${most} ชิ้น` };
  const facts = new Map((sells ? raw.pieces : []).map((entry) => [String(entry.id), { auto: entry.auto, item: entry.item }])); // only for the history file
  const running = appState.equipmentReadChain.then(async () => {
    appState.gearReads.add(profile.id);
    try { return await (['storage', 'store'].includes(op) ? silverRead(profile, op === 'store', maxFee) : silverRound(profile, op, pieces, facts, maxFee)); } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => { console.warn('[silver] failed:', error); return { success: false, fee: op === 'bag' || op === 'sell' ? 'none' : 'maybe', cost: op === 'bag' || op === 'sell' ? 0 : VISIT, message: String(error.message || error).slice(0, 160) }; }).then(async (result) => {
    if (sells) await afterRound(profile, op, raw.pieces, result);
    const what = op === 'bag' ? 'อ่านกระเป๋า' : op === 'storage' ? `อ่านคลัง ${result.reading?.pieces.length || 0} ชิ้น` : op === 'store' ? `เก็บเข้าคลัง ${result.stored?.length || 0} จาก ${Object.keys(result.names || {}).length} ชิ้น · อ่านคลัง ${result.reading?.pieces.length || 0} ชิ้น${result.missing?.length ? ` · หาไม่เจอ ${result.missing.length}: ${result.missing.map((id) => result.names[id]).join(', ')}` : ''}` : `ขายร้าน ${result.sold?.length || 0} จาก ${pieces.length} ชิ้น`;
    const fee = ['storage', 'store', 'round'].includes(op) && result.fee ? ` · ${feeText(result.fee)}` : '';
    core.recordEvent(profile, result.success ? 'info' : 'warning', `เคลียร์ Silver: ${what}${result.success ? fee : ` · ${result.message}${String(result.message).includes('ค่าเปิดคลัง') ? '' : fee}`}`);
    return { ...result, ok: await silverOk(profile), pending: (await savedSilver(profile)).pending };
  });
  appState.equipmentReadChain = running;
  return running;
}
const runBagActions = (profile, jobs, facts) => core.withGamePage(profile, 'bag-actions', (epoch) => core.actOnBag(profile, epoch, jobs, facts));

// The last payment for storage per account. Lost when the app starts again; then the next opening counts as paid.
const payments = new Map();
const passOf = (profile) => { const last = payments.get(profile.id); return last?.character === characterKey(profile) ? passFrom(last.paidAt) : null; };
// Every visit of the app goes through here. cost (Silver) is added to what the visit says; work.timed: nothing is started when the paid time is nearly over.
async function visitStorage(profile, epoch, work) {
  const pass = passOf(profile); const startedAt = Date.now(); const endAt = work.timed ? (pass && startedAt < pass.until ? pass : passFrom(startedAt, startedAt)).until : 0;
  const result = await core.runGameScript(profile, epoch, storageVisitScript(randomUUID(), { ...work, endAt }), '__lumivaraStorageToken', visitTimeoutMs(work));
  if (work.reuse) return result;
  const { cost, paidAt, early } = settle({ pass, result, startedAt }); if (paidAt) payments.set(profile.id, { paidAt, character: characterKey(profile) });
  if (early) console.warn('[storage] the game took the price again within the five minutes');
  return result && { ...result, cost };
}
const storagePieces = (result) => (result.pieces || []).map((piece) => ({
  id: piece.id, name: piece.name, label: piece.label, setName: piece.setName, refine: piece.refine, locked: piece.locked,
  // "| " stands in for the name, which parseStats leaves out.
  stats: parseStats(['|', ...piece.stats].join(' · ')).stats, cards: piece.extras.filter((text) => / Card\b/.test(text)).length,
}));
// Every piece of gear in storage with its in-game id, for matching with the list on the "จัดของ" page.
const readStorage = (profile) => core.withGamePage(profile, 'storage-read', async (epoch) => {
  const result = await core.visitStorage(profile, epoch, { read: true });
  if (!result?.success || !result.pieces?.length) return { success: false, message: reasonText(result?.reason || 'storage-empty') };
  const pieces = storagePieces(result);
  return { success: true, pieces, complete: result.complete === true, pass: passOf(profile), cost: result.cost, space: result.space || null, notes: (result.notes || []).map(reasonText) };
});

const ROUND_PIECES = 50; const ROUND_MARKET = 10;
// Storage pieces the user confirmed: salvage where they are, take the rest out in rounds, sell and list them from the bag, and put back what stayed.
// test: take one piece out and put it straight back, nothing is sold.
const runStorageActions = (profile, jobs, facts, test) => core.withGamePage(profile, 'storage-actions', async (epoch) => {
  const done = []; const skipped = []; const notes = new Set();
  const all = new Map(Object.entries(jobs).flatMap(([action, entries]) => entries.map((entry) => [entry.id, { action, entry }])));
  const queue = { market: [...jobs.market], shop: [...jobs.shop] };
  let salvage = test ? [] : jobs.salvage; let outside = []; let failed = ''; // outside: pieces of ours that may be in the bag now
  const visit = async (work) => {
    const result = await core.visitStorage(profile, epoch, { ...work, deposit: outside.map((id) => ({ id })) });
    if (epoch !== appState.resetEpoch) { failed = 'แอปถูกรีเซ็ต'; return null; }
    for (const note of result?.notes || []) notes.add(reasonText(note));
    if (!result?.success) failed = reasonText(result?.reason);
    if (!Array.isArray(result?.withdrawn)) { // it timed out, so only the bag tells what came out
      const bag = await core.readBagNow(profile, epoch);
      outside = [...all.keys()].filter((id) => !bag || bag.ids.has(id));
      return null;
    }
    const back = new Set(result.deposited);
    outside = [...outside, ...result.withdrawn, ...result.unsure].filter((id) => !back.has(id));
    skipped.push(...result.skipped.map((entry) => ({ ...entry, action: all.get(entry.id)?.action || entry.action })));
    const salvaged = result.salvaged.map((id) => ({ action: 'salvage', id }));
    done.push(...salvaged); await core.logTriageDone(String(profile.characterName || '').slice(0, 48), facts, jobs, salvaged);
    return result;
  };
  if (test) {
    const result = await visit({ withdraw: [...all.values()].slice(0, 1).map(({ entry }) => entry), putBack: true });
    if (result?.full) notes.add('กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงถอนไม่ได้');
    const bag = await core.readBagNow(profile, epoch);
    const id = result?.withdrawn?.[0];
    const ok = Boolean(id && !failed && result.deposited.includes(id) && bag && !bag.ids.has(id));
    return { success: ok, tested: ok, done: [], skipped, notes: [...notes], message: ok ? '' : failed || (outside.length ? 'ถอนได้แต่ฝากกลับไม่สำเร็จ ของยังอยู่ในกระเป๋า' : 'ถอนชิ้นทดสอบไม่ได้') };
  }
  while (!failed && (salvage.length || queue.market.length || queue.shop.length)) {
    const market = queue.market.slice(0, ROUND_MARKET); const withdraw = [...market, ...queue.shop.slice(0, ROUND_PIECES - market.length)];
    const result = await visit({ salvage, withdraw });
    salvage = [];
    if (!result) break;
    // Each piece gets one try. What did not fit in the bag stays in the queue for the next round.
    const tried = new Set([...result.withdrawn, ...result.unsure, ...result.skipped.map((entry) => entry.id)]);
    for (const action of ['market', 'shop']) queue[action] = queue[action].filter((entry) => !tried.has(entry.id));
    if (!result.withdrawn.length) {
      if (result.full) notes.add('กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงหยุดถอน');
      if (result.full || !result.skipped.length) break;
      continue;
    }
    if (failed) break;
    const taken = new Set(result.withdrawn);
    const round = { shop: [], salvage: [], market: [] };
    for (const action of ['shop', 'market']) round[action] = jobs[action].filter((entry) => taken.has(entry.id)).map(({ label, ...entry }) => ({ ...entry, name: '' }));
    const acted = await core.actOnBag(profile, epoch, round, facts);
    for (const note of acted.notes || []) notes.add(note);
    if (!acted.success) { failed = acted.message; break; }
    done.push(...acted.done); skipped.push(...acted.skipped);
    const gone = new Set(acted.done.map((entry) => entry.id));
    outside = outside.filter((id) => !gone.has(id));
    // A kind of work that stopped on its own problem (listings full, shop not answering) would stop again.
    const refused = new Set(acted.skipped.map((entry) => entry.id));
    for (const action of ['shop', 'market']) if (round[action].some((entry) => !gone.has(entry.id) && !refused.has(entry.id))) queue[action] = [];
    if (result.notes.length) break; // the game stopped answering while pieces were being taken out
  }
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต', done };
  if (outside.length) {
    const problem = failed; failed = '';
    await visit({});
    failed = problem || failed;
  }
  await core.readBagNow(profile, epoch, all.size);
  return { success: !failed, message: failed, done, failed: outside.length, skipped, notes: [...notes] };
});
// ---- Listing on the market, for now as a trial: one account chosen by the user, one piece first, then at most ten at a time. The choice
// and the first confirmed success are kept here, so that the page alone cannot list anything else. They belong to the account: accounts has
// those of the accounts that are not chosen now, and choosing one again takes them back. The page scripts are in market-trial.cjs.
const trialFile = () => path.join(app.getPath('userData'), 'market-trial.json');
async function readTrial() {
  try { const value = JSON.parse(await fs.readFile(trialFile(), 'utf8')); if (value && typeof value === 'object') return value; throw new Error('not a trial file'); }
  catch (error) { if (error.code !== 'ENOENT') console.warn(`[market-trial] ${trialFile()} could not be read, starting without an account: ${error.message || error}`); return { version: 1, accountId: '', confirmed: null, last: null }; }
}
async function writeTrial(trial) { await fs.writeFile(`${trialFile()}.tmp`, JSON.stringify(trial)); await fs.rename(`${trialFile()}.tmp`, trialFile()); }
// The latest window that was not as expected. It has no account names in it (market-trial.cjs masks them).
async function saveTrialReport(result) {
  const file = path.join(path.dirname(trialFile()), 'market-trial-report.txt');
  try { await fs.writeFile(file, `${new Date().toISOString()} ${result?.stage || ''} ${result?.reason || ''} ${result?.detail || ''} pressed=${result?.pressed === true} tab=${result?.tab || ''}\n${result?.outline || ''}\n`); }
  catch (error) { console.warn(`[market-trial] the report could not be saved in ${file}: ${error.message || error}`); }
}
const TRIAL_TOKEN = '__lumivaraMarketTrialToken';
const stoppedAt = (result) => `${result?.stage ? `หยุดที่ขั้น "${TRIAL_STAGES[result.stage] || result.stage}": ` : ''}${TRIAL_REASONS[result?.reason] || reasonText(result?.reason)}${result?.detail ? ` (${String(result.detail).slice(0, 500)})` : ''}`;
// Opens the market the way the user does, with the game's own button or its key Z, which closes the window when it is open already: the key is
// sent once, only while the window is closed and no field in the game has the focus.
async function openMarketWindow(profile, epoch) {
  const first = await core.runGameScript(profile, epoch, marketOpenScript(randomUUID(), true), TRIAL_TOKEN, 8000);
  if (!first?.success || first.open) return first?.open ? { open: true, ours: first.ours, badge: first.badge } : { open: false, reason: first?.reason };
  const view = core.partySyncView(profile.id);
  if (!first.key || !view || epoch !== appState.resetEpoch) return { open: false, reason: 'market-not-opened' };
  view.webContents.focus();
  for (const event of [{ type: 'keyDown', keyCode: 'Z' }, { type: 'char', keyCode: 'z' }, { type: 'keyUp', keyCode: 'Z' }]) view.webContents.sendInputEvent(event);
  const second = await core.runGameScript(profile, epoch, marketOpenScript(randomUUID(), false), TRIAL_TOKEN, 8000);
  return second?.open ? { open: true, ours: true, badge: first.badge } : { open: false, reason: second?.success === false ? second.reason : 'market-not-opened' };
}
// ---- The user's own listings of every account (market-own.cjs): { accountId: account }.
const ownFile = () => path.join(app.getPath('userData'), 'market-own.json');
async function readOwn() {
  try { const value = JSON.parse(await fs.readFile(ownFile(), 'utf8')); if (value?.accounts && typeof value.accounts === 'object') return value; throw new Error('not a listings file'); }
  catch (error) { if (error.code !== 'ENOENT') console.warn(`[market-own] ${ownFile()} could not be read, starting empty; sold pieces before now are not known: ${error.message || error}`); return { version: 1, accounts: {} }; }
}
// One account at a time; the callers wait in the same queue as the game work.
async function changeOwn(accountId, change, more = {}) {
  const file = Object.assign(await readOwn(), more); file.accounts[accountId] = change(file.accounts[accountId]);
  await fs.writeFile(`${ownFile()}.tmp`, JSON.stringify(file)); await fs.rename(`${ownFile()}.tmp`, ownFile());
  return file.accounts[accountId];
}
const optionLines = (stats) => { const { optionOf } = trialTools(); return Object.entries(stats || {}).filter(([, value]) => value).map(([key, value]) => optionOf(`${key.replace(/%$/, '')} ${value > 0 ? '+' : ''}${value}${key.endsWith('%') ? '%' : ''}`)).filter(Boolean); };
// Reads "รายการของฉัน" and the trade history inside a visit that is already going on. Never throws: a run goes on without it.
async function readMineNow(profile, epoch) {
  try {
    const window = await openMarketWindow(profile, epoch);
    const result = window.open ? await core.runGameScript(profile, epoch, marketMineScript(randomUUID(), { ours: window.ours }), TRIAL_TOKEN, MINE_TIMEOUT_MS) : { success: false, stage: 'market', reason: window.reason };
    if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
    console.log(`[market-own] success=${result?.success} reason=${result?.reason || '-'} rows=${result?.rows?.length ?? '-'} count=${result?.count ?? '-'} complete=${result?.complete} badge=${window.badge ?? '-'} log=${result?.log?.length ?? '-'} kinds=${JSON.stringify(result?.logKinds || [])} notes=${JSON.stringify(result?.notes || [])}`);
    const report = path.join(path.dirname(ownFile()), 'market-own-report.txt');
    await fs.writeFile(report, `${new Date().toISOString()} ${result?.stage || ''} ${result?.reason || ''} ${(result?.notes || []).join(' · ')}\n${result?.outline || ''}\n`).catch((error) => console.warn(`[market-own] the report could not be saved in ${report}: ${error.message || error}`));
    if (!result?.success) return { success: false, message: stoppedAt(result) };
    let merged = null; const saved = await core.savedSnapshot(String(profile.characterName || '')); const last = (await readOwn()).accounts[profile.id]?.at || 0;
    // A piece that left the listings and is in a bag read since then was taken back.
    const bag = saved?.bagComplete === true && saved.bagReadAt > last ? (saved.bagGear || []).map((gear) => ({ id: gear.serial, name: gear.name, lines: optionLines(gear.stats) })) : null;
    await changeOwn(profile.id, (old) => { merged = mergeOwn(old, result, Date.now(), bag); return { ...merged.own, character: String(profile.characterName || '').slice(0, 48), badge: window.badge === null || window.badge === undefined ? merged.own.badge : { closed: window.badge, real: result.count, at: Date.now() } }; });
    return { success: true, complete: result.complete, notes: result.notes || [], sold: merged.sold, unknown: merged.unknown };
  } catch (error) { console.warn(`[market-own] reading the listings failed, ${ownFile()} stays as it was:`, error); return { success: false, message: String(error.message || error).slice(0, 160) }; }
}
const readMine = (profile) => marketPage(profile, 'market-mine', (epoch) => readMineNow(profile, epoch));
// Opens the market, chooses one ordinary piece in "ขายสินค้า" so that the price form shows, looks at "รายการของฉัน", saves what they are made
// of in the report file and closes it. Lists nothing.
const checkMarketPage = (profile) => core.withGamePage(profile, 'market-check', async (epoch) => {
  const bag = await core.readBagNow(profile, epoch);
  if (!bag) return { success: false, message: 'อ่านกระเป๋าไม่ครบ จึงยังไม่ได้ตรวจตลาด' };
  const ordinary = bag.items.filter((item) => { const gear = normalizeBagGear(item); return item.label && gear && !gear.preset && !gear.locked && !(gear.refine > 0) && !gear.cards.length && Object.keys(gear.stats).length; });
  const pieces = ordinary.sort((a, b) => (Number(b.tier) === 6) - (Number(a.tier) === 6)).map((item) => ({ name: item.name, label: item.label }));
  // Without such a piece the price form cannot be seen, so the market need not be opened (2027-01-02: the bag had only Preset and locked gear left).
  if (!pieces.length) return { success: false, ready: false, empty: true, found: null, message: `กระเป๋าของ ${bag.characterName} ไม่มีอุปกรณ์ที่ลงขายได้แล้ว เหลือแต่ของที่ล็อกหรืออยู่ใน Preset เลือกตัวละครที่มีของจะขาย` };
  const window = await openMarketWindow(profile, epoch);
  const result = window.open ? await core.runGameScript(profile, epoch, marketCheckScript(randomUUID(), { pieces, ours: window.ours }), TRIAL_TOKEN, CHECK_TIMEOUT_MS) : { success: false, stage: 'market', reason: window.reason };
  await saveTrialReport({ ...result, reason: result?.success ? 'check' : result?.reason });
  const missing = result?.success ? checkMissing(result.found) : []; const ready = result?.success === true && !missing.length;
  console.log(`[market-trial] check ready=${ready} stage=${result?.stage || '-'} reason=${result?.reason || '-'} found=${JSON.stringify(result?.found || {})}`);
  return { success: result?.success === true, ready, found: result?.found || null, message: ready ? '' : missing.length ? `ยังไม่พบ: ${missing.join(', ')}${result.found.differs ? ` (${result.found.differs})` : ''}${result.found.problem ? ` (เกมบอกว่า ${result.found.problem})` : ''}` : stoppedAt(result) };
});
const MAX_FAILURES = 2; // in a row
// One piece after the other; a piece with a problem of its own is passed over, two of them in a row or anything else that is not as expected ends the run. The listings are read before and after. facts: for the history file.
const listInTrial = (profile, pieces, facts) => marketPage(profile, 'market-trial', (epoch) => listPieces(profile, epoch, pieces, facts));
// readings: false inside a run that reads the listings itself.
async function listPieces(profile, epoch, pieces, facts, { readings = true } = {}) {
  const typed = new Set([...facts].filter(([, fact]) => fact.typed).map(([id]) => id)); // the user set this price
  const done = []; const results = []; let bag = await core.readBagNow(profile, epoch);
  if (!bag) return { success: false, message: 'อ่านกระเป๋าไม่ครบ จึงยังไม่ลงขาย', results };
  if (profile.characterName && bag.characterName.toLowerCase() !== String(profile.characterName).trim().slice(0, 48).toLowerCase()) return { success: false, message: 'ในเกมเป็นตัวละครอื่น จึงยังไม่ลงขาย', results };
  const before = readings ? await readMineNow(profile, epoch) : { success: true }; if (!before.success) console.warn(`[market-trial] the listings were not read before the run: ${before.message}`);
  let failures = 0; let stopped = false;
  for (const piece of pieces) {
    if (appState.marketTrialStop === profile.id) { stopped = true; break; }
    if (epoch !== appState.resetEpoch) return { success: false, uncertain: results.length > 0, message: 'แอปถูกรีเซ็ต', results };
    const startedAt = Date.now(); const raw = bag.items.find((item) => item.id === piece.id); const problem = trialProblem(raw && normalizeBagGear(raw), piece);
    if (problem) { results.push({ id: piece.id, status: 'not-listed', pressed: false, text: problem, next: nextStep('bag-changed') }); failures += 1; if (failures >= MAX_FAILURES) break; continue; }
    const twins = bag.items.some((item) => item.id !== piece.id && item.label === raw.label);
    const tryWay = async (way) => { const window = await openMarketWindow(profile, epoch); return window.open ? core.runGameScript(profile, epoch, trialListScript(randomUUID(), { id: piece.id, name: piece.name, label: raw.label, price: piece.price }, { twins, ours: window.ours, way }), TRIAL_TOKEN, LIST_TIMEOUT_MS) : { success: false, stage: 'market', reason: window.reason, pressed: false }; };
    // The piece's own button "วางขาย" in the bag first: it is that very piece. When it cannot be used, the piece is looked for in the market's list.
    let result = await tryWay('card');
    if (epoch === appState.resetEpoch && !result?.success && result?.pressed === false && CARD_PROBLEM.has(result.reason)) {
      console.warn(`[market-trial] the button in the bag was not used: ${result.reason} ${result.detail || ''} · ${twins ? 'the same piece is there twice, so it is not looked for in the market' : 'looking in the market instead'}`);
      await saveTrialReport(result);
      if (twins) result = { ...result, reason: 'market-piece-twice', detail: stoppedAt(result) }; else if (appState.marketTrialStop === profile.id) { stopped = true; break; } else result = await tryWay('search');
    }
    if (epoch !== appState.resetEpoch) return { success: false, uncertain: true, message: 'แอปถูกรีเซ็ต', results };
    if (!result?.success) await saveTrialReport(result);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const after = await core.readBagNow(profile, epoch);
    if (epoch !== appState.resetEpoch) return { success: false, uncertain: true, message: 'แอปถูกรีเซ็ต', results };
    const left = after ? !after.ids.has(piece.id) : null; // null: the bag could not be read again
    if (left) { done.push({ action: 'market', id: piece.id }); await core.logTriageDone(after.characterName, facts, { market: pieces }, done.slice(-1)); }
    const why = result?.success && !left ? 'เห็นใน "รายการของฉัน" แล้ว แต่ยังเห็นในกระเป๋าด้วย' : stoppedAt(result);
    const listed = result?.success === true && left === true && result.listed?.price === piece.price;
    results.push({ id: piece.id, status: listed ? 'listed' : left ? 'unconfirmed' : left === null || result?.success ? 'unknown' : 'not-listed', pressed: typeof result?.pressed === 'boolean' ? result.pressed : null, ms: Date.now() - startedAt, options: result?.listed?.options === true,
      board: result?.board || null, next: listed ? '' : nextStep(result?.reason), text: listed ? '' : left === null ? `${why} · อ่านกระเป๋าซ้ำไม่ได้ ดูในเกมก่อนลองใหม่` : result?.pressed && !left ? `${why} · ของยังอยู่ในกระเป๋า ดูในเกมก่อนลองใหม่` : why });
    console.log(`[market-trial] ${results.at(-1).status} way=${result?.way || '-'} stage=${result?.stage || '-'} reason=${result?.reason || '-'} pressed=${result?.pressed}`);
    if (listed) {
      failures = 0; const lines = trialTools().linesIn(raw.label);
      await changeOwn(profile.id, (old) => ({ ...noteListing(old, { name: piece.name, price: piece.price, lines, set: normalizeBagGear(raw)?.set ? marketSearch.SET_NAMES[normalizeBagGear(raw).set] || '' : '', board: result.board, gameId: piece.id, byUser: typed.has(piece.id) }), character: String(profile.characterName || '').slice(0, 48) })).catch((error) => console.warn(`[market-own] the listed piece could not be noted in ${ownFile()}, the day's count is too low: ${error.message || error}`));
      bag = after; continue;
    }
    // Only when the button was surely not pressed and the piece is surely still here may the next one be tried.
    failures += 1; if (failures >= MAX_FAILURES || result?.pressed !== false || left !== false || !OWN_PROBLEM.has(result?.reason)) break;
    bag = after;
  }
  const after = readings && results.some((entry) => entry.status !== 'not-listed') ? await readMineNow(profile, epoch) : null; if (after && !after.success) console.warn(`[market-trial] the listings were not read after the run: ${after.message}`);
  return { stopped, success: results.length === pieces.length && results.every((entry) => entry.status === 'listed'), message: results.at(-1)?.text || '', done, results };
}
const STORAGE_BATCH = 3;
// Takes the confirmed pieces out of storage (one visit, 500 Silver; the visit checks space and weight) and lists them from the bag. What was
// taken out and not listed stays in the bag and is named in taken. labels: piece id -> how it looked in storage when it was confirmed.
const listFromStorage = (profile, pieces, labels, facts) => marketPage(profile, 'market-storage', async (epoch) => {
  const start = await core.readBagNow(profile, epoch);
  if (!start) return { success: false, message: 'อ่านกระเป๋าไม่ครบ จึงยังไม่ถอนของ', results: [], taken: [] };
  if (profile.characterName && start.characterName.toLowerCase() !== String(profile.characterName).trim().slice(0, 48).toLowerCase()) return { success: false, message: 'ในเกมเป็นตัวละครอื่น จึงยังไม่ถอนของ', results: [], taken: [] };
  const visit = await core.visitStorage(profile, epoch, { withdraw: pieces.map(({ id }) => ({ id, label: labels.get(id) })) });
  await new Promise((resolve) => setTimeout(resolve, 800));
  const bag = epoch === appState.resetEpoch ? await core.readBagNow(profile, epoch) : null;
  if (epoch !== appState.resetEpoch || !bag) return { success: false, uncertain: true, message: epoch !== appState.resetEpoch ? 'แอปถูกรีเซ็ตระหว่างถอนของ' : 'อ่านกระเป๋าหลังถอนไม่ครบ ยังไม่ได้ลงขาย', results: [], taken: [] };
  const reasons = new Map((visit?.skipped || []).map((entry) => [entry.id, entry.reason])); const why = visit?.full ? 'กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงไม่ถอน' : visit?.success ? (visit.notes || []).map(reasonText).join(' · ') || 'ถอนไม่ได้' : reasonText(visit?.reason);
  const out = pieces.filter((piece) => bag.ids.has(piece.id)); const results = pieces.filter((piece) => !bag.ids.has(piece.id)).map((piece) => ({ id: piece.id, status: 'not-listed', pressed: false, text: reasons.get(piece.id) || why, next: 'ของไม่ได้อยู่ในกระเป๋า ดูในคลัง' }));
  console.log(`[market-trial] storage taken=${out.length}/${pieces.length} reason=${visit?.reason || '-'} full=${visit?.full === true} notes=${JSON.stringify(visit?.notes || [])}`);
  if (!out.length) return { success: false, message: why, results, taken: [] };
  // Storage and bag may write the same name differently ("VI Coat", "VI Coat []"); the id, the options and the set must be the same (trialProblem).
  const { titleFits } = trialTools();
  const named = out.map((piece) => { const gear = normalizeBagGear(bag.items.find((item) => item.id === piece.id)); return gear && (titleFits(gear.name, piece.name) || titleFits(piece.name, gear.name)) ? { ...piece, name: gear.name } : piece; });
  const run = await listPieces(profile, epoch, named, facts);
  return { ...run, success: run.success && !results.length, results: [...results, ...run.results], taken: out.map((piece) => piece.id) };
});
// Takes listings back one after the other and, with a price, lists them again through the same steps as any other piece. items: normalizeTake().
// A piece that left the list but cannot be found in the bag, an unanswered press or a question of the game ends the run at once.
const takeBack = (profile, items) => marketPage(profile, 'market-take', async (epoch) => {
  const results = []; const end = (message, extra = {}) => ({ success: false, message, results, ...extra });
  let bag = await core.readBagNow(profile, epoch); if (!bag) return end('อ่านกระเป๋าไม่ครบ จึงยังไม่เก็บคืน');
  if (profile.characterName && bag.characterName.toLowerCase() !== String(profile.characterName).trim().slice(0, 48).toLowerCase()) return end('ในเกมเป็นตัวละครอื่น จึงยังไม่เก็บคืน');
  const first = await readMineNow(profile, epoch); if (!first.success || !first.complete) return end(`อ่านรายการของฉันไม่ครบ จึงยังไม่เก็บคืน${first.message ? ` (${first.message})` : ''}`);
  const HOW = { sold: 'ขายไปแล้ว', taken: 'เก็บคืนไปแล้ว', expired: 'หมดอายุแล้ว' }; let failures = 0; let stopped = false; let pressed = false;
  for (const item of items) {
    if (appState.marketTrialStop === profile.id) { stopped = true; break; }
    if (epoch !== appState.resetEpoch) return end('แอปถูกรีเซ็ต', { uncertain: pressed });
    const now = (await readOwn()).accounts[profile.id]; const row = now?.rows.find((entry) => entry.book === item.book); const record = now?.book.find((entry) => entry.id === item.book);
    const add = (status, text, more = {}) => results.push({ book: item.book, name: record?.name || '', status, text, pressed: false, ...more });
    if (!row) { add(record?.tries.at(-1).how === 'sold' ? 'sold' : 'left', HOW[record?.tries.at(-1).how] || 'ไม่อยู่ในรายการแล้ว ไม่ทราบว่าขายหรือเก็บคืน'); continue; }
    if (!row.expires || !row.lines?.length || row.price !== item.was || (row.quantity || 1) !== 1) { add('not-taken', 'ข้อมูลของแถวนี้ไม่ครบหรือเปลี่ยนไปจากตอนที่เลือก'); failures += 1; if (failures >= MAX_FAILURES) break; continue; }
    const window = await openMarketWindow(profile, epoch);
    const result = window.open ? await core.runGameScript(profile, epoch, marketTakeScript(randomUUID(), row, { ours: window.ours }), TRIAL_TOKEN, TAKE_TIMEOUT_MS) : { success: false, stage: 'market', reason: window.reason, pressed: false };
    console.log(`[market-take] success=${result?.success} stage=${result?.stage || '-'} reason=${result?.reason || '-'} pressed=${result?.pressed} toast=${JSON.stringify(result?.toast || '')}`);
    if (epoch !== appState.resetEpoch) return end('แอปถูกรีเซ็ตระหว่างเก็บคืน', { uncertain: true });
    if (!result?.success) await saveTrialReport(result);
    const text = TAKE_TEXT[result?.reason] ? `${TAKE_TEXT[result.reason]}${result.detail ? ` (${String(result.detail).slice(0, 200)})` : ''}` : stoppedAt(result);
    if (result?.pressed === false) { // nothing happened in the game
      if (result.reason === 'row-gone') { add('left', text); continue; }
      add('not-taken', text); failures += 1; if (failures >= MAX_FAILURES || !['row-twice', 'row-changed', 'take-button-unsure'].includes(result.reason)) break; continue;
    }
    pressed = true; await new Promise((resolve) => setTimeout(resolve, 1000));
    const after = await core.readBagNow(profile, epoch);
    if (epoch !== appState.resetEpoch || !after) { add('unknown', 'กดเก็บคืนแล้ว แต่อ่านกระเป๋าไม่ได้ ดูในเกมก่อน', { pressed: true }); break; }
    const { sameLines } = trialTools(); const came = after.items.filter((entry) => !bag.ids.has(entry.id)).map((entry) => ({ entry, gear: normalizeBagGear(entry) })).filter(({ gear }) => gear && !gear.preset && !(gear.refine > 0) && !gear.cards.length && sameName(gear.name, row.name) && sameLines(optionLines(gear.stats), row.lines));
    if (came.length !== 1) { add(result?.success ? 'missing' : 'unknown', result?.success ? 'ออกจากรายการแล้ว แต่ไม่พบในกระเป๋า อาจขายไปพอดี หรือเกมส่งไปที่อื่น ดูในเกมก่อน' : text, { pressed: true }); break; }
    bag = after; const { gear } = came[0]; const gameId = came[0].entry.id; const last = record.tries.at(-1);
    await changeOwn(profile.id, (old) => noteTaken(old, item.book, gameId), { takeConfirmed: (await readOwn()).takeConfirmed || { at: Date.now() } });
    if (!item.price) { failures = 0; add('taken', 'เก็บคืนแล้ว อยู่ในกระเป๋า', { pressed: true, gameId }); if (!result.success) break; continue; }
    if (!result.success) { add('taken', `เก็บคืนแล้ว แต่ยังไม่ได้ลงใหม่ เพราะ${text}`, { pressed: true, gameId }); break; }
    const piece = { id: gameId, name: gear.name, price: item.price, tier: gear.tier, refine: gear.refine, set: gear.set, stats: gear.stats };
    const facts = new Map([[gameId, { auto: 'market', item: { name: gear.name, slot: gear.slot, set: gear.set, tier: gear.tier, refine: gear.refine, cards: [], lines: gear.stats, source: 'bag' }, ...(item.typed || last.byUser ? { typed: true } : {}) }]]);
    const run = await listPieces(profile, epoch, [piece], facts, { readings: false }); const listed = run.results?.at(-1);
    if (listed?.status === 'listed') { failures = 0; add('relisted', '', { pressed: true, gameId, price: item.price }); bag = await core.readBagNow(profile, epoch); if (!bag) return end('อ่านกระเป๋าไม่ครบ จึงหยุด'); continue; }
    if (run.stopped) { stopped = true; add('taken', 'เก็บคืนแล้ว ยังไม่ได้ลงใหม่ เพราะคุณกดหยุด', { pressed: true, gameId }); break; }
    const sure = listed?.status === 'not-listed' && listed.pressed === false; add(sure ? 'taken' : 'unknown', sure ? `เก็บคืนแล้ว อยู่ในกระเป๋า แต่ลงใหม่ไม่ได้: ${listed.text}` : `เก็บคืนแล้ว แต่ไม่แน่ใจว่าลงใหม่สำเร็จไหม: ${listed?.text || run.message}`, { pressed: true, gameId });
    failures += 1; if (!sure || failures >= MAX_FAILURES) break;
    bag = await core.readBagNow(profile, epoch); if (!bag) return end('อ่านกระเป๋าไม่ครบ จึงหยุด');
  }
  if (pressed) { const last = await readMineNow(profile, epoch); if (!last.success) console.warn(`[market-take] the listings were not read after the run: ${last.message}`); }
  return { stopped, success: results.length === items.length && results.every((entry) => ['taken', 'relisted', 'sold', 'left'].includes(entry.status)), message: results.at(-1)?.text || '', results };
});
async function runMarketTrial(profile, raw) {
  const trial = await readTrial(); const own = async () => { const file = await readOwn(); return Object.fromEntries(Object.entries(ownForPage(file.accounts)).map(([id, entry]) => [id, { ...entry, mostTake: file.takeConfirmed ? MAX_TAKE : 1 }])); }; const answer = async (extra = {}) => ({ success: true, own: await own(), trial: { accountId: trial.accountId, confirmed: trial.confirmed, last: trial.last, checked: trial.checked || null, kept: Object.keys(trial.accounts || {}), max: MAX_BATCH }, ...extra });
  if (raw.op === 'state') return answer();
  // Takes effect before the next piece; the one being listed is finished first.
  if (raw.op === 'stop') { appState.marketTrialStop = profile.id; return answer(); }
  if (appState.gearReads.has(profile.id)) return { success: false, message: 'ตัวนี้กำลังทำงานอื่นของแอปอยู่ รอให้เสร็จก่อน' };
  // Only reads, so it may be any account.
  if (raw.op === 'mine') {
    const reading = appState.equipmentReadChain.then(async () => {
      appState.gearReads.add(profile.id);
      try { return await readMine(profile); } finally { appState.gearReads.delete(profile.id); }
    }).catch((error) => { console.warn('[market-own] failed:', error); return { success: false, message: String(error.message || error).slice(0, 160) }; }).then(async (result) => {
      const now = await readTrial(); const mine = (await readOwn()).accounts[profile.id];
      if (result.success && now.accountId === profile.id && now.checked && Number.isInteger(mine?.count)) { now.checked.room = Math.max(0, mine.max - mine.count); await writeTrial(now).catch((error) => console.warn(`[market-own] the free places could not be saved in ${trialFile()}: ${error.message || error}`)); }
      const kept = now.accountId === profile.id ? null : now.accounts?.[profile.id];
      if (result.success && kept?.checked && Number.isInteger(mine?.count)) { kept.checked.room = Math.max(0, mine.max - mine.count); await writeTrial(now).catch((error) => console.warn(`[market-own] the free places could not be saved in ${trialFile()}: ${error.message || error}`)); }
      Object.assign(trial, now);
      core.recordEvent(profile, result.success ? 'info' : 'warning', result.success ? `อ่านรายการของฉัน: ลงขายอยู่ ${mine?.count ?? '-'}/${mine?.max ?? '-'}` : `อ่านรายการของฉันไม่สำเร็จ: ${result.message}`);
      return answer(result);
    });
    appState.equipmentReadChain = reading;
    return reading;
  }
  if (raw.op === 'choose') {
    if (trial.accountId !== profile.id) {
      const accounts = trial.accounts && typeof trial.accounts === 'object' && !Array.isArray(trial.accounts) ? { ...trial.accounts } : {};
      if (trial.accountId) accounts[trial.accountId] = { confirmed: trial.confirmed || null, last: trial.last || null, checked: trial.checked || null };
      const { confirmed = null, last = null, checked = null } = accounts[profile.id] || {}; delete accounts[profile.id];
      Object.assign(trial, { version: 1, accountId: profile.id, confirmed, last, checked, accounts }); await writeTrial(trial);
    }
    return answer();
  }
  if (trial.accountId !== profile.id) return { success: false, message: 'โหมดลองลงขายได้เฉพาะตัวที่เลือกไว้' };
  // The user has looked in the game: the piece is there with this price, although the app could not find it.
  if (raw.op === 'seen') {
    if (trial.last?.status !== 'unconfirmed') return { success: false, message: 'ไม่มีชิ้นที่รอคุณยืนยัน' };
    trial.confirmed = { at: Date.now(), byUser: true }; trial.last.status = 'seen'; await writeTrial(trial); return answer();
  }
  if (raw.op === 'check') {
    const checking = appState.equipmentReadChain.then(async () => {
      if ((await readTrial()).accountId !== profile.id) return { success: false, message: 'โหมดลองลงขายได้เฉพาะตัวที่เลือกไว้' };
      appState.gearReads.add(profile.id);
      try { return await core.checkMarketPage(profile); } finally { appState.gearReads.delete(profile.id); }
    }).catch((error) => { console.warn('[market-trial] the check failed:', error); return { success: false, message: String(error.message || error).slice(0, 160) }; }).then(async (result) => {
      trial.checked = { at: Date.now(), ready: result.ready === true, text: result.message || '', lowest: result.found?.lowest || {}, room: result.found?.max ? Math.max(0, result.found.max - result.found.used) : null };
      await writeTrial(trial).catch((error) => console.warn(`[market-trial] the check could not be saved in ${trialFile()}: ${error.message || error}`));
      core.recordEvent(profile, result.ready ? 'info' : 'warning', result.ready ? 'ตรวจหน้าตลาด: พบทุกอย่างที่ต้องใช้' : `ตรวจหน้าตลาด: ยังลงขายไม่ได้ ${result.message || ''}`);
      return answer(result);
    });
    appState.equipmentReadChain = checking;
    return checking;
  }
  if (raw.op === 'take') {
    const items = normalizeTake(raw.items); if (!items) return { success: false, message: 'รายการไม่ถูกต้อง' };
    if (items.length > 1 && !(await readOwn()).takeConfirmed) return { success: false, message: 'ครั้งแรกต้องเก็บคืน 1 ชิ้นให้สำเร็จก่อน' };
    if (items.some((item) => item.price) && !(trial.checked?.ready && trial.confirmed)) return { success: false, message: 'ตัวนี้ต้องลงขายชิ้นแรกในกล่อง "ลองลงตลาด" ให้สำเร็จก่อน' };
    appState.marketTrialStop = '';
    const taking = appState.equipmentReadChain.then(async () => {
      if ((await readTrial()).accountId !== profile.id) return { success: false, message: 'โหมดลองลงขายได้เฉพาะตัวที่เลือกไว้' };
      appState.gearReads.add(profile.id);
      try { return await takeBack(profile, items); } finally { appState.gearReads.delete(profile.id); }
    }).catch((error) => { console.warn('[market-take] failed:', error); return { success: false, uncertain: true, message: String(error.message || error).slice(0, 160) }; }).then((result) => {
      const count = (status) => (result.results || []).filter((entry) => entry.status === status).length;
      core.recordEvent(profile, result.success ? 'info' : 'warning', `เก็บคืนจากตลาด: ลงใหม่ ${count('relisted')} · เก็บคืน ${count('taken')}${result.success ? '' : ` · ${result.message}`}`);
      return answer(result);
    });
    appState.equipmentReadChain = taking;
    return taking;
  }
  const pieces = raw.op === 'list' ? normalizeTrialPieces(raw.pieces) : null;
  if (!pieces) return { success: false, message: 'รายการไม่ถูกต้อง' };
  if (!trial.checked?.ready) return { success: false, message: 'ต้องตรวจหน้าตลาดให้ผ่านก่อน' };
  if (pieces.length > 1 && !trial.confirmed) return { success: false, message: 'ต้องลงขายชิ้นแรกให้สำเร็จก่อน' };
  const labels = raw.from === 'storage' ? new Map(raw.pieces.map((entry) => [String(entry.id), String(entry.label || '').slice(0, 600)])) : null;
  if (labels && (pieces.length > STORAGE_BATCH || ![...labels.values()].every(Boolean) || !trial.confirmed)) return { success: false, message: `จากคลังลงได้ครั้งละไม่เกิน ${STORAGE_BATCH} ชิ้น และต้องลงจากกระเป๋าสำเร็จก่อน` };
  appState.marketTrialStop = '';
  const facts = new Map(raw.pieces.map((entry) => [String(entry.id), { auto: entry.auto, item: entry.item, ...(entry.typed === true ? { typed: true } : {}) }]));
  const running = appState.equipmentReadChain.then(async () => {
    if ((await readTrial()).accountId !== profile.id) return { success: false, message: 'โหมดลองลงขายได้เฉพาะตัวที่เลือกไว้' }; // changed while this waited its turn
    appState.gearReads.add(profile.id);
    try { return await (labels ? listFromStorage(profile, pieces, labels, facts) : core.listInTrial(profile, pieces, facts)); } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => { console.warn('[market-trial] failed:', error); return { success: false, uncertain: true, message: String(error.message || error).slice(0, 160) }; }).then(async (result) => {
    const last = result.results?.at(-1); const listed = (result.results || []).filter((entry) => entry.status === 'listed').length;
    if (last) {
      trial.last = { at: Date.now(), status: last.status, name: pieces.find((piece) => piece.id === last.id).name, price: pieces.find((piece) => piece.id === last.id).price, text: last.text };
      const board = result.results.findLast((entry) => entry.board?.max)?.board; // as it was before that piece
      if (board && trial.checked) trial.checked.room = Math.max(0, board.max - board.used - (result.results.findLast((entry) => entry.board?.max).status === 'not-listed' ? 0 : 1));
      if (listed && !trial.confirmed) trial.confirmed = { at: Date.now(), byUser: false };
      await writeTrial(trial).catch((error) => console.warn(`[market-trial] the result could not be saved in ${trialFile()}: ${error.message || error}`));
    }
    core.recordEvent(profile, result.success ? 'info' : 'warning', result.success ? `ลองลงตลาด: ลงขายแล้ว ${listed} ชิ้น` : `ลองลงตลาด: ลงได้ ${listed} ชิ้น · ${result.message}`);
    return answer(result);
  });
  appState.equipmentReadChain = running;
  return running;
}
// ---- The game's five salvage filters ("ตั้งค่ากรอง" on the คลัง page): the script is in game-filters.cjs, the values in renderer/filter-plan.mjs.
const FILTER_REASONS = {
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'bot-on': 'Auto ในเกมเปิดอยู่ ปิดก่อนแล้วกดใหม่', 'bot-unknown': 'ดูไม่ได้ว่า Auto ในเกมเปิดอยู่หรือไม่ จึงไม่ทำ',
  'name-unknown': 'อ่านชื่อตัวละครในเกมไม่ได้', 'other-character': 'ในเกมเป็นตัวละครอื่น', 'window-in-use': 'หน้าต่างย่อยในเกมเปิดค้างอยู่ ปิดก่อนแล้วกดใหม่', 'open-button-missing': 'ไม่พบปุ่มเปิดตัวกรองในเกม',
  'window-not-opened': 'เปิดหน้าต่างตัวกรองไม่ได้', 'window-closed': 'หน้าต่างตัวกรองปิดไประหว่างทำ', 'wrong-window': 'หน้าต่างที่เปิดไม่ใช่ตัวกรองที่ต้องการ', 'advanced-not-opened': 'เปิดโหมดขั้นสูงไม่ได้',
  'part-missing': 'หน้าต่างตัวกรองไม่มีส่วนนี้', 'part-twice': 'หน้าต่างตัวกรองมีส่วนนี้ซ้ำ', 'part-not-known': 'อ่านส่วนนี้ของตัวกรองไม่ได้', 'part-changed': 'ตัวเลือกในเกมไม่ตรงกับที่อ่านไว้', 'chips-not-known': 'อ่านปุ่มตัวเลือกไม่ได้', 'rows-not-known': 'อ่านแถวออปชั่นไม่ได้ครบ',
  'slots-not-known': 'อ่านช่องบันทึกไม่ได้', 'window-not-steady': 'ค่าในหน้าต่างเปลี่ยนไม่หยุด', 'question-not-known': 'เกมถามเรื่องที่ไม่รู้จัก จึงกดยกเลิก', 'control-not-allowed': 'ปุ่มนี้ไม่อยู่ในรายการที่กดได้', 'control-disabled': 'ปุ่มในเกมกดไม่ได้',
  'option-missing': 'เกมไม่มีตัวเลือกนี้', 'value-not-taken': 'เกมไม่รับค่านี้', 'row-not-added': 'เพิ่มแถวออปชั่นไม่ได้ (อาจเต็มจำนวน)', 'row-not-removed': 'ลบแถวออปชั่นไม่ได้', 'chips-not-set': 'กดตัวเลือกแล้วไม่ตรง', 'not-as-asked': 'ตั้งแล้วอ่านกลับมาไม่ตรง',
  'nothing-chosen-still-takes': 'ปิดทุกประเภทแล้วเกมยังจะย่อยของ', 'changed-since-read': 'ตัวกรองเปลี่ยนไปหลังอ่าน', 'not-kept': 'ปิดหน้าต่างแล้วเกมไม่ได้เก็บค่าไว้', 'window-not-closed': 'ปิดหน้าต่างตัวกรองไม่ได้',
};
const filterReason = (result) => `${FILTER_REASONS[result?.reason] || core.EQUIPMENT_READ_REASONS[result?.reason] || String(result?.reason || 'ไม่ทราบสาเหตุ').slice(0, 160)}${result?.detail ? ` (${result.detail})` : ''}`;
// One file per account: `first` is what the user had before this app changed anything and is never written again; `reads` are the later ones.
const filterFile = (profile) => path.join(app.getPath('userData'), 'game-filters', `${String(profile.id).replace(/[^\w-]/g, '_')}.json`);
async function loadFilterBackup(profile) {
  let text = null;
  try { text = await fs.readFile(filterFile(profile), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (text === null) return {};
  const all = JSON.parse(text); if (!all || typeof all !== 'object') throw new Error('ไฟล์สำรองตัวกรองเสีย');
  return all;
}
const filterOwner = (name) => String(name || '').trim().toLowerCase();
async function saveFilterRead(profile, characterName, filters) {
  const all = await loadFilterBackup(profile); const key = filterOwner(characterName); const read = { at: Date.now(), filters }; const firstNow = !all[key];
  all[key] ||= { characterName, first: read, reads: [] }; all[key].reads = [...all[key].reads, read].slice(-10);
  const file = filterFile(profile); await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(`${file}.tmp`, JSON.stringify(all)); await fs.rename(`${file}.tmp`, file);
  return { firstNow, entry: all[key] };
}
async function savedFilters() {
  const accounts = {};
  for (const profile of appState.profiles) {
    const entry = (await loadFilterBackup(profile))[filterOwner(profile.characterName)]; if (entry) accounts[profile.id] = { first: { at: entry.first.at }, last: entry.reads.at(-1) };
  }
  return { success: true, accounts, running: [...appState.gameFilterRuns] };
}
// What the filter window looked like when something in it was not as expected. One file, the latest only; it has no names in it.
async function saveFilterReport(profile, result) {
  const windows = Object.entries(result?.outlines || {}).filter(([, value]) => typeof value === 'string' && value).slice(0, 5);
  if (!windows.length && !result?.problems?.length) return '';
  const lines = [...(result.problems || []).slice(0, 80).map((line) => `- ${String(line).slice(0, 240)}`), ...windows.flatMap(([name, value]) => ['', `== ${name}`, value.slice(0, 30_000)])].join('\n');
  const file = path.join(path.dirname(filterFile(profile)), 'window-report.txt');
  try { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, `${new Date().toISOString()} ${result.reason || ''} ${result.detail || ''}\n${lines}\n`); }
  catch (error) { console.warn(`[filters] the report could not be saved in ${file}: ${error.message || error}`); }
  return lines;
}
const runGameFilters = (profile, job) => core.withGamePage(profile, 'game-filters', async (epoch) => {
  const visit = (work) => core.runGameScript(profile, epoch, gameFilterScript(randomUUID(), { characterName: profile.characterName || '', ...work }), '__lumivaraFilterToken', FILTER_TIMEOUT_MS);
  const notes = (result) => [...(result?.holds || []).map((text) => `เกมถาม: ${text}`), ...(result?.warnings || []).map((text) => `หมายเหตุ: ${text}`)];
  const unused = (result) => ['auto1', 'auto2'].filter((id) => result?.inUse?.[id] === false).map((id) => `ชุด ${id.slice(-1)} ยังไม่ได้เปิดใช้ในเกม`).join(' · ');
  const read = await visit({ op: 'read' });
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
  if (!read?.success) return { success: false, report: await saveFilterReport(profile, read), message: `อ่านตัวกรองไม่สำเร็จ จึงยังไม่เปลี่ยนอะไร: ${filterReason(read)}`, windowChanged: WINDOW_REASONS.has(read?.reason), manualLeft: read?.manualLeft, notes: notes(read) };
  const whole = validFilter(read.filters.manual) && FILTER_IDS.every((id) => validFilter(read.filters[id]) || (id.startsWith('slot') && read.filters[id] === null));
  if (!whole || read.manualLeft === 'changed') return { success: false, message: 'อ่านตัวกรองได้ไม่ครบ จึงยังไม่เปลี่ยนอะไร', windowChanged: !whole, manualLeft: read.manualLeft, notes: notes(read) };
  let kept;
  try { kept = await saveFilterRead(profile, read.characterName, read.filters); } catch (error) {
    console.warn(`[filters] ${read.characterName}: the old filters could not be saved in ${filterFile(profile)}: ${error.message || error}`);
    return { success: false, message: 'เก็บค่าเดิมลงไฟล์ไม่ได้ จึงยังไม่เปลี่ยนอะไร', notes: [String(error.message || error).slice(0, 160)] };
  }
  const { firstNow, entry } = kept;
  console.log(`[filters] ${read.characterName}: read, windows ${JSON.stringify(read.pages)}`);
  let filters = entry.first.filters; let fallback = null;
  if (job.op === 'set') {
    try {
      const now = (id) => read.filters[id] || read.filters.manual;
      filters = { ...Object.fromEntries(FILTER_IDS.map((id) => [id, fitFilter(job.filters[id], now(id))])), manual: read.filters.manual };
      fallback = job.fallback && fitFilter(job.fallback, now('slot1'));
      if (![...FILTER_IDS.map((id) => filters[id]), ...(fallback ? [fallback] : [])].every(isRecommended)) throw Object.assign(new Error('part-missing'), { reason: 'part-missing' });
    } catch (error) { if (!error.reason) throw error; return { success: false, message: `ยังไม่เปลี่ยนอะไร: ${filterReason(error)}`, windowChanged: true, firstNow, before: read.filters, notes: notes(read), report: await saveFilterReport(profile, { ...error, problems: [filterReason(error)], outlines: read.seen }) }; }
  }
  const result = await visit({ op: 'set', filters, before: read.filters, guard: job.guard, fallback });
  if (!result?.success) console.warn(`[filters] ${read.characterName}: ${job.op} stopped: ${result?.reason} ${result?.detail || ''}`);
  // Without the script's own answer nobody knows where it stood.
  const results = result?.results || { auto1: { status: 'failed', left: 'unknown' }, auto2: { status: 'failed', left: 'unknown' } };
  return { success: result?.success === true, message: result?.success ? '' : filterReason(result), windowChanged: WINDOW_REASONS.has(result?.reason), firstNow, before: read.filters, results, manualLeft: result?.manualLeft || 'changed', notes: notes(result), unused: unused({ inUse: { ...read.inUse, ...result?.inUse } }), report: result?.success ? '' : await saveFilterReport(profile, result) };
});
// Work that switches Auto itself or walks the character. The account is left alone while any of it runs.
function filterBlock(profile) {
  const id = profile.id; const buff = appState.buffControllers.get(id)?.snapshot();
  if (appState.gearReads.has(id) || appState.equipmentReads.has(id) || appState.mailClaims.has(id)) return 'กำลังอ่าน ขาย หรือจัดของของตัวนี้อยู่';
  if (core.openSetIsOpening() || appState.openSetWalks.has(id) || appState.dashboardFarmOneShot.has(id)) return 'กำลังไล่เปิดบัญชีหรือเดินไปจุดฟาร์ม';
  if (buff?.enabled || buff?.stopping) return 'ระบบบัพกำลังคุม Auto ของตัวนี้ ปิดบัพก่อน';
  if (appState.autoControlToggleInFlight.has(id)) return 'กำลังเปิดหรือปิด Auto อยู่';
  return core.equipmentReadBlock(profile);
}
// Auto goes off through the app's own switch, as the app would put it back on otherwise. It only comes back on after a complete success.
async function filtersWithAutoOff(profile, job) {
  const blocked = core.filterBlock(profile);
  if (blocked) return { success: false, skipped: true, message: blocked };
  const wasOn = gameAutoDesired(profile);
  if (wasOn) {
    const off = await core.applyGameAutoPreference(profile, false);
    if (!off?.success || off.reason !== 'game-auto-synced') return { success: false, auto: 'off', message: `ปิด Auto ในเกมไม่สำเร็จ จึงยังไม่เปลี่ยนอะไร (${off?.detail || off?.reason || 'unknown'})` };
  }
  const switches = appState.autoControlToggleGenerations.get(profile.id);
  let result;
  try { result = await core.runGameFilters(profile, job); } catch (error) { result = { success: false, message: String(error.message || error).slice(0, 160) }; }
  if (!wasOn || appState.autoControlToggleGenerations.get(profile.id) !== switches) return { ...result, auto: gameAutoDesired(profile) ? 'on' : wasOn ? 'off' : 'was-off' }; // the player used the switch meanwhile: theirs counts
  if (!result.success) return { ...result, auto: 'off' };
  const on = await core.applyGameAutoPreference(profile, true).catch((error) => ({ success: false, reason: error.message }));
  if (!on.success) console.warn(`[filters] Auto did not come back on: ${on.detail || on.reason}`);
  return { ...result, auto: on.success ? 'on' : 'not-back' };
}
function normalizeFilterJob(raw) {
  if (raw?.op === 'restore') return { op: 'restore' };
  if (raw?.op !== 'set' || !FILTER_IDS.every((id) => isRecommended(raw.filters?.[id])) || (raw.fallback && !isRecommended(raw.fallback))) return null;
  const ids = (list) => (Array.isArray(list) ? list.filter((id) => typeof id === 'string' && id.length <= 80).slice(0, 400) : []);
  return { op: 'set', filters: Object.fromEntries(FILTER_IDS.map((id) => [id, raw.filters[id]])), fallback: raw.fallback || null, guard: { slot1: ids(raw.guard?.slot1), slot2: ids(raw.guard?.slot2), slot3: ids(raw.guard?.slot3) } };
}
// Which of the five is being set now: the page script leaves the number on its window. 0 = still reading and saving the old ones.
async function filterStep(accountId) {
  if (!appState.gameFilterRuns.has(accountId)) return { success: true, step: 0 };
  const step = await core.partySyncView(accountId)?.webContents.executeJavaScript('Number(window.__lumivaraFilterStep) || 0');
  return { success: true, step: Number(step) || 0 };
}
function startGameFilters(accountId, raw) {
  if (raw?.op === 'step') return core.filterStep(accountId).catch((error) => { console.warn(`[filters] the step could not be read: ${error.message || error}`); return { success: false, step: 0 }; });
  if (raw?.op === 'saved') return core.savedFilters().catch((error) => ({ success: false, message: String(error.message || error).slice(0, 160) }));
  const profile = appState.profiles.find((item) => item.id === accountId); const job = normalizeFilterJob(raw);
  if (!profile || !job) return { success: false, message: profile ? 'ค่าที่จะตั้งไม่ถูกต้อง' : 'ไม่พบบัญชีนี้' };
  const busy = appState.gameFilterRuns.has(profile.id) ? 'กำลังตั้งตัวกรองของตัวนี้อยู่แล้ว' : core.filterBlock(profile);
  if (busy) return { success: false, skipped: true, message: busy };
  appState.gameFilterRuns.add(profile.id);
  // Same queue as the gear reads: one account's game windows are used at a time.
  const running = appState.equipmentReadChain.then(async () => {
    const work = core.filtersWithAutoOff(profile, job); // looks for other work first, before this account counts as being read itself
    appState.gearReads.add(profile.id);
    try { return await work; } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => ({ success: false, message: String(error.message || error).slice(0, 160) })).then((result) => {
    appState.gameFilterRuns.delete(profile.id);
    const what = { set: 'ตั้งตัวกรองย่อย 5 ชุด', restore: 'คืนตัวกรองย่อยเดิม' }[job.op];
    core.recordEvent(profile, result.success ? 'info' : 'warning', result.success ? `${what}แล้ว` : `${what}ไม่สำเร็จ: ${result.message}`);
    return result;
  });
  appState.equipmentReadChain = running;
  return running;
}
handle('triage:run', (event, accountId, raw) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'invalid-request' };
  // Comes through this channel so that preload.cjs, which needs a new window to change, stays as it is.
  if (raw?.gameFilters) return core.startGameFilters(accountId, raw.gameFilters);
  if (raw?.mail) { const sender = appState.profiles.find((item) => item.id === accountId); return sender ? core.runMail(sender, raw.mail) : { success: false, message: 'ไม่พบบัญชีนี้' }; } // main-mail-send.cjs
  if (raw?.trial) {
    const profile = appState.profiles.find((item) => item.id === accountId);
    return profile ? core.runMarketTrial(profile, raw.trial) : { success: false, message: 'ไม่พบบัญชีนี้' };
  }
  if (raw?.silver) {
    const profile = appState.profiles.find((item) => item.id === accountId);
    return profile ? runSilver(profile, raw.silver) : { success: false, message: 'ไม่พบบัญชีนี้' };
  }
  const place = ['read', 'run', 'test'].includes(raw?.storage) ? raw.storage : ''; // '' = the bag
  const profile = appState.profiles.find((item) => item.id === accountId); const jobs = place === 'read' ? {} : place ? normalizeStorageJobs(raw) : normalizeJobs(raw);
  if (!profile || !jobs) return { success: false, message: profile ? 'รายการไม่ถูกต้อง' : 'ไม่พบบัญชีนี้' };
  if (jobs.market?.length) return { success: false, message: 'ตอนนี้ลงตลาดได้จากช่อง "ลองลงตลาด" เท่านั้น' };
  const facts = new Map(Object.keys(jobs).flatMap((action) => raw[action] || []).map((entry) => [String(entry?.id), { auto: entry?.auto, item: entry?.item }])); // only for the history file
  // Same queue as the gear reads: one account's game windows are used at a time.
  const running = appState.equipmentReadChain.then(async () => {
    appState.gearReads.add(profile.id);
    try {
      if (place === 'read') return await core.readStorage(profile);
      return await (place ? core.runStorageActions(profile, jobs, facts, place === 'test') : core.runBagActions(profile, jobs, facts));
    } finally { appState.gearReads.delete(profile.id); }
  }).catch((error) => ({ success: false, message: String(error.message || error).slice(0, 160) })).then((result) => {
    const count = (action) => (result.done || []).filter((entry) => entry.action === action).length;
    const what = place === 'read' ? `จัดของ: อ่านคลัง ${result.pieces?.length || 0} ชิ้น` : place === 'test' ? 'จัดของ: ทดสอบถอนแล้วฝากกลับสำเร็จ' : '';
    core.recordEvent(profile, result.success ? 'info' : 'warning', result.success ? what || `จัดของ${place ? 'จากคลัง' : ''}: ขายร้าน ${count('shop')} ย่อย ${count('salvage')} ลงตลาด ${count('market')}${result.notes?.length ? ` · ${result.notes.join(' · ')}` : ''}` : `จัดของ: ${result.message}`);
    return result;
  });
  appState.equipmentReadChain = running;
  return running;
});
// Dev runs keep the file in the project (builds/, gitignored) so it can be read without the system app-data folder.
const marketObservationsFile = () => (app.isPackaged ? path.join(app.getPath('userData'), 'market-observations.json') : path.join(__dirname, '..', 'builds', 'market-observations.json'));
async function runMarketCommand(event, accountId, kind, input) {
  if (event.sender !== appState.drawerView?.webContents || accountId !== appState.visibleAccountId) return { error: 'คำสั่งไม่ได้มาจากแผงของบัญชีที่เลือก' };
  const profile = appState.profiles.find((item) => item.id === accountId);
  const view = appState.gameViews.get(accountId);
  if (!profile || !view || view.webContents.isDestroyed()) return { error: 'ไม่พบบัญชีที่เลือก' };
  if (!core.isAllowedGameUrl(view.webContents.getURL())) return { error: 'กรุณาเปิดหน้าเกมของบัญชีนี้ก่อน' };
  const config = kind === 'search' ? marketSearch.normalizeSearch(input) : null;
  if (kind === 'search' && !config) return { error: 'ไม่พบ preset นี้' };
  if (appState.marketSearchInFlight.has(accountId)) return { error: 'กำลังค้นหาอยู่' };
  appState.marketSearchInFlight.add(accountId);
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
    appState.marketObservations ||= marketSearch.createMarketObservations({ file: core.marketObservationsFile(), fs: require('node:fs/promises') });
    await appState.marketObservations.record(config, result.rows).catch(() => {});
    const summary = await appState.marketObservations.summary(config.presetId, config.set).catch(() => null);
    core.recordEvent(profile, 'info', `ค้นหาตลาด ${config.label}: ${result.rows.length} รายการ`);
    return { ...result, label: config.label, summary };
  } catch (error) {
    return { error: `ค้นหาตลาดไม่สำเร็จ: ${error.message || error}` };
  } finally {
    appState.marketSearchInFlight.delete(accountId);
  }
}
handle('market:presets', () => ({ presets: marketSearch.PRESETS, labels: marketSearch.STAT_LABELS, sets: marketSearch.SET_NAMES, rarity: marketSearch.SET_RARITY }));
handle('market:observations', async () => {
  appState.marketObservations ||= marketSearch.createMarketObservations({ file: core.marketObservationsFile(), fs: require('node:fs/promises') });
  const items = await appState.marketObservations.list().catch(() => []);
  return { items, sets: marketSearch.SET_NAMES, rarity: marketSearch.SET_RARITY, presets: marketSearch.PRESETS };
});
handle('market:search', (event, accountId, input) => core.runMarketCommand(event, accountId, 'search', input));
handle('market:reset', (event, accountId) => core.runMarketCommand(event, accountId, 'reset'));

define({
  listInTrial, checkMarketPage, runMarketTrial,
  runGameFilters, filtersWithAutoOff, filterBlock, filterStep, savedFilters, startGameFilters,
  marketHistoryFile, triageChoices, withGamePage, readBagNow, logTriageDone, actOnBag, runBagActions, visitStorage, readStorage, runStorageActions, marketObservationsFile, runMarketCommand,
});
