// "ลองลงตลาด" on the market tab of the "จัดของ" page: one account, one piece first, then at most ten at a time. The app's main process
// keeps the account and the first success and refuses everything else (main-market.cjs); this only shows and asks.
import { setIdOf } from './set-builder-core.mjs';
import { IRON_AT_ONCE, hasBasis, ironTurn, isIron, isReady, isUnsure } from './triage-core.mjs';
import { matchStored } from './triage-plan.mjs';

const FEE = 0.025; // taken when a piece is listed and not given back
const GOOD_SALES = [20, 10]; // the first number when there is such a piece, else the second
const STEPS = ['เลือกชิ้น', 'ตรวจราคา', 'ลงขาย', 'เสร็จ'];
const fmt = (value) => Number(value).toLocaleString('en-US');
export const feeOf = (price) => Math.ceil(price * FEE);

// What may be listed: sure or answered by the user, read in the game, with a price that rests on sales or on the user.
export const canList = (row, typedPrice) => row.category === 'market' && isReady(row) && !(row.item.refine > 0) && !row.item.cards.length && !row.worth?.flooded && (hasBasis(row) || typedPrice > 0 || (row.answered && row.marketPrice > 0));
// The same for a piece in storage, which has no in-game id until the storage is read.
export const canStore = (row, typedPrice) => row.item.source === 'storage' && row.category === 'market' && !row.item.locked && !isUnsure(row) && !(row.item.refine > 0) && !row.item.cards.length && !row.worth?.flooded && (hasBasis(row) || typedPrice > 0 || (row.answered && row.marketPrice > 0));
export const FROM_STORAGE = 3; // at a time (STORAGE_BATCH in main-market.cjs)
const VISIT_COST = 500; // Silver; storage can then be opened again and again for five minutes
// For the first piece: many sales behind the price, then the cheapest. null when none has enough sales.
export function firstPiece(rows, priceOf) {
  for (const least of GOOD_SALES) {
    const good = rows.filter((row) => !row.lockedInGame && !row.answered && !row.chosen && row.worth?.sales >= least).sort((a, b) => priceOf(a) - priceOf(b) || b.worth.sales - a.worth.sales || (a.id < b.id ? -1 : 1));
    if (good.length) return good[0];
  }
  return null;
}

// hooks: rows(), lockedRows(), priceOf(row), typedPrice(row), factsOf(row), statText(row), setName(row), busy(), setBusy(on), refresh(), render(), setStatus(text), noteListed(rows), ironListed(), moreIron(), go(tab), plan() nodes
export function createTrial({ api, getProfiles, hooks }) {
  let trial = null; let max = 10; let read = ''; let name = ''; let asking = false; let lines = []; let loading = false; let failed = false; let finished = false; let planning = false; let working = ''; let atNow = 0; let turn = 0; let listing = 0; let stopping = false; let freeUntil = 0; let stored = null; // row id -> { piece, signature } while the list shows storage
  const online = () => getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
  const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const send = (id, job) => api.runTriage(id, { trial: job }).catch((error) => { console.warn(`market trial: ${job.op} failed`, error); return { success: false, uncertain: true, message: error.message || String(error) }; });
  const take = (result) => { if (result?.own) hooks.tookOwn(result.own); if (result?.trial) { trial = result.trial; max = trial.max || max; } };
  // How many pieces the game still takes ("ตั้งขายอยู่ 11/100"), as last seen; and the most to list at once.
  const roomNow = () => (Number.isInteger(trial?.checked?.room) ? trial.checked.room : Infinity);
  const most = () => Math.min(stored ? FROM_STORAGE : trial?.confirmed ? max : 1, roomNow());
  // The board knows a piece without its prefix: "VI Coat" for "VI Serene Coat []".
  const wordsOf = (name) => String(name || '').replace(/^\+\d+ /, '').replace(/\s*\[.*$/, '').split(' ');
  const lowestOf = (row) => { const [tier, ...words] = wordsOf(row.item.gameName); return Object.entries(trial?.checked?.lowest || {}).find(([name]) => { const [other, ...short] = wordsOf(name); return other === tier && short.length && words.slice(-short.length).join(' ') === short.join(' '); })?.[1] || 0; };
  const profileNow = () => online().find((profile) => sameName(profile.characterName, name)); // the account chosen at the top of the page
  const mine = () => Boolean(trial) && trial.accountId === profileNow()?.id; // the account the app has chosen now; the market check and the first success are kept for each
  // The game lets a locked piece be listed, but the user may have locked it to keep it: shown last and never ticked by the app.
  const inStorage = () => hooks.rows().filter((row) => stored.get(row.id)?.signature === row.signature && sameName(row.item.character, read) && canStore(row, hooks.typedPrice(row)));
  const listable = () => (stored ? inStorage() : [...hooks.rows(), ...hooks.lockedRows()].filter((row) => sameName(row.item.character, read) && canList(row, hooks.typedPrice(row))));
  // Without a single locked piece in the bag the app has not seen that the mark works for this character.
  const lockUnknown = () => !hooks.rows().some((row) => row.item.locked && row.item.source === 'bag' && sameName(row.item.character, read));
  // Six-line Iron Bastion: only as many as the limit for all accounts leaves, the weakest of this bag first.
  const waits = (row) => row.queue === 'wait' && !isIron(row);
  const candidates = () => { const all = listable(); const turn = new Set(ironTurn(all.filter((row) => !row.lockedInGame), hooks.ironListed())); return inTurn(all.filter((row) => !isIron(row) || turn.has(row) || (row.lockedInGame && hooks.ironListed() < IRON_AT_ONCE))); };
  const inTurn = (list) => list.sort((a, b) => (stored ? waits(a) - waits(b) || hooks.priceOf(b) - hooks.priceOf(a) : 0) || Boolean(a.lockedInGame) - Boolean(b.lockedInGame) || waits(a) - waits(b) || hooks.priceOf(a) - hooks.priceOf(b));

  async function load() {
    const [any] = online(); const back = trial && !hooks.busy() && !mine() && trial.kept?.includes(profileNow()?.id) ? profileNow() : null; if ((trial && !back) || loading || failed || !any) return;
    loading = true;
    try {
      // An account that was used before takes its check and first success back. Nothing happens in the game.
      if (back) { const result = await send(back.id, { op: 'choose' }); take(result); if (!result?.success) { failed = true; lines = [`⚠ เปลี่ยนตัวละครไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`]; } return; }
      const result = await send(any.id, { op: 'state' }); take(result); if (!trial) { failed = true; lines = [`⚠ อ่านสถานะตลาดไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`]; } } finally { loading = false; hooks.render(); }
  }
  async function readBag() {
    const profile = profileNow(); if (!profile || hooks.busy()) return;
    begin(`กำลังอ่านกระเป๋าของ ${profile.characterName}… ปกติไม่ถึงครึ่งนาที`, 0); read = ''; stored = null; hooks.render();
    try {
      hooks.setStatus(`กำลังอ่านกระเป๋าของ ${profile.characterName}`);
      const result = await api.readGear(profile.id).catch((error) => ({ message: error.message || String(error) }));
      if (!Number.isFinite(result?.bagGear) || result.bagComplete !== true) { lines = [`⚠ อ่านกระเป๋าไม่ได้: ${result?.message || result?.warnings?.at(-1) || 'อ่านไม่ครบ'}`]; return; }
      if (!await hooks.refresh()) { lines = ['⚠ คัดของใหม่ไม่สำเร็จ จึงยังไม่ให้ลงขาย']; return; }
      read = result.characterName || profile.characterName; lines = [];
    } catch (error) { console.warn('market trial: reading the bag failed', error); lines = [`⚠ อ่านกระเป๋าไม่สำเร็จ: ${error.message || error}`]; } finally { end(); }
  }
  // Storage has to be read in the game first: the list the app has of it is without in-game ids.
  async function readStorage() {
    const profile = profileNow(); if (!profile || hooks.busy()) return;
    begin(`กำลังอ่านคลังของ ${profile.characterName}… เสีย ${fmt(VISIT_COST)} Silver ยังไม่ถอนอะไร`, 0); read = ''; stored = null; hooks.render();
    try {
      hooks.setStatus(`กำลังอ่านคลังของ ${profile.characterName}`);
      const result = await api.runTriage(profile.id, { storage: 'read' }).catch((error) => { console.warn('market trial: reading the storage failed', error); return { message: error.message || String(error) }; });
      if (!result?.success) { lines = [`⚠ อ่านคลังไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'} · ไม่ได้ถอนหรือลงขายอะไร`]; return; }
      if (!await hooks.refresh()) { lines = ['⚠ คัดของใหม่ไม่สำเร็จ จึงยังไม่ให้ลงขาย']; return; }
      const found = matchStored(hooks.rows().filter((row) => row.item.source === 'storage' && sameName(row.item.character, profile.characterName)), result.pieces, hooks.buildItems); const byRow = new Map(hooks.rows().map((row) => [row.id, row]));
      stored = new Map([...found].map(([id, piece]) => [id, { piece, signature: byRow.get(id)?.signature }])); read = profile.characterName;
      freeUntil = result.pass?.until || 0;
      lines = [`อ่านคลังได้ ${fmt(result.pieces.length)} ชิ้น ตรงกับรายการของแอป ${fmt(found.size)} ชิ้น${result.complete ? '' : ' · อาจอ่านไม่ครบทุกแถว'} · ยังไม่ได้ถอนอะไร เลือกได้ไม่เกิน ${FROM_STORAGE} ชิ้น`];
    } catch (error) { console.warn('market trial: reading the storage failed', error); lines = [`⚠ อ่านคลังไม่สำเร็จ: ${error.message || error}`]; } finally { end(); }
  }
  async function checkMarket() {
    const profile = profileNow(); if (!profile || hooks.busy()) return;
    begin(`กำลังตรวจหน้าตลาดในเกมของ ${profile.characterName}… ไม่ลงขายอะไร`, 0); hooks.render();
    try {
      if (!mine()) { const chosen = await send(profile.id, { op: 'choose' }); take(chosen); if (!chosen?.success) { lines = [`⚠ ${chosen?.message || 'เลือกตัวนี้ไม่ได้'}`]; return; } }
      const result = await send(profile.id, { op: 'check' }); take(result);
      lines = [result?.ready ? '✓ ตรวจหน้าตลาดแล้ว พบทุกอย่างที่ต้องใช้ ยังไม่ได้ลงขายอะไร' : result?.success && !result.empty ? `⚠ เปิดดูตลาดได้ แต่${result.message || 'ยังไม่พบบางอย่างที่ต้องใช้'} · บันทึกหน้าตลาดไว้ให้แก้แอปแล้ว` : `⚠ ${result?.message || 'ตรวจไม่สำเร็จ'}`]; if (!result?.ready) lines.push('ไม่ได้ลงขายอะไร การตรวจไม่ใส่ราคาและไม่กดตั้งขาย');
      hooks.setStatus(lines[0]);
    } catch (error) { console.warn('market trial: the check failed', error); lines = [`⚠ ตรวจไม่สำเร็จ: ${error.message || error}`]; } finally { end(); }
  }
  // What the page shows while something runs, and what is left when it has ended.
  function begin(title, at) { hooks.setBusy(true); working = title; atNow = at; asking = false; finished = false; lines = []; }
  function end() { working = ''; listing = 0; turn += 1; hooks.setBusy(false); hooks.render(); }
  async function list(ticked) {
    const profile = profileNow(); const now = new Set(candidates().map((row) => `${row.id}|${row.signature}`)); const chosen = ticked.filter((row) => now.has(`${row.id}|${row.signature}`));
    if (hooks.busy()) return;
    if (!profile || !mine() || !chosen.length || chosen.length !== ticked.length || chosen.length > most()) { asking = false; lines = [!profile ? '⚠ เกมของตัวนี้ไม่ได้เปิดอยู่แล้ว ยังไม่ได้ลงขาย' : '⚠ ชิ้นที่เลือกไว้เปลี่ยนไป ยังไม่ได้ลงขาย เลือกใหม่อีกครั้ง']; hooks.render(); return; }
    begin(`กำลังลงขาย ${chosen.length === 1 ? describe(chosen[0]) : `${fmt(chosen.length)} ชิ้น`} ในเกมของ ${profile.characterName}…`, 2); listing = chosen.length; stopping = false; hooks.render();
    try {
      const fromStorage = stored; const idOf = (row) => (fromStorage ? fromStorage.get(row.id).piece.id : row.item.gameId);
      const pieces = chosen.map((row) => ({ id: idOf(row), name: fromStorage ? fromStorage.get(row.id).piece.name : row.item.gameName, ...(fromStorage ? { label: fromStorage.get(row.id).piece.label } : {}), price: hooks.priceOf(row), typed: hooks.typedPrice(row) > 0, tier: row.item.tier, refine: row.item.refine, set: setIdOf(row.item), stats: row.item.stats, auto: row.auto.category, item: hooks.factsOf(row) }));
      const result = await send(profile.id, { op: 'list', pieces, ...(fromStorage ? { from: 'storage' } : {}) }); take(result);
      const results = result?.results || []; const byId = new Map(chosen.map((row) => [idOf(row), row])); const text = (entry) => `${describe(byId.get(entry.id))} · ${fmt(hooks.priceOf(byId.get(entry.id)))} Silver`;
      const unsure = 'ไม่แน่ใจว่าลงขายไปหรือยัง อย่าเพิ่งกดซ้ำ ดู "รายการของฉัน" ในเกมก่อน';
      const last = results.at(-1); lines = results.flatMap((entry) => {
        if (entry.status === 'listed') return [`✓ ${text(entry)}: ลงขายแล้ว เห็นใน "รายการของฉัน" ${entry.options ? 'ชื่อ ออฟ และราคาตรง' : 'ชื่อและราคาตรง (หน้ารายการไม่แสดงออฟ)'}`];
        return [`⚠ ${entry === last && !result.stopped ? 'แอปหยุดที่ชิ้นนี้' : 'ข้ามชิ้นนี้'}: ${text(entry)}`, `เพราะ ${entry.text}`, entry.status === 'not-listed' && entry.pressed === false ? `ชิ้นนี้ยังไม่ได้ลงขาย ไม่เสียค่าธรรมเนียม · ${entry.next || ''}` : unsure];
      });
      const left = chosen.length - results.length; if (left > 0 && results.length) lines.push(`${result.stopped ? 'หยุดตามที่คุณกด' : 'หยุดแล้ว'} ยังไม่ได้ลงอีก ${fmt(left)} ชิ้น`);
      if (!results.length) lines = [result?.stopped ? 'หยุดตามที่คุณกด' : `⚠ ${result?.message || 'ไม่สำเร็จ'}`, result?.uncertain ? unsure : 'ยังไม่ได้ลงขายอะไร ไม่เสียค่าธรรมเนียม'];
      else if (result.uncertain) lines.push(`⚠ ${result.message} · ${unsure}`);
      if (fromStorage) {
        const out = (result?.taken || []).filter((id) => !results.some((entry) => entry.id === id && ['listed', 'unconfirmed', 'unknown'].includes(entry.status))).map((id) => byId.get(id)).filter(Boolean);
        if (out.length) lines.push(`ถอนออกมาแล้วแต่ยังไม่ได้ลง ตอนนี้อยู่ในกระเป๋า: ${out.map(describe).join(' / ')}`);
        if (result?.uncertain) lines.push('บางชิ้นอาจถอนออกมาแล้ว ดูในกระเป๋าและคลังในเกมก่อน');
        // The list of storage is old now: what was taken out must not be offered again.
        hooks.tookOut(chosen.filter((row) => (result?.taken || []).includes(idOf(row)) || result?.uncertain)); stored = null; read = '';
      }
      // A piece whose result could not be read may be listed, so it counts too.
      hooks.noteListed([...(result?.done || []), ...results.filter((entry) => entry.status === 'unknown')].map((entry) => byId.get(entry.id)).filter(Boolean));
      finished = results.some((entry) => entry.status === 'listed'); await hooks.refresh();
    } catch (error) { console.warn('market trial: listing failed', error); lines = [`⚠ เกิดข้อผิดพลาด: ${error.message || error} · ดูในเกมก่อนลองใหม่`]; } finally { end(); }
  }
  async function seen() { const profile = profileNow(); if (!profile || hooks.busy()) return; const result = await send(profile.id, { op: 'seen' }); take(result); lines = [result?.success ? 'รับทราบแล้ว ลงครั้งต่อไปได้ทีละไม่เกิน 10 ชิ้น' : `⚠ ${result?.message || 'ไม่สำเร็จ'}`]; hooks.render(); }

  const describe = (row) => [(row.item.gameName || row.item.name).replace(/\s*(?:\[\])+$/, ''), hooks.setName(row), `${row.roll.count} ออฟ`, hooks.statText(row)].filter(Boolean).join(' · ');
  const checked = () => mine() && trial.checked?.ready === true && read && sameName(read, name);
  // For the list under the panel: what can be ticked now, in order, and how much of it. The app ticks nothing that is locked, waits or comes from storage.
  function work() {
    const tag = `${turn}|${stored ? 'storage' : 'bag'}|${trial?.confirmed ? 1 : 0}`; const none = { tag, list: [], limit: 0, auto: () => false, show: [] };
    if (working || finished || !checked()) return none;
    const list = candidates(); const limit = most(); if (!limit) return none;
    const plain = list.filter((row) => !row.lockedInGame); const unknown = stored || lockUnknown(); const first = trial.confirmed || unknown ? null : firstPiece(plain, hooks.priceOf);
    return { tag, list, limit, show: [], auto: (row) => (!unknown && !row.lockedInGame && (trial.confirmed ? !waits(row) : row === first)), note: rowNote };
  }
  const rowNote = (row) => [asking ? `ค่าธรรมเนียมราว ${fmt(feeOf(hooks.priceOf(row)))}` : row.auto.priced ? 'ราคาตามที่คุณกำหนด' : row.worth?.sales ? `เทียบ ${fmt(row.worth.sales)} ชิ้นที่ขายได้` : 'ราคาที่คุณตั้ง', lowestOf(row) ? `ถูกสุดชื่อนี้ในตลาด ${fmt(lowestOf(row))}` : ''].filter(Boolean).join(' · ');
  const planLink = () => ({ label: planning ? 'ซ่อนแผน' : 'ดูแผนรอบถัดไป', press: () => { planning = !planning; hooks.render(); } });
  // What the panel shows. chosen: the ticked pieces; exactly these are listed.
  function view(chosen) {
    void load();
    const profile = profileNow(); const model = { steps: STEPS, at: 0, lines, links: [], extra: planning && !working ? hooks.plan() : [] }; const count = chosen.length; const room = roomNow() < Infinity ? `ตลาดว่าง ${fmt(roomNow())} ช่อง` : '';
    const check = { label: 'ตรวจหน้าตลาด (ไม่ลงขาย)', press: () => { void checkMarket(); } }; const bag = { label: 'อ่านกระเป๋า (ไม่เสีย Silver)', press: () => { void readBag(); } };
    const storage = { label: `ลงของจากคลัง (อ่านคลัง ${fmt(VISIT_COST)} Silver)`, press: () => { void readStorage(); } };
    if (working) return { ...model, at: atNow, title: working, text: 'อย่าเพิ่งกดอะไรในเกมของตัวนี้ ผลจะขึ้นตรงนี้', main: listing > 1 ? { label: stopping ? 'จะหยุดหลังชิ้นนี้' : 'หยุดหลังชิ้นนี้', stop: true, disabled: stopping, press: () => { void stop(); } } : { label: 'กำลังทำ…', disabled: true, press() {} } };
    if (!profile) return { ...model, title: `เปิดเกมของ ${name} ก่อน`, text: 'ลงขายได้เฉพาะตัวที่เปิดเกมอยู่' };
    if (!trial || (!mine() && trial.kept?.includes(profile.id))) return { ...model, title: failed ? 'อ่านสถานะตลาดไม่ได้' : 'กำลังอ่านสถานะ…', main: failed ? { label: 'ลองอีกครั้ง', press: () => { failed = false; lines = []; void load(); } } : null };
    model.links.push(planLink());
    if (!mine() || !trial.checked) {
      return { ...model, title: 'ขั้นนี้: ตรวจหน้าตลาดในเกม', text: 'แอปเปิดตลาด ลองเลือกของ 1 ชิ้นโดยไม่ใส่ราคา ดู "รายการของฉัน" แล้วปิด · ไม่เสีย Silver',  main: check };
    }
    if (!trial.checked.ready) return { ...model, title: 'ยังลงขายไม่ได้ ตรวจหน้าตลาดยังไม่ผ่าน', text: trial.checked.text || '', main: { ...check, label: 'ตรวจหน้าตลาดอีกครั้ง (ไม่ลงขาย)' } };
    const unsure = trial.last?.status === 'unconfirmed'; const again = { ...check, label: 'ตรวจหน้าตลาดใหม่ (ไม่ลงขาย)' };
    if (unsure && !trial.confirmed) return { ...model, at: 2, title: 'ดูในเกมว่าลงขายแล้วหรือยัง', text: `${trial.last.name} ราคา ${fmt(trial.last.price)} · เปิดตลาดในเกม แล้วดู "รายการของฉัน"`, main: { label: 'เห็นในเกมแล้ว ราคาตรง', press: () => { void seen(); } }, links: [again] };
    if (unsure) model.links.push({ label: `เห็น ${trial.last.name} ${fmt(trial.last.price)} ในเกมแล้ว ราคาตรง`, press: () => { void seen(); } });
    if (finished) return { ...model, at: 3, title: 'เสร็จแล้ว', text: ['ของที่ลงไว้ดูได้ที่ขั้น 4', room].filter(Boolean).join(' · '), main: { label: 'ลงรอบต่อไป', press: () => { finished = false; lines = []; hooks.render(); } }, links: [{ label: 'ไปที่ 4. ของที่ลงไว้', press: () => hooks.go('mine') }] };
    if (!checked()) {
      const last = trial.last?.text && !['seen', 'unconfirmed'].includes(trial.last.status) && !lines.length ? `ครั้งล่าสุด: ${trial.last.name} ${fmt(trial.last.price)} · ${trial.last.text}` : ''; model.links.push(trial.confirmed && storage, again);
      return { ...model, title: 'ขั้นนี้: อ่านกระเป๋า', text: [['ดูของที่ลงขายได้ตอนนี้ ยังไม่ลงขายอะไร', room].filter(Boolean).join(' · '), last], main: bag };
    }
    const all = candidates(); const from = stored ? 'คลัง' : 'กระเป๋า';
    if (!most()) return { ...model, title: 'ตลาดของตัวนี้เต็มแล้ว', text: 'เก็บคืนของที่ขายไม่ออกก่อน หรือรอให้ขายออก แล้วตรวจหน้าตลาดใหม่', main: { label: 'ไปที่ 4. ของที่ลงไว้', press: () => hooks.go('mine') }, links: [again] };
    if (!all.length) {
      const inStore = trial.confirmed && !stored && hooks.rows().some((row) => sameName(row.item.character, name) && canStore(row, hooks.typedPrice(row))); model.links.push(again);
      return { ...model, title: `${from}ของตัวนี้ไม่มีชิ้นที่พร้อมลงขาย`, text: inStore ? `ในคลังยังมี · เปิดคลังเสีย ${fmt(VISIT_COST)} Silver ใช้ได้ 5 นาที · เลือกได้ไม่เกิน ${FROM_STORAGE} ชิ้น` : 'ของที่รอคุณตอบอยู่ที่ขั้น 1', main: inStore ? storage : stored ? bag : { label: 'ไปที่ 4. ของที่ลงไว้', press: () => hooks.go('mine') } };
    }
    const total = chosen.reduce((sum, row) => sum + hooks.priceOf(row), 0); const fee = chosen.reduce((sum, row) => sum + feeOf(hooks.priceOf(row)), 0); const visit = !stored ? '' : freeUntil > Date.now() ? ` · เปิดคลังฟรีถึง ${new Date(freeUntil).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} หลังจากนั้น ${fmt(VISIT_COST)}` : ` · เปิดคลังอีก ${fmt(VISIT_COST)}`;
    if (asking && count) return { ...model, at: 1, extra: [], links: [], title: `ขั้นนี้: ตรวจราคา ${fmt(count)} ชิ้น แล้วยืนยันลงขาย`, text: `ตั้งขายรวม ${fmt(total)} Silver · เสียค่าธรรมเนียม 2.5% ทันที ราว ${fmt(fee)}${visit} · แก้ราคาได้ในรายการ`, warn: `ลงแล้วแก้ราคาไม่ได้ ถ้าเก็บคืนทีหลังไม่ได้ค่าธรรมเนียมคืน${chosen.some((row) => row.lockedInGame) ? ' · มีของที่ล็อกอยู่ในเกม' : ''}`, main: { label: `ยืนยันลงขาย ${fmt(count)} ชิ้น (ค่าธรรมเนียม ${fmt(fee)})`, press: () => { void list(chosen); } }, back: { label: 'ย้อนกลับ', press: closeAsk } };
    asking = false;
    const iron = listable().filter(isIron).length; const used = hooks.ironListed(); const limit = most();
    if (iron && used >= IRON_AT_ONCE) model.links.push({ label: `ลง Iron เพิ่มอีก ${IRON_AT_ONCE}`, title: 'นับว่าขายแล้วเฉพาะชิ้นที่เห็นในประวัติขาย อ่านรายการที่ขั้น 4 ก่อน', press: () => { hooks.moreIron(); hooks.render(); } });
    model.links.push(stored ? { ...bag, label: 'กลับไปลงจากกระเป๋า' } : trial.confirmed && storage, { ...bag, label: 'อ่านกระเป๋าใหม่' }, again);
    const notes = [iron ? `Iron 6 ออฟ ลงครั้งละ ${IRON_AT_ONCE} ทุกตัวรวมกัน ลงไปแล้ว ${fmt(used)}` : '', !stored && lockUnknown() ? 'กระเป๋านี้ไม่มีชิ้นที่ล็อกให้เทียบ แอปจึงไม่รู้ว่าชิ้นไหนล็อกอยู่ ติ๊กเอง' : ''].filter(Boolean).join(' · ');
    return { ...model, title: trial.confirmed ? `ขั้นนี้: เลือกชิ้นที่จะลงขายจาก${from}` : 'ขั้นนี้: เลือก 1 ชิ้นแรก', text: [`ตั้งขายรวม ${fmt(total)} Silver · ค่าธรรมเนียมราว ${fmt(fee)}${visit} · รอบละไม่เกิน ${fmt(limit)} ชิ้น${room ? ` · ${room}` : ''}`, notes], main: { label: `ต่อไป: ตรวจราคา ${fmt(count)} ชิ้น`, disabled: !count, press: () => { asking = true; hooks.render(); } } };
  }
  async function stop() { stopping = true; hooks.render(); const result = await send(trial.accountId, { op: 'stop' }); if (!result?.success) { stopping = false; hooks.render(); } }
  function closeAsk() { asking = false; hooks.render(); } // lists nothing; the ticks stay
  return { work, view, working: () => Boolean(working), load, now: () => trial, asking: () => asking, cancel: closeAsk, use(next) { if (hooks.busy() || sameName(next, name)) return; name = next; read = ''; stored = null; asking = false; finished = false; planning = false; failed = false; lines = []; } };
}
