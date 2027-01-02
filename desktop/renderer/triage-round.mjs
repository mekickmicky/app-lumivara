// "ของที่ลงไว้", a tab of the "จัดของ" page: how many places each account has left, what was sold, and the plan of the next round.
// The plan is only shown. Listings that do not sell can be taken back and listed again, each ticked and confirmed by the user. A later automatic run must use the same planRound().
import { IRON_AT_ONCE, ironTurn, isIron } from './triage-core.mjs';
import { RULE_FIELDS, cleanRules, readRules, saveRules } from './market-rules.mjs';
import { adviseUnsold, daysOf, isSoon, unsoldOf } from './triage-unsold.mjs';
import { FROM_STORAGE, canList, canStore, feeOf } from './triage-trial.mjs';

// The limits of a round. What the user can set (market-rules.mjs) goes over these.
export const ROUND = {
  cheapFree: 20, // cheap pieces go last and only while this many places stay free
  failures: 2, // in a row (MAX_FAILURES in main-market.cjs)
  fromStorage: FROM_STORAGE, // pieces taken out of storage at a time
};
const DAY_MS = 24 * 60 * 60 * 1000;
const STEPS = ['อ่านรายการ', 'เลือกชิ้นที่ขายไม่ออก', 'เก็บคืนและลงใหม่', 'เสร็จ'];
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');
const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const clock = (at) => new Date(at).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const startOfDay = (now) => new Date(now).setHours(0, 0, 0, 0);

const isIronPiece = (piece) => piece.set === 'Iron Bastion' && piece.lines?.length >= 6;
// times: when the app listed six-line Iron Bastion; each one the history shows as sold later takes one of them off.
export function ironOpen(times, own) {
  const left = [...times].sort((a, b) => a - b);
  for (const piece of Object.values(own || {}).flatMap((entry) => entry.gone || []).filter((entry) => entry.how === 'sold' && isIronPiece(entry)).sort((a, b) => a.by - b.by)) { const at = left.findIndex((time) => time <= piece.by && time >= (piece.seen || 0) - DAY_MS); if (at >= 0) left.splice(at, 1); }
  return left.length;
}

// What the next round would list for one account, and why the rest waits. rows: this character's pieces; own: its listings or undefined.
export function planRound(rows, { own, priceOf, typedPrice = () => 0, ironLeft = 0, now = Date.now(), limits = { ...ROUND, ...cleanRules({}) } }) {
  const today = (own?.listed || []).filter((entry) => entry.at >= startOfDay(now)); let fees = today.reduce((sum, entry) => sum + entry.fee, 0); let count = today.length;
  const known = Number.isInteger(own?.count); let free = known ? Math.max(0, own.max - own.count) : null;
  const ready = rows.filter((row) => !row.item.locked && !row.lockedInGame && canList(row, typedPrice(row)));
  const key = (row) => JSON.stringify([row.item.gameName, row.item.set, row.item.setName, Object.entries(row.item.stats).sort()]); const same = new Map(); for (const row of rows.filter((row) => row.item.source === 'bag')) same.set(key(row), (same.get(key(row)) || 0) + 1);
  const turn = new Set(ironTurn(ready, IRON_AT_ONCE - ironLeft)); const cheap = (row) => priceOf(row) <= limits.cheapPrice;
  const order = [...ready].sort((a, b) => cheap(a) - cheap(b) || priceOf(b) - priceOf(a) || (a.id < b.id ? -1 : 1));
  const picks = []; const waiting = {}; const wait = (why) => { waiting[why] = (waiting[why] || 0) + 1; };
  for (const row of order) {
    const fee = feeOf(priceOf(row));
    if (same.get(key(row)) > 1) wait('มีชิ้นเหมือนกันทุกอย่างในกระเป๋า แอปแยกไม่ได้');
    else if (isIron(row) && !turn.has(row)) wait(`Iron ครั้งละ ${IRON_AT_ONCE}`);
    else if (!cheap(row) && !isIron(row) && row.queue === 'wait') wait('รอคิว สัปดาห์นี้ลงแบบเดียวกันพอแล้ว');
    else if (cheap(row) && (free === null || free - 1 < limits.cheapFree)) wait(free === null ? 'ของถูก รอรู้ช่องว่างก่อน' : `ของถูก ต้องเหลือว่าง ${limits.cheapFree} ช่อง`);
    else if (free === 0) wait('ช่องตลาดเต็ม');
    else if (count >= limits.dailyPieces) wait(`ครบ ${limits.dailyPieces} ชิ้นต่อวัน`);
    else if (fees + fee > limits.dailyFees) wait(`ค่าธรรมเนียมเกิน ${fmt(limits.dailyFees)} ต่อวัน`);
    else if (picks.length >= limits.pieces) wait('รอบถัดไป');
    else { picks.push({ row, price: priceOf(row), fee }); fees += fee; count += 1; if (free !== null) free -= 1; }
  }
  const stored = rows.filter((row) => canStore(row, typedPrice(row))).sort((a, b) => priceOf(b) - priceOf(a));
  return { picks, waiting, free, known, stored, total: picks.reduce((sum, pick) => sum + pick.price, 0), fee: picks.reduce((sum, pick) => sum + pick.fee, 0), iron: picks.filter((pick) => isIron(pick.row)).length };
}

// hooks: rows(), priceOf(row), typedPrice(row), statText(row), setName(row), busy(), setBusy(on), render(), setStatus(text), ironListed(), trialNow(), go(tab)
export function createRound({ api, getProfiles, hooks }) {
  let own = {}; let name = ''; let lines = []; let rules = readRules(); let setting = false; let note = ''; const prices = new Map(); let asking = ''; let taking = 0; let stopping = false; let working = ''; let atNow = 0; let finished = false; let turn = 0; // name '' = every account; prices: record id -> new price typed by the user; asking: '', 'relist' or 'take'
  const online = () => getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
  const profileNow = () => online().find((profile) => sameName(profile.characterName, name));
  const places = (entry) => (!entry?.at ? 'ยังไม่เคยอ่าน' : `ลงขายอยู่ ${fmt(entry.count ?? 0)}/${fmt(entry.max)} · ว่าง ${fmt(Math.max(0, entry.max - (entry.count ?? 0)))} · เมื่อ ${clock(entry.at)}${entry.complete ? '' : ' · รายการไม่ครบ'}`);

  async function read(profiles) {
    if (hooks.busy() || !profiles.length) return;
    hooks.setBusy(true); lines = []; finished = false; asking = ''; atNow = 0; const results = [];
    try {
      for (const [index, profile] of profiles.entries()) {
        working = `กำลังอ่านรายการของฉันของ ${profile.characterName}${profiles.length > 1 ? ` (${index + 1}/${profiles.length})` : ''}…`; hooks.render();
        const result = await api.runTriage(profile.id, { trial: { op: 'mine' } }).catch((error) => { console.warn('own listings: reading failed', error); return { success: false, message: error.message || String(error) }; });
        if (result?.own) own = result.own;
        const sold = result?.sold || []; const unknown = result?.unknown || [];
        results.push(!result?.success ? `⚠ ${profile.characterName}: ${result?.message || 'อ่านไม่สำเร็จ'}` : `✓ ${profile.characterName}: ${places(own[profile.id])}${sold.length ? ` · ขายได้ ${fmt(sold.length)} ชิ้น ${fmt(sold.reduce((sum, piece) => sum + piece.price, 0))} Silver` : ''}${unknown.length ? ` · หายจากรายการโดยไม่เห็นว่าขาย ${fmt(unknown.length)} ชิ้น` : ''}${result.notes?.length ? ` · ประวัติขาย: ${result.notes.join(', ')}` : ''}`);
      }
      lines = results;
    } finally { working = ''; turn += 1; hooks.setBusy(false); hooks.render(); }
  }
  // Every listing and what left the list lately, as lines for the page: { title, text, price, tag, bad }.
  function listings(entry, about = '') {
    const now = Date.now();
    const open = [...entry.rows].sort((a, b) => isSoon(b, now) - isSoon(a, now) || (isSoon(a, now) ? a.expires - b.expires : b.price - a.price)).map((piece) => {
      const left = piece.expires ? piece.expires - now : 0; const from = piece.expires ? piece.expires - 28 * DAY_MS : piece.seen; const record = entry.book?.find((one) => one.id === piece.book); const tries = record?.tries.length || 1;
      return { id: `listed:${about}${piece.book || piece.name}`, book: piece.book, title: `${plainName(piece.name)}${piece.set ? ` · ${piece.set}` : ''}`, text: (piece.lines || []).join(' '), price: `${fmt(piece.price)} Silver`, bad: isSoon(piece, now), tag: isSoon(piece, now) ? 'ใกล้หมดอายุ' : '',
        place: [about, `${piece.app ? 'แอปลง' : 'ลงเอง'} ${fmt(daysOf(from, now))} วันก่อน`, piece.expires ? `เหลือ ${left <= 0 ? '0 วัน' : left < DAY_MS ? `${Math.ceil(left / 3_600_000)} ชม.` : `${fmt(Math.floor(left / DAY_MS))} วัน`}` : ''].filter(Boolean).join(' · '), note: [tries > 1 ? `ครั้งที่ ${fmt(tries)}` : '', record ? adviseUnsold(record, now, rules).text : ''].filter(Boolean).join(' · ') };
    });
    const gone = entry.gone.slice(-10).reverse().map((piece, at) => ({ id: `gone:${about}${at}`, title: plainName(piece.name), text: '', price: `${fmt(piece.price)} Silver`, tag: ({ sold: 'ขายได้', taken: 'เก็บคืนแล้ว', expired: 'หมดอายุ' })[piece.how] || 'ไม่ทราบ', good: piece.how === 'sold', place: [about, `รู้เมื่อ ${clock(piece.by)}`].filter(Boolean).join(' · '), note: piece.how === 'sold' || !entry.book?.some((one) => one.id === piece.book) ? '' : adviseUnsold(entry.book.find((one) => one.id === piece.book), now, rules).text }));
    return [...open, ...gone];
  }
  // What a later automatic round would list. Only shown.
  function plan() {
    const nodes = [el('strong', '', 'แผนรอบถัดไป (ดูอย่างเดียว ยังไม่ลงขายอะไร)')]; let ironLeft = Math.max(0, IRON_AT_ONCE - hooks.ironListed());
    for (const profile of name ? [profileNow()].filter(Boolean) : online()) {
      const rows = hooks.rows().filter((row) => sameName(row.item.character, profile.characterName)); const plan = planRound(rows, { own: own[profile.id], priceOf: hooks.priceOf, typedPrice: hooks.typedPrice, ironLeft, limits: { ...ROUND, ...rules } }); ironLeft -= plan.iron;
      const waits = Object.entries(plan.waiting).map(([why, count]) => `${why} ${fmt(count)}`).join(' · ');
      const box = el('details'); box.open = Boolean(name);
      box.append(el('summary', '', `${profile.characterName}: ${plan.picks.length ? `จะลง ${fmt(plan.picks.length)} ชิ้น ตั้งขายรวม ${fmt(plan.total)} · ค่าธรรมเนียม ${fmt(plan.fee)} Silver` : 'ไม่มีอะไรจะลง'} · ${plan.known ? `เหลือว่าง ${fmt(plan.free)} ช่อง` : 'ยังไม่รู้ช่องว่าง'}${plan.stored.length ? ` · ในคลังรอลงอีก ${fmt(plan.stored.length)}` : ''}`));
      const list = el('ul', 'triage-plan'); for (const { row, price, fee } of plan.picks) list.append(el('li', '', `${(row.item.gameName || row.item.name).replace(/\s*(?:\[\])+$/, '')} · ${hooks.setName(row) || '-'} · ${row.roll.count} ออฟ · ${hooks.statText(row)} · ${fmt(price)} Silver (ค่าธรรมเนียม ${fmt(fee)})`));
      if (waits) list.append(el('li', '', `ยังไม่ลง: ${waits}`));
      if (plan.stored.length) list.append(el('li', '', `ในคลัง ต้องถอนก่อน ชิ้นแพงสุด: ${plan.stored.slice(0, ROUND.fromStorage).map((row) => `${row.item.name} ${fmt(hooks.priceOf(row))}`).join(', ')}`));
      box.append(list); nodes.push(box);
    }
    nodes.push(el('small', '', `จากกระเป๋าที่แอปอ่านล่าสุด ไม่รวม "ถามก่อน" ของล็อก และ Preset · แพงก่อน · รอบละ ${rules.pieces} ชิ้น · วันละไม่เกิน ${rules.dailyPieces} ชิ้นและค่าธรรมเนียม ${fmt(rules.dailyFees)} Silver ต่อตัว · ของราคาไม่เกิน ${fmt(rules.cheapPrice)} ลงเมื่อยังเหลือว่าง ${ROUND.cheapFree} ช่อง`)); return nodes;
  }
  // Each number is saved when the user leaves its field.
  function settings() {
    const box = el('div', 'triage-rules');
    for (const field of RULE_FIELDS) {
      const line = el('label', 'triage-run-actions'); const input = el('input', 'triage-count'); input.type = 'number'; input.min = String(field.min); input.max = String(field.max); input.value = String(rules[field.id]);
      input.addEventListener('change', () => { const asked = input.value; const result = saveRules({ ...rules, [field.id]: asked }); rules = result.rules; const now = rules[field.id]; note = !result.saved ? '⚠ บันทึกไม่ได้ ค่านี้ใช้ได้จนกว่าจะปิดหน้าจอ' : String(now) === String(asked) ? 'บันทึกแล้ว' : `ใส่ได้ ${fmt(field.min)}–${fmt(field.max)} จึงใช้ ${fmt(now)}`; hooks.render(); });
      line.append(el('span', '', field.label), input, el('small', '', `${field.unit} · ค่าเริ่มต้น ${fmt(field.value)}`)); box.append(line);
    }
    const reset = el('button', 'icon-action text-action', 'กลับเป็นค่าเริ่มต้น'); reset.type = 'button'; reset.addEventListener('click', () => { const result = saveRules({}); rules = result.rules; note = result.saved ? 'กลับเป็นค่าเริ่มต้นแล้ว' : '⚠ บันทึกไม่ได้'; hooks.render(); });
    const end = el('div', 'triage-run-actions'); end.append(reset, el('small', '', note)); box.append(end); return box;
  }
  const plainName = (name) => name.replace(/\s*(?:\[\])+$/, '');
  const aboutRecord = (record) => `${plainName(record.name)}${record.set ? ` · ${record.set}` : ''} · ${record.lines.join(' ')}`;
  // Why these cannot be listed again now, '' when they can.
  function relistProblem(entry, chosen) {
    if (!hooks.trialNow()?.confirmed || !hooks.trialNow()?.checked?.ready) return 'ต้องลงขายชิ้นแรกของตัวนี้ที่ขั้น 3 ให้สำเร็จก่อน';
    if (chosen.some(({ price }) => !(price > 0))) return 'มีชิ้นที่ยังไม่มีราคาใหม่ ใส่ราคาก่อน หรือใช้ "เก็บคืนอย่างเดียว"';
    const today = (entry.listed || []).filter((one) => one.at >= startOfDay(Date.now())); const fees = [...today.map((one) => one.fee), ...chosen.map(({ price }) => feeOf(price))].reduce((sum, fee) => sum + fee, 0);
    if (today.length + chosen.length > rules.dailyPieces) return `วันนี้ลงได้อีก ${fmt(Math.max(0, rules.dailyPieces - today.length))} ชิ้น (ปรับได้ที่ "ตั้งค่า")`;
    return fees > rules.dailyFees ? `ค่าธรรมเนียมวันนี้จะรวมเป็น ${fmt(fees)} เกิน ${fmt(rules.dailyFees)} (ปรับได้ที่ "ตั้งค่า")` : '';
  }
  async function take(profile, chosen, relist) {
    if (hooks.busy() || !chosen.length) return;
    asking = ''; taking = chosen.length; stopping = false; lines = []; atNow = 2; hooks.setBusy(true); working = `กำลังเก็บคืน${relist ? 'และลงใหม่' : ''} ${fmt(chosen.length)} ชิ้นของ ${profile.characterName}…`; hooks.render();
    try {
      const items = chosen.map(({ record, last, advice, price }) => ({ book: record.id, was: last.price, price: relist ? price : 0, typed: relist && price !== advice.next }));
      const result = await api.runTriage(profile.id, { trial: { op: 'take', items } }).catch((error) => { console.warn('own listings: taking back failed', error); return { success: false, uncertain: true, message: error.message || String(error) }; });
      if (result?.own) own = result.own;
      const byId = new Map(chosen.map((one) => [one.record.id, one])); const MARK = { relisted: '✓ ลงใหม่แล้ว', taken: '✓ เก็บคืนแล้ว', sold: 'ขายไปแล้ว', left: 'ไม่อยู่ในรายการ', 'not-taken': '⚠ ยังไม่ได้เก็บคืน', unknown: '⚠ ไม่แน่ใจ', missing: '⚠ หาของไม่พบ' };
      const results = result?.results || []; const told = results.map((entry) => `${MARK[entry.status] || '⚠'}: ${aboutRecord(byId.get(entry.book).record)}${entry.price ? ` · ${fmt(entry.price)} Silver` : ''}${entry.text ? ` · ${entry.text}` : ''}`);
      if (!results.length || (!result.success && result.message && result.message !== results.at(-1).text)) told.push(result?.stopped ? 'หยุดตามที่คุณกด' : `⚠ ${result?.message || 'ไม่สำเร็จ'}${result?.uncertain ? ' · ไม่แน่ใจว่าเก็บคืนไปหรือยัง ดูในเกมก่อน อย่าเพิ่งกดซ้ำ' : results.length ? '' : ' · ยังไม่ได้เก็บคืนอะไร'}`);
      if (chosen.length > results.length && results.length) told.push(`${result.stopped ? 'หยุดตามที่คุณกด' : 'หยุดแล้ว'} ยังไม่ได้ทำอีก ${fmt(chosen.length - results.length)} ชิ้น`);
      prices.clear(); await hooks.refresh();
      // Pieces the rules send to the shop go to that category; selling them stays the user's own press.
      const shop = new Set(results.filter((entry) => !relist && entry.status === 'taken' && byId.get(entry.book).advice.what === 'silver').map((entry) => entry.gameId)); const rows = hooks.rows().filter((row) => row.item.source === 'bag' && shop.has(row.item.gameId) && row.category !== 'shop' && !row.item.locked);
      if (rows.length) { const saved = await api.saveTriageChoice({ many: rows.map((row) => hooks.changeOf(row, 'shop')) }).catch((error) => { console.warn('own listings: moving to the shop category failed', error); return null; }); told.push(saved?.success ? `ย้าย ${fmt(rows.length)} ชิ้นไปหมวดขายร้านแล้ว ยังไม่ได้ขาย` : '⚠ ย้ายไปหมวดขายร้านไม่สำเร็จ ย้ายเองในรายการ'); await hooks.refresh(); }
      lines = told; finished = results.some((entry) => ['relisted', 'taken'].includes(entry.status));
    } catch (error) { console.warn('own listings: taking back failed', error); lines = [`⚠ เกิดข้อผิดพลาด: ${error.message || error} · ดูในเกมก่อนลองใหม่`]; } finally { taking = 0; working = ''; turn += 1; hooks.setBusy(false); hooks.render(); }
  }
  const priceOf = (one) => (prices.has(one.record.id) ? prices.get(one.record.id) : one.advice.next || 0);
  // Pieces that do not sell and can be taken back, as rows of the list. The app ticks none of them.
  const unsold = () => { const entry = own[profileNow()?.id]; return entry ? unsoldOf(entry, Date.now(), rules).filter(({ last }) => !last.ended).map((one) => ({ id: `own:${one.record.id}`, signature: String(one.last.listed), own: true, ...one, get price() { return priceOf(one); } })) : []; };
  const rowOf = (one) => ({ title: `${plainName(one.record.name)}${one.record.set ? ` · ${one.record.set}` : ''}`, text: one.record.lines.join(' '), place: `ลงมา ${fmt(daysOf(one.last.listed))} วัน ราคา ${fmt(one.last.price)}`, note: `${one.advice.text}${one.record.same ? ' · มีชิ้นเหมือนกันทุกอย่าง นับครั้งอาจสลับกัน' : ''}`,
    input: { value: priceOf(one) || '', label: 'ราคาใหม่', store: (value) => { prices.set(one.record.id, Math.min(100_000_000, Math.max(0, Math.round(Number(value)) || 0))); hooks.render(); } } });
  const canTake = () => Boolean(hooks.trialNow()) && hooks.trialNow().accountId === profileNow()?.id;
  function work() {
    const entry = own[profileNow()?.id]; const list = working || finished || !entry?.at || !canTake() ? [] : unsold(); const ticking = new Set(list.map((one) => one.record.id));
    const people = name ? [profileNow()].filter(Boolean) : online(); const rest = people.flatMap((profile) => (own[profile.id] ? listings(own[profile.id], name ? '' : profile.characterName) : [])).filter((line) => !ticking.has(line.book));
    return { tag: `${turn}`, list, limit: entry?.mostTake || 1, auto: () => false, show: [], lines: rest };
  }
  // What the panel shows. chosen: the ticked pieces; exactly these are taken back.
  function view(chosen) {
    const model = { steps: STEPS, at: 0, lines, links: [], extra: setting && !working ? [settings()] : [] }; const gear = { label: setting ? 'ปิดตั้งค่า' : 'ตั้งค่า', title: 'วันที่รอ ลดราคา และจำนวนต่อวัน', press: () => { setting = !setting; note = ''; hooks.render(); } };
    if (working) return { ...model, at: atNow, title: working, text: 'อย่าเพิ่งกดอะไรในเกมของตัวนี้ ผลจะขึ้นตรงนี้', main: taking > 1 ? { label: stopping ? 'จะหยุดหลังชิ้นนี้' : 'หยุดหลังชิ้นนี้', stop: true, disabled: stopping, press: () => { void stop(); } } : { label: 'กำลังทำ…', disabled: true, press() {} } };
    if (!name) {
      const people = online(); const known = people.filter((profile) => own[profile.id]?.at).map((profile) => `${profile.characterName}: ${places(own[profile.id])}`);
      return { ...model, steps: [], title: 'ของที่ลงไว้ของทุกตัวที่เปิดเกม', text: [...known, 'เก็บคืนหรือลงใหม่ ให้เลือกตัวละครด้านบน'], main: { label: `อ่านรายการทุกตัว (${people.length})`, disabled: !people.length, press: () => { void read(online()); } }, links: [gear] };
    }
    const profile = profileNow(); if (!profile) return { ...model, title: `เปิดเกมของ ${name} ก่อน`, text: 'อ่านและเก็บคืนได้เฉพาะตัวที่เปิดเกมอยู่' };
    const entry = own[profile.id]; const reading = { label: 'อ่านรายการของฉัน (ไม่เสีย Silver)', press: () => { void read([profile]); } }; const again = { ...reading, label: 'อ่านรายการใหม่' };
    if (!entry?.at) return { ...model, title: 'ขั้นนี้: อ่านรายการที่ลงขายไว้', text: 'ดูว่าอะไรขายออก อะไรขายไม่ออก และเหลือที่ว่างเท่าไหร่ · ไม่ลงขายและไม่เก็บคืนอะไร', main: reading, links: [gear] };
    if (finished) return { ...model, at: 3, title: 'เสร็จแล้ว', text: places(entry), main: { label: 'ดูชิ้นที่ขายไม่ออกต่อ', press: () => { finished = false; lines = []; hooks.render(); } }, links: [again] };
    const all = unsold(); const count = chosen.length; const most = entry.mostTake || 1;
    if (!all.length) return { ...model, title: 'ยังไม่มีชิ้นที่ต้องจัดการ', text: `${places(entry)} · แอปจะบอกเมื่อมีชิ้นที่ขายไม่ออก`, main: again, links: [gear] };
    if (!canTake()) return { ...model, at: 1, title: `ขายไม่ออก ${fmt(all.length)} ชิ้น`, text: 'ก่อนเก็บคืน ต้องตรวจหน้าตลาดของตัวนี้ที่ขั้น 3 ก่อน', main: { label: 'ไปที่ 3. ลงตลาด', press: () => hooks.go('market') }, links: [again, gear] };
    const fee = chosen.reduce((sum, one) => sum + feeOf(priceOf(one)), 0); const list = chosen.map((one) => ({ record: one.record, last: one.last, advice: one.advice, price: priceOf(one) })); const problem = count ? relistProblem(entry, list) : '';
    if (asking && count && !(asking === 'relist' && problem)) {
      const relist = asking === 'relist'; const shop = relist ? 0 : chosen.filter((one) => one.advice.what === 'silver').length;
      return { ...model, at: 2, extra: [], title: relist ? `ยืนยันเก็บคืนและลงใหม่ ${fmt(count)} ชิ้น` : `ยืนยันเก็บคืน ${fmt(count)} ชิ้น`, text: `${relist ? `ค่าธรรมเนียมใหม่รวมราว ${fmt(fee)} Silver · ลงใหม่ตามราคาในรายการ` : `ของจะอยู่ในกระเป๋า${shop ? ` · ${fmt(shop)} ชิ้นจะย้ายไปหมวดขาย Silver (ยังไม่ขาย)` : ''}`}`, warn: 'ค่าธรรมเนียมที่จ่ายไปแล้วไม่ได้คืน', main: { label: relist ? `เก็บคืนและลงใหม่ ${fmt(count)} ชิ้น (ค่าธรรมเนียม ${fmt(fee)})` : `เก็บคืน ${fmt(count)} ชิ้น`, press: () => { void take(profile, list, relist); } }, back: { label: 'ย้อนกลับ', press: closeAsk } };
    }
    asking = '';
    const only = { label: `เก็บคืนอย่างเดียว ${fmt(count)} ชิ้น`, disabled: !count, press: () => { asking = 'take'; hooks.render(); } };
    return { ...model, at: 1, title: 'ขั้นนี้: เลือกชิ้นที่ขายไม่ออก', text: [`${places(entry)}`, `ติ๊กเอง ${most === 1 ? 'ครั้งแรก 1 ชิ้น สำเร็จแล้วจึงได้ครั้งละ 10' : `ครั้งละไม่เกิน ${fmt(most)} ชิ้น`} · ราคาใหม่แก้ได้ในรายการ${count ? ` · ค่าธรรมเนียมใหม่ราว ${fmt(fee)}` : ''}`], warn: problem, main: { label: `ต่อไป: เก็บคืนและลงใหม่ ${fmt(count)} ชิ้น`, disabled: !count || Boolean(problem), press: () => { asking = 'relist'; hooks.render(); } }, links: [only, again, gear] };
  }
  async function stop() { stopping = true; hooks.render(); const result = await api.runTriage(hooks.trialNow()?.accountId, { trial: { op: 'stop' } }).catch((error) => { console.warn('own listings: the stop was not sent', error); return null; }); if (!result?.success) { stopping = false; hooks.render(); } }
  function closeAsk() { asking = ''; hooks.render(); } // takes nothing back; the ticks stay
  return { work, view, working: () => Boolean(working), plan, rowOf, asking: () => Boolean(asking), cancel: closeAsk, own: () => own, took(value) { own = value || {}; },
    count: () => (name ? own[profileNow()?.id]?.count ?? null : null), use(next) { if (hooks.busy() || next === name) return; name = next; lines = []; asking = ''; finished = false; setting = false; } };
}
