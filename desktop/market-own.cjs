// The user's own listings ("รายการของฉัน") of every account, as last read in the game: how many places are left, since when each piece is
// listed and which ones were sold. Lists and buys nothing; only marketTakeScript() presses a button ("เก็บคืน"), for a piece the user confirmed.
// Pure apart from the source of the page scripts.
const { inPage, trialTools } = require('./market-trial.cjs');
const { readBagSpace } = require('./bag-space.cjs');

const MINE_TIMEOUT_MS = 40_000;
const MAX_PLACES = 100; // what the game showed on 2027-01-02 ("ตั้งขายอยู่ 11/100"); replaced by what it shows now
const KEEP_GONE = 200; const KEEP_DAYS = 14; const DAY_MS = 24 * 60 * 60 * 1000;
const FEE = 0.025;
const LISTING_MS = 28 * DAY_MS; // how long a listing lasts (user, 2027-01-02)
const KEEP_RECORDS = 1000;

// Opens "รายการของฉัน" and the trade history, reads them and puts the window back as it was. ours: the app opened the market.
function marketMineScript(token, { ours }) {
  return inPage(async function readMine(page, tools, ours) {
    const { byId, visible, market, card, check, stop, waitFor, pause, openTab, openTabName, ownCount, ownSettled, leave, outline } = page; const { plain, numbersIn, tipFacts } = tools;
    const out = { stage: 'market', count: null, rows: [], complete: false, log: null, logKinds: [], notes: [], outline: '' }; let reason = ''; let detail = ''; let before = ''; const parts = [];
    const facts = (row) => {
      const { options, set } = tipFacts(row.dataset.tip || ''); const price = row.querySelector('.mk-price');
      return { name: plain(row.querySelector('.mk-name b')?.textContent).slice(0, 120), price: Number(numbersIn(price?.textContent)[0]) || 0, kind: plain(row.querySelector('.mk-kind')?.textContent).slice(0, 40), lines: options, set, slot: plain(String(row.dataset.tip || '').split('\n')[1]).split(' · ')[0].slice(0, 30), quantity: Number(numbersIn(row.querySelector('.mk-lv')?.textContent)[0]) || 1 };
    };
    const rowsOf = (id) => [...(byId(id)?.children || [])].filter((row) => visible(row) && row.querySelector('.mk-name b'));
    try {
      check(); if (!visible(market())) stop('market-not-opened'); if (visible(card())) stop('market-in-use');
      before = openTabName();
      out.stage = 'own-tab'; if (!await openTab('mine')) stop('market-tab-unsure');
      await pause(900); out.complete = await ownSettled(); out.count = ownCount();
      for (const row of rowsOf('market-mine-rows')) {
        const expiry = row.querySelector('[data-market-expires]'); const raw = expiry?.dataset.marketExpires || ''; const at = Number(raw) || Date.parse(raw) || 0;
        out.rows.push({ ...facts(row), selling: Boolean(row.querySelector('.mk-kind.sell')), expires: at && at < 1e11 ? at * 1000 : at, expiry: plain(expiry?.textContent).slice(0, 40) });
      }
      parts.push('== รายการของฉัน', outline([byId('market-mine-view')]));
      // The history is only for telling sold pieces from withdrawn ones, so a problem here does not spoil the rest.
      try {
        const button = byId('market-log-btn'); const view = () => byId('market-log-view');
        if (!visible(button)) throw new Error('ไม่พบปุ่มประวัติซื้อขาย');
        if (!visible(view())) button.click();
        if (!await waitFor(() => visible(view()), 3000)) throw new Error('เปิดประวัติซื้อขายไม่ได้');
        const filters = [...view().querySelectorAll('[data-hist]')]; const active = filters.find((node) => node.getAttribute('aria-pressed') === 'true' || /(^|\s)(on|active|selected)(\s|$)/.test(node.className));
        const sell = filters.find((node) => node.dataset.hist === 'sell'); if (!sell) throw new Error('ไม่พบตัวกรอง "ขาย" ในประวัติ');
        if (sell !== active) { sell.click(); await pause(500); }
        await waitFor(() => rowsOf('market-log-rows').length || view().querySelector('#market-log-rows .mk-empty'), 5000); await pause(500);
        const rows = rowsOf('market-log-rows'); if (!rows.length && !view().querySelector('#market-log-rows .mk-empty')) throw new Error('ประวัติซื้อขายยังไม่ขึ้น');
        out.log = rows.slice(0, 200).map(facts); out.logKinds = [...new Set(out.log.map((row) => row.kind))].slice(0, 12);
        parts.push('== ประวัติซื้อขาย', outline([view()]));
        const back = active || filters.find((node) => node.dataset.hist === 'all'); if (back && back !== sell) back.click();
      } catch (cause) { if (/^(cancelled|save-mode-on)$/.test(cause?.message)) throw cause; out.notes.push(cause?.message || 'log-failed'); parts.push('== ประวัติซื้อขาย (ไม่ครบ)', outline([market()])); }
    } catch (cause) { reason = cause?.message || 'market-mine-failed'; detail = cause?.detail || ''; } finally { if (visible(byId('market-log-view'))) { await openTab('mine').catch(() => false); } await leave(ours, before); }
    out.outline = parts.join('\n');
    return { success: !reason, reason, detail, ...out };
  }, token, ours === true);
}

const TAKE_TIMEOUT_MS = 40_000;
const BAG_LIMITS = { weight: 0.85, freeSlots: 3 }; // as when taking pieces out of storage
// Takes one listing back: the row with this name, price, options and end, and only when there is exactly one. The button is pressed once. Whatever
// the game asks or shows after that is not answered but written down, because it has not been seen yet (2027-01-02).
function marketTakeScript(token, piece, { ours }) {
  return `(() => { const readBagSpace = ${readBagSpace.toString()}; return ${inPage(async function takeBack(page, tools, piece, limits, ours) {
    const { byId, visible, market, card, check, stop, waitFor, pause, openTab, openTabName, ownCount, ownSettled, leave, outline } = page; const { plain, letters, numbersIn, tipFacts, titleFits, sameLines } = tools;
    const out = { stage: 'market', pressed: false, gone: false, toast: '', outline: '' }; let reason = ''; let detail = ''; let before = '';
    const fits = (row) => {
      const end = Number(row.querySelector('[data-market-expires]')?.dataset.marketExpires) || 0; const name = row.querySelector('.mk-name b')?.textContent;
      return Boolean(name) && visible(row) && Boolean(row.querySelector('.mk-kind.sell')) && (titleFits(name, piece.name) || titleFits(piece.name, name)) && numbersIn(row.querySelector('.mk-price')?.textContent)[0] === String(piece.price) && Math.abs(end - piece.expires) < 60_000 && sameLines(tipFacts(row.dataset.tip || '').options, piece.lines);
    };
    const matches = () => [...(byId('market-mine-rows')?.children || [])].filter(fits);
    const dialogs = () => [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].filter((node) => visible(node) && node !== market() && !node.contains(market()));
    const toast = () => (visible(byId('market-toast')) ? plain(byId('market-toast').textContent).slice(0, 160) : '');
    try {
      check(); if (!visible(market())) stop('market-not-opened'); if (visible(card())) stop('market-in-use');
      before = openTabName();
      out.stage = 'own-tab'; if (!await openTab('mine')) stop('market-tab-unsure');
      await pause(900); if (!await ownSettled()) stop('mine-incomplete');
      out.stage = 'take'; const found = matches(); if (!found.length) stop('row-gone'); if (found.length > 1) stop('row-twice');
      const space = readBagSpace(); if (!space.success) stop('bag-space-unknown', `เกมแสดงว่า "${space.seen}"`);
      const { weight, maxWeight, used, slots } = space; const heavy = space.percent ? 0 : Number(/น้ำหนัก\s*([\d.]+)/.exec(plain(String(found[0].dataset.tip || '').split('\n')[1]).replace(/,/g, ''))?.[1]) || 0;
      if (weight + heavy > maxWeight * limits.weight || slots - used <= limits.freeSlots) stop('bag-full', `น้ำหนัก ${weight}/${maxWeight} ช่อง ${used}/${slots}`);
      const buttons = [...found[0].querySelectorAll('button.mk-btn-take')]; const button = buttons[0];
      if (buttons.length !== 1 || letters(button.textContent) !== 'เก็บคืน' || !visible(button) || button.disabled || button.getAttribute('aria-disabled') === 'true') stop('take-button-unsure', plain(button?.textContent).slice(0, 60));
      const open = new Set(dialogs()); const count = ownCount(); const shown = toast();
      // The list may be drawn anew at any moment, so the press follows the last look directly.
      check(); if (matches().length !== 1 || matches()[0] !== found[0]) stop('row-changed');
      out.pressed = true; button.click();
      const asked = () => dialogs().some((node) => !open.has(node)) || (matches().length === 1 && letters(matches()[0].querySelector('button.mk-btn-take')?.textContent) !== 'เก็บคืน' && letters(matches()[0].textContent).includes('ยืนยัน'));
      await waitFor(() => asked() || !matches().length, 12_000); await pause(300);
      out.toast = toast() === shown ? '' : toast();
      if (asked()) { out.outline = outline([...dialogs().filter((node) => !open.has(node)), ...matches(), byId('market-toast')]); stop('take-asks', out.toast); }
      if (matches().length) stop('take-no-answer', out.toast);
      out.gone = true; await waitFor(() => count !== null && ownCount() < count, 3000);
    } catch (cause) {
      reason = cause?.message || 'take-failed'; detail = cause?.detail || '';
      if (!out.outline) try { out.outline = outline([byId('market-mine-view'), byId('market-toast'), ...dialogs()]); } catch (error) { detail ||= `outline: ${error.message}`; }
    } finally { await leave(ours, before); }
    return { success: !reason, reason, detail, ...out };
  }, token, { name: piece.name, price: piece.price, lines: piece.lines, expires: piece.expires }, BAG_LIMITS, ours === true)}; })()`;
}
const TAKE_TEXT = {
  'mine-incomplete': 'รายการของฉันยังขึ้นไม่ครบ จึงไม่กด', 'row-gone': 'ไม่พบชิ้นนี้ในรายการแล้ว อาจขายไปแล้ว', 'row-twice': 'มีแถวที่เหมือนกันทุกอย่างมากกว่า 1 แถว แอปแยกไม่ได้ เก็บคืนเองในเกม',
  'row-changed': 'รายการเปลี่ยนก่อนกด จึงไม่กด', 'bag-space-unknown': 'อ่านที่ว่างในกระเป๋าไม่ได้ จึงไม่กด', 'bag-full': 'กระเป๋าใกล้เต็มหรือหนักเกิน 85% จึงไม่กด', 'take-button-unsure': 'ปุ่ม "เก็บคืน" ของแถวนี้ไม่เหมือนที่รู้จัก จึงไม่กด',
  'take-asks': 'กด "เก็บคืน" แล้วเกมถามต่อ แอปยังไม่รู้จักหน้าต่างนี้จึงไม่ตอบ บันทึกไว้ให้แก้แอปแล้ว', 'take-no-answer': 'กด "เก็บคืน" ไปครั้งเดียว แต่เกมไม่ตอบ แอปไม่กดซ้ำ',
};
// What the user confirmed: [{ book, price }], price 0 = only take back. null when anything is not as expected.
function normalizeTake(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_TAKE) return null;
  const items = raw.map((entry) => ({ book: String(entry?.book || ''), price: Number(entry?.price) || 0, was: Number(entry?.was) || 0, typed: entry?.typed === true }));
  return new Set(items.map((item) => item.book)).size === items.length && items.every((item) => /^[a-z0-9]+-\d+$/.test(item.book) && Number.isInteger(item.price) && item.price >= 0 && item.price <= 100_000_000) ? items : null;
}
const MAX_TAKE = 10;

const { titleFits, sameLines } = trialTools();
const sameName = (a, b) => titleFits(a, b) || titleFits(b, a);
const samePiece = (a, b) => sameName(a.name, b.name) && a.price === b.price && (!a.lines?.length || !b.lines?.length || sameLines(a.lines, b.lines)) && (!a.expires || !b.expires || Math.abs(a.expires - b.expires) < 60_000);
// Takes each match once. Returns [pairs, left over from a, left over from b].
function pair(a, b, fits) {
  const left = [...b]; const pairs = []; const alone = [];
  for (const entry of a) { const at = left.findIndex((other) => fits(entry, other)); if (at < 0) alone.push(entry); else pairs.push([entry, left.splice(at, 1)[0]]); }
  return [pairs, alone, left];
}
// A row of the trade history that says this piece was sold: a word for a finished sale, and the price or what is left of it after the tax.
const SOLD = /^(ขาย|ขายได้|ขายแล้ว|ขายออก|ขายออกแล้ว|ขายสำเร็จ|ขายสินค้า)$/;
const saleOf = (row, piece) => SOLD.test(String(row.kind).replace(/\s/g, '')) && sameName(row.name, piece.name) && (row.price === piece.price || Math.abs(row.price - piece.price * 0.96) <= 1) && (!row.lines?.length || !piece.lines?.length || sameLines(row.lines, piece.lines));
const logKey = (row) => [row.name, row.price, row.kind, ...(row.lines || [])].join('|');

const listedAt = (piece) => (piece.expires ? piece.expires - LISTING_MS : piece.seen || 0);
// ---- The record of every piece: { id, name, slot, set, lines, gameId, tries: [{ price, listed, ended, expires, how, byUser }] }. how is '' while
// the piece is listed, then 'sold', 'taken' (back in the bag), 'expired' or 'unknown'. byUser: the user set the price.
const sameKind = (record, piece) => record.lines.length > 0 && piece.lines?.length > 0 && sameName(record.name, piece.name) && sameLines(record.lines, piece.lines) && (!record.set || !piece.set || record.set === piece.set);
// Starts a try. A piece that was listed before goes on in its old record: by its in-game id, else the same name, options and set. Of several
// that are alike in everything the one that ended first is taken; same tells that they cannot be told apart.
function startTry(book, piece, { at, byUser }) {
  const ended = book.filter((record) => record.tries.at(-1).ended && record.tries.at(-1).how !== 'sold').sort((a, b) => a.tries.at(-1).ended - b.tries.at(-1).ended);
  const alike = ended.filter((record) => sameKind(record, piece) && !(record.gameId && piece.gameId && record.gameId !== piece.gameId)); const known = (piece.gameId && ended.find((record) => record.gameId === piece.gameId)) || alike[0];
  const entry = { price: piece.price, listed: at, ended: 0, expires: piece.expires || 0, how: '', byUser: byUser === true };
  if (known) { known.tries.push(entry); if (piece.gameId) known.gameId = piece.gameId; if (alike.length > 1) known.same = true; return known.id; }
  const id = `${at.toString(36)}-${(book.reduce((most, record) => Math.max(most, Number(record.id.split('-')[1]) || 0), 0) + 1)}`;
  book.push({ id, name: piece.name, slot: piece.slot || '', set: piece.set || '', lines: piece.lines || [], gameId: piece.gameId || '', tries: [entry] }); return id;
}
// Open records and sold ones of late stay; the oldest finished ones go first when there are too many.
const trimBook = (book) => (book.length <= KEEP_RECORDS ? book : [...book.filter((record) => record.tries.at(-1).ended).sort((a, b) => b.tries.at(-1).ended - a.tries.at(-1).ended).slice(0, Math.max(0, KEEP_RECORDS - book.filter((record) => !record.tries.at(-1).ended).length)), ...book.filter((record) => !record.tries.at(-1).ended)]);

const emptyOwn = () => ({ book: [], character: '', at: 0, count: null, max: MAX_PLACES, complete: false, rows: [], log: null, logKinds: [], gone: [], listed: [], badge: null });
// The account after this reading. A piece that is no longer there counts as sold only when the history has a new row for it, one row for one
// piece; otherwise nobody knows (withdrawn, run out, or sold without a trace), and that is what is kept.
// bag: what the bag held when it was read after the last reading of the listings, or null.
function mergeOwn(old, reading, now = Date.now(), bag = null) {
  const own = structuredClone({ ...emptyOwn(), ...old }); const backAgain = [...(bag || [])]; const sold = []; const unknown = [];
  if (!reading?.success) return { own, sold, unknown };
  const rows = reading.rows.filter((row) => row.selling && row.name && row.price > 0); own.at = now; own.count = reading.complete ? rows.length : Number.isInteger(reading.count) ? reading.count : rows.length; own.complete = reading.complete === true; own.logKinds = reading.logKinds || [];
  // Rows that could not be read in full would look like pieces that left.
  if (!reading.complete) return { own, sold, unknown };
  // Exact ends first, then what the app listed by the time it did, then the rest: pieces of one name and price are common.
  const byEnd = pair(own.rows, rows, (a, b) => a.expires > 0 && b.expires > 0 && samePiece(a, b));
  const byTime = pair(byEnd[1], byEnd[2], (a, b) => samePiece(a, b) && Math.abs(listedAt(b) - a.seen) < 60 * 60 * 1000);
  const rest = pair(byTime[1], byTime[2], samePiece); const pairs = [...byEnd[0], ...byTime[0], ...rest[0]]; const [, left, added] = rest;
  // Without an earlier history every sale in it would look new.
  const [, , fresh] = own.log && reading.log ? pair(own.log, reading.log, (a, b) => logKey(a) === logKey(b)) : [[], [], []];
  for (const piece of left) {
    const at = fresh.findIndex((row) => saleOf(row, piece)); if (at >= 0) fresh.splice(at, 1);
    const back = at >= 0 || !piece.lines?.length ? -1 : backAgain.findIndex((item) => (piece.gameId && item.id === piece.gameId) || (sameName(item.name, piece.name) && sameLines(item.lines, piece.lines))); if (back >= 0) backAgain.splice(back, 1);
    const how = at >= 0 ? 'sold' : back >= 0 ? 'taken' : piece.expires && piece.expires < now ? 'expired' : 'unknown';
    const entry = { ...piece, how, by: now, overdue: Boolean(piece.expires && piece.expires < now) }; (how === 'sold' ? sold : unknown).push(entry);
    const ended = own.book.find((record) => record.id === piece.book)?.tries.at(-1); if (ended && !ended.ended) Object.assign(ended, { ended: now, how });
  }
  own.rows = [...pairs.map(([was, is]) => ({ ...is, lines: is.lines.length ? is.lines : was.lines, set: is.set || was.set, seen: was.seen, app: was.app === true, book: was.book, gameId: was.gameId || '' })), ...added.map((row) => ({ ...row, seen: now, app: false }))];
  for (const row of own.rows) {
    const record = own.book.find((entry) => entry.id === row.book && !entry.tries.at(-1).ended);
    // Listed by hand, or known since before there were records: the price is the user's.
    if (!record) { row.book = startTry(own.book, row, { at: listedAt(row) || now, byUser: !row.app }); continue; }
    const open = record.tries.at(-1); if (row.expires) Object.assign(open, { expires: row.expires, listed: listedAt(row) });
    if (!record.lines.length) record.lines = row.lines; record.slot ||= row.slot || ''; record.set ||= row.set;
  }
  own.book = trimBook(own.book);
  own.gone = [...own.gone, ...sold, ...unknown].slice(-KEEP_GONE);
  if (reading.log) own.log = reading.log;
  return { own, sold, unknown };
}
// A piece the app has just listed, so that it is known before the next reading and counts for the day.
function noteListing(old, { name, price, lines, set, board, gameId = '', byUser = false }, now = Date.now()) {
  const own = structuredClone({ ...emptyOwn(), ...old }); const book = startTry(own.book, { name, price, lines, set, gameId }, { at: now, byUser });
  own.rows = [...own.rows, { name, price, kind: '', lines, set, selling: true, expires: 0, expiry: '', seen: now, app: true, book, gameId }];
  if (board?.max) { own.max = board.max; own.count = board.used + 1; own.at = now; } else if (own.count !== null) own.count += 1;
  own.listed = [...own.listed, { at: now, price, fee: Math.ceil(price * FEE) }].filter((entry) => entry.at > now - KEEP_DAYS * DAY_MS);
  return own;
}
// The piece was taken back and is in the bag under this id.
function noteTaken(old, book, gameId, now = Date.now()) {
  const own = structuredClone({ ...emptyOwn(), ...old }); const row = own.rows.find((entry) => entry.book === book); const record = own.book.find((entry) => entry.id === book);
  own.rows = own.rows.filter((entry) => entry !== row); if (own.count !== null && row) own.count = Math.max(0, own.count - 1);
  if (record) { record.gameId = gameId; if (!record.tries.at(-1).ended) Object.assign(record.tries.at(-1), { ended: now, how: 'taken' }); }
  if (row) own.gone = [...own.gone, { ...row, how: 'taken', by: now, overdue: false }].slice(-KEEP_GONE);
  return own;
}
// What the page is told: without the history rows.
const ownForPage = (accounts) => Object.fromEntries(Object.entries(accounts || {}).map(([id, own]) => [id, { ...own, log: undefined, hasLog: Boolean(own.log), gone: own.gone.slice(-60) }]));

module.exports = { MINE_TIMEOUT_MS, MAX_PLACES, marketMineScript, mergeOwn, noteListing, noteTaken, emptyOwn, ownForPage, TAKE_TIMEOUT_MS, TAKE_TEXT, MAX_TAKE, marketTakeScript, normalizeTake, sameName };
