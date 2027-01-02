// Work in the game that the user always picks piece by piece: salvage, and refined or carded pieces for the shop. One account, the bag or storage;
// nothing is ticked by the app. main-market.cjs checks every piece again before it touches it.
import { isReady, isUnsure } from './triage-core.mjs';
import { isHeld } from './silver-hold.mjs';
import { matchStored } from './triage-plan.mjs';
import { fmt } from './triage-steps.mjs';

const VISIT = 500; const MOST = 50; // pieces at a time, here; main takes more
const STEPS = ['อ่านของ', 'เลือกชิ้น', 'ยืนยัน', 'เสร็จ'];
const WORD = { salvage: 'ย่อย', shop: 'ขายร้าน' };
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();

// hooks: rows(), busy(), setBusy(on), refresh(), render(), factsOf(row), buildItems, markGone(rows), go(tab)
export function createOdd({ api, getProfiles, hooks }) {
  let name = ''; let kind = 'salvage'; let place = ''; let stored = new Map(); let asking = false; let working = ''; let lines = []; let finished = false; let turn = 0; let atNow = 0;
  const profileNow = () => getProfiles().find((profile) => profile.characterName && !profile.gameOff && same(profile.characterName, name));
  const odd = (row) => kind === 'salvage' || row.item.refine > 0 || row.item.cards.length > 0;
  const mine = () => hooks.rows().filter((row) => same(row.item.character, name) && row.category === kind && !isUnsure(row) && !isHeld(row) && !row.item.locked && odd(row));
  const ready = () => mine().filter((row) => (place === 'bag' ? isReady(row) : place === 'storage' && row.item.source === 'storage' && stored.get(row.id)?.signature === row.signature)).reverse(); // worst first
  const reset = () => { place = ''; stored = new Map(); asking = false; finished = false; };

  async function job(title, run) {
    if (hooks.busy() || !profileNow()) return;
    working = title; lines = []; atNow = 0; hooks.setBusy(true); hooks.render();
    try { await run(profileNow()); } catch (error) { console.warn(`triage: ${kind} stopped`, error); lines.push(`⚠ ${error.message || error} · ดูในเกมก่อนลองใหม่`); }
    finally { working = ''; turn += 1; hooks.setBusy(false); if (!await hooks.refresh()) hooks.render(); }
  }
  const call = (id, jobs) => api.runTriage(id, jobs).catch((error) => { console.warn(`triage: ${kind} failed`, error); return { success: false, message: error.message || String(error) }; });
  const readBag = () => job('กำลังอ่านกระเป๋า…', async (profile) => {
    const result = await api.readGear(profile.id).catch((error) => { console.warn('triage: reading the bag failed', error); return { message: error.message || String(error) }; });
    if (!Number.isFinite(result?.bagGear) || result.bagComplete !== true) { lines.push(`⚠ อ่านกระเป๋าไม่ได้: ${result?.message || result?.warnings?.at(-1) || 'อ่านไม่ครบ'}`); return; }
    place = 'bag'; finished = false;
  });
  const readStorage = () => job(`กำลังอ่านคลัง… เสีย ${fmt(VISIT)} Silver ยังไม่ถอนอะไร`, async (profile) => {
    const result = await call(profile.id, { storage: 'read' });
    if (!result?.success) { lines.push(`⚠ อ่านคลังไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`); return; }
    if (!await hooks.refresh()) { lines.push('⚠ อ่านรายการในแอปไม่ได้ จึงยังไม่ทำอะไร'); return; }
    const rows = hooks.rows().filter((row) => row.item.source === 'storage' && same(row.item.character, name)); const byId = new Map(rows.map((row) => [row.id, row]));
    stored = new Map([...matchStored(rows, result.pieces, hooks.buildItems)].map(([id, piece]) => [id, { piece, signature: byId.get(id).signature }])); place = 'storage'; finished = false;
    lines.push(`อ่านคลังได้ ${fmt(result.pieces.length)} ชิ้น ตรงกับรายการ ${fmt(stored.size)} ชิ้น ยังไม่ได้ถอนอะไร`);
  });
  const run = (list) => job(`กำลัง${WORD[kind]} ${fmt(list.length)} ชิ้น…`, async (profile) => {
    const storage = place === 'storage'; const idOf = (row) => (storage ? stored.get(row.id).piece.id : row.item.gameId); const ids = new Map(list.map((row) => [idOf(row), row]));
    const jobs = { shop: [], salvage: [], market: [], [kind]: list.map((row) => ({ id: idOf(row), ...(storage ? { label: stored.get(row.id).piece.label } : { name: row.item.gameName }), auto: row.auto.category, item: hooks.factsOf(row) })), ...(storage ? { storage: 'run' } : {}) };
    asking = false; atNow = 2; hooks.render(); const result = await call(profile.id, jobs); const done = (result?.done || []).filter((entry) => entry.action === kind && ids.has(entry.id));
    lines.push(`${result?.success ? '✓' : '⚠'} ${WORD[kind]}แล้ว ${fmt(done.length)} จาก ${fmt(list.length)} ชิ้น${result?.success ? '' : ` · ${result?.message || 'ไม่สำเร็จ'}`}`);
    if (result?.failed) lines.push(`⚠ ยังอยู่ในกระเป๋า ${fmt(result.failed)} ชิ้น`);
    const why = [...new Set((result?.skipped || []).map((entry) => entry.reason))]; if (why.length) lines.push(`ข้าม ${fmt(result.skipped.length)} ชิ้น: ${why.slice(0, 3).join(', ')}`);
    if (result?.notes?.length) lines.push(result.notes.join(' · '));
    if (storage) { const gone = (result?.done || []).map((entry) => ids.get(entry.id)).filter(Boolean); hooks.markGone(gone); for (const row of gone) stored.delete(row.id); }
    finished = true;
  });

  function work() {
    const list = working || finished || !place ? [] : ready();
    return { tag: `${kind}|${place}|${turn}`, list, limit: MOST, auto: () => false, show: [] };
  }
  function view(chosen) {
    const all = mine(); const count = chosen.length; const word = WORD[kind]; const model = { steps: STEPS, lines, links: [] }; const inBag = all.filter((row) => row.item.source === 'bag').length; const inStorage = all.length - inBag;
    const back = kind === 'shop' ? { label: 'กลับไป 2. ขาย Silver', press: () => hooks.go('shop') } : null;
    if (working) return { ...model, at: atNow, title: working, text: 'ระหว่างนี้อย่าเพิ่งกดอะไรในเกมของตัวนี้', main: { label: 'กำลังทำ…', disabled: true, press() {} } };
    if (!profileNow()) return { ...model, at: 0, back, title: `เปิดเกมของ ${name} ก่อน`, text: `${word}ได้เฉพาะตัวที่เปิดเกมอยู่` };
    const reading = { label: `อ่านคลัง (${fmt(VISIT)} Silver)`, press: () => { void readStorage(); } }; const bag = { label: 'อ่านกระเป๋า (ไม่เสีย Silver)', press: () => { void readBag(); } };
    if (finished) return { ...model, at: 3, back, title: `${word}เสร็จแล้ว`, text: `เหลือ ${fmt(all.length)} ชิ้นในหมวดนี้`, main: { label: 'เลือกรอบต่อไป', disabled: !all.length, press: () => { finished = false; hooks.render(); } } };
    if (!all.length) return { ...model, steps: [], back, title: kind === 'salvage' ? 'ไม่มีของที่จะย่อย' : 'ไม่มีของตีบวกหรือใส่การ์ดที่จะขายร้าน', text: '' };
    if (!place || !ready().length) {
      const main = inBag && !place ? bag : inStorage ? reading : bag;
      return { ...model, at: 0, back, title: 'ขั้นนี้: อ่านของในเกม', text: `กระเป๋า ${fmt(inBag)} ชิ้น · คลัง ${fmt(inStorage)} ชิ้น · ยังไม่${word}อะไร`, main, links: [main === bag ? inStorage > 0 && reading : bag] };
    }
    const where = place === 'bag' ? 'ในกระเป๋า' : 'จากคลัง'; const cost = place === 'storage' ? ` · ค่าเปิดคลัง ${fmt(VISIT)} Silver` : '';
    if (asking && count) return { ...model, at: 2, title: `ยืนยัน${word} ${fmt(count)} ชิ้น${where}`, text: `ดูรายการด้านล่างอีกครั้ง${cost}`, warn: `${word}แล้วเอาคืนไม่ได้`, main: { label: `ยืนยัน${word} ${fmt(count)} ชิ้น`, press: () => { void run(chosen); } }, back: { label: 'ย้อนกลับ', press: () => { asking = false; hooks.render(); } } };
    asking = false;
    return { ...model, at: 1, back, title: 'ขั้นนี้: เลือกชิ้น', text: `ติ๊กเองทีละชิ้น ไม่เกิน ${MOST} ชิ้นต่อครั้ง${cost}`, warn: `${word}แล้วเอาคืนไม่ได้`, main: { label: `ต่อไป: ยืนยัน${word} ${fmt(count)} ชิ้น`, disabled: !count, press: () => { asking = true; hooks.render(); } }, links: [place === 'bag' ? inStorage > 0 && reading : inBag > 0 && bag] };
  }
  return { work, view, working: () => Boolean(working), asking: () => asking, cancel() { asking = false; hooks.render(); }, use(next, what) { if (hooks.busy() || (same(next, name) && what === kind)) return; name = next; kind = what; lines = []; reset(); } };
}
