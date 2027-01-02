import { buildItems, iconFor, loadIcons, onlineSnapshots, statLabel, SET_GROUPS, SLOT_LABEL, SOURCE_LABEL } from './inventory-view.js';
import { setIdOf } from './set-builder-core.mjs';
import { CATEGORIES, IRON_AT_ONCE, isAsked, isIron, isUnsure, markQueue, presetUnknownFor, queueGroup, lockedAsOpen, sortItems } from './triage-core.mjs';
import { createTriageFilter } from './triage-filter.mjs';
import { levelButtons, levelNames, levelOf } from './price-levels.mjs';
import { createSilver } from './triage-silver.mjs';
import { HELD, checkedAt, dropChecked, isHeld, setChecked } from './silver-hold.mjs';
import { ASK_REASONS } from './ask-rules.mjs';
import { createAskList, readAnswers } from './triage-ask.mjs';
import { createTrial } from './triage-trial.mjs';
import { createOdd } from './triage-odd.mjs';
import { createRound, ironOpen } from './triage-round.mjs';
import { createMenu, createPanel, createTicks, el, fmt } from './triage-steps.mjs';

// "จัดของ / ขายของ": every piece in bags and storage sorted into four categories, which the user can change, and sold step by step, one account at
// a time. Sorting never touches the game; only the big button of the step panel does, and it takes exactly the pieces ticked in the list under it.
// What each tab does in the game is in its own file: triage-silver (2), triage-trial (3), triage-round (4) and triage-odd (salvage).
const CATEGORY_LABEL = { keep: 'เก็บ', market: 'ขายตลาด', shop: 'ขาย Silver', salvage: 'ย่อย' };
const ALL = 'all'; // the view with every category together
const ASK = 'ask'; // the view with what is held until the user answers; those pieces are left out of the other categories
const SORTS = [['best', 'ดีสุดก่อน'], ['stats', 'สเตตัสหลักสูงสุด'], ['dear', 'ราคาสูง→ต่ำ'], ['cheap', 'ราคาต่ำ→สูง']];
const CONFIDENCE = { high: 'แม่น', medium: 'พอใช้', low: 'คร่าวๆ' };
const SLOT_FILTERS = [['all', 'ทุกชนิด'], ['head', 'หัวบน'], ['face', 'หัวกลาง'], ['mouth', 'หัวล่าง'], ['armor', 'ลำตัว'], ['garment', 'ผ้าคลุม'], ['shoes', 'รองเท้า'], ['sword', 'อาวุธ'], ['shield', 'มือซ้าย'], ['accessory', 'แหวน'], ['ammo', 'กระสุน']];
const NO_SET = 'none';
const SET_NAME = Object.fromEntries(SET_GROUPS.flatMap(([, , list]) => list));
const SET_RARITY = Object.fromEntries(SET_GROUPS.flatMap(([rarity, , list]) => list.map(([id]) => [id, rarity])));
const PRICE_KEY = 'lumivara-triage-prices';
const SELL_PRICE_KEY = 'lumivara-sell-prices'; // typed on the page "ขายของ" that this one replaced; only read
const IRON_KEY = 'lumivara-triage-iron'; // when the app listed six-line Iron Bastion, until the user asks for more
const LISTED_KEY = 'lumivara-triage-listed'; // when pieces were listed, by group, for the weekly share
const WEEK_MS = 7 * 86_400_000;
const PRICE_SAVED_KEY = 'lumivara-triage-prices-recorded';
const PAGE = 100;

const VIEW_KEY = 'lumivara-triage-view'; // the account and tab that were open
const SIDE_KEY = 'lumivara-triage-side-open';
const OFF_KEY = 'lumivara-triage-off'; // pieces whose tick the user took off
const TABS = [['ask', '1. ตรวจของ', 'ตอบชิ้นที่ไม่มั่นใจ'], ['shop', '2. ขาย Silver', 'ขายร้านให้ที่ว่าง'], ['market', '3. ลงตลาด', 'ลงขายทีละรอบ'], ['mine', '4. ของที่ลงไว้', 'ขายออก / ขายไม่ออก'], ['keep', 'ของที่เก็บ', 'ไม่ต้องทำอะไร']];
const MORE = [['salvage', 'ย่อย'], [ALL, 'ทั้งหมด']];
const ROUND_TEXT = { shop: 'ที่จะขายรอบนี้', market: 'ที่จะลงขายรอบนี้', mine: 'ที่จะเก็บคืนรอบนี้', salvage: 'ที่จะย่อยรอบนี้', odd: 'ที่จะขายรอบนี้' };
const readStore = (key) => { try { const value = JSON.parse(localStorage.getItem(key) || '{}'); return value && typeof value === 'object' ? value : {}; } catch (error) { console.warn(`triage: ${key} is unreadable and starts empty`, error); return {}; } };
const writeStore = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (error) { console.warn(`triage: could not save ${key}`, error); } };

// remote: the web page. It changes categories and prices only; nothing is read or done in the game from there.
// root needs: header .panel-actions, #triage-update, #triage-refresh, #triage-body and #triage-status. Everything else is made here.
export function createTriageView({ api, root, getProfiles, setStatus, remote = false }) {
  const body = root.querySelector('#triage-body'); const buttonsEl = root.querySelector('header .panel-actions');
  const control = (tag, label, options) => { const node = el(tag); node.setAttribute('aria-label', label); if (options) node.replaceChildren(...options.map(([id, text]) => { const option = el('option', '', text); option.value = id; return option; })); return node; };
  const slotSelect = control('select', 'ชนิด', SLOT_FILTERS); const sourceSelect = control('select', 'ที่เก็บ', [['all', 'กระเป๋า + คลัง'], ['bag', 'เฉพาะกระเป๋า'], ['storage', 'เฉพาะคลัง']]); const sortSelect = control('select', 'เรียง', SORTS);
  slotSelect.value = 'all'; sourceSelect.value = 'all'; sortSelect.value = 'best';
  const unsureBox = control('input', 'เฉพาะที่ไม่แน่ใจ'); unsureBox.type = 'checkbox'; const chosenBox = control('input', 'เฉพาะที่ฉันเลือกเอง'); chosenBox.type = 'checkbox';
  const before = readStore(VIEW_KEY);
  let rows = []; let lockedRows = []; let category = TABS.some(([id]) => id === before.tab) && !(remote && before.tab === 'mine') ? before.tab : ASK; let canSave = false; let loading = 0; let busy = false;
  const sets = new Set();
  let account = ''; let picked = remote; // '' = all of them, only for looking; picked: the user has chosen, or the first account was taken
  const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  let prices = {}; // market price typed by the user, by piece
  const readPrices = () => { try { prices = JSON.parse(localStorage.getItem(PRICE_KEY) || '{}') || {}; } catch (error) { console.warn('triage: saved prices unreadable', error); } };
  readPrices();
  let sellPrices = {};
  const readSellPrices = () => { try { sellPrices = JSON.parse(localStorage.getItem(SELL_PRICE_KEY) || '{}') || {}; } catch (error) { console.warn('triage: prices of the old sell page unreadable', error); } };
  readSellPrices();
  let recorded = {}; // prices already written to the history file
  try { recorded = JSON.parse(localStorage.getItem(PRICE_SAVED_KEY) || '{}') || {}; } catch (error) { console.warn('triage: recorded prices unreadable', error); }
  const sellKey = (row) => row.item.key.replace(`${row.item.character}:mcp:`, `${row.item.character}:`);
  const oldPrice = (row) => Number(sellPrices[sellKey(row)]) || 0;
  const priceOf = (row) => Number(prices[row.id]) || oldPrice(row) || row.marketPrice;
  let estimates = new Map(); let market = { sales: 0, updatedAt: 0 }; let staleSales = true; // from the sales list, by the old page's key
  const estimateOf = (row) => estimates.get(sellKey(row)) || {};
  // What a piece is worth on the market, whatever its category; 0 = not known.
  const valueOf = (row) => (row.category === 'market' ? priceOf(row) : Number(prices[row.id]) || oldPrice(row) || row.worth?.price || estimateOf(row).price || 0);
  function listedLately() {
    try { return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(LISTED_KEY) || '{}')).map(([group, times]) => [group, times.filter((at) => at > Date.now() - WEEK_MS)]).filter(([, times]) => times.length)); }
    catch (error) { console.warn('triage: the list of listed pieces is unreadable', error); return {}; }
  }
  let round = null; // every account's listings (triage-round.mjs)
  let hidden = []; // accounts with saved items whose game is not open
  let elsewhere = []; // pieces of the accounts that are not shown now; the market buys no more because an account is offline
  // When the app listed them, since the user last pressed for more. Unreadable counts as full.
  function ironTimes() {
    try { const times = JSON.parse(localStorage.getItem(IRON_KEY) || '[]'); if (Array.isArray(times)) return times; throw new Error('not a list'); }
    catch (error) { console.warn(`triage: ${IRON_KEY} is unreadable, no more Iron Bastion is offered until the user asks for it`, error); return Array(IRON_AT_ONCE).fill(0); }
  }
  // How many of them are still listed: the ones the game's own history shows as sold are off.
  const ironCount = () => ironOpen(ironTimes(), round?.own());
  const saveIron = (times) => { try { localStorage.setItem(IRON_KEY, JSON.stringify(times)); } catch (error) { console.warn(`triage: could not save ${IRON_KEY}, the limit for Iron Bastion may be wrong`, error); } };
  const mark = () => markQueue([...rows, ...elsewhere], Object.fromEntries(Object.entries(listedLately()).map(([group, times]) => [group, times.length])), ironCount());
  function noteListed(done) {
    const listed = listedLately();
    for (const row of done) if (row.category === 'market' && row.auto.armor && !isIron(row)) (listed[queueGroup(setIdOf(row.item), (key) => row.roll.lines[key] || 0, row.roll.count)] ||= []).push(Date.now());
    try { localStorage.setItem(LISTED_KEY, JSON.stringify(listed)); } catch (error) { console.warn('triage: could not note the listed pieces', error); }
    const iron = done.filter((row) => row.category === 'market' && isIron(row)); if (iron.length) saveIron([...ironTimes(), ...iron.map(() => Date.now())]);
  }
  let syncTimes = new Map(); // character -> when its items were synced
  const gone = new Map(); // storage rows sold or salvaged here -> when; hidden until that character is synced again

  // ---- The page: account, tabs, step panel, list ----
  const accountSelect = control('select', 'ตัวละคร'); const accountLabel = el('label', 'ts-account', 'ตัวละคร: '); accountLabel.append(accountSelect); buttonsEl.before(accountLabel);
  const tabsEl = el('div', 'ts-tabs'); tabsEl.setAttribute('role', 'tablist'); tabsEl.setAttribute('aria-label', 'ขั้นตอนจัดของ'); const panelEl = el('section', 'ts-panel'); panelEl.setAttribute('aria-label', 'ขั้นนี้');
  const headEl = el('div', 'ts-head'); const filterEl = el('div', 'ts-filters-on'); const listEl = el('div', 'ts-list'); const layout = el('div', 'ts-layout closed'); const sideEl = el('div', 'ts-side'); layout.append(sideEl, listEl);
  body.append(tabsEl, panelEl, headEl, filterEl, layout);
  const panel = createPanel({ root: panelEl, notice: (text) => setStatus(text) });
  const ticks = createTicks({ saved: { read: () => readStore(OFF_KEY), write: (value) => writeStore(OFF_KEY, value) } });
  // "เพิ่มเติม": the two lists that are no step, and what is rarely needed.
  const moreMenu = createMenu('เพิ่มเติม ▾'); const moreTabs = el('div', 'ts-menu-tabs'); moreMenu.box.append(moreTabs, root.querySelector('#triage-update'), root.querySelector('#triage-refresh'));
  const tabButtons = new Map(TABS.filter(([id]) => !(remote && id === 'mine')).map(([id, label, text]) => {
    const button = el('button', 'ts-tab'); button.type = 'button'; button.setAttribute('role', 'tab'); const count = el('b'); const title = el('span', '', `${label} `); title.append(count); button.append(title, el('small', '', text)); button.addEventListener('click', () => go(id)); tabsEl.append(button); return [id, { button, count }];
  }));
  tabsEl.append(moreMenu.node);
  const go = (id) => { category = id; many = null; moreMenu.close(); writeStore(VIEW_KEY, { account, tab: id }); render(); };
  const details = createTriageFilter({ sets, valueOf, changed: (all) => { if (all) { renderSets(); details.draw(accountRows(), true); } render(); } });
  // The list head: what is ticked on the left, search and filters on the right.
  const allBox = el('input'); allBox.type = 'checkbox'; allBox.setAttribute('aria-label', 'ติ๊กทั้งรอบ'); const headText = el('strong'); const hintEl = el('small');
  const levels = new Set(); const held = new Set(); // held: pieces whose price was typed while a level was on; they stay in the list until it is drawn anew
  const levelMenu = createMenu('ระดับราคา ▾'); const toggle = el('button', 'ts-quiet', 'ตัวกรอง'); toggle.type = 'button'; details.search.placeholder = 'ค้นหา'; const gap = el('span', 'ts-gap');
  headEl.append(allBox, headText, hintEl, gap, details.search, levelMenu.node, toggle);
  const showSide = (open) => { layout.classList.toggle('closed', !open); toggle.setAttribute('aria-pressed', String(open)); }; showSide(localStorage.getItem(SIDE_KEY) === '1');
  toggle.addEventListener('click', () => { const open = layout.classList.contains('closed'); localStorage.setItem(SIDE_KEY, open ? '1' : '0'); showSide(open); });
  const named = (text, node) => { const label = el('label', 'ts-field'); if (node.type === 'checkbox') label.append(node, ` ${text}`); else label.append(el('span', '', text), node); return label; };
  const setsEl = el('div', 'inv-chips'); setsEl.setAttribute('role', 'group'); setsEl.setAttribute('aria-label', 'กรองตามเซต');
  const quiet = (label, press, title = '') => { const node = el('button', 'ts-quiet', label); node.type = 'button'; if (title) node.title = title; node.addEventListener('click', press); return node; };
  const manyButton = quiet('เลือกหลายชิ้นเพื่อย้ายหมวด', () => { many = many ? null : { to: '' }; ticked.clear(); render(); }); const copyButton = quiet('คัดลอกรายการที่แสดง', () => { void copy(); });
  const fields = el('div', 'ts-fields'); fields.append(named('เรียง', sortSelect), named('ชนิด', slotSelect), named('ที่เก็บ', sourceSelect), named('เฉพาะที่ไม่แน่ใจ', unsureBox), named('เฉพาะที่ฉันเลือกเอง', chosenBox), manyButton, copyButton); sideEl.append(fields, details.marks, setsEl, details.panel);

  const levelsOn = () => category === 'market' && levels.size > 0;
  const inLevel = (row) => !levelsOn() || held.has(row.id) || levels.has(levelOf(priceOf(row)));
  const online = () => getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
  const ofAccount = (row) => !account || sameName(row.item.character, account);
  const accountRows = () => rows.filter(ofAccount);
  const inFilters = (row) => (!sets.size || sets.has(setIdOf(row.item) || NO_SET))
    && (slotSelect.value === 'all' || row.item.slot.replace(/\d$/, '') === slotSelect.value)
    && (sourceSelect.value === 'all' || row.item.source === sourceSelect.value)
    && (!unsureBox.checked || isUnsure(row)) && (!chosenBox.checked || row.chosen) && details.matches(row);
  const inScope = (row) => ofAccount(row) && inFilters(row);
  const isOdd = (row) => row.item.refine > 0 || row.item.cards.length > 0;
  const inTab = (row, id = category) => id === ALL || (id === ASK ? isAsked(row) : id === 'odd' ? row.category === 'shop' && !isAsked(row) && isOdd(row) : row.category === id && !isAsked(row));
  const inView = (row) => inTab(row) && inLevel(row) && inScope(row);

  // The account whose pieces are worked on. Only accounts with an open game can be chosen; the others are listed so that they are not missed.
  function renderAccounts() {
    const names = []; for (const name of [...online().map((profile) => profile.characterName), ...rows.map((row) => row.item.character), account]) if (name && !names.some((known) => sameName(known, name))) names.push(name);
    if (!picked && names.length) { picked = true; account = names.find((name) => sameName(name, before.account || '')) || names.find((name) => checkedAt(name)) || names[0]; }
    const option = (value, text, disabled = false) => { const node = el('option', '', text); node.value = value; node.disabled = disabled; return node; };
    accountSelect.replaceChildren(...names.map((name) => option(name, name)), option('', 'ทุกตัว (ดูอย่างเดียว)'), ...(remote ? [] : hidden.filter((name) => !names.some((known) => sameName(known, name))).map((name) => option(name, `${name} (เปิดเกมก่อน)`, true))));
    accountSelect.value = names.find((name) => sameName(name, account)) || ''; accountSelect.disabled = busy;
  }
  accountSelect.addEventListener('change', () => { account = accountSelect.value; many = null; writeStore(VIEW_KEY, { account, tab: category }); render(); });

  // Which filters are on, each with a way to take it off, so a short list is not taken for everything.
  function filtersOn() {
    return [...[...sets].map((id) => ({ label: id === NO_SET ? 'ไม่มีเซต' : SET_NAME[id], clear: () => { sets.delete(id); renderSets(); } })),
      slotSelect.value !== 'all' && { label: SLOT_FILTERS.find(([id]) => id === slotSelect.value)?.[1], clear: () => { slotSelect.value = 'all'; } }, sourceSelect.value !== 'all' && { label: sourceSelect.value === 'bag' ? 'เฉพาะกระเป๋า' : 'เฉพาะคลัง', clear: () => { sourceSelect.value = 'all'; } },
      unsureBox.checked && { label: 'เฉพาะที่ไม่แน่ใจ', clear: () => { unsureBox.checked = false; } }, chosenBox.checked && { label: 'เฉพาะที่ฉันเลือกเอง', clear: () => { chosenBox.checked = false; } }, ...details.active(),
      ...(levelsOn() ? [...levels].map((id) => ({ label: `ราคา ${levelNames(new Set([id]))[0]}`, top: true, clear: () => levels.delete(id) })) : [])].filter(Boolean);
  }
  function renderFilters() {
    const on = filtersOn(); const inside = on.filter((entry) => !entry.top).length; toggle.textContent = inside ? `ตัวกรอง (${fmt(inside)})` : 'ตัวกรอง'; filterEl.hidden = !on.length || category === 'mine'; if (filterEl.hidden) return;
    const chip = ({ label, clear }) => { const node = el('button', 'inv-chip', `${label} ×`); node.type = 'button'; node.disabled = busy; node.setAttribute('aria-label', `เอาตัวกรอง ${label} ออก`); node.addEventListener('click', () => { clear(); render(); }); return node; };
    filterEl.replaceChildren(el('span', '', 'กรองอยู่ ทำเฉพาะของที่ตรง:'), ...on.map(chip), quiet('ล้างตัวกรอง', () => { sets.clear(); slotSelect.value = 'all'; sourceSelect.value = 'all'; unsureBox.checked = false; chosenBox.checked = false; details.clear(); levels.clear(); renderSets(); details.draw(accountRows(), true); render(); }));
  }
  function renderSets() {
    const chip = (id, label, rarity) => { const button = el('button', rarity ? `inv-chip set-chip set-${rarity}` : 'inv-chip', label); button.type = 'button'; button.setAttribute('aria-pressed', String(sets.has(id))); button.addEventListener('click', () => { if (!sets.delete(id)) sets.add(id); button.setAttribute('aria-pressed', String(sets.has(id))); render(); }); return button; };
    setsEl.replaceChildren(...SET_GROUPS.flatMap(([rarity, , list]) => list.map(([id, label]) => chip(id, label, rarity))), chip(NO_SET, 'ไม่มีเซต'));
  }
  function renderTabs() {
    const mine = accountRows(); const count = (id) => (id === 'mine' ? round.count() : mine.filter((row) => inTab(row, id)).length);
    for (const [id, entry] of tabButtons) { const on = id === category || (id === 'shop' && category === 'odd'); entry.button.setAttribute('aria-selected', String(on)); entry.button.tabIndex = on || !tabButtons.has(category) ? 0 : -1; const number = count(id); entry.count.textContent = number === null ? '' : fmt(number); }
    moreTabs.replaceChildren(...MORE.map(([id, label]) => { const button = quiet(`${label} ${fmt(count(id))}`, () => go(id)); button.setAttribute('aria-pressed', String(id === category)); return button; }));
    const open = MORE.find(([id]) => id === category); moreMenu.button.textContent = open ? `${open[1]} ▾` : 'เพิ่มเติม ▾'; moreMenu.node.classList.toggle('on', Boolean(open));
  }
  tabsEl.addEventListener('keydown', (event) => { const ids = [...tabButtons.keys()]; const to = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; const at = ids.indexOf(category); if (!to || at < 0 || !event.target.classList?.contains('ts-tab')) return; event.preventDefault(); const id = ids[(at + to + ids.length) % ids.length]; go(id); tabButtons.get(id).button.focus(); });

  // ---- Moving several pieces to another category. It takes the place of the step panel, so it is never beside a button that sells. ----
  let many = null; const ticked = new Set(); let undo = null; // many: { to }; undo: how to take the last move back
  const changeOf = (row, to) => ({
    id: row.id, choiceId: row.choiceId, character: row.item.character, signature: row.signature, from: row.category, to, auto: row.auto.category, reason: row.auto.reason, unsure: row.auto.unsure,
    price: priceOf(row), suggested: row.marketPrice, item: factsOf(row),
  });
  const labelOf = (id) => (id === ALL ? 'ทั้งหมด' : CATEGORY_LABEL[id] || '');
  const tickedShown = () => rows.filter((row) => ticked.has(row.id) && inView(row));
  // Refined and carded pieces only leave "เก็บ" one at a time.
  const movable = (to) => { const mine = tickedShown().filter((row) => !row.item.locked && (row.category !== to || isUnsure(row))); return to === 'keep' ? mine : mine.filter((row) => !isOdd(row)); };
  function manyModel() {
    const mine = tickedShown(); const list = many.to ? movable(many.to) : []; const unsure = many.to && many.to !== 'keep' ? list.filter(isUnsure).length : 0; const left = mine.length - list.length;
    const select = control('select', 'ย้ายไปหมวด', [['', 'เลือกหมวด'], ...CATEGORIES.map((id) => [id, CATEGORY_LABEL[id]])]); select.value = many.to; select.disabled = busy || !canSave; select.addEventListener('change', () => { many.to = select.value; renderWork(); });
    return { title: 'ย้ายหมวดหลายชิ้น', text: [`ติ๊กของในรายการด้านล่าง · ติ๊กไว้ ${fmt(mine.length)} ชิ้น · ไม่ขายและไม่ขยับของในเกม`, left && many.to ? `ไม่ย้าย ${fmt(left)} ชิ้น (ล็อก ตีบวก ใส่การ์ด หรืออยู่หมวดนั้นแล้ว)` : ''], warn: unsure ? `มีของที่ไม่แน่ใจ ${fmt(unsure)} ชิ้น จะถือว่าคุณยืนยันแล้ว` : '', extra: [named('ย้ายไป', select)],
      main: { label: many.to ? `ย้าย ${fmt(list.length)} ชิ้นไป "${CATEGORY_LABEL[many.to]}"` : 'เลือกหมวดก่อน', disabled: busy || !list.length, press: () => { void moveAll(list, many.to); } }, back: { label: 'ออกจากการเลือกหลายชิ้น', press: () => { many = null; render(); } }, links: [undo && { label: `ย้อนกลับ: ${undo.text}`, disabled: busy, press: () => { void undoAll(); } }] };
  }
  async function moveAll(list, to) {
    if (busy || !list.length) return;
    busy = true; undo = null; renderWork();
    try {
      const result = await api.saveTriageChoice({ many: list.map((row) => changeOf(row, to)) }).catch((error) => { console.warn('triage: moving several pieces failed', error); return null; });
      if (!result?.success || !result.before) { setStatus('ย้ายไม่สำเร็จ ของทุกชิ้นยังอยู่หมวดเดิม'); return; }
      const ids = new Set(list.map((row) => row.id));
      for (const row of new Set([...list, ...rows])) if (ids.has(row.id)) Object.assign(row, { category: to, chosen: true, stale: false, choiceId: row.id });
      ticked.clear(); undo = { before: result.before, text: `ย้าย ${fmt(list.length)} ชิ้นไป "${CATEGORY_LABEL[to]}"` }; setStatus(`ย้าย ${fmt(list.length)} ชิ้นไป "${CATEGORY_LABEL[to]}" แล้ว`);
    } finally { busy = false; render(); }
  }
  async function undoAll() {
    if (busy || !undo) return;
    busy = true; renderWork();
    try {
      const result = await api.saveTriageChoice({ restore: undo.before }).catch((error) => { console.warn('triage: taking the move back failed', error); return null; });
      if (!result?.success) { setStatus('ย้อนกลับไม่สำเร็จ หมวดยังเป็นแบบที่เปลี่ยนล่าสุด'); return; }
      undo = null; await refresh();
    } finally { busy = false; render(); }
  }

  const SAVED = 'บันทึกแล้ว ✓'; const justSaved = new Set(); // pieces whose category was saved since the list was drawn anew
  const factsOf = ({ item, roll }) => ({ name: item.name, slot: item.slot, set: setIdOf(item), tier: item.tier, refine: item.refine, cards: item.cards, twoHand: item.twoHand === true, lines: roll.lines, source: item.source });

  // Keeps every typed price for tuning the suggestions. One that could not be written is tried again at the next refresh.
  async function recordPrices() {
    for (const row of rows) {
      const price = priceOf(row);
      if (price === (recorded[row.id] || row.marketPrice)) continue;
      const result = await api.saveTriagePrice({ id: row.id, character: row.item.character, price, suggested: row.marketPrice, item: factsOf(row) }).catch(() => null);
      if (!result?.success) { setStatus('บันทึกราคาที่ตั้งไว้ลงประวัติไม่สำเร็จ แต่ราคายังใช้ได้'); return; }
      if (prices[row.id]) recorded[row.id] = price; else delete recorded[row.id];
      try { localStorage.setItem(PRICE_SAVED_KEY, JSON.stringify(recorded)); } catch (error) { console.warn('triage: could not mark prices as recorded', error); }
    }
  }

  let recording = Promise.resolve(); // one pass at a time, so no price is written twice
  const keepPrices = () => { recording = recording.then(recordPrices).catch((error) => console.warn('triage: recording prices failed', error)); };

  async function change(row, to, node) {
    // Pressing the current category of an unsure piece confirms it.
    if (row.item.locked) { setStatus(`${row.item.name} ล็อกอยู่ในเกม แอปจะไม่แตะ ถ้าจะขายให้ปลดล็อกในเกมแล้วอ่านกระเป๋าใหม่`); return; }
    if (row.category === to && !isUnsure(row)) return;
    if (busy || row.saving) { setStatus(`ยังไม่ได้เปลี่ยนหมวดของ ${row.item.name} เพราะแอปกำลังทำงานอยู่ รอสักครู่แล้วกดใหม่`); return; }
    row.saving = true;
    const { item } = row;
    undo = null; // taking the group back would also take back this newer change
    const result = await api.saveTriageChoice(changeOf(row, to)).catch(() => null);
    row.saving = false;
    if (!result?.success) { setStatus(`บันทึกหมวดของ ${item.name} ไม่สำเร็จ ยังอยู่หมวดเดิม`); return; }
    const saved = { category: to, chosen: true, stale: false, choiceId: row.id }; justSaved.add(row.id);
    Object.assign(row, saved);
    // The list may have been read again while this was being saved; without this the piece would show its old category.
    const listed = rows.find((entry) => entry.id === row.id);
    if (listed && listed !== row) { Object.assign(listed, saved); render(); return; }
    renderWork();
    // The row stays where it is until the list is drawn again, so a wrong click can be undone on the spot.
    if (node.isConnected) node.replaceWith(renderRow(row, now.pool.some((entry) => entry.id === row.id)));
  }

  // Why it is in this category and what the price rests on.
  function reasonOf(row) {
    const est = estimateOf(row);
    const price = !row.worth && est.price ? `ราคาประเมิน ${fmt(est.low)}–${fmt(est.high)} (${est.samples} ตัวอย่าง ${CONFIDENCE[est.confidence] || ''} ${new Date(market.updatedAt).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })})` : '';
    const asked = row.chosen ? '' : row.answered ? 'ตามคำตอบของกลุ่มที่คุณตอบไว้' : isAsked(row) && row.ask ? `ถามก่อน: ${row.ask.reasons.map((id) => ASK_REASONS[id]).join(', ')}` : '';
    return [row.stale && !asked.includes(ASK_REASONS.stale) ? 'ของเปลี่ยนไปหลังจากที่คุณเลือกหมวดไว้' : '', asked, row.auto.reason, price].filter(Boolean).join(' · ');
  }

  // ---- The list ----
  const statText = (row) => Object.entries(row.item.stats).map(([key, value]) => `${statLabel(key, false)} ${value}${key.endsWith('%') ? '%' : ''}`).join(' ');
  // The tick of a row. In a list that only shows, or for a piece this step cannot take, there is none.
  function tickOf(entry, name, can) {
    const box = el('input'); box.type = 'checkbox'; box.setAttribute('aria-label', `ติ๊ก ${name}`); const byHand = many && entry.item;
    if (!byHand && !can) { box.disabled = true; box.className = 'none'; box.title = (entry.item && now.whyNot?.(entry)) || 'ยังทำในขั้นนี้ไม่ได้'; return box; }
    box.checked = byHand ? ticked.has(entry.id) : ticks.isOn(entry); box.disabled = busy;
    box.addEventListener('change', () => {
      if (byHand) { if (box.checked) ticked.add(entry.id); else ticked.delete(entry.id); renderWork(); return; }
      if (!ticks.set(entry, box.checked, now.chosen)) { box.checked = false; setStatus(`รอบนี้ไม่เกิน ${fmt(now.limit)} ชิ้น เอาติ๊กชิ้นอื่นออกก่อน`); return; }
      if (now.limit === 1) render(true); else renderWork();
    });
    return box;
  }
  function priceInput({ value, label, store }) {
    const input = el('input', 'triage-price'); input.type = 'number'; input.min = '1'; input.step = '500'; input.value = String(value); input.disabled = busy; input.setAttribute('aria-label', label); let timer = 0;
    const keep = () => { clearTimeout(timer); store(input.value, input); };
    input.addEventListener('change', keep);
    // Also a moment after the last key, so a price is not lost when the page closes before the field is left. An empty field waits.
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { if (Number(input.value) >= 1) keep(); }, 900); });
    return input;
  }
  function storePrice(row, text, input) {
    const value = Math.round(Number(text) || 0); if (levelsOn()) held.add(row.id);
    readPrices(); // another computer or the web page may have changed other pieces meanwhile
    // The suggested price is only written down when a price of the old page would come back otherwise.
    if (value > 0 && (value !== row.marketPrice || oldPrice(row))) prices[row.id] = value; else if (oldPrice(row)) prices[row.id] = row.marketPrice; else delete prices[row.id];
    let kept = true; try { localStorage.setItem(PRICE_KEY, JSON.stringify(prices)); } catch (error) { kept = false; console.warn('triage: could not save prices', error); setStatus(`บันทึกราคาของ ${row.item.name} ไม่สำเร็จ ถ้าเปิดแอปใหม่ราคานี้จะหาย`); }
    if (Number(input.value) !== priceOf(row)) input.value = String(priceOf(row)); if (kept) { input.nextElementSibling.textContent = SAVED; input.nextElementSibling.classList.add('saved'); } renderWork(); keepPrices();
  }
  // A line that is no piece of the list: a listing on the market, or a piece just taken out of storage.
  function renderLine({ entry = null, title, text, place, price = '', note = '', tag = '', bad = false, good = false, input = null }) {
    const node = el('div', 'ts-row line'); const what = el('div', 'ts-what'); const first = el('div'); first.append(el('b', '', title)); if (tag) first.append(el('span', `triage-tag ${bad ? 'unsure' : good ? 'now' : 'wait'}`, tag)); what.append(first, el('small', '', text));
    const cost = el('div', 'ts-price'); cost.append(input ? priceInput(input) : el('b', '', price), el('small', '', note)); cost.title = note;
    node.append(entry ? tickOf(entry, title, true) : el('span'), el('span'), what, el('div', 'ts-place', place), cost, el('span')); return node;
  }
  function renderRow(row, can = false) {
    const { item, roll } = row; const node = el('div', 'ts-row'); node.classList.toggle('moved', category !== ALL && !inTab(row)); node.title = [item.name, reasonOf(row)].filter(Boolean).join(' · ');
    const thumb = el('div', 'sell-icon'); const src = iconFor(item); if (src) { const img = el('img'); img.src = src; img.alt = ''; thumb.append(img); } else thumb.textContent = item.slot.slice(0, 2).toUpperCase();
    const set = setIdOf(item); const first = el('div'); first.append(el('b', `set-title set-${SET_RARITY[set] || 'none'}`, SET_NAME[set] || item.setName || item.name), el('span', '', `${SLOT_LABEL[item.slot] || item.slot} · ${roll.count} ออฟ`));
    const tag = (kind, text) => first.append(el('span', `triage-tag ${kind}`, text));
    if (isUnsure(row)) tag('unsure', isAsked(row) ? 'ถามก่อน' : 'ไม่แน่ใจ'); if (isHeld(row)) tag('unsure', HELD); if (item.locked || row.lockedInGame) tag('wait', 'ล็อกในเกม'); const mark = !many && now.markOf?.(row); if (mark) tag('unsure', `ไม่ติ๊กให้ · ${mark}`);
    if (row.queue === 'wait' && row.auto.armor) tag('wait', isIron(row) ? `Iron ครั้งละ ${IRON_AT_ONCE}` : row.worth?.flooded ? 'ตลาดล้น' : 'รอคิว');
    if (justSaved.has(row.id)) tag('saved', `${inTab(row) ? '' : `ย้ายไป ${CATEGORY_LABEL[row.category]} `}${SAVED}`); else if (row.chosen && row.category !== row.auto.category) tag('wait', `คุณย้ายจาก${CATEGORY_LABEL[row.auto.category]}`); if (can && ticks.wasOff(row)) tag('wait', 'คุณเอาติ๊กออก');
    const stats = el('small', 'triage-stats'); for (const [key, value] of Object.entries(item.stats)) stats.append(el('span', `sell-stat${item.topKeys.has(key) ? ' top' : roll.mains.includes(key) ? ' main' : ''}`, `${statLabel(key, false)} ${value}${key.endsWith('%') ? '%' : ''}`));
    const what = el('div', 'ts-what'); what.append(first, stats); const place = el('div', 'ts-place', SOURCE_LABEL[item.source] || ''); place.append(el('small', '', account ? item.name : item.character)); const price = el('div', 'ts-price');
    if (row.category === 'market') price.append(priceInput({ value: priceOf(row), label: `ราคาตั้งขายของ ${item.name}`, store: (text, input) => storePrice(row, text, input) }), el('small', '', now.note?.(row) || (!priceOf(row) ? 'ใส่ราคาเอง' : priceOf(row) === row.marketPrice ? 'ราคาแนะนำ' : `แนะนำ ${fmt(row.marketPrice)}`)));
    else { const value = valueOf(row); if (row.category === 'shop') price.append(el('b', '', `${fmt(row.shopPrice)} Silver`)); price.append(el('small', '', value ? `ตลาดราว ${fmt(value)}` : 'ไม่มีราคาเทียบ')); }
    price.lastChild.title = price.lastChild.textContent;
    const move = control('select', `ย้ายหมวดของ ${item.name}`, [['', 'ย้ายหมวด'], ...CATEGORIES.map((id) => [id, row.category === id ? (isUnsure(row) ? `ยืนยัน${CATEGORY_LABEL[id]}` : `${CATEGORY_LABEL[id]} (อยู่แล้ว)`) : CATEGORY_LABEL[id]])]); move.className = 'ts-move'; move.value = ''; move.disabled = !canSave || busy || item.locked || row.lockedInGame === true;
    move.addEventListener('change', () => { const to = move.value; move.value = ''; if (to) void change(row, to, node); });
    node.append(tickOf(row, item.name, can), thumb, what, place, price, move); return node;
  }
  const renderEntry = (entry, can) => (entry.item ? renderRow(entry, can) : entry.piece ? renderLine({ entry, title: entry.piece.name, text: entry.piece.text, place: entry.piece.place || 'กระเป๋า (ถอนมาแล้ว)', price: entry.piece.price ?? `${fmt(entry.piece.worth)} Silver`, tag: entry.piece.tag || '' }) : entry.own ? renderLine({ entry, ...round.rowOf(entry) }) : renderLine(entry));

  const ORDER = { stats: (a, b) => b.roll.best - a.roll.best || b.roll.second - a.roll.second || b.roll.count - a.roll.count, dear: (a, b) => valueOf(b) - valueOf(a), cheap: (a, b) => valueOf(a) - valueOf(b) };
  const inOrder = (list) => (ORDER[sortSelect.value] ? list.sort(ORDER[sortSelect.value]) : list); // rows are best first already

  // What the open tab can take now and what is ticked of it. Filters narrow it, so nothing is ticked that is not in the list.
  let now = { top: [], chosen: [], pool: [], limit: 0, lines: null }; let restOpen = false;
  const current = () => (remote || !account ? (category === 'mine' && !remote ? round : null) : { shop: silver, market: trial, mine: round, salvage: odd, odd }[category] || null);
  function takeStock() {
    const work = current()?.work() || { tag: '', list: [], limit: 0, auto: () => false, show: [] }; const pool = many ? [] : work.list.filter((entry) => !entry.item || (inFilters(entry) && inLevel(entry)));
    now = { ...work, pool, ...ticks.draw(pool, { key: `${category}|${account}\n${work.tag}|${filtersOn().map((entry) => entry.label).join('|')}`, limit: work.limit, auto: work.auto }) };
  }
  function model() {
    if (many) return manyModel();
    const mine = accountRows().filter((row) => inTab(row));
    if (category === ASK) { const groups = asks.count(); return groups ? { title: `ขั้นนี้: ตอบของที่ไม่มั่นใจ เหลือ ${fmt(groups)} กลุ่ม`, text: [`${fmt(mine.length)} ชิ้น พักไว้จนกว่าคุณจะตอบ · หนึ่งคำตอบใช้กับทั้งกลุ่ม ทุกตัวที่เปิดเกมอยู่ และของแบบเดียวกันที่เข้ามาทีหลัง`, 'ตอบแล้วแอปย้ายหมวดให้เอง ยังไม่มีอะไรขยับในเกม'] } : { title: mine.length ? 'ไม่มีกลุ่มที่ตรงกับตัวกรอง' : 'ตอบครบแล้ว', text: mine.length ? `ยังมี ${fmt(mine.length)} ชิ้นที่รอคำตอบ ล้างตัวกรองเพื่อดู` : 'ขั้นต่อไปคือขายของ Silver ให้มีที่ว่าง', main: mine.length || remote ? null : { label: 'ไปที่ 2. ขาย Silver', press: () => go('shop') } }; }
    if (category === 'keep') return { title: 'ของที่เก็บ ไม่ต้องทำอะไร', text: `${fmt(mine.length)} ชิ้น แอปไม่ขายและไม่ย่อยของในหมวดนี้ · ถ้าจะขายชิ้นไหน กด "ย้ายหมวด" ที่ชิ้นนั้น` };
    if (category === ALL) return { title: 'ทุกหมวดรวมกัน', text: `${fmt(mine.length)} ชิ้น ดูและย้ายหมวดได้ · ขายหรือลงตลาดที่แท็บ 2 และ 3` };
    if (remote) return { title: labelOf(category), text: `${fmt(mine.length)} ชิ้น · เปลี่ยนหมวดกับราคาได้ที่นี่ การขายทำในแอป` };
    const engine = current(); return engine ? engine.view(now.chosen) : { title: 'เลือกตัวละครก่อน', text: `ทำได้ทีละตัว เลือกที่ "ตัวละคร" ด้านบนขวา · รวมทุกตัว ${fmt(mine.length)} ชิ้น` };
  }
  // One job at a time: while it runs only its own stop button can be pressed, whatever tab is open.
  const whileBusy = (next) => (!busy || many ? next : { ...next, warn: current()?.working?.() ? next.warn : 'แอปกำลังทำงานในแท็บอื่น รอให้เสร็จก่อน', main: next.main && { ...next.main, disabled: next.main.disabled || !next.main.stop }, back: null, links: [] });
  // Everything but the rows: after a tick, a price or a moved piece.
  function renderWork() {
    mark(); renderAccounts(); if (category === 'shop' && !remote) silver.use(account); trial.use(account); round.use(account); if (['salvage', 'odd'].includes(category)) odd.use(account, category === 'odd' ? 'shop' : 'salvage'); if (category === 'mine' && !remote) void trial.load();
    takeStock(); renderTabs(); details.drawMarks(accountRows()); renderFilters(); panel(whileBusy(model()));
    const plain = many || !now.pool.length; const shown = category === 'mine' ? (now.lines || []).length : rows.filter(inView).length; const on = many ? tickedShown().length : now.chosen.length;
    headText.textContent = category === ASK ? 'กลุ่มที่รอคำตอบ' : !many && now.only ? (now.pool.length ? `${fmt(on)} จาก ${fmt(now.of)} ชิ้น${now.head}` : `${fmt(now.of)} ชิ้น${now.head}`) : many ? `ติ๊กไว้ ${fmt(on)} จาก ${fmt(shown)} ชิ้น` : plain ? `ในรายการ ${fmt(shown)} ชิ้น` : `${fmt(on)} ชิ้น${now.head || ROUND_TEXT[category]}`;
    hintEl.textContent = plain && !now.only ? '' : now.hint ? now.hint : ['market', 'mine'].includes(category) ? 'ทำเฉพาะชิ้นที่ติ๊ก' : category === 'salvage' ? 'ย่อยเฉพาะชิ้นที่ติ๊ก' : 'เอาติ๊กออก = ไม่ขายชิ้นนั้น';
    allBox.hidden = category === ASK || (!many && !now.pool.length); allBox.disabled = busy; allBox.checked = on > 0; allBox.indeterminate = many ? on > 0 && on < shown : on > 0 && on < now.top.length;
    details.search.hidden = category === 'mine'; toggle.hidden = category === 'mine'; layout.classList.toggle('nofilter', category === 'mine'); manyButton.disabled = busy || !canSave || category === ASK; manyButton.textContent = many ? 'เลิกเลือกหลายชิ้น' : 'เลือกหลายชิ้นเพื่อย้ายหมวด';
    levelMenu.node.hidden = category !== 'market'; if (category === 'market') { levelMenu.button.textContent = levels.size ? `ระดับราคา (${fmt(levels.size)}) ▾` : 'ระดับราคา ▾'; levelMenu.box.replaceChildren(...levelButtons({ on: levels, prices: rows.filter((row) => inTab(row) && inScope(row)).map(priceOf), disabled: busy, changed: () => render() })); }
  }
  allBox.addEventListener('change', () => { if (many) { ticked.clear(); if (allBox.checked) for (const row of rows) if (inView(row)) ticked.add(row.id); } else ticks.all(allBox.checked, now.top); render(true); });

  // There are thousands of pieces, so they are drawn a page at a time. The round on top, the rest folded under it.
  let pages = 1;
  function render(stay = false) {
    if (!stay) { held.clear(); justSaved.clear(); pages = 1; restOpen = false; }
    renderWork(); details.draw(accountRows()); const at = stay ? listEl.scrollTop : 0; listEl.classList.toggle('look', !many && !now.pool.length);
    if (category === ASK) { asks.draw(listEl); listEl.scrollTop = at; return; }
    const can = new Set(now.pool.map((entry) => entry.id)); const top = many ? [] : [...now.top, ...(now.only ? now.pool.filter((entry) => !now.top.includes(entry)) : []), ...(now.show || []).filter((row) => inFilters(row))]; const used = new Set(top.map((entry) => entry.id));
    const rest = now.only && !many ? [] : category === 'mine' ? [...now.pool, ...(now.lines || [])].filter((entry) => !used.has(entry.id)) : [...now.pool.filter((entry) => entry.item && !rows.includes(entry) && !used.has(entry.id)), ...inOrder(rows.filter((row) => inView(row) && !used.has(row.id)))];
    const nodes = []; let room = now.whole ? Infinity : pages * PAGE; const put = (list) => { for (const entry of list.slice(0, room)) nodes.push(renderEntry(entry, can.has(entry.id))); const left = Math.max(0, list.length - room); room = Math.max(0, room - list.length); return left; };
    let left = put(top); const folded = top.length > 0 && rest.length > 0;
    if (folded) { const fold = quiet(`${restOpen ? '▾' : '▸'} ที่เหลือ ${fmt(rest.length)} ชิ้น`, () => { restOpen = !restOpen; render(true); }); fold.classList.add('ts-rest'); fold.setAttribute('aria-expanded', String(restOpen)); if (!left) nodes.push(fold); }
    if (!left && (!folded || restOpen)) left = put(rest);
    if (left) nodes.push(quiet(`แสดงเพิ่ม (เหลือ ${fmt(left)})`, () => { pages += 1; render(true); }));
    if (!top.length && !rest.length) nodes.push(el('p', 'settings-status', category === 'mine' ? '' : rows.length ? 'ไม่มีของในหมวดนี้ตามตัวกรอง' : 'ยังไม่มีข้อมูลอุปกรณ์ ไปกดซิงก์ที่หน้าคลังอุปกรณ์ก่อน'));
    listEl.replaceChildren(...nodes); listEl.scrollTop = at;
  }

  // False when the list or the user's own choices could not be read; nothing may be sold on such a list.
  async function refresh({ stay = false } = {}) {
    const turn = ++loading;
    setStatus('กำลังคัดของ…'); readPrices(); readSellPrices();
    try {
      const synced = await api.listInventory(); const snapshots = onlineSnapshots(synced, getProfiles()); const offline = synced.filter((snapshot) => !snapshots.includes(snapshot)); hidden = offline.filter((snapshot) => snapshot.gear?.length).map((snapshot) => snapshot.characterName);
      const presetUnknown = presetUnknownFor(snapshots);
      const items = buildItems(snapshots); for (const snapshot of snapshots) items.push(...(silver?.extras(snapshot.characterName, snapshot.syncedAt || 0) || []));
      try { await loadIcons(api, items); } catch { /* icons are optional */ }
      // Read last: loading icons takes a while, and a category changed meanwhile must not go back to the old one.
      const saved = await api.getTriageChoices();
      if (turn !== loading) return false;
      const sorted = sortItems(items, { choices: saved.choices, presetUnknown, answers: readAnswers() }); lockedRows = lockedAsOpen(items, { choices: saved.choices, presetUnknown, answers: readAnswers() });
      elsewhere = sortItems(buildItems(offline), { choices: saved.choices, presetUnknown: presetUnknownFor(offline), answers: readAnswers() });
      const syncedAt = new Map(snapshots.map((snapshot) => [snapshot.characterName.toLowerCase(), snapshot.syncedAt || 0]));
      syncTimes = syncedAt;
      const before = new Map(rows.map((row) => [row.id, row.signature]));
      rows = sorted.filter((row) => !(row.item.source === 'storage' && gone.get(row.id) > (syncedAt.get(row.item.character.toLowerCase()) || 0))); canSave = saved.success === true;
      // After a sync the same id can be another piece (pieces without a serial are numbered), so a tick or a match in storage holds only for the same one.
      const now = new Map(rows.map((row) => [row.id, row.signature])); const moved = (id) => !now.has(id) || (before.has(id) && before.get(id) !== now.get(id));
      for (const id of ticked) if (moved(id)) ticked.delete(id);
      const notes = [`${fmt(rows.length)} ชิ้นจาก ${snapshots.length} ตัวละคร ไม่รวม Preset และของที่สวม · ${remote ? 'เปลี่ยนหมวดกับราคาได้ แล้วแอปรับไปใช้เอง' : 'ของในเกมจะขยับเมื่อกดยืนยันเท่านั้น'}`];
      if (presetUnknown.length) notes.push(`⚠ ยังแยก Preset ไม่ได้: ${presetUnknown.join(', ')} (เปิดเกมแล้วซิงก์ใหม่)`);
      if (!canSave) notes.push('⚠ อ่านหมวดที่เคยเปลี่ยนไว้ไม่ได้ จึงปิดปุ่มเปลี่ยนหมวดไว้ก่อน');
      setStatus(notes.join(' · ')); render(stay); keepPrices(); void loadEstimates(turn);
      return canSave;
    } catch (error) {
      if (turn !== loading) return false;
      console.warn('triage: refresh failed', error); setStatus('คัดของไม่สำเร็จ ลองกดคัดใหม่ใน "เพิ่มเติม"');
      return false;
    }
  }

  // The estimates of the old sell page: every piece against the sales list. They come after the list, which does not need them.
  // Working them out keeps the app busy for about a second, so it is done again only for pieces or sales that are new.
  async function loadEstimates(turn) {
    if (!staleSales && rows.every((row) => !row.item.key.includes(':mcp:') || estimates.has(sellKey(row)))) return;
    try {
      const result = await api.getSellList({ sources: ['bag', 'storage'] }); if (turn !== loading) return;
      staleSales = false; market = result; estimates = new Map((result.items || []).map((item) => [item.key, item.estimate || {}]));
      // Not while something is typed or waiting for a second press.
      if (!busy && !many && !current()?.asking?.() && !root.contains(document.activeElement?.closest?.('input[type="number"]'))) render(true);
    } catch (error) { console.warn('triage: estimates unavailable', error); }
  }

  const updateButton = root.querySelector('#triage-update'); updateButton.hidden = remote;
  updateButton.addEventListener('click', async () => {
    updateButton.disabled = true; let message = '';
    const off = api.onMarketHistoryProgress?.((progress) => setStatus(`กำลังดึงประวัติขาย… ${progress.pages} หน้า · ${progress.sales} รายการ`));
    setStatus('กำลังดึงประวัติขาย…');
    try {
      const result = await api.updateMarketHistory();
      if (!result?.success) message = `ดึงประวัติไม่สำเร็จ: ${result?.reason || 'ไม่ทราบสาเหตุ'}`; else { staleSales = true; await refresh(); }
    } finally { off?.(); updateButton.disabled = false; if (message) setStatus(message); }
  });
  async function copy() {
    const ticks = many ? tickedShown() : []; const list = ticks.length ? ticks : rows.filter(inView); const text = list.map((row) => `${row.item.character}\t${row.item.name}\t${sellKey(row).slice(row.item.character.length + 1)}\t${valueOf(row)}`);
    try { await navigator.clipboard.writeText(text.join('\n')); setStatus(`คัดลอก ${fmt(text.length)} รายการแล้ว`); } catch (error) { console.warn('triage: copy failed', error); setStatus('คัดลอกไม่สำเร็จ'); }
  }
  for (const input of [sortSelect, slotSelect, sourceSelect, unsureBox, chosenBox]) input.addEventListener('change', () => render());

  // ---- What the steps do in the game ----
  const markGone = (list) => { for (const row of list) gone.set(row.id, Date.now()); }; const typedPrice = (row) => Number(prices[row.id]) || oldPrice(row); const setName = (row) => SET_NAME[setIdOf(row.item)] || row.item.setName;
  const shared = { rows: () => rows, busy: () => busy, setBusy: (on) => { busy = on; }, refresh: () => refresh({ stay: true }), render: () => render(true), statText, setStatus, factsOf, buildItems, markGone, go, priceOf, typedPrice, setName, ironListed: ironCount };
  const trial = createTrial({ api, getProfiles, hooks: { ...shared, lockedRows: () => lockedRows, noteListed, moreIron: () => saveIron([]), tookOut: markGone, tookOwn: (own) => round.took(own), plan: () => round.plan() } });
  round = createRound({ api, getProfiles, hooks: { ...shared, changeOf, trialNow: () => trial.now() } });
  const odd = createOdd({ api, getProfiles, hooks: shared });
  const silver = createSilver({ api, getProfiles, hooks: { ...shared, syncedAt: (name) => syncTimes.get(String(name).toLowerCase()) || 0, wasOff: (row) => ticks.wasOff(row),
    check: (on) => { if (!(on ? setChecked(account, rows) : dropChecked(account))) setStatus('บันทึกไม่สำเร็จ ถ้าเปิดแอปใหม่ต้องกดอีกครั้ง'); render(true); } } });
  // Prices typed for a whole group go where the ones typed for a single piece are.
  const changePrices = (edit) => { readPrices(); edit(); try { localStorage.setItem(PRICE_KEY, JSON.stringify(prices)); } catch (error) { console.warn('triage: could not save prices', error); } };
  const asks = createAskList({ api, hooks: { ...shared, inScope, canSave: () => canSave, changeOf, renderRow: (row) => renderRow(row),
    setPrices: (ids, price) => changePrices(() => { for (const id of ids) prices[id] = price; }), clearPrices: (ids, price) => changePrices(() => { for (const id of ids) if (prices[id] === price) delete prices[id]; }) } });
  renderSets(); root.addEventListener('close', () => silver.leave());
  return {
    refresh, state: () => (busy ? 'busy' : many || (current()?.asking?.() && category !== 'shop') ? 'asking' : ''),
    // Esc closes the innermost open thing first.
    closeInner() { if (moreMenu.close() || levelMenu.close()) return true; if (busy) return false; if (many) { many = null; render(true); return true; } if (!current()?.asking?.()) return false; current().cancel(); return true; },
  };
}
