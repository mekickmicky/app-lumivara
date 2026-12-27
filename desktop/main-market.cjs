// Sell list, sorting (triage) and market search.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app } = require('electron');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { readAllSnapshots } = require('./inventory-store.cjs');
const { updateHistory, loadHistory } = require('./market-history.cjs');
const marketSearch = require('./market-search.cjs');
const { estimatePrice } = require('./price-estimator.cjs');
const { createTriageStore } = require('./triage-store.cjs');
const { normalizeJobs, actionTimeoutMs, bagActionScript } = require('./bag-actions.cjs');
const { gearReadScript, normalizeBagGear, parseStats } = require('./gear-reader.cjs');
const { normalizeStorageJobs, visitTimeoutMs, storageVisitScript } = require('./storage-actions.cjs');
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
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'bag-not-opened': 'เปิดกระเป๋าในเกมไม่ได้',
  'shop-not-available': 'เปิดร้าน Silver ไม่ได้', 'shop-basket-not-empty': 'ล้างรายการขายในร้านไม่ได้', 'shop-basket-mismatch': 'รายการในร้านไม่ตรงกับที่ยืนยัน จึงไม่ขาย', 'shop-sale-failed': 'ร้านไม่ยืนยันการขาย',
  'salvage-not-available': 'เปิดโหมดเลือกหลายชิ้นไม่ได้', 'salvage-count-mismatch': 'จำนวนที่จะย่อยไม่ตรงกับที่ยืนยัน จึงไม่ย่อย', 'salvage-confirm-missing': 'หน้าต่างยืนยันย่อยไม่ขึ้น',
  'market-not-available': 'เปิดตลาดไม่ได้', 'market-price-mismatch': 'ราคาในตลาดไม่ตรงกับที่ตั้งไว้ จึงไม่ลงขาย', 'market-confirm-missing': 'หน้าต่างยืนยันลงตลาดไม่ขึ้น', 'market-confirm-failed': 'กดยืนยันลงตลาดไม่ติด', 'market-no-answer': 'ตลาดไม่ตอบกลับ จึงหยุดลงขาย',
  'storage-not-opened': 'เปิดคลังในเกมไม่ได้', 'storage-far': 'ตอนนี้ใช้คลังไม่ได้ (ไม่มี Premium อยู่ไกล หรือตัวละครตาย)', 'storage-closed': 'คลังถูกปิดระหว่างทำ จึงหยุด', 'storage-empty': 'คลังไม่แสดงของ',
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
// The whole bag as it is now, saved for the pages too. null when it could not be read in full.
async function readBagNow(profile, epoch) {
  const bag = await core.runGameScript(profile, epoch, gearReadScript(randomUUID()), '__lumivaraGearReadToken', core.BAG_READ_TIMEOUT_MS);
  if (epoch !== appState.resetEpoch || !bag?.success || bag.complete !== true || !Array.isArray(bag.items)) return null;
  const characterName = String(bag.characterName || profile.characterName || '').trim().slice(0, 48);
  await core.saveGameGear(characterName, { bagGear: bag.items.map(normalizeBagGear).filter(Boolean), bagReadAt: Date.now(), bagComplete: true });
  return { characterName, ids: new Set(bag.items.map((item) => item.id)) };
}
const logTriageDone = (characterName, facts, jobs, done) => (done.length ? core.triageChoices().logDone(characterName, done.map((entry) => ({ ...facts.get(entry.id), ...jobs[entry.action].find((item) => item.id === entry.id), ...entry })))
  .catch((error) => console.warn(`[triage] saving the result failed: ${error.message || error}`)) : undefined);
async function actOnBag(profile, epoch, jobs, facts) {
  const result = await core.runGameScript(profile, epoch, bagActionScript(randomUUID(), jobs), '__lumivaraBagActionToken', actionTimeoutMs(jobs));
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
  const notes = (result?.notes || []).map(reasonText);
  if (!result?.success) notes.push(reasonText(result?.reason));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const bag = await core.readBagNow(profile, epoch);
  if (epoch !== appState.resetEpoch) return { success: false, message: 'แอปถูกรีเซ็ต' };
  if (!bag) return { success: false, unverified: true, notes, message: 'ทำแล้วแต่อ่านกระเป๋าซ้ำไม่ครบ จึงยังนับผลไม่ได้ ให้อ่านกระเป๋าใหม่', skipped: result?.skipped || [] };
  // Without the script's own list (it timed out) every confirmed piece is checked.
  const tried = result?.tried || Object.entries(jobs).flatMap(([action, entries]) => entries.map((entry) => ({ action, id: entry.id })));
  const done = tried.filter((entry) => !bag.ids.has(entry.id));
  await core.logTriageDone(bag.characterName, facts, jobs, done);
  return { success: true, done, failed: tried.length - done.length, skipped: result?.skipped || [], notes };
}
const runBagActions = (profile, jobs, facts) => core.withGamePage(profile, 'bag-actions', (epoch) => core.actOnBag(profile, epoch, jobs, facts));

const visitStorage = (profile, epoch, work) => core.runGameScript(profile, epoch, storageVisitScript(randomUUID(), work), '__lumivaraStorageToken', visitTimeoutMs(work));
// Every piece of gear in storage with its in-game id, for matching with the list on the "จัดของ" page.
const readStorage = (profile) => core.withGamePage(profile, 'storage-read', async (epoch) => {
  const result = await core.visitStorage(profile, epoch, { read: true });
  if (!result?.success || !result.pieces?.length) return { success: false, message: reasonText(result?.reason || 'storage-empty') };
  const pieces = result.pieces.map((piece) => ({
    id: piece.id, name: piece.name, label: piece.label, setName: piece.setName, refine: piece.refine, locked: piece.locked,
    // "| " stands in for the name, which parseStats leaves out.
    stats: parseStats(['|', ...piece.stats].join(' · ')).stats, cards: piece.extras.filter((text) => / Card\b/.test(text)).length,
  }));
  return { success: true, pieces, complete: result.complete === true, notes: (result.notes || []).map(reasonText) };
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
  await core.readBagNow(profile, epoch);
  return { success: !failed, message: failed, done, failed: outside.length, skipped, notes: [...notes] };
});
handle('triage:run', (event, accountId, raw) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'invalid-request' };
  const place = ['read', 'run', 'test'].includes(raw?.storage) ? raw.storage : ''; // '' = the bag
  const profile = appState.profiles.find((item) => item.id === accountId); const jobs = place === 'read' ? {} : place ? normalizeStorageJobs(raw) : normalizeJobs(raw);
  if (!profile || !jobs) return { success: false, message: profile ? 'รายการไม่ถูกต้อง' : 'ไม่พบบัญชีนี้' };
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
  marketHistoryFile, triageChoices, withGamePage, readBagNow, logTriageDone, actOnBag, runBagActions, visitStorage, readStorage, runStorageActions, marketObservationsFile, runMarketCommand,
});
