'use strict';

// The first real tries of listing on the market: one account, one piece, then at most ten at a time (main-market.cjs).
// Runs inside the game page through the game's own windows; Save Mode must already be off. One script run = one piece.
// The way is the user's own (2027-01-02): open the market (Z), tab "ขาย", the piece, the price, confirm, then look in "รายการของฉัน".
// The piece must read in the bag exactly as it was confirmed. The market's cells have no id (seen 2027-01-02), so a cell is chosen by name and
// only counts when the details the game then shows have every option of the piece; the game's own confirm window must say the same again.
// A locked piece may be listed (the game allows it); nothing here locks or unlocks.
// The last button is pressed once and never again: what happened after it is read from the bag and the market's own list.

const { SET_NAMES } = require('./market-search.cjs');
const { gameWindowFilters } = require('./game-window-filters.cjs');

const GAME_ID = /^[\w-]{8,60}$/;
const MAX_BATCH = 10;
const LIST_TIMEOUT_MS = 90_000;
const CHECK_TIMEOUT_MS = 45_000;

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const statsOf = (raw) => Object.fromEntries(Object.entries(isMap(raw) ? raw : {}).filter(([key, value]) => key.length <= 40 && Number.isFinite(value)).slice(0, 20));

// What the user confirmed: null when anything in it is not as expected.
function normalizeTrialPieces(raw) {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_BATCH) return null;
  const pieces = raw.map((entry) => ({ id: String(entry?.id || ''), name: String(entry?.name || '').slice(0, 120), price: Number(entry?.price), tier: Number(entry?.tier) || 0, refine: Number(entry?.refine) || 0, set: String(entry?.set || '').slice(0, 24), stats: statsOf(entry?.stats) }));
  if (new Set(pieces.map((piece) => piece.id)).size !== pieces.length) return null;
  return pieces.every((piece) => GAME_ID.test(piece.id) && piece.name && Number.isInteger(piece.price) && piece.price >= 1 && piece.price <= 100_000_000 && Object.keys(piece.stats).length) ? pieces : null;
}

// Why this bag piece must not be listed, '' when it is the confirmed one. gear = normalizeBagGear() of what the bag shows now.
function trialProblem(gear, piece) {
  if (!gear) return 'ไม่พบในกระเป๋าแล้ว';
  if (gear.preset) return 'อยู่ใน Preset';
  // The page sends the app's own stat names ("กันแข็ง%"), the bag has the game's ("ลดเวลาแช่แข็ง%"): compared as options they are the same.
  const { optionOf, sameLines, sides } = trialTools(); const linesOf = (stats) => Object.entries(stats).filter(([, value]) => value).map(([key, value]) => optionOf(`${key.replace(/%$/, '')} ${value > 0 ? '+' : ''}${value}${key.endsWith('%') ? '%' : ''}`) || `${key} ${value}`);
  const [chosen, now] = [linesOf(piece.stats), linesOf(gear.stats)];
  if (gear.name !== piece.name || gear.tier !== piece.tier || gear.refine !== piece.refine || gear.cards.length || (piece.set && gear.set && gear.set !== piece.set) || !sameLines(chosen, now)) {
    const extra = (name, refine, cards) => `${refine ? `+${refine} ` : ''}${name}${cards ? ' ใส่การ์ดแล้ว' : ''}`;
    return `ชิ้นนี้ในกระเป๋าไม่เหมือนที่คุณเลือก · ${sides({ title: extra(piece.name, piece.refine, 0), set: SET_NAMES[piece.set] || piece.set, lines: chosen }, { title: extra(gear.name, gear.refine, gear.cards.length), set: SET_NAMES[gear.set] || gear.set, lines: now })}`;
  }
  return '';
}

// Reading helpers without any page access, also passed into the page as source.
function trialTools() {
  const plain = (text) => String(text || '').replace(/[\u0000-\u001f\u200b-\u200f\u2060-\u2064\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
  const numbersIn = (text) => plain(text).replace(/(\d),(?=\d{3})/g, '$1').match(/\d+(?:\.\d+)?/g) || [];
  // The value of every option in a piece's label ("VI Coat · เซต Warlord · STR +18 · HP +180").
  const optionsIn = (label) => plain(label).split(' · ').slice(1).map((part) => /^(?!เซต |ตีบวก).+ [+-](\d+(?:\.\d+)?)%?$/.exec(part)?.[1]).filter(Boolean);
  // One option as text, the same wherever the game or this app shows it: "DEF+14", '' when the text is something else. Some have two names:
  // "SP Regen" and "SPREGEN", "ลดเวลาแช่แข็ง" and the app's "กันแข็ง".
  const SAME = { 'กันสตัน': 'ลดเวลาสตัน', 'กันแข็ง': 'ลดเวลาแช่แข็ง', 'กันเลือดไหล': 'ลดเวลาเลือดไหล', 'ดาเมจคริ': 'คริดาเมจ', 'ฟื้นSP': 'SPREGEN', 'ฟื้นHP': 'HPREGEN' };
  const optionOf = (text) => {
    const line = squeeze(text); if (!/^(?!เซต|ตีบวก|โบนัส|คุณภาพ|จำนวน|เทียบ)[^:+]*[^:+\d][+-]\d+(?:\.\d+)?%?$/.test(line)) return '';
    const [, name, value] = /^(.*?)([+-]\d+(?:\.\d+)?%?)$/.exec(line); return `${(SAME[name] || name).toUpperCase()}${value}`;
  };
  // The details and the confirm window leave the prefix out: "VI Serene Coat []" is "VI Coat" there (seen 2027-01-02).
  const wordsOf = (name) => { const words = plain(name).replace(/^\+\d+ /, '').replace(/\s*\[.*$/, '').split(' ').filter(Boolean); const tier = /^(?:I|II|III|IV|V|VI)$/.test(words[0]) ? words.shift() : ''; return { tier, words }; };
  const titleFits = (shown, name) => { const a = wordsOf(shown); const b = wordsOf(name); return a.words.length > 0 && a.tier === b.tier && a.words.join(' ') === b.words.slice(-a.words.length).join(' '); };
  // Both sides in words, with ▶ before what the other side does not have. Each: { title, set, lines }.
  const sides = (mine, game) => {
    const nice = (line) => line.replace(/([+-]\d)/, ' $1');
    const show = (one, other) => { const left = [...other.lines]; return [titleFits(one.title, other.title) || titleFits(other.title, one.title) ? one.title : `▶${one.title}`, one.set && `${one.set === other.set ? '' : '▶'}${one.set}`, ...one.lines.map((line) => { const at = left.indexOf(line); if (at >= 0) left.splice(at, 1); return `${at >= 0 ? '' : '▶'}${nice(line)}`; })].filter(Boolean).join(' · '); };
    return `ที่คุณเลือก: ${show(mine, game)} / ในเกม: ${show(game, mine)}`;
  };
  const linesIn = (label) => plain(label).split(' · ').slice(1).map(optionOf).filter(Boolean);
  const sameLines = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');
  const setIn = (label) => /(?:^| · )เซต ([A-Za-z]+(?: [A-Za-z]+)*)/.exec(plain(label))?.[1] || '';
  // The tip of a cell has several lines. Only the name, the line of options and the set are about the piece itself; the comparison with the worn
  // piece and the set bonus further down have numbers of their own.
  const tipFacts = (tip) => {
    const all = String(tip || '').split('\n').map(plain).filter(Boolean); const end = all.findIndex((line) => line.startsWith('เทียบกับ')); const own = end < 0 ? all : all.slice(0, end);
    const options = own.slice(1).map((line) => line.split(' · ').map(optionOf)).find((parts) => parts.every(Boolean)) || [];
    return { title: titleOf(own[0]), options, set: own.map((line) => /^◆? ?เซต ([A-Za-z]+(?: [A-Za-z]+)*)/.exec(line)?.[1]).find(Boolean) || '' };
  };
  const tipFits = (tip, piece) => { const facts = tipFacts(tip); return facts.title === titleOf(piece.name) && sameLines(facts.options, linesIn(piece.label)) && (!setIn(piece.label) || facts.set === setIn(piece.label)); };
  // What the details or the confirm window show against what was agreed: '' or what differs. lines: their paragraphs; refine: "+0 / +10".
  const differs = (piece, { title, lines, set, refine }) => {
    const shown = lines.map(optionOf).filter(Boolean); const wanted = linesIn(piece.label); const own = setIn(piece.label);
    const upgraded = refine && !/: ?\+0(?!\d)/.test(plain(refine)) ? plain(refine) : '';
    if (titleFits(title, piece.name) && sameLines(shown, wanted) && (!own || squeeze(set).startsWith(squeeze(`เซต${own}`))) && !upgraded) return '';
    return `${sides({ title: plain(piece.name), set: own, lines: wanted }, { title: plain(title), set: setIn(set), lines: shown })}${upgraded ? ` · ▶${upgraded}` : ''}`;
  };
  // Do the amounts the game works out belong to this price? It rounds them, so one Silver either way. fees: "... 2.5% = 15 Silver ... 4% ... = 23 Silver".
  const amountsFit = (price, total, fees) => {
    const [fee, tax] = [...plain(fees).replace(/(\d),(?=\d{3})/g, '$1').matchAll(/(\d+(?:\.\d+)?)%[^=]*= ?(\d+)/g)].map((found) => [Number(found[1]), Number(found[2])]);
    const near = (a, b) => Math.abs(a - b) <= 1;
    return Boolean(fee && tax) && near(fee[1], price * fee[0] / 100) && near(tax[1], price * tax[0] / 100) && near(Number(numbersIn(total)[0]), price - price * tax[0] / 100);
  };
  // "VI Cap" for "+4 VI Cap [Card]": without refine level and card slots.
  const titleOf = (text) => squeeze(plain(text).replace(/^\+\d+ /, '').replace(/\s*\[.*$/, ''));
  // Every number is there, as often as it is needed.
  const hasAll = (text, wanted) => { const left = numbersIn(text); return wanted.every((value) => { const at = left.indexOf(String(value)); if (at < 0) return false; left.splice(at, 1); return true; }); };
  // Letters only: the game puts invisible marks inside words, and a tab may carry a count.
  const letters = (text) => String(text || '').replace(/[^\p{L}\p{M}]/gu, '');
  const squeeze = (text) => plain(text).replace(/\s/g, '');
  return { plain, letters, squeeze, titleOf, titleFits, optionOf, sameLines, sides, linesIn, tipFacts, tipFits, differs, amountsFit, numbersIn, optionsIn, hasAll };
}

// What both page scripts need. Runs in the game page.
function marketPage(opToken, { plain, letters, squeeze, titleOf, titleFits, tipFits, differs, numbersIn }) {
  window.__lumivaraMarketTrialToken = opToken;
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const byId = (id) => document.getElementById(id);
  const visible = (element) => Boolean(element) && !element.closest('[hidden]') && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  const stop = (reason, detail = '') => { throw Object.assign(new Error(reason), { detail }); };
  const check = () => { if (window.__lumivaraMarketTrialToken !== opToken) stop('cancelled'); if (visible(byId('battery-saver'))) stop('save-mode-on'); };
  const waitFor = async (ready, ms) => { const deadline = Date.now() + ms; while (Date.now() < deadline) { check(); if (ready()) return true; await pause(80); } return Boolean(ready()); };
  const market = () => byId('market-window'); const card = () => byId('market-confirm');

  // The tabs are buttons with data-view; each shows its own view.
  const TABS = ['buy', 'sell', 'bid', 'mine'];
  const tab = (key) => market()?.querySelector(`.mk-tabs [data-view="${key}"]`);
  const openTabName = () => TABS.find((key) => tab(key)?.getAttribute('aria-pressed') === 'true' && visible(byId(`market-${key}-view`))) || '';
  const openTab = async (key) => {
    if (openTabName() === key) return true;
    if (!visible(tab(key)) || tab(key).disabled) stop('market-tab-missing', key);
    tab(key).click(); await waitFor(() => openTabName() === key, 3000); await pause(400);
    return openTabName() === key;
  };
  const ownCount = () => { const badge = byId('market-my-count'); return badge ? Number(numbersIn(badge.textContent)[0]) || 0 : null; };

  // The list of the user's own listings fills in after the tab opens: true once it has as many rows as the tab's own number says.
  const ownSettled = async () => {
    const rows = () => [...(byId('market-mine-rows')?.children || [])].filter((row) => row.querySelector('.mk-name b')).length;
    if (ownCount() === null) return false;
    return waitFor(() => rows() === ownCount(), 4000);
  };

  // Filters of the tab "ขาย" that could hide a piece; put back by restoreSell().
  const changed = new Map();
  const setValue = (field, value) => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); field.dispatchEvent(new Event('change', { bubbles: true })); };
  const clearSell = async () => {
    for (const [id, all] of [['market-sell-search', ''], ...['category', 'tier', 'job', 'set'].map((key) => [`market-sell-${key}`, 'all'])]) {
      const field = byId(id); if (!field || field.value === all || (all && ![...field.options].some((option) => option.value === all))) continue;
      changed.set(id, field.value); setValue(field, all); await pause(200);
    }
  };
  const restoreSell = () => { for (const [id, value] of changed) { const field = byId(id); if (field) setValue(field, value); } changed.clear(); };
  const aside = () => byId('market-sell-detail');
  const cells = () => [...(byId('market-bag')?.querySelectorAll('button.mk-cell') || [])].filter(visible);
  const cellTitle = (cell) => titleOf(cell.querySelector('span')?.textContent || cell.textContent);
  // Is this the piece? '' when the details of the sell tab, or the confirm window, show its name, set and exactly its options.
  const paragraphs = (root) => [...(root?.querySelectorAll('p') || [])].filter((node) => !node.matches('.mk-d-set, .mk-d-gap')).map((node) => node.textContent);
  const detailDiffers = (piece) => { const root = aside(); const body = root?.querySelector('.mk-d-body'); return visible(body) ? differs(piece, { title: root.querySelector('h3')?.textContent, lines: paragraphs(body), set: body.querySelector('.mk-d-set')?.textContent, refine: body.querySelector('.mk-d-gap')?.textContent }) : 'ไม่มีรายละเอียด'; };
  const confirmDiffers = (piece) => { const body = byId('market-confirm-detail'); return differs(piece, { title: byId('market-confirm-name')?.textContent, lines: paragraphs(body), set: body?.querySelector('.mk-d-set')?.textContent, refine: body?.querySelector('.mk-d-gap')?.textContent }); };
  // Chooses the piece's cell, which only fills the details. Cells whose tip says it is this piece go first; the details decide.
  // '' when the details show the piece, else what they showed.
  const choosePiece = async (piece) => {
    await waitFor(() => cells().length, 3000);
    const named = cells().filter((cell) => cellTitle(cell) === titleOf(piece.name)).map((cell) => ({ title: cellTitle(cell), tip: cell.dataset.tip, fits: tipFits(cell.dataset.tip, piece) })).sort((a, b) => b.fits - a.fits);
    let last = named.length ? '' : 'ไม่มีช่องชื่อนี้';
    for (const { title, tip } of named.slice(0, 12)) {
      check(); if (!detailDiffers(piece)) return '';
      const cell = cells().find((other) => cellTitle(other) === title && other.dataset.tip === tip); // the list may be drawn again after a click
      if (!cell || cell.disabled) { last = 'กดช่องนี้ไม่ได้'; continue; }
      cell.scrollIntoView({ block: 'nearest' }); cell.click();
      if (await waitFor(() => !detailDiffers(piece), 1500)) { await pause(300); if (!detailDiffers(piece)) return ''; }
      last = detailDiffers(piece);
    }
    return last || 'ไม่ตรงกับชิ้นที่ยืนยัน';
  };
  // "ต่ำสุดบนกระดาน 590" and "ตั้งขายอยู่ 11/100" beside the chosen piece; null when not shown.
  const boardFacts = () => {
    const box = (name) => [...(aside()?.querySelectorAll('.mk-d-stats > div') || [])].find((node) => letters(node.querySelector('small')?.textContent) === name)?.querySelector('b')?.textContent;
    const limit = /(\d+) ?\/ ?(\d+)/.exec(plain(box('ตั้งขายอยู่'))); const lowest = Number(numbersIn(box('ต่ำสุดบนกระดาน'))[0]);
    return { lowest: lowest || null, used: limit ? Number(limit[1]) : null, max: limit ? Number(limit[2]) : null };
  };
  const one = (list) => (list.length === 1 ? list[0] : null);
  const priceField = () => (visible(byId('market-sell-price')) ? byId('market-sell-price') : one([...(aside()?.querySelectorAll('input[type="number"], input[type="text"], input:not([type])') || [])].filter((field) => visible(field) && !/qty|count|amount/i.test(field.id))));
  const submitButton = () => (visible(byId('market-sell-submit')) ? byId('market-sell-submit') : one([...(aside()?.querySelectorAll('button') || [])].filter((button) => visible(button) && /^(ตั้งขาย|ลงขาย|วางขาย)/.test(letters(button.textContent)))));
  // The user's own listings with this name and price.
  const ownRows = (piece) => [...(byId('market-mine-rows')?.children || [])].filter((row) => visible(row) && titleFits(row.querySelector('.mk-name b')?.textContent, piece.name) && numbersIn(row.querySelector('.mk-price')?.textContent)[0] === String(piece.price));

  // The window as it was found: filters and tab as they were, closed when the app opened it.
  const leave = async (ours, before) => {
    if (visible(card())) byId('market-confirm-no')?.click();
    if (!visible(market())) return;
    restoreSell();
    if (before && openTabName() !== before) tab(before)?.click();
    if (ours) document.querySelector('[data-close="market-window"]')?.click();
  };

  // What the window is made of, without what other players or the character are called: text in rows and names is masked, long lists are cut.
  const outline = (roots) => {
    const self = plain(byId('mm-player-name')?.textContent); const lines = [];
    const kind = (node) => `${node.tagName} ${typeof node.className === 'string' ? node.className : ''}`;
    const safe = (text) => { const shown = plain(text).replace(/(ผู้ค้นพบ|ผู้ขาย)[ :·]*[^ ·]+/g, '$1 [name]'); return self ? shown.split(self).join('[name]') : shown; };
    const walk = (node, depth, masked) => {
      if (lines.length >= 500 || depth > 16) return;
      const mask = masked || (/ผู้ค้นพบ|ผู้ขาย/.test(node.textContent) && node.textContent.length < 90) || /row|seller|owner|player|user/i.test(`${node.id} ${typeof node.className === 'string' ? node.className : ''}`);
      const attributes = [...node.attributes].filter(({ name }) => /^(data-|aria-|hidden|disabled|type|role)/.test(name)).map(({ name, value }) => (/^(aria-(pressed|selected|disabled|hidden|current|checked)|hidden|disabled|type|role)$/.test(name) || (!mask && /^[a-z-]{1,16}$/.test(value)) ? `${name}=${value}` : name));
      let own = plain([...node.childNodes].filter((child) => child.nodeType === 3).map((child) => child.nodeValue).join(' ')); if (self) own = own.split(self).join('[name]');
      if (mask) own = own.replace(/[^\d\s.,%+:-]/g, 'x');
      lines.push(`${' '.repeat(depth)}${node.tagName.toLowerCase()}${node.id ? `#${node.id}` : ''}${typeof node.className === 'string' && node.className ? `.${node.className.trim().split(/\s+/).join('.')}` : ''}${attributes.length ? ` [${attributes.join(' ')}]` : ''}${visible(node) ? '' : ' (not shown)'}${own ? ` "${own.slice(0, 80)}"` : ''}${node.classList.contains('mk-cell') && node.dataset.tip ? ` tip="${safe(node.dataset.tip).slice(0, 400)}"` : ''}`);
      const seen = new Map();
      for (const child of node.children) {
        if (/^(svg|img|canvas|script|style)$/i.test(child.tagName)) continue;
        const times = (seen.get(kind(child)) || 0) + 1; seen.set(kind(child), times);
        if (times <= (node.id === 'market-bag' || node.id === 'market-mine-rows' ? 2 : 6)) walk(child, depth + 1, mask);
      }
      for (const [name, times] of seen) if (times > (node.id === 'market-bag' || node.id === 'market-mine-rows' ? 2 : 6)) lines.push(`${' '.repeat(depth + 1)}… of ${times} like ${name.trim()}`);
    };
    const shown = roots.filter(visible); for (const root of shown) walk(root, 0, false);
    if (!shown.length) lines.push(`open windows: ${[...document.querySelectorAll('[id$="-window"]')].filter(visible).map((node) => node.id).join(' ') || '-'}`);
    return lines.join('\n').slice(0, 40_000);
  };
  const marketOutline = () => outline([...['sell', 'mine'].map((key) => byId(`market-${key}-view`)), card()].some(visible) ? [byId('market-range'), byId('market-sell-view'), byId('market-mine-view'), card(), byId('market-toast')] : [market()]);
  return { pause, byId, visible, stop, check, waitFor, market, card, openTab, openTabName, ownCount, ownSettled, clearSell, aside, cells, cellTitle, detailDiffers, confirmDiffers, choosePiece, boardFacts, priceField, submitButton, ownRows, leave, outline, marketOutline };
}
const inPage = (work, token, ...values) => `(${work.toString()})((${marketPage.toString()})(${JSON.stringify(token)}, (${trialTools.toString()})()), (${trialTools.toString()})(), ${values.map((value) => JSON.stringify(value)).join(', ')})`;

// Is the market open? If not, the game's own button opens it. key: that did not do it and the key Z may be sent, because no field has the focus.
function marketOpenScript(token, press) {
  return inPage(async function openMarket({ visible, market, card, check, waitFor, ownCount }, tools, press) {
    let badge = null;
    try {
      check(); badge = ownCount(); // while the window is still closed: tells later whether this number stays true without opening it
      if (visible(card())) return { success: false, reason: 'market-in-use' };
      if (visible(market())) return { success: true, open: true, ours: false, badge: null };
      const button = press ? document.querySelector('button[data-toggle="market-window"]') : null;
      if (button && !button.disabled) button.click();
      if (await waitFor(() => visible(market()), button ? 3000 : press ? 0 : 4000)) return { success: true, open: true, ours: true, badge };
      // Z must reach the game and never a chat box.
      const field = () => { const node = document.activeElement; return Boolean(node) && (/^(INPUT|TEXTAREA|SELECT|IFRAME)$/.test(node.tagName) || node.isContentEditable); };
      if (field()) document.activeElement.blur();
      return { success: true, open: false, key: !field(), badge };
    } catch (cause) { return { success: false, reason: cause?.message || 'market-trial-failed' }; }
  }, token, press === true);
}

// Goes as far as a listing can without one: both tabs, a cell chosen so that the game shows its price form, nothing typed and no button of the
// form pressed. pieces: [{ name, label }] of the bag, unlocked ordinary ones to choose from.
function marketCheckScript(token, { pieces, ours }) {
  return inPage(async function checkMarket(page, tools, pieces, ours) {
    const { byId, visible, market, card, check, stop, openTab, openTabName, ownCount, ownSettled, clearSell, aside, cells, cellTitle, choosePiece, boardFacts, priceField, submitButton, leave, pause, outline, marketOutline } = page; const { plain, titleOf, tipFits } = tools;
    const out = { stage: 'market', found: {}, outline: '' }; const { found } = out; let reason = ''; let detail = ''; let before = ''; const parts = []; let view = null;
    const viewButton = (name) => byId('market-sell-view')?.querySelector(`[data-sell-view="${name}"]`);
    try {
      check(); if (!visible(market())) stop('market-not-opened'); if (visible(card())) stop('market-in-use');
      before = openTabName();
      out.stage = 'sell-tab'; found.sellTab = await openTab('sell'); if (!found.sellTab) stop('market-tab-unsure');
      await clearSell(); await pause(600); check();
      found.cells = cells().length; found.named = pieces.filter((piece) => cells().some((cell) => cellTitle(cell) === titleOf(piece.name))).length;
      found.byTip = pieces.filter((piece) => cells().some((cell) => tipFits(cell.dataset.tip, piece))).length;
      parts.push('== ขาย', outline([byId('market-sell-view')]));
      if (visible(viewButton('stats')) && viewButton('stats').getAttribute('aria-pressed') !== 'true') {
        view = ['grid', 'stats'].find((name) => viewButton(name)?.getAttribute('aria-pressed') === 'true'); viewButton('stats').click(); await pause(700); check();
        parts.push('== ขาย (ดูสเตตัส)', outline([byId('market-bag')]));
        if (view) { viewButton(view).click(); view = null; await pause(500); }
      }
      out.stage = 'piece'; found.chosen = false;
      // A few pieces with different names, which also tells the lowest price on the board for each name.
      const names = new Set(); found.lowest = {}; found.tried = 0; found.fitted = 0;
      for (const piece of pieces) {
        const title = titleOf(piece.name); if (names.has(title)) continue;
        if (names.size >= 6) break;
        names.add(title); found.tried += 1;
        const differs = await choosePiece(piece); if (differs) { found.differs ||= differs.slice(0, 400); continue; }
        found.chosen = true; found.fitted += 1; await pause(500); check();
        const { lowest, used, max } = boardFacts(); if (lowest) found.lowest[plain(aside().querySelector('h3')?.textContent)] = lowest; if (max) Object.assign(found, { used, max });
      }
      const field = priceField(); const submit = submitButton(); found.price = Boolean(field); found.submit = Boolean(submit); found.amounts = Boolean(byId('market-sell-total') && byId('market-sell-fees')); found.confirm = Boolean(byId('market-confirm-yes') && byId('market-confirm-title'));
      found.ids = [field?.id || '', submit?.id || '']; found.problem = plain(byId('market-sell-problem')?.textContent).slice(0, 120);
      parts.push('== ช่องตั้งขาย', outline([aside()]));
      out.stage = 'own-tab'; found.mineTab = await openTab('mine'); await pause(1000); check();
      found.rows = Boolean(byId('market-mine-rows')); found.own = ownCount();
      parts.push('== รายการของฉัน', outline([byId('market-mine-view')]));
    } catch (cause) {
      reason = cause?.message || 'market-trial-failed'; detail = cause?.detail || '';
      try { parts.push(`== ${out.stage}`, marketOutline()); } catch (error) { detail ||= `outline: ${error.message}`; }
    } finally { if (view) viewButton(view)?.click(); await leave(ours, before); }
    out.outline = `${JSON.stringify(found)}\n${parts.join('\n')}`;
    return { success: !reason, reason, detail, ...out };
  }, token, pieces, ours === true);
}
// What a listing needs and the check did not find; empty = it may be tried.
const NEEDS = { sellTab: 'แท็บ "ขายสินค้า"', cells: 'ของในแท็บ "ขายสินค้า"', chosen: 'รายละเอียดของชิ้นที่เลือก', price: 'ช่องใส่ราคา', submit: 'ปุ่มตั้งขาย', amounts: 'ยอดที่จะได้รับและค่าธรรมเนียม', confirm: 'หน้าต่างยืนยัน', mineTab: 'แท็บ "รายการของฉัน"', rows: 'ตาราง "รายการของฉัน"' };
const checkMissing = (found) => Object.keys(NEEDS).filter((key) => !found?.[key]).map((key) => NEEDS[key]);

// The piece's own card in the bag and its button "วางขาย", which opens the market with exactly this piece chosen (the user's way, 2027-01-02).
// The same row of buttons throws away, salvages, refines and forges: only the element .item-market-sell with exactly this label is ever
// pressed, and everything stops when the game asks to confirm throwing away or salvaging. Runs in the game page.
function bagCard({ pause, byId, visible, stop, check, waitFor }, { plain, squeeze, titleFits, optionOf, linesIn }, filters) {
  const bag = () => byId('inventory-window'); const grid = () => bag()?.querySelector('.bag-grid');
  const slotOf = (id) => grid()?.querySelector(`.bag-slot[data-gear-id="${CSS.escape(id)}"]`);
  let opened = false; let category = ''; let saved = null;
  const danger = () => { if ([...document.querySelectorAll('.item-destroy-row, .item-dismantle-row')].some(visible)) stop('card-danger'); };
  // The open card, null when there is none or more than one.
  const body = () => { const found = [...document.querySelectorAll('.item-detail-body')].filter(visible); return found.length === 1 ? found[0] : null; };
  const rootOf = (node) => node.closest('#gear-item-detail') || node.parentElement || node;
  const close = async () => { const node = body(); const button = node && rootOf(node).querySelector('.item-detail-close'); if (visible(button)) { button.click(); await pause(150); } };
  const open = async () => {
    // With one of these windows open, a click on a piece means something else (putting it in storage, selling it, selecting it for salvage).
    if (['storage-window', 'merchant-window'].some((id) => visible(byId(id))) || (visible(bag()) && bag().dataset.pick === 'true')) stop('card-other-window');
    if (!visible(bag())) {
      const button = document.querySelector('button[data-toggle="inventory-window"]'); if (!button || button.disabled) stop('card-not-opened', 'ไม่พบปุ่มกระเป๋า');
      button.click(); opened = true; if (!await waitFor(() => visible(bag()), 6000)) stop('card-not-opened', 'กระเป๋าไม่เปิด');
      await pause(300); if (bag().dataset.pick === 'true') stop('card-other-window');
    }
    if (bag().dataset.category !== 'equipment') { category = bag().dataset.category || 'all'; bag().querySelector('[data-category="equipment"]')?.click(); await pause(300); }
    saved = filters.bag.clear(); await pause(200);
  };
  // Only the rows on screen exist in the page, so the bag is scrolled until the piece shows up.
  const findSlot = async (id) => {
    if (slotOf(id)) return slotOf(id);
    let scroller = null; for (let node = grid(); node && node !== document.body; node = node.parentElement) if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
    if (!scroller) return null;
    for (let top = 0; ; top += Math.max(60, scroller.clientHeight * 0.6)) {
      check(); const end = scroller.scrollHeight - scroller.clientHeight; scroller.scrollTo({ top: Math.min(top, end), behavior: 'instant' }); scroller.dispatchEvent(new Event('scroll'));
      await waitFor(() => slotOf(id), 200); if (slotOf(id)) return slotOf(id);
      if (top >= end) return null;
    }
  };
  const optionIn = (row) => {
    const name = row.querySelector('.ic-name'); const value = plain(name?.querySelector('.ic-value')?.textContent); if (!value) return '';
    const title = [...name.childNodes].filter((node) => !(node.nodeType === 1 && node.matches('.ic-value'))).map((node) => node.textContent).join(' ');
    return optionOf(`${plain(title).replace(/[:+]\s*$/, '')} ${/^[+-]/.test(value) ? '' : '+'}${value}`);
  };
  // '' when the card is this piece's. It may leave something out (the basic values stand elsewhere on it), but show nothing else; the market's own
  // details are compared in full afterwards.
  const differs = (piece) => {
    const node = body(); if (!node) return 'ไม่มีการ์ดของชิ้นนี้';
    const title = plain(node.querySelector('.item-detail-name')?.textContent); if (!titleFits(title, piece.name) && !titleFits(piece.name, title)) return `ชื่อในการ์ด: ${title}`;
    const set = plain(node.querySelector('.item-set-title strong')?.textContent); const own = /(?:^| · )เซต ([A-Za-z]+(?: [A-Za-z]+)*)/.exec(plain(piece.label))?.[1];
    if (set && own && !squeeze(set).includes(squeeze(own))) return `เซตในการ์ด: ${set}`;
    const rows = [...node.querySelectorAll('.item-bonuses .ic-row')]; const left = linesIn(piece.label); if (!rows.length) return 'การ์ดไม่แสดงออฟ';
    for (const row of rows) { const line = optionIn(row); const at = line ? left.indexOf(line) : -1; if (at < 0) return `ออฟในการ์ด: ${plain(row.textContent).slice(0, 60)}`; left.splice(at, 1); }
    return '';
  };
  const sellButton = () => {
    const node = body(); const found = node ? [...rootOf(node).querySelectorAll('.item-market-sell')].filter(visible) : [];
    const note = node && rootOf(node).querySelector('.item-market-sell-note'); if (visible(note)) stop('card-no-sell', plain(note.textContent).slice(0, 120));
    const [button] = found; if (found.length !== 1 || squeeze(button.textContent) !== 'วางขาย') stop('card-no-sell', 'ไม่พบปุ่ม "วางขาย"');
    if (button.disabled || button.getAttribute('aria-disabled') === 'true') stop('card-no-sell', plain(button.dataset.tip || button.title).slice(0, 120));
    return button;
  };
  // Opens the card with one click on the piece (never a second one: two could count as a double click) and presses "วางขาย" once.
  const press = async (piece) => {
    danger(); await close(); await open();
    const slot = await findSlot(piece.id); if (!slot) stop('card-not-opened', 'ไม่พบชิ้นนี้ในกระเป๋า');
    if (slot.dataset.kind !== 'equipment') stop('card-not-opened', 'ชิ้นนี้อยู่ใน Preset');
    danger(); slot.scrollIntoView({ block: 'nearest' }); slot.click();
    if (!await waitFor(() => { danger(); return !differs(piece); }, 2500)) stop(body() ? 'card-differs' : 'card-not-opened', differs(piece));
    sellButton(); await pause(600); check(); danger();
    if (differs(piece)) stop('card-differs', differs(piece));
    sellButton().click();
  };
  // The bag as it was found.
  const leave = async () => {
    await close();
    if (saved) filters.bag.restore(saved);
    if (category && bag()?.dataset.category !== category) bag()?.querySelector(`[data-category="${CSS.escape(category)}"]`)?.click();
    if (opened && visible(bag())) document.querySelector('[data-close="inventory-window"]')?.click();
  };
  return { press, danger, leave };
}
// The card could not be used and nothing was pressed in the market: the piece may be looked for in the market's own list instead.
const CARD_PROBLEM = new Set(['card-other-window', 'card-not-opened', 'card-differs', 'card-no-sell', 'card-no-market']);

// piece: { id, name, label, price }; twins: other bag pieces read exactly the same; ours: the app opened the market; way: 'card' = through the
// piece's own card in the bag, 'search' = looked for by name and options in the market's list, where twins cannot be told apart.
function trialListScript(token, piece, { twins, ours, way = 'search' }) {
  return `(${listOnePiece.toString()})((${marketPage.toString()})(${JSON.stringify(token)}, (${trialTools.toString()})()), (${trialTools.toString()})(), ${[piece, twins === true, ours === true, way === 'card'].map((value) => JSON.stringify(value)).join(', ')}, ${way === 'card' ? `${bagCard.toString()}, (${gameWindowFilters.toString()})()` : 'null, null'})`;
}
async function listOnePiece(page, tools, piece, twins, ours, byCard, bagCard, filters) {
  const { pause, byId, visible, stop, check, waitFor, market, card, openTab, openTabName, ownCount, ownSettled, clearSell, cells, detailDiffers, confirmDiffers, choosePiece, boardFacts, priceField, submitButton, ownRows, leave, marketOutline } = page;
  const { plain, letters, titleOf, linesIn, optionsIn, hasAll, numbersIn, tipFits, amountsFit } = tools;
  const out = { stage: 'market', way: byCard ? 'card' : 'search', pressed: false, gone: false, listed: null, outline: '' }; let before = ''; let reason = ''; let detail = ''; const card2 = byCard ? bagCard(page, tools, filters) : null;
  const toast = () => (visible(byId('market-toast')) ? plain(byId('market-toast').textContent).slice(0, 120) : '');
  const problem = () => (visible(byId('market-sell-problem')) ? plain(byId('market-sell-problem').textContent).slice(0, 120) : '');
  try {
    check();
    if (!linesIn(piece.label).length || !titleOf(piece.name)) stop('piece-unreadable');
    if (twins && !byCard) stop('market-piece-twice');
    if (!visible(market())) stop('market-not-opened');
    if (visible(card())) stop('market-in-use');
    before = openTabName();
    // The user's own listings before, to see one more afterwards. They are only read.
    out.stage = 'own-tab'; if (!await openTab('mine')) stop('market-tab-unsure');
    await pause(900); await ownSettled(); const count = ownCount(); const rows = ownRows(piece).length;
    if (byCard) {
      out.stage = 'card'; if (ours) { document.querySelector('[data-close="market-window"]')?.click(); await waitFor(() => !visible(market()), 2000); }
      await card2.press(piece);
      // The game chooses the piece itself; its details must be those of the piece that was confirmed.
      if (!await waitFor(() => { card2.danger(); return visible(market()) && openTabName() === 'sell' && !detailDiffers(piece); }, 6000)) stop('card-no-market', visible(market()) ? detailDiffers(piece) : 'ตลาดไม่เปิด');
      await pause(500);
    } else {
      out.stage = 'sell-tab'; if (!await openTab('sell')) stop('market-tab-unsure');
      await clearSell();
      out.stage = 'piece'; const unlike = await choosePiece(piece); if (unlike) stop('market-piece-missing', unlike);
    }
    const cellsLike = () => cells().filter((cell) => tipFits(cell.dataset.tip, piece)).length; const cellsBefore = cellsLike();
    await waitFor(() => boardFacts().max, 1500); out.board = boardFacts(); const { used, max } = out.board;
    if (max && used >= max) stop('market-full', `${used}/${max}`);

    out.stage = 'price'; if (!await waitFor(priceField, 3000)) stop('sell-form-missing', problem() || toast());
    const input = priceField(); input.value = String(piece.price); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true })); await pause(300);
    const typed = () => Number(String(priceField()?.value || '').replace(/,/g, ''));
    // The field comes filled with the lowest price on the board, so the game's own sums must be those of this price before anything is pressed.
    const taken = () => typed() === piece.price && amountsFit(piece.price, byId('market-sell-total')?.textContent, byId('market-sell-fees')?.textContent);
    if (!await waitFor(taken, 2500)) stop('market-price-untaken', problem() || `${typed()} · ${plain(byId('market-sell-total')?.textContent)}`);
    const submit = submitButton();
    if (!submit || problem() || submit.disabled || submit.getAttribute('aria-disabled') === 'true') stop('market-refused', problem() || toast());
    if (detailDiffers(piece)) stop('market-piece-unclear', detailDiffers(piece));

    out.stage = 'confirm'; submit.click();
    if (!await waitFor(() => visible(card()), 2500)) stop('market-confirm-missing', problem() || toast());
    // This window is shared with buying, so it must say that it is about selling this piece for this price.
    const agrees = () => {
      const title = letters(byId('market-confirm-title')?.textContent); const yes = letters(byId('market-confirm-yes')?.textContent);
      if (!title.includes('ขาย') || title.includes('ซื้อ') || yes.includes('ซื้อ')) return 'market-confirm-other';
      if ((Number(numbersIn(byId('market-confirm-price')?.textContent).join('')) || 0) !== piece.price) return 'market-price-mismatch';
      if (confirmDiffers(piece)) return 'market-piece-unclear';
      return visible(byId('market-confirm-warn')) && plain(byId('market-confirm-warn').textContent) ? 'market-confirm-warned' : '';
    };
    if (agrees()) stop(agrees(), agrees() === 'market-confirm-warned' ? plain(byId('market-confirm-warn').textContent).slice(0, 120) : confirmDiffers(piece));
    await pause(1200); // the game ignores this button for its first half second
    check(); const yes = byId('market-confirm-yes');
    if (!visible(card()) || agrees() || !visible(yes) || yes.disabled) stop('market-confirm-changed');
    out.stage = 'pressed'; out.pressed = true; yes.click();
    // The app reads the whole bag again afterwards; this is only to know when the game has answered.
    await waitFor(() => !visible(card()), 15_000); out.gone = !visible(card());
    if (!out.gone) stop('market-no-answer', toast());
    await pause(800); const said = problem() || toast(); out.cellGone = cellsBefore ? cellsLike() < cellsBefore : null;
    out.stage = 'read-back'; if (!await openTab('mine')) stop('market-tab-unsure', said);
    // Listed = a row with this name and price, and one more than before.
    const more = () => ownRows(piece).length > rows || (ownRows(piece).length > 0 && count !== null && ownCount() > count);
    if (await waitFor(more, 8000)) out.listed = { price: piece.price, options: ownRows(piece).some((row) => hasAll(`${row.textContent} ${row.dataset.tip || ''}`, optionsIn(piece.label))) };
    else { reason = 'listing-not-found'; detail = said; out.outline = marketOutline(); }
  } catch (cause) {
    reason = cause?.message || 'market-trial-failed'; detail = cause?.detail || '';
    try { out.outline = marketOutline(); } catch (error) { detail ||= `outline: ${error.message}`; }
  } finally {
    if (card2) { try { await card2.leave(); } catch (error) { detail ||= `bag: ${error.message}`; } } // what was listed stays listed even when the bag could not be put back
    await leave(ours, before);
  }
  return { success: !reason, reason, detail, ...out };
}

const TRIAL_STAGES = { market: 'เปิดตลาด', card: 'กด "วางขาย" ที่ของในกระเป๋า', 'sell-tab': 'แท็บ "ขายสินค้า"', piece: 'เลือกของในแท็บ "ขายสินค้า"', 'own-tab': 'แท็บ "รายการของฉัน"', price: 'ใส่ราคา', confirm: 'หน้าต่างยืนยันของเกม', pressed: 'กดยืนยันแล้ว รอเกมตอบ', 'read-back': 'อ่าน "รายการของฉัน"' };
const TRIAL_REASONS = {
  'card-danger': 'เกมเปิดช่องยืนยันทิ้งหรือย่อยของอยู่ แอปจึงหยุดและไม่กดอะไรต่อ', 'card-other-window': 'คลัง ร้านค้า หรือโหมดเลือกหลายชิ้นเปิดค้างอยู่ในเกม', 'card-not-opened': 'เปิดการ์ดของชิ้นนี้ในกระเป๋าไม่ได้', 'card-differs': 'การ์ดในกระเป๋าไม่ตรงกับชิ้นที่ยืนยัน', 'card-no-sell': 'กด "วางขาย" ที่การ์ดไม่ได้', 'card-no-market': 'กด "วางขาย" แล้ว ตลาดไม่ขึ้นชิ้นนี้',
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'market-in-use': 'มีหน้าต่างยืนยันของตลาดเปิดค้างอยู่ ปิดก่อน', 'market-not-opened': 'เปิดตลาดในเกมไม่ได้ ลองกด Z ในเกมเองดูว่าเปิดไหม',
  'market-tab-missing': 'ไม่พบแท็บในหน้าตลาด', 'market-tab-unsure': 'กดแท็บแล้ว แต่ดูไม่ได้ว่าแท็บเปลี่ยนจริงไหม', 'piece-unreadable': 'อ่านออฟของชิ้นนี้ไม่ได้', 'market-piece-missing': 'แอปหาชิ้นนี้ในแท็บ "ขายสินค้า" ไม่เจอ หรือเปิดแล้วรายละเอียดไม่ตรง', 'market-piece-twice': 'ในกระเป๋ามีของเหมือนกันทุกอย่างมากกว่าหนึ่งชิ้น ลงเองในเกมก่อน', 'sell-form-missing': 'เลือกของแล้ว แต่ช่องใส่ราคาไม่ขึ้น',
  'market-confirm-other': 'หน้าต่างยืนยันที่ขึ้นมาไม่ใช่การตั้งขาย', 'market-refused': 'เกมไม่ให้ตั้งขาย', 'market-price-mismatch': 'ราคาในเกมไม่ตรงกับที่ยืนยัน', 'market-price-untaken': 'ใส่ราคาแล้ว แต่ยอดในเกมไม่เปลี่ยนตาม', 'market-full': 'ตั้งขายเต็มจำนวนที่เกมให้แล้ว', 'market-confirm-warned': 'เกมขึ้นคำเตือนในหน้าต่างยืนยัน จึงยกเลิก', 'market-confirm-missing': 'หน้าต่างยืนยันของเกมไม่ขึ้น',
  'market-piece-unclear': 'ยืนยันไม่ได้ว่าหน้าตั้งขายเป็นชิ้นนี้', 'market-confirm-changed': 'หน้าต่างยืนยันเปลี่ยนก่อนกด', 'market-no-answer': 'กดยืนยันไปครั้งเดียวแล้ว แต่เกมไม่ตอบ จึงไม่กดซ้ำ', 'listing-not-found': 'กดยืนยันแล้ว แต่หาไม่เจอใน "รายการของฉัน"',
};

// What to press next, when nothing was listed.
const LATER = 'กดลงขายอีกครั้งได้';
const TELL = 'ไม่ต้องกดซ้ำ ส่งข้อความนี้มาในแชทเพื่อให้แก้แอป';
const TRIAL_NEXT = {
  'card-danger': 'ปิดช่องยืนยันนั้นในเกม (กดยกเลิก) แล้วกดลงขายอีกครั้ง',
  cancelled: LATER, 'save-mode-on': LATER, 'market-in-use': 'ปิดหน้าต่างยืนยันในเกม แล้วกดลงขายอีกครั้ง', 'market-not-opened': 'กด Z ในเกมเองดูว่าตลาดเปิดไหม แล้วลองใหม่', 'bag-changed': 'กด "อ่านกระเป๋าใหม่" แล้วเลือกชิ้นอีกครั้ง',
  'market-piece-twice': 'ปิดหน้าต่างอื่นในเกมแล้วลองใหม่ เลือกชิ้นอื่น หรือลงชิ้นนี้เองในเกม', 'market-refused': 'เลือกชิ้นอื่น หรือดูสาเหตุในเกม', 'market-full': 'ถอนหรือรอให้ขายออกก่อน แล้วกด "ตรวจหน้าตลาดใหม่"', 'market-confirm-warned': 'อ่านคำเตือน ถ้ายังอยากขายให้ลงเองในเกม',
};
// The trouble is this piece's own, nothing was pressed, and the next piece may be tried. Anything else ends the run.
const OWN_PROBLEM = new Set(['bag-changed', 'market-piece-twice', 'market-piece-missing', 'market-refused', 'piece-unreadable']);
const nextStep = (reason) => TRIAL_NEXT[reason] || TELL;

module.exports = { MAX_BATCH, LIST_TIMEOUT_MS, CHECK_TIMEOUT_MS, TRIAL_STAGES, TRIAL_REASONS, nextStep, normalizeTrialPieces, trialProblem, trialTools, inPage, OWN_PROBLEM, CARD_PROBLEM, marketOpenScript, marketCheckScript, checkMissing, trialListScript };
