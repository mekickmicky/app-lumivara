// "เคลียร์ Silver" for one account, in the user's order (2027-01-02): look into the bag, sell there, put what is not for Silver into storage, then take pieces
// out of storage and sell them, round after round, with one confirm. The character goes on farming meanwhile: once the bag steps are done, what drops into
// the bag changes nothing here and is only named at the end (user, 2027-01-02). The user confirms every list here; main-market.cjs does it in the game, checks each piece again right
// before, and keeps the paid reading of storage, so closing this box or the page loses nothing. 500 Silver open storage for five minutes.
import { isAsked, isReady, isUnsure } from './triage-core.mjs';
import { setIdOf } from './set-builder-core.mjs';
import { checkedAt, isHeld, likeMarket } from './silver-hold.mjs';
import { matchStored } from './triage-plan.mjs';

const VISIT = 500; const MOST = 300; const KEEP_FREE = 3; // the same limits as in storage-actions.cjs and silver-run.cjs
const OPEN_MS = 10_000; const REST_MS = 20_000; const TAKE_MS = 3000; const SELL_MS = 2500; const PASS_MS = 280_000; // the same as in main, and what one payment leaves for work
const OLD_MS = 24 * 3_600_000; // a reading older than this may miss many new pieces
const STEPS = ['ตรวจกระเป๋า', 'ขายในกระเป๋า', 'เก็บเข้าคลัง', 'ถอนจากคลังมาขาย', 'เสร็จ'];
const fmt = (value) => Number(value).toLocaleString('en-US');
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const worth = (list) => list.reduce((sum, row) => sum + (row.shopPrice || 0), 0);

// The rounds for count pieces and what they cost. free: places in the bag, null = not known. sizes: the most one round may have.
// left: how many ms of the paid time remain (0: none). take, sell: ms per piece. A round that no longer fits is made smaller, or waits for a new payment.
// Returns { now, rounds, fee, first (what the first round costs), wait (the first round waits for the old time to end) }.
export function roundsFor({ count, free, sizes, left = 0, take = TAKE_MS, sell = SELL_MS }) {
  const room = free === null ? MOST : Math.max(0, free - KEEP_FREE); const plan = { now: 0, rounds: 0, fee: 0, first: 0, wait: false }; if (!count) return plan; if (!room) return { ...plan, rounds: Infinity, fee: Infinity };
  let rest = count; let time = left; const fits = () => Math.floor((time - OPEN_MS) / take);
  while (rest > 0) {
    let size = Math.min(rest, room, sizes[Math.min(plan.rounds, sizes.length - 1)]); let paid = 0;
    if (fits() < Math.min(size, 5)) { if (!plan.rounds) plan.wait = time > 0; time = PASS_MS; paid = VISIT; }
    size = Math.max(1, Math.min(size, fits())); time -= OPEN_MS + REST_MS + size * (take + sell); rest -= size;
    if (!plan.rounds) { plan.now = size; plan.first = paid; } plan.rounds += 1; plan.fee += paid;
  }
  return plan;
}
const whenText = (at) => { const date = new Date(at); return `${date.toDateString() === new Date().toDateString() ? '' : `${date.getDate()}/${date.getMonth() + 1} `}${date.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })}`; };

// hooks: rows(), busy(), setBusy(on), refresh(), render(), statText(row), factsOf(row), buildItems, syncedAt(name), markGone(rows), wasOff(row), check(on), go(tab)
export function createSilver({ api, getProfiles, hooks }) {
  let name = ''; let free = null; let ok = {}; let bagRead = false; let stored = null; let note = ''; let skipBag = false; let reading = null; let pending = []; let again = false; let lines = []; let working = ''; let many = false; let stopping = false; let skipCheck = false; let skipPending = false; let last = { sold: 0, income: 0 }; let asking = false; let over = false; let known = null; let moved = null; let matchedAt = 0; let turn = 0; let atNow = 0; let skipStore = false; let bell = 0;
  const online = () => getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
  const profileNow = () => online().find((profile) => same(profile.characterName, name));
  // Worst first. Refined and carded pieces are never part of this.
  const plain = (row) => !(row.item.refine > 0) && !row.item.cards.length && !row.item.locked;
  const odd = () => hooks.rows().filter((row) => same(row.item.character, name) && row.category === 'shop' && !isUnsure(row) && !isHeld(row) && !row.item.locked && !plain(row)); // the user picks these himself (triage-odd.mjs)
  const listed = (source) => hooks.rows().filter((row) => same(row.item.character, name) && row.item.source === source && row.category === 'shop' && !isUnsure(row) && !isHeld(row) && plain(row)).reverse();
  const inBag = () => { const waiting = new Set(pending.map((piece) => piece.id)); return listed('bag').filter((row) => isReady(row) && !waiting.has(row.item.gameId)); };
  const inStorage = () => { const all = listed('storage'); return stored ? all.filter((row) => stored.get(row.id)?.signature === row.signature) : all; };
  const pieceOf = (row, source) => {
    const facts = { auto: row.auto.category, item: hooks.factsOf(row) }; const base = { tier: row.item.tier, refine: row.item.refine, cards: row.item.cards.length, set: setIdOf(row.item) || '', stats: row.item.stats, text: hooks.statText(row), worth: row.shopPrice || 0, ...facts };
    return source === 'bag' ? { ...base, id: row.item.gameId, name: row.item.gameName } : { ...base, id: stored.get(row.id).piece.id, name: stored.get(row.id).piece.name, label: stored.get(row.id).piece.label };
  };
  // Everything in the bag that is not worn and not in a Preset, as it was read last: a piece without an in-game id was not seen there. Pieces taken
  // out of storage before have a step of their own.
  const bagRows = () => { const waiting = new Set(pending.map((piece) => piece.id)); return hooks.rows().filter((row) => same(row.item.character, name) && row.item.source === 'bag' && row.item.gameId && !waiting.has(row.item.gameId)); };
  // Why a piece of the bag is no Silver piece of the rules, and why it cannot be sold at all. '' when neither is so.
  const fixed = (row) => (row.item.locked ? 'ล็อกอยู่ในเกม ปลดล็อกก่อนจึงขายได้' : !Object.keys(row.item.stats).length ? 'อ่านสเตตัสของชิ้นนี้ไม่ได้' : '');
  const KIND = { keep: 'เก็บ', market: 'ลงตลาด', salvage: 'ย่อย' };
  const kindOf = (row) => (row.item.locked ? '' : isUnsure(row) ? 'ยังไม่แน่ใจ' : row.category !== 'shop' ? KIND[row.category] || '' : isHeld(row) ? 'Silver ที่ยังไม่ได้ตรวจ' : row.item.refine > 0 ? `Silver ที่ตีบวก +${row.item.refine}` : row.item.cards.length ? 'Silver ที่ใส่การ์ด' : '');
  const titleOf = (row) => `${row.item.name}${row.item.refine > 0 ? ` +${row.item.refine}` : ''}${kindOf(row) ? ` (${kindOf(row)})` : ''}`;
  // The game's button stores all of it, the locked ones too (user, 2027-01-02).
  const toStore = () => hooks.rows().filter((row) => same(row.item.character, name) && row.item.source === 'bag' && row.item.gameId);
  // The bag steps are over. known: what was in the bag then; anything else there came in later.
  const leaveBag = (ids = []) => { skipBag = true; skipStore = true; known = new Set([...(known || []), ...ids, ...toStore().map((row) => row.item.gameId)]); };
  const newOnes = () => (known ? bagRows().filter((row) => !known.has(row.item.gameId)) : []);
  // Silver in storage that the user has not looked at yet, which is never ticked by the app.
  const unchecked = () => hooks.rows().filter((row) => same(row.item.character, name) && row.item.source === 'storage' && row.category === 'shop' && !isUnsure(row) && isHeld(row) && plain(row) && stored?.get(row.id)?.signature === row.signature);
  // Pieces stored by this page since the last sync, as items of the list: the synced list does not know them in storage yet.
  const extras = (character, syncedAt) => (moved && same(character, name) && moved.at > syncedAt ? moved.items : []);
  // The paid five minutes of storage. Returns how many ms are left for work.
  const passLeft = () => Math.max(0, (ok.pass?.until || 0) - Date.now()); const passSoon = () => Boolean(ok.pass) && Date.now() < ok.pass.over;
  const until = () => new Date(ok.pass.until).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  const planOf = (count) => roundsFor({ count, free, sizes: sizes(), left: passLeft() || (passSoon() ? 1 : 0), take: ok.takeMs || TAKE_MS, sell: ok.msPer && ok.takeMs ? Math.max(500, ok.msPer - ok.takeMs) : SELL_MS });
  const READ_MS = 45_000; const STORE_MS = 25_000; const openFee = (store = false) => (passLeft() >= READ_MS + (store ? STORE_MS : 0) + 5000 ? 0 : VISIT);
  const feeNow = (fee) => (fee ? `ค่าเปิดคลัง ${fmt(fee)} Silver` : `เปิดคลังฟรีถึง ${until()}`);
  // Near the end of the paid time nobody knows whether an opening is free, so the next one waits until it is surely over. False when the user stopped it.
  async function waitOver() {
    while (passSoon() && !stopping) { working = `รอให้ครบ 5 นาทีที่จ่ายไว้ อีก ${Math.ceil((ok.pass.over - Date.now()) / 1000)} วินาที แล้วจึงเปิดคลังใหม่`; hooks.render(); await new Promise((resolve) => setTimeout(resolve, Math.min(5000, Math.max(50, ok.pass.over - Date.now())))); }
    return !stopping;
  }
  const send = (jobs) => api.runTriage(profileNow()?.id, { silver: jobs }).catch((error) => { console.warn('silver: the run failed', error); return { success: false, message: error.message || String(error) }; });
  const sizes = () => ok.sizes || [MOST];
  const took = (result) => { if (result?.ok) { ok = result.ok; clearTimeout(bell); if (passLeft()) bell = setTimeout(() => { if (!hooks.busy()) hooks.render(); }, passLeft() + 100); } if (Array.isArray(result?.pending)) pending = result.pending; if (result?.space) free = result.space.slots - result.space.used; };

  function reset(next) { name = next; free = null; bagRead = false; stored = null; note = ''; skipBag = false; reading = null; pending = []; again = false; lines = []; many = false; skipCheck = false; skipPending = false; asking = false; over = false; known = null; moved = null; turn = 0; skipStore = false; }
  // From the bag again, for what came in meanwhile. What was read of storage stays.
  function restart() { bagRead = false; skipBag = false; skipStore = false; skipPending = false; known = null; lines = []; over = false; hooks.render(); }
  // Puts the in-game pieces of a reading next to the rows of the list.
  function match() {
    const mine = hooks.rows().filter((row) => row.item.source === 'storage' && same(row.item.character, name)); const byId = new Map(mine.map((row) => [row.id, row]));
    stored = null; matchedAt = Date.now(); const before = listed('storage').length;
    stored = new Map([...matchStored(mine, reading.pieces, hooks.buildItems)].map(([id, piece]) => [id, { piece, signature: byId.get(id).signature }]));
    const matched = inStorage().length; const lost = before - matched;
    const strange = reading.pieces.filter((piece) => !piece.locked).length - stored.size;
    note = [lost ? `อีก ${fmt(lost)} ชิ้นไม่ตรงกับผลอ่านคลังนี้ (เพิ่งเข้าคลัง ขายไปแล้ว หรือจับคู่ไม่ได้) จึงไม่แตะ` : '', strange > 0 ? `ในคลังมีอีก ${fmt(strange)} ชิ้นที่แอปยังไม่รู้จัก กดซิงก์แล้วจึงเห็นในรายการ` : '', reading.complete ? '' : 'อาจอ่านคลังไม่ครบทุกแถว'].filter(Boolean).join(' · ');
    return { matched, lost, held: mine.filter((row) => row.category === 'shop' && isHeld(row)).length };
  }
  // What was read and paid for before, without touching the game.
  async function recall() {
    const asked = name; const result = await send({ op: 'saved' }); if (asked !== name) return;
    if (!result?.success) { lines.push(`⚠ อ่านผลที่เก็บไว้ไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`); hooks.render(); return; }
    took(result); if (!reading) reading = result.reading; if (reading && !stored) match(); if (!hooks.busy()) hooks.render();
  }
  async function job(title, run) {
    if (hooks.busy()) return;
    if (!profileNow()) { lines = [`⚠ ${name} ไม่ได้ออนไลน์ เปิดเกมตัวนี้ก่อน`]; hooks.render(); return; }
    working = title; lines = []; stopping = false; asking = false; over = false; hooks.setBusy(true); hooks.render();
    try { await run(); } catch (error) { console.warn('silver: stopped', error); lines.push(`⚠ ${error.message || error}`); } finally {
      if (over || lines.some((text) => text.startsWith('⚠'))) took(await send({ op: 'end' })); // the end of the flow, or a stop: "พักหน้าจอ" gets the user's own value back
      working = ''; many = false; turn += 1; hooks.setBusy(false); if (!await hooks.refresh()) hooks.render();
    }
  }
  // The dialog was closed. A run goes on and ends by itself.
  function leave() { if (!working && ok.idleOff && profileNow()) void send({ op: 'end' }).then((result) => { took(result); if (!hooks.busy()) hooks.render(); }); }
  const readBag = () => job('กำลังอ่านกระเป๋า…', async () => {
    const result = await send({ op: 'bag' }); took(result); bagRead = result?.success === true; if (!bagRead) lines.push(`⚠ อ่านกระเป๋าไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`);
  });
  // Reads storage; the equipment of the bag goes into it first, in the same opening. fee: what the button said it may cost.
  const readStorage = (bagFirst = [], fee = VISIT) => job(bagFirst.length ? `กำลังเก็บอุปกรณ์ ${fmt(bagFirst.length)} ชิ้นเข้าคลัง แล้วอ่านคลัง…` : 'กำลังอ่านคลัง…', async () => {
    if (fee && passSoon()) { many = true; if (!await waitOver()) { lines.push('หยุดตามที่กด ยังไม่ได้เปิดคลัง'); return; } many = false; working = 'กำลังเปิดคลัง…'; hooks.render(); }
    const result = await send({ op: bagFirst.length ? 'store' : 'storage', maxFee: fee }); took(result); const names = (ids, most = 5) => `${ids.slice(0, most).map((id) => result.names?.[id] || 'ไม่ทราบชื่อ').join(', ')}${ids.length > most ? ' …' : ''}`;
    if (result?.stored) {
      const went = new Set(result.stored); leaveBag([...Object.keys(result.names || {}), ...bagFirst.map((row) => row.item.gameId)]);
      moved = { at: Date.now(), items: [...(moved?.items || []), ...bagFirst.filter((row) => went.has(row.item.gameId)).map((row) => ({ ...row.item, source: 'storage' }))] };
      lines.push(`เก็บเข้าคลังแล้ว ${fmt(result.stored.length)} จาก ${fmt(Object.keys(result.names || {}).length)} ชิ้น${result.places ? ` · คลัง ${fmt(result.places.used)}/${fmt(result.places.max)}` : ''}`);
      if (result.left.length) lines.push(`ยังอยู่ในกระเป๋า ${fmt(result.left.length)} ชิ้น: ${names(result.left)}`);
      if (result.missing.length) lines.push(`⚠ ไม่พบทั้งในกระเป๋าและคลัง ${fmt(result.missing.length)} ชิ้น ดูในเกมก่อนทำต่อ: ${names(result.missing, 50)}`);
      if (result.unsure.length) lines.push(`⚠ ยังไม่แน่ใจว่าอยู่ที่ไหน ${fmt(result.unsure.length)} ชิ้น ดูในเกมก่อน: ${names(result.unsure, 50)}`);
    }
    if (!result?.success) { lines.push(`⚠ ${bagFirst.length && !result?.stored ? 'ยังไม่ได้เก็บ' : 'อ่านคลังไม่สำเร็จ'}: ${result?.message || 'ไม่ทราบสาเหตุ'}`); return; }
    if (result.cost > fee) lines.push(`⚠ เกมคิดค่าเปิดคลัง ${fmt(result.cost)} Silver ทั้งที่แอปคิดว่ายังฟรีอยู่`);
    reading = result.reading; again = false; if (!await hooks.refresh()) { lines.push('⚠ อ่านรายการในแอปไม่ได้ จึงยังไม่ขาย ผลอ่านคลังเก็บไว้แล้ว ไม่ต้องจ่ายซ้ำ'); stored = null; return; }
    if (bagFirst.length) skipStore = true; const counts = match(); void send({ op: 'counts', ...counts }); lines.push(`อ่านคลังแล้ว ยังไม่ได้ขาย${result.cost === 0 ? ' · เปิดคลังฟรี' : ''}`);
    if (result.notes?.length) note = [note, ...result.notes].filter(Boolean).join(' · ');
  });
  // One round in the game. Returns whether another one may follow.
  const FEE = { free: ' · เปิดคลังฟรี', paid: ` · ค่าเปิดคลัง ${fmt(VISIT)}`, none: ' · ยังไม่เสียค่าเปิดคลัง', maybe: ` · อาจเสียค่าเปิดคลัง ${fmt(VISIT)} แล้ว`, unseen: ' · เกมไม่ได้หักค่าเปิดคลัง' };
  async function round(source, list, maxFee = 0, more = false) {
    const pieces = source === 'pending' ? list : list.map((row) => pieceOf(row, source)); const byId = new Map(pieces.map((piece, at) => [piece.id, { piece, row: list[at] }]));
    const result = await send({ op: source === 'storage' ? 'round' : 'sell', pieces, maxFee, more }); took(result);
    const sold = (result?.sold || []).map((id) => byId.get(id)).filter(Boolean); const left = (result?.left || []).map((id) => byId.get(id)).filter(Boolean); const income = sold.reduce((sum, entry) => sum + entry.piece.worth, 0);
    lines.push(`${result?.success ? '' : '⚠ '}ขายแล้ว ${fmt(sold.length)} จาก ${fmt(list.length)} ชิ้น ราว ${fmt(income)} Silver${source === 'storage' ? FEE[result?.fee || 'maybe'] : ''}${result?.message ? ` · ${result.message}` : ''}`);
    if (left.length) lines.push(`⚠ ถอนออกมาแล้วยังไม่ได้ขาย อยู่ในกระเป๋า ${fmt(left.length)} ชิ้น: ${left.slice(0, 5).map((entry) => entry.piece.name).join(', ')}${left.length > 5 ? ' …' : ''}`);
    const stays = (result?.skipped || []).filter((entry) => /ยังอยู่ในคลัง/.test(entry.reason)); const passed = (result?.skipped || []).filter((entry) => !stays.includes(entry)); // stays: no room or no time in this round
    const why = [...new Set(passed.map((entry) => entry.reason))]; if (why.length) lines.push(`ข้าม ${fmt(passed.length)} ชิ้น: ${why.slice(0, 3).join(', ')}`);
    if (stays.length) lines.push(`ยังไม่ได้ถอน ${fmt(stays.length)} ชิ้น: ${stays[0].reason}`);
    if (source === 'storage') { const out = [...sold, ...left].map((entry) => entry.row); hooks.markGone(out); for (const row of out) stored.delete(row.id); const ids = new Set([...sold, ...left].map((entry) => entry.piece.id)); if (reading) reading = { ...reading, pieces: reading.pieces.filter((piece) => !ids.has(piece.id)) }; }
    const cost = source !== 'storage' ? 0 : Number.isFinite(result?.cost) ? result.cost : VISIT; if (cost > maxFee) lines.push(`⚠ เกมคิดค่าเปิดคลัง ${fmt(cost)} Silver ทั้งที่แอปคิดว่ายังฟรีอยู่`);
    last = { sold: sold.length, income, cost, clean: result?.success === true, halt: !result || result.halt === true || cost > maxFee, passed: new Set(passed.map((entry) => byId.get(entry.id)?.row?.id)) }; return result?.success === true && sold.length > 0 && cost <= maxFee;
  }
  // When no Silver piece is left in the bag after a clean sale, the next step follows by itself.
  const sell = (source, list) => job(`กำลังขาย ${fmt(list.length)} ชิ้นในกระเป๋า…`, async () => { const clean = await round(source, list); if (source === 'bag' && clean && await hooks.refresh() && !inBag().some((row) => !hooks.wasOff(row))) skipBag = true; if (source === 'pending') over = true; });
  // Everything confirmed together, round after round until nothing is left. Pieces that an earlier round took out and did not sell go first. Only confirmed
  // pieces are ever sent, by their in-game id. It stops by itself after two rounds in a row with a problem, at once when main says so (halt), or when opening
  // storage would cost more than the button named (most).
  const sellStored = (list, most) => job('กำลังเริ่ม…', async () => {
    const first = lines.length; over = true; many = true; let pieces = 0; let income = 0; let spent = 0; let lap = 0; let bad = 0;
    const ids = new Map(list.filter((row) => row.item).map((row) => [row.id, row.signature])); const mine = new Set(list.filter((row) => row.piece).map((row) => row.piece.id)); const again = new Set();
    const go = async (source, batch, fee, more) => { await round(source, batch, fee, more); pieces += last.sold; income += last.income; spent += last.cost; bad = last.clean ? 0 : bad + 1; return !last.halt && bad < 2; };
    const left = () => list.filter((row) => ids.has(row.id) && stored.has(row.id)); // the rows as they were confirmed, also when a sync changes the list meanwhile
    for (;;) {
      const waiting = pending.filter((piece) => mine.has(piece.id) && !again.has(piece.id)); const rest = left(); const open = waiting.length + rest.length; if (!open) break;
      if (stopping) { lines.push(`หยุดตามที่กด เหลือ ${fmt(open)} ชิ้น กดทำต่อได้`); break; }
      if (waiting.length) { // once more, from the bag and without storage
        for (const piece of waiting) again.add(piece.id); working = `กำลังขาย ${fmt(waiting.length)} ชิ้นที่ถอนมาแล้ว`; hooks.render();
        if (!await go('pending', waiting, 0, rest.length > 0)) { lines.push(`⚠ หยุดเพราะมีปัญหา เหลือ ${fmt(open - last.sold)} ชิ้น ดูในเกมแล้วกดทำต่อได้`); break; }
        continue;
      }
      let plan = planOf(rest.length);
      if (!plan.now) { lines.push(`⚠ กระเป๋าไม่มีที่ว่างพอ จึงหยุด เหลือ ${fmt(rest.length)} ชิ้น`); break; }
      if (spent + plan.first > most) { lines.push(`⚠ หยุดเพราะค่าเปิดคลังจะเกิน ${fmt(most)} Silver ที่ยืนยันไว้ เหลือ ${fmt(rest.length)} ชิ้น`); break; }
      if (plan.first && passSoon()) { if (!await waitOver()) { lines.push(`หยุดตามที่กด เหลือ ${fmt(rest.length)} ชิ้น กดทำต่อได้`); break; } plan = planOf(rest.length); }
      lap += 1; const batch = rest.slice(0, plan.now); for (const row of batch) { ids.delete(row.id); mine.add(stored.get(row.id).piece.id); } // each piece is taken out once; those that had no room get another try
      working = `รอบที่ ${lap}: กำลังถอนและขาย ${fmt(batch.length)} ชิ้น ราว ${fmt(Math.max(1, Math.round((batch.length * (ok.msPer || TAKE_MS + SELL_MS) + OPEN_MS + REST_MS) / 60_000)))} นาที${rest.length > batch.length ? ` เหลืออีก ${fmt(rest.length - batch.length)}` : ''}`; hooks.render();
      const going = await go('storage', batch, plan.first, rest.length > batch.length); for (const row of batch) if (stored.has(row.id) && !last.passed.has(row.id)) ids.set(row.id, row.signature);
      if (!going) { lines.push(`⚠ หยุดเพราะมีปัญหา${bad >= 2 ? 'สองรอบติดกัน' : ''} เหลือ ${fmt(left().length + pending.filter((piece) => mine.has(piece.id)).length)} ชิ้น ดูในเกมแล้วกดทำต่อได้`); break; }
      if (!await hooks.refresh()) { lines.push('⚠ อ่านรายการในแอปไม่ได้ จึงหยุด'); break; }
    }
    lines.splice(first, 0, `รวม ${fmt(lap)} รอบ: ขายแล้ว ${fmt(pieces)} จาก ${fmt(list.length)} ชิ้น ราว ${fmt(income)} Silver · ค่าเปิดคลังรวม ${fmt(spent)}`);
  });

  // What can be sold in the next round, in order. limit: how many at most. Pieces taken out of storage before come first and alone.
  const wrap = (piece) => ({ id: `pending:${piece.id}`, signature: 'pending', piece, shopPrice: piece.worth });
  const room = () => (free === null ? MOST : Math.max(0, free - KEEP_FREE));
  function stage() {
    if (!profileNow()) return 'offline';
    if (held().length && !skipCheck && !bagRead) return 'check'; // new pieces that come in later never stop a flow that has begun
    if (pending.length && !skipPending && !(bagRead && stored)) return 'pending';
    if (!bagRead) return 'read-bag';
    if (bagRows().length && !skipBag) return 'bag';
    if (!skipStore && toStore().length) return 'store';
    if (!known && !working) leaveBag(); // also when the bag was empty: what drops in from now on is for the next run
    if (reading && !stored) return 'match';
    if (stored ? again : listed('storage').length) return 'read-storage';
    if (!sellable().length) return 'done';
    return room() ? 'storage' : 'full';
  }
  // All Silver in storage in one list, after the pieces that were taken out and not sold.
  const sellable = () => [...(skipPending ? [] : pending.map(wrap)), ...inStorage(), ...unchecked()];
  const held = () => hooks.rows().filter((row) => same(row.item.character, name) && row.category === 'shop' && !isAsked(row) && isHeld(row));
  // For the list under the panel: which pieces can be ticked and how many of them.
  function work() {
    if (!working && stored && reading && hooks.syncedAt(name) > matchedAt) match(); // a sync gave the pieces in storage other rows
    const now = working ? '' : stage(); const tag = `${now}|${turn}`; const auto = () => true;
    if (now === 'pending') return { tag, list: pending.map(wrap), limit: Infinity, auto };
    // The whole bag. Only the Silver pieces of the rules are ticked by the app; any other one is ticked by the user alone.
    if (now === 'bag') { const silver = new Set(inBag()); const all = bagRows(); const list = [...silver, ...all.filter((row) => !silver.has(row) && !fixed(row))]; return { tag, list, limit: Infinity, auto: (row) => silver.has(row), only: true, show: all.filter((row) => !silver.has(row) && fixed(row)), markOf: kindOf, whyNot: fixed, of: all.length, head: 'ในกระเป๋าที่จะขายร้าน', hint: 'แอปติ๊กเฉพาะ Silver ชิ้นอื่นติ๊กเองได้' }; }
    if (now === 'store') { const list = toStore(); return { tag, list: [], limit: 0, auto, only: true, show: list, markOf: kindOf, whyNot: () => 'ปุ่มของเกมเก็บทุกชิ้นพร้อมกัน', of: list.length, head: 'ที่จะเก็บเข้าคลัง', hint: 'เก็บทุกชิ้นพร้อมกัน' }; }
    if (now === 'storage') { const list = sellable(); return { tag, list, limit: Infinity, auto: (row) => !row.item || !isHeld(row), only: true, whole: true, show: [], markOf: kindOf, of: list.length, head: 'ในคลังที่จะขายร้าน', hint: 'เอาติ๊กออก = ไม่ขายชิ้นนั้น' }; }
    return { tag, list: [], limit: 0, auto, show: now === 'check' ? held() : [] };
  }
  // What the panel shows. chosen: the ticked pieces; exactly these are sold.
  function view(chosen) {
    const bag = inBag(); const storage = inStorage(); const now = stage(); const model = { steps: STEPS, lines, links: [] }; const count = chosen.length; const gain = worth(chosen);
    const where = `กระเป๋า ${fmt(bag.length)} ชิ้น · คลัง ${fmt(storage.length)} ชิ้น ราว ${fmt(worth(storage))} Silver${free === null ? '' : ` · กระเป๋าว่าง ${fmt(free)} ช่อง`}`;
    const undo = 'ขายแล้วเอาคืนไม่ได้'; const spare = bag.length ? [] : [odd().length && { label: `ของตีบวกหรือใส่การ์ด ${fmt(odd().length)} ชิ้น เลือกขายเอง`, press: () => hooks.go('odd') }];
    const reread = { label: `อ่านคลังใหม่ (${openFee() ? `${fmt(VISIT)} Silver` : 'ฟรี'})`, press: () => { again = true; hooks.render(); } };
    const readText = () => { const old = Date.now() - reading.at > OLD_MS || hooks.syncedAt(name) > reading.at; return `อ่านคลังเมื่อ ${whenText(reading.at)} ใช้ต่อได้ ไม่ต้องจ่ายซ้ำ${old ? ' · อาจไม่มีของที่เพิ่งเข้าคลัง' : ''}`; };
    if (working) return { ...model, at: atNow, title: working, text: ['ระหว่างนี้อย่าเพิ่งใช้กระเป๋าหรือคลังในเกมของตัวนี้ ฟามต่อได้', '"พักหน้าจอ" (Save Mode อัตโนมัติ) ของตัวนี้ปิดไว้ชั่วคราว จบแล้วปรับกลับให้'], main: many ? { label: stopping ? 'จะหยุดหลังรอบนี้' : 'หยุดหลังรอบนี้', disabled: stopping, stop: true, press: () => { stopping = true; hooks.render(); } } : { label: 'กำลังทำ…', disabled: true, press() {} } };
    const at = atNow = { offline: 0, check: 0, pending: 1, 'read-bag': 0, bag: 1, store: 2, match: 3, 'read-storage': 3, storage: 3, full: 3, done: 4 }[now];
    Object.assign(model, { at });
    const uncheck = checkedAt(name) > 0 && { label: 'ยกเลิกการตรวจ', title: 'ของ Silver ของตัวนี้จะไม่ถูกขายจนกว่าจะตรวจใหม่', press: () => hooks.check(false) };
    if (now === 'offline') return { ...model, title: `เปิดเกมของ ${name} ก่อน`, text: 'ขายได้เฉพาะตัวที่เปิดเกมอยู่' };
    if (now === 'check') {
      const list = held(); const like = list.filter(likeMarket).length; const others = listed('bag').length + listed('storage').length + pending.length;
      if (others) model.links.push({ label: 'ข้ามไปก่อน ขายเฉพาะที่ตรวจแล้ว', press: () => { skipCheck = true; hooks.render(); } });
      return { ...model, title: `ขั้นนี้: ตรวจรายการที่จะขายร้าน ${fmt(list.length)} ชิ้น`, text: [`ดูรายการด้านล่าง ชิ้นไหนไม่อยากขาย กด "ย้ายหมวด" ที่ชิ้นนั้น${like ? ` · ${fmt(like)} ชิ้นคล้ายของที่คุณเคยย้ายไปตลาด` : ''}`, 'กดแล้วยังไม่ขายอะไร'], main: { label: `ตรวจแล้ว ให้ขายได้ ${fmt(list.length)} ชิ้น`, press: () => hooks.check(true) } };
    }
    if (now === 'pending') return { ...model, title: 'ขั้นนี้: ขายของที่ถอนออกมาแล้ว', text: `อยู่ในกระเป๋าแล้ว ไม่เสียค่าเปิดคลังอีก · ได้ราว ${fmt(gain)} Silver`, warn: undo, main: !count ? { label: 'ข้าม เก็บไว้ในกระเป๋า', press: () => { skipPending = true; hooks.render(); } } : { label: `ขาย ${fmt(count)} ชิ้นที่ถอนมา`, press: () => { void sell('pending', chosen.map((row) => row.piece)); } } };
    if (now === 'read-bag') return { ...model, links: [uncheck], title: 'ขั้นนี้: อ่านกระเป๋า', text: ['ดูที่ว่างและของที่ขายได้ในกระเป๋า ยังไม่ขายอะไร', where], main: { label: 'อ่านกระเป๋า (ไม่เสีย Silver)', press: () => { void readBag(); } } };
    if (now === 'bag') {
      const others = chosen.filter((row) => !bag.includes(row)); const silverCount = count - others.length; const next = toStore().length ? 'เก็บของเข้าคลัง' : 'ขายจากคลัง'; const skip = { label: `ไม่ขาย ไป${next}`, press: () => { skipBag = true; asking = false; if (skipStore) leaveBag(); hooks.render(); } };
      if (asking && others.length) return { ...model, title: `ยืนยันขาย ${fmt(count)} ชิ้น`, text: [`Silver ตามกติกา ${fmt(silverCount)} ชิ้น · รวม ${fmt(others.length)} ชิ้นที่กติกาไม่ได้ให้ขาย · ได้ราว ${fmt(gain)} Silver`, `ชิ้นที่กติกาไม่ได้ให้ขาย: ${others.map(titleOf).join(', ')}`], warn: undo, main: { label: `ยืนยันขาย ${fmt(count)} ชิ้น`, press: () => { void sell('bag', chosen); } }, back: { label: 'ย้อนกลับ', press: () => { asking = false; hooks.render(); } } };
      asking = false; if (count) model.links.push(skip);
      return { ...model, title: 'ขั้นนี้: ขายของในกระเป๋า', text: [count ? `Silver ${fmt(silverCount)} ชิ้น${others.length ? ` · รวม ${fmt(others.length)} ชิ้นที่กติกาไม่ได้ให้ขาย` : ''} · ได้ราว ${fmt(gain)} Silver · ไม่มีค่าใช้จ่าย` : bag.length ? 'ยังไม่ได้ติ๊กชิ้นไหน' : 'ไม่มีของ Silver ในกระเป๋า ถ้าจะขายชิ้นอื่น ติ๊กเองได้', `ในกระเป๋ามีอุปกรณ์ ${fmt(bagRows().length)} ชิ้น ไม่รวมที่สวมและที่อยู่ใน Preset`], warn: count ? undo : '', main: !count ? { label: `ไปขั้นต่อไป: ${next}`, press: skip.press } : others.length ? { label: `ต่อไป: ตรวจก่อนขาย ${fmt(count)} ชิ้น`, press: () => { asking = true; hooks.render(); } } : { label: `ขาย ${fmt(count)} ชิ้น`, press: () => { void sell('bag', chosen); } } };
    }
    if (now === 'store') {
      const list = toStore(); const locked = list.filter((row) => row.item.locked).length; const fee = openFee(true); model.links.push({ label: 'ข้าม ไม่เก็บ', press: () => { leaveBag(); hooks.render(); } });
      return { ...model, title: 'ขั้นนี้: เก็บอุปกรณ์ในกระเป๋าเข้าคลัง', text: [`ใช้ปุ่มเก็บอุปกรณ์ของเกม เก็บทุกชิ้นพร้อมกัน ของใน Preset ไม่ไปด้วย${locked ? ` · ของที่ล็อก ${fmt(locked)} ชิ้นไปด้วย` : ''}`, `${feeNow(fee)} · แล้วอ่านคลังต่อในครั้งเดียวกัน${free === null ? '' : ` · กระเป๋าว่าง ${fmt(free)} ช่อง เก็บแล้วราว ${fmt(free + list.length)}`}`, 'ฟามต่อได้ ของใหม่ที่เข้ากระเป๋าหลังจากนี้ไม่ทำให้ย้อนกลับมาขั้นนี้'], main: { label: `เก็บ ${fmt(list.length)} ชิ้นเข้าคลัง (${fee ? `${fmt(fee)} Silver` : 'ฟรี'})`, press: () => { void readStorage(list, fee); } } };
    }
    if (now === 'match') return { ...model, title: 'ขั้นนี้: เทียบผลอ่านคลังกับรายการในแอป', text: readText(), main: { label: 'ใช้ผลอ่านที่เก็บไว้ (ไม่เสีย Silver)', press: () => { void job('กำลังเทียบรายการ…', async () => { if (await hooks.refresh()) match(); else lines.push('⚠ อ่านรายการในแอปไม่ได้ จึงยังไม่ขาย'); }); } } };
    if (now === 'read-storage') {
      if (stored && storage.length) model.links.push({ label: 'ใช้ผลอ่านเดิม', press: () => { again = false; hooks.render(); } });
      const fee = openFee(); const plan = roundsFor({ count: storage.length, free, sizes: sizes(), left: (fee ? PASS_MS : passLeft()) - 45_000, take: ok.takeMs || TAKE_MS }); const total = fee + plan.fee; const left = worth(storage) - total;
      return { ...model, title: stored ? 'ขั้นนี้: อ่านคลังใหม่' : 'ขั้นนี้: อ่านคลัง', text: [`${feeNow(fee)}${fee ? ` · จ่ายครั้งเดียว เปิดได้เรื่อยๆ 5 นาที` : ''} · ยังไม่ถอนและไม่ขายอะไร`, plan.rounds === Infinity ? '' : `ในคลังราว ${fmt(worth(storage))} Silver · ${fmt(plan.rounds)} รอบ · ค่าเปิดคลังทั้งหมดราว ${fmt(total)} · เหลือราว ${fmt(left)}`], warn: left <= 0 && plan.rounds !== Infinity ? 'ค่าเปิดคลังมากกว่าเงินที่จะได้' : '', main: { label: `อ่านคลัง (${fee ? `${fmt(fee)} Silver` : 'ฟรี'})`, press: () => { void readStorage([], fee); } } };
    }
    if (now === 'full') return { ...model, title: 'กระเป๋าไม่มีที่ว่างพอให้ถอนของ', text: `ต้องว่างมากกว่า ${KEEP_FREE} ช่อง เก็บหรือขายของในกระเป๋าก่อน แล้วอ่านกระเป๋าใหม่`, main: { label: 'อ่านกระเป๋าใหม่ (ไม่เสีย Silver)', press: () => { void readBag(); } } };
    if (now === 'storage' && (count || sellable().some((row) => !row.item || !hooks.wasOff(row)))) {
      const fromStore = chosen.filter((row) => row.item); const plan = planOf(fromStore.length); const most = plan.rounds > 1 ? plan.fee + VISIT : plan.first; const isNew = chosen.filter((row) => row.item && isHeld(row)).length; // one opening more than planned, when the rounds take longer than measured
      const open = `${passLeft() ? `เปิดคลังฟรีถึง ${until()}` : ''}${passLeft() && most ? ' จากนั้น' : ''}${most ? `ค่าเปิดคลังไม่เกิน ${fmt(most)} Silver` : ''}`; const waits = sellable().length - storage.length - unchecked().length;
      model.links.push(reread, uncheck);
      return { ...model, title: 'ขั้นนี้: ถอนจากคลังแล้วขายจนหมด', text: [`ได้ราว ${fmt(gain)} Silver · ${open} · ราว ${fmt(plan.rounds)} รอบ ถอนเกือบเต็มกระเป๋าแล้วขาย ทำต่อกันเองจนจบ`, [waits ? `รวมของที่ถอนมาแล้ว ${fmt(waits)} ชิ้น` : '', unchecked().length ? `ของใหม่ที่ยังไม่ได้ตรวจ ${fmt(unchecked().length)} ชิ้น แอปไม่ติ๊กให้${isNew ? ` คุณติ๊กเอง ${fmt(isNew)}` : ''}` : ''].filter(Boolean).join(' · '), plan.wait && fromStore.length ? 'เวลาเปิดคลังเหลือไม่พอ แอปจะรอให้ครบ 5 นาทีก่อน แล้วจึงเปิดใหม่' : '', `${readText()}${note ? ` · ${note}` : ''}`], warn: `${undo} · ระหว่างทำ "พักหน้าจอ" ในเกมจะปิดไว้ จบแล้วปรับกลับให้`,
        main: !count ? { label: 'ติ๊กชิ้นที่จะขายก่อน', disabled: true, press() {} } : { label: `ถอนและขาย ${fmt(count)} ชิ้นจนหมด (${most ? `ค่าเปิดคลังไม่เกิน ${fmt(most)}` : 'เปิดคลังฟรี'})`, press: () => { void sellStored(chosen, most); } } };
    }
    const fresh = newOnes(); if (fresh.length) model.links.push({ label: `เริ่มใหม่กับของใหม่ ${fmt(fresh.length)} ชิ้น`, press: restart });
    const unticked = now === 'storage' ? sellable().length : 0; const rest = listed('storage').length - unticked; model.links.push(...spare, rest > 0 && reread);
    return { ...model, at: 4, title: 'เสร็จแล้ว ไม่มีของ Silver ที่ต้องขายเหลืออยู่', text: [fresh.length ? `ของใหม่ ${fmt(fresh.length)} ชิ้นเข้ากระเป๋าระหว่างทำ ยังไม่ได้ขายหรือเก็บ: ${fresh.slice(0, 5).map((row) => row.item.name).join(', ')}${fresh.length > 5 ? ' …' : ''}` : '', unticked ? `เหลือ ${fmt(unticked)} ชิ้นที่คุณเอาติ๊กออก ติ๊กกลับได้ในรายการ` : '', rest > 0 ? `เหลือ ${fmt(rest)} ชิ้นที่ไม่ตรงกับผลอ่านคลัง ต้องอ่านใหม่ถ้าจะขาย` : '', note, 'ขั้นต่อไปคือลงของขายในตลาด'], main: { label: 'ไปที่ 3. ลงตลาด', press: () => hooks.go('market') } };
  }
  return { work, view, extras, leave, working: () => Boolean(working), asking: () => asking, cancel() { asking = false; hooks.render(); }, use(next) { if (hooks.busy() || same(next, name)) return; reset(next); if (next && profileNow()) void recall(); } };
}
