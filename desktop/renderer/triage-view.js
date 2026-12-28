import { buildItems, iconFor, loadIcons, onlineSnapshots, statLabel, SET_GROUPS, SLOT_LABEL, SOURCE_LABEL } from './inventory-view.js';
import { setIdOf } from './set-builder-core.mjs';
import { CATEGORIES, isReady, isUnsure, presetUnknownFor, sortItems } from './triage-core.mjs';
import { firstPicks, matchStored, picked, planNodes } from './triage-plan.mjs';
import { createTriageFilter } from './triage-filter.mjs';

// "จัดของ": every piece in bags and storage sorted into four categories, which the user can change.
// Sorting never touches the game. Only "ยืนยันทำ" and the test button do, and only with the pieces listed in the confirm box.
// "ที่เก็บ" decides where the work happens: storage is one account at a time and is read in the game first.
const CATEGORY_LABEL = { keep: 'เก็บ', market: 'ขายตลาด', shop: 'ขาย Silver', salvage: 'ย่อย' };
const SLOT_FILTERS = [['all', 'ทุกชนิด'], ['head', 'หัวบน'], ['face', 'หัวกลาง'], ['mouth', 'หัวล่าง'], ['armor', 'ลำตัว'], ['garment', 'ผ้าคลุม'], ['shoes', 'รองเท้า'], ['sword', 'อาวุธ'], ['shield', 'มือซ้าย'], ['accessory', 'แหวน'], ['ammo', 'กระสุน']];
const NO_SET = 'none';
const SET_NAME = Object.fromEntries(SET_GROUPS.flatMap(([, , list]) => list));
const SET_RARITY = Object.fromEntries(SET_GROUPS.flatMap(([rarity, , list]) => list.map(([id]) => [id, rarity])));
const PRICE_KEY = 'lumivara-triage-prices';
const PRICE_SAVED_KEY = 'lumivara-triage-prices-recorded';
const PAGE = 100;

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');

// remote: the web page. It changes categories and prices only; nothing is read or done in the game from there.
export function createTriageView({ api, root, getProfiles, setStatus, remote = false }) {
  const listEl = root.querySelector('#triage-list');
  const summaryEl = root.querySelector('#triage-summary');
  const tabsEl = root.querySelector('#triage-tabs');
  const setsEl = root.querySelector('#triage-sets');
  const slotSelect = root.querySelector('#triage-slot');
  const sourceSelect = root.querySelector('#triage-source');
  const unsureBox = root.querySelector('#triage-unsure');
  const chosenBox = root.querySelector('#triage-chosen');
  let rows = []; let category = 'keep'; let canSave = false; let loading = 0;
  const sets = new Set();
  // One account at a time: '' = all of them, otherwise the character's name. It limits the list, the bag reading and what is confirmed.
  let account = '';
  const accountsEl = el('div', 'inv-chips'); accountsEl.setAttribute('role', 'group'); accountsEl.setAttribute('aria-label', 'เลือกตัวละคร'); accountsEl.style.flexBasis = '100%';
  tabsEl.before(accountsEl);
  const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const runEl = root.querySelector('#triage-run');
  const readButton = root.querySelector('#triage-read'); readButton.hidden = remote;
  let prices = {}; // market price typed by the user, by piece
  const readPrices = () => { try { prices = JSON.parse(localStorage.getItem(PRICE_KEY) || '{}') || {}; } catch (error) { console.warn('triage: saved prices unreadable', error); } };
  readPrices();
  let recorded = {}; // prices already written to the history file
  try { recorded = JSON.parse(localStorage.getItem(PRICE_SAVED_KEY) || '{}') || {}; } catch (error) { console.warn('triage: recorded prices unreadable', error); }
  const priceOf = (row) => Number(prices[row.id]) || row.marketPrice;
  // The confirm box. bags: characters whose bag was just read in the game; off: characters the user unticked.
  // place 'storage': stored = row id -> the piece in the game's storage. plans: what is ticked and how many, by account.
  let run = null; let busy = false;
  const gone = new Map(); // storage rows sold or salvaged here -> when; hidden until that character is synced again
  const filterEl = el('p', 'triage-filter'); summaryEl.after(filterEl);
  // The detailed filters sit beside the list; the button in the tools row hides them.
  const details = createTriageFilter({ sets, changed: (all) => { bulk = null; if (all) { renderSets(); details.draw(accountRows(), true); } render(); } });
  const layout = el('div', 'triage-layout'); listEl.before(layout); layout.append(details.panel, listEl);
  const HIDE_KEY = 'lumivara-triage-filter-hidden';
  const toggle = el('button', 'icon-action text-action', 'ตัวกรองละเอียด'); toggle.type = 'button'; readButton.before(toggle);
  const showDetails = (open) => { layout.classList.toggle('closed', !open); toggle.setAttribute('aria-pressed', String(open)); toggle.classList.toggle('active', open); };
  showDetails(localStorage.getItem(HIDE_KEY) !== '1');
  toggle.addEventListener('click', () => { const open = layout.classList.contains('closed'); localStorage.setItem(HIDE_KEY, open ? '0' : '1'); showDetails(open); });
  // Changing everything the filters show at once. bulk = the category pressed, waiting for the second press; undo = how to take the last one back.
  const bulkEl = el('div', 'triage-bulk'); filterEl.after(bulkEl);
  let bulk = null; let undo = null;
  const accountRows = () => rows.filter((row) => !account || sameName(row.item.character, account));
  const inStorage = () => sourceSelect.value === 'storage';
  const online = () => getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
  const readyRow = (row) => (run?.place === 'storage' ? row.item.source === 'storage' && row.category !== 'keep' && !isUnsure(row) && run.stored.has(row.id) : isReady(row));

  slotSelect.replaceChildren(...SLOT_FILTERS.map(([id, label]) => { const option = el('option', '', label); option.value = id; return option; }));

  const inScope = (row) => (!account || sameName(row.item.character, account)) && inFilters(row);
  const inFilters = (row) => (!sets.size || sets.has(setIdOf(row.item) || NO_SET))
    && (slotSelect.value === 'all' || row.item.slot.replace(/\d$/, '') === slotSelect.value)
    && (sourceSelect.value === 'all' || row.item.source === sourceSelect.value)
    && (!unsureBox.checked || isUnsure(row)) && (!chosenBox.checked || row.chosen) && details.matches(row);

  // Every account with what would leave it under the filters below. The chosen one stays listed when it goes offline.
  function renderAccounts() {
    const names = [];
    for (const name of [...getProfiles().filter((profile) => profile.characterName && !profile.gameOff).map((profile) => profile.characterName), ...rows.map((row) => row.item.character), account]) {
      if (name && !names.some((known) => sameName(known, name))) names.push(name);
    }
    const leaving = rows.filter((row) => row.category !== 'keep' && inFilters(row));
    const chip = (name, label, count) => {
      const button = el('button', 'inv-chip', `${label} ${fmt(count)}`); button.type = 'button'; button.disabled = busy;
      button.title = 'จำนวนคือของที่จะขายหรือย่อยตามตัวกรอง'; button.setAttribute('aria-pressed', String(name ? sameName(name, account) : !account));
      button.addEventListener('click', () => { account = name; bulk = null; render(); });
      return button;
    };
    accountsEl.replaceChildren(chip('', 'ทุกตัว', leaving.length), ...names.map((name) => chip(name, name, leaving.filter((row) => sameName(row.item.character, name)).length)));
    readButton.textContent = inStorage() ? `อ่านคลังของ ${account || 'ตัวที่เลือก'} (500 Silver)` : account ? `จัดการกระเป๋าของ ${account}` : 'จัดการของในกระเป๋า';
  }

  // Which filters are on, so a short list is not taken for the whole storage.
  function renderFilters() {
    const names = [account, ...[...sets].map((id) => (id === NO_SET ? 'ไม่มีเซต' : SET_NAME[id])), slotSelect.value === 'all' ? '' : SLOT_FILTERS.find(([id]) => id === slotSelect.value)?.[1],
      sourceSelect.value === 'all' ? '' : sourceSelect.value === 'bag' ? 'เฉพาะกระเป๋า' : 'เฉพาะคลัง', unsureBox.checked ? 'เฉพาะที่ไม่แน่ใจ' : '', chosenBox.checked ? 'เฉพาะที่ฉันเลือกเอง' : '', ...details.names()].filter(Boolean);
    filterEl.hidden = !names.length;
    if (!names.length) return;
    const all = rows.filter((row) => !account || sameName(row.item.character, account)).length;
    const clear = el('button', 'icon-action text-action', 'ล้างตัวกรอง'); clear.type = 'button'; clear.disabled = busy;
    clear.addEventListener('click', () => {
      sets.clear(); account = ''; slotSelect.value = 'all'; sourceSelect.value = 'all'; unsureBox.checked = false; chosenBox.checked = false;
      if (run?.place === 'storage' && !run.lines) run = null;
      details.clear(); bulk = null; renderSets(); details.draw(accountRows(), true); render();
    });
    filterEl.replaceChildren(el('span', '', `กำลังกรอง: ${names.join(', ')} · แสดง ${fmt(rows.filter(inScope).length)} จาก ${fmt(all)} ชิ้น (รวมทุกหมวด)`), clear);
  }

  function renderCounts() {
    renderAccounts(); renderFilters();
    const scoped = rows.filter(inScope);
    tabsEl.replaceChildren(...CATEGORIES.map((id) => {
      const button = el('button', `icon-action text-action${id === category ? ' active' : ''}`, `${CATEGORY_LABEL[id]} ${fmt(scoped.filter((row) => row.category === id).length)}`);
      button.type = 'button'; button.setAttribute('aria-pressed', String(id === category));
      button.addEventListener('click', () => { category = id; bulk = null; render(); });
      return button;
    }));
    const mine = scoped.filter((row) => row.category === category);
    const total = (value) => fmt(mine.reduce((sum, row) => sum + value(row), 0));
    const money = category === 'shop' ? ` · ได้ประมาณ ${total((row) => row.shopPrice)} Silver` : category === 'market' ? ` · ราคาตั้งขายรวม ${total(priceOf)} Silver` : '';
    summaryEl.textContent = `${CATEGORY_LABEL[category]} ${fmt(mine.length)} ชิ้น · ไม่แน่ใจ ${fmt(mine.filter(isUnsure).length)} ชิ้น · คุณเลือกเองไว้ทั้งหมด ${fmt(rows.filter((row) => row.chosen).length)} ชิ้น${money}`;
    renderBulk(); renderRun();
  }

  const changeOf = (row, to) => ({
    id: row.id, choiceId: row.choiceId, character: row.item.character, signature: row.signature, from: row.category, to, auto: row.auto.category, reason: row.auto.reason, unsure: row.auto.unsure,
    price: priceOf(row), suggested: row.marketPrice, item: factsOf(row),
  });
  // Refined and carded pieces only leave "เก็บ" one at a time.
  const bulkRows = (to) => {
    const mine = rows.filter((row) => row.category === category && inScope(row) && (row.category !== to || isUnsure(row)));
    return to === 'keep' ? mine : mine.filter((row) => !(row.item.refine > 0) && !row.item.cards.length);
  };

  // Every piece shown in the open category gets another category (or, for unsure ones, is confirmed in this one) with two presses.
  function renderBulk() {
    const mine = rows.filter((row) => row.category === category && inScope(row));
    bulkEl.hidden = !canSave || (!mine.length && !undo);
    const nodes = []; const button = (label, press, primary) => { const node = el('button', `icon-action text-action${primary ? ' primary' : ''}`, label); node.type = 'button'; node.disabled = busy; node.addEventListener('click', press); return node; };
    if (bulk) {
      const list = bulkRows(bulk); const unsure = list.filter(isUnsure).length; const left = mine.length - list.length;
      const people = new Set(list.map((row) => row.item.character)).size;
      nodes.push(el('strong', '', bulk === category ? `ยืนยันของที่ไม่แน่ใจ ${fmt(list.length)} ชิ้นว่าเป็น "${CATEGORY_LABEL[bulk]}"` : `เปลี่ยน ${fmt(list.length)} ชิ้นจาก "${CATEGORY_LABEL[category]}" เป็น "${CATEGORY_LABEL[bulk]}"`),
        el('span', '', [`${account || `${people} ตัวละคร`}`, unsure && bulk !== 'keep' ? `มีของที่ไม่แน่ใจ ${fmt(unsure)} ชิ้น จะถือว่าคุณยืนยันแล้ว` : '', left && bulk !== category && bulk !== 'keep' ? `ไม่รวมของตีบวกหรือใส่การ์ด ${fmt(left)} ชิ้น` : ''].filter(Boolean).join(' · ')),
        button('ยืนยันเปลี่ยน', () => { void changeAll(list, bulk); }, true), button('ยกเลิก', () => { bulk = null; renderBulk(); }));
      nodes.at(-2).disabled = busy || !list.length;
    } else {
      if (mine.length) nodes.push(el('span', '', `ทั้ง ${fmt(mine.length)} ชิ้นที่แสดงในหมวดนี้:`));
      for (const to of CATEGORIES) {
        if (!bulkRows(to).length) continue;
        nodes.push(button(to === category ? `ยืนยันที่ไม่แน่ใจ ${fmt(bulkRows(to).length)} ชิ้น` : `${CATEGORY_LABEL[to]}ทั้งหมด`, () => { bulk = to; renderBulk(); }));
      }
      if (undo) nodes.push(el('span', '', undo.text), button('ย้อนกลับ', () => { void undoAll(); }));
    }
    bulkEl.replaceChildren(...nodes);
  }

  async function changeAll(list, to) {
    if (busy || !list.length) return;
    busy = true; undo = null; renderCounts();
    try {
      const result = await api.saveTriageChoice({ many: list.map((row) => changeOf(row, to)) }).catch(() => null);
      if (!result?.success || !result.before) { setStatus('เปลี่ยนทั้งกลุ่มไม่สำเร็จ ของทุกชิ้นยังอยู่หมวดเดิม'); return; }
      const ids = new Set(list.map((row) => row.id));
      for (const row of new Set([...list, ...rows])) if (ids.has(row.id)) Object.assign(row, { category: to, chosen: true, stale: false, choiceId: row.id });
      undo = { before: result.before, text: `เปลี่ยนเป็น "${CATEGORY_LABEL[to]}" แล้ว ${fmt(list.length)} ชิ้น` };
    } finally { busy = false; bulk = null; render(); }
  }

  async function undoAll() {
    if (busy || !undo) return;
    busy = true; renderCounts();
    try {
      const result = await api.saveTriageChoice({ restore: undo.before }).catch(() => null);
      if (!result?.success) { setStatus('ย้อนกลับไม่สำเร็จ หมวดยังเป็นแบบที่เปลี่ยนล่าสุด'); return; }
      undo = null; await refresh();
    } finally { busy = false; render(); }
  }

  function renderSets() {
    const chip = (id, label, rarity) => {
      const button = el('button', rarity ? `inv-chip set-chip set-${rarity}` : 'inv-chip', label); button.type = 'button'; button.setAttribute('aria-pressed', String(sets.has(id)));
      button.addEventListener('click', () => { if (!sets.delete(id)) sets.add(id); button.setAttribute('aria-pressed', String(sets.has(id))); bulk = null; render(); });
      return button;
    };
    setsEl.replaceChildren(...SET_GROUPS.flatMap(([rarity, , list]) => list.map(([id, label]) => chip(id, label, rarity))), chip(NO_SET, 'ไม่มีเซต'));
  }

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
    if (row.category === to && !isUnsure(row)) return;
    if (busy || row.saving) { setStatus(`ยังไม่ได้เปลี่ยนหมวดของ ${row.item.name} เพราะแอปกำลังทำงานอยู่ รอสักครู่แล้วกดใหม่`); return; }
    row.saving = true;
    const { item } = row;
    undo = null; // taking the group back would also take back this newer change
    const result = await api.saveTriageChoice(changeOf(row, to)).catch(() => null);
    row.saving = false;
    if (!result?.success) { setStatus(`บันทึกหมวดของ ${item.name} ไม่สำเร็จ ยังอยู่หมวดเดิม`); return; }
    const saved = { category: to, chosen: true, stale: false, choiceId: row.id };
    Object.assign(row, saved);
    // The list may have been read again while this was being saved; without this the piece would show its old category.
    const listed = rows.find((entry) => entry.id === row.id);
    if (listed && listed !== row) { Object.assign(listed, saved); render(); return; }
    // The row stays where it is until the list is drawn again, so a wrong click can be undone on the spot.
    if (node.isConnected) node.replaceWith(renderRow(row));
    renderCounts();
  }

  function renderRow(row) {
    const { item, roll } = row;
    const node = el('div', `triage-row triage-${row.category}`); node.classList.toggle('triage-moved', row.category !== category);
    const thumb = el('div', 'sell-icon'); const src = iconFor(item);
    if (src) { const img = el('img'); img.src = src; img.alt = ''; thumb.appendChild(img); } else thumb.textContent = item.slot.slice(0, 2).toUpperCase();
    const info = el('div', 'sell-info');
    const title = el('div'); title.appendChild(el('strong', '', item.name));
    if (isUnsure(row)) title.appendChild(el('span', 'triage-tag unsure', 'ไม่แน่ใจ'));
    if (row.chosen) title.appendChild(el('span', 'triage-tag chosen', row.category === row.auto.category ? 'คุณยืนยันแล้ว' : `คุณเปลี่ยนจาก ${CATEGORY_LABEL[row.auto.category]}`));
    info.appendChild(title);
    const set = setIdOf(item); const setName = SET_NAME[set] || item.setName;
    const facts = el('small');
    if (setName) facts.appendChild(el('span', `sb-set triage-set set-${SET_RARITY[set] || 'common'}`, setName));
    facts.append([SLOT_LABEL[item.slot] || item.slot, `${roll.count} บรรทัด`, item.character, SOURCE_LABEL[item.source]].filter(Boolean).join(' · '));
    info.appendChild(facts);
    const stats = el('small', 'sell-stats');
    for (const [key, value] of Object.entries(item.stats)) stats.appendChild(el('span', item.topKeys.has(key) ? 'sell-stat top' : 'sell-stat', `${statLabel(key, false)} ${value}${key.endsWith('%') ? '%' : ''}`));
    info.appendChild(stats);
    info.appendChild(el('small', 'triage-reason', row.stale ? `ของเปลี่ยนไปหลังจากที่คุณเลือกหมวดไว้ · ${row.auto.reason}` : row.auto.reason));
    const price = el('div', 'sell-est');
    if (row.category === 'market') {
      const input = el('input', 'triage-price'); input.type = 'number'; input.min = '1'; input.step = '500'; input.value = String(priceOf(row)); input.setAttribute('aria-label', `ราคาตั้งขายของ ${item.name}`);
      input.addEventListener('change', () => {
        const value = Math.round(Number(input.value) || 0);
        readPrices(); // another computer or the web page may have changed other pieces meanwhile
        if (value > 0 && value !== row.marketPrice) prices[row.id] = value; else delete prices[row.id];
        try { localStorage.setItem(PRICE_KEY, JSON.stringify(prices)); } catch (error) { console.warn('triage: could not save prices', error); }
        input.value = String(priceOf(row)); renderCounts(); keepPrices();
      });
      price.append(input, el('small', '', `ราคาตั้งขาย (แนะนำ ${fmt(row.marketPrice)})`));
    }
    if (row.category === 'shop') price.append(el('b', '', fmt(row.shopPrice)), el('small', '', 'Silver จากร้าน'));
    const choose = el('div', 'triage-choose'); choose.setAttribute('role', 'group'); choose.setAttribute('aria-label', `หมวดของ ${item.name}`);
    for (const id of CATEGORIES) {
      const button = el('button', 'icon-action text-action', CATEGORY_LABEL[id]); button.type = 'button'; button.disabled = !canSave;
      button.setAttribute('aria-pressed', String(row.category === id));
      button.addEventListener('click', () => { void change(row, id, node); });
      choose.appendChild(button);
    }
    node.append(thumb, info, price, choose);
    return node;
  }

  // There are thousands of pieces, so they are drawn a page at a time.
  function render() {
    details.draw(accountRows()); renderCounts();
    const mine = rows.filter((row) => row.category === category && inScope(row)); let shown = 0;
    listEl.replaceChildren(); listEl.scrollTop = 0;
    if (!mine.length) { listEl.appendChild(el('p', 'settings-status', rows.length ? 'ไม่มีของในหมวดนี้ตามตัวกรอง' : 'ยังไม่มีข้อมูลอุปกรณ์ ไปกดซิงก์ที่หน้าคลังอุปกรณ์ก่อน')); return; }
    const more = el('button', 'icon-action text-action triage-more'); more.type = 'button';
    const addPage = () => {
      more.remove(); listEl.append(...mine.slice(shown, shown + PAGE).map(renderRow)); shown += PAGE;
      if (shown < mine.length) { more.textContent = `แสดงเพิ่ม (เหลือ ${fmt(mine.length - shown)})`; listEl.appendChild(more); }
    };
    more.addEventListener('click', addPage); addPage();
  }

  // False when the list or the user's own choices could not be read; nothing may be sold on such a list.
  async function refresh() {
    const turn = ++loading;
    setStatus('กำลังคัดของ…'); readPrices();
    try {
      const snapshots = onlineSnapshots(await api.listInventory(), getProfiles());
      const presetUnknown = presetUnknownFor(snapshots);
      const items = buildItems(snapshots);
      try { await loadIcons(api, items); } catch { /* icons are optional */ }
      // Read last: loading icons takes a while, and a category changed meanwhile must not go back to the old one.
      const saved = await api.getTriageChoices();
      if (turn !== loading) return false;
      const sorted = sortItems(items, { choices: saved.choices, presetUnknown });
      const syncedAt = new Map(snapshots.map((snapshot) => [snapshot.characterName.toLowerCase(), snapshot.syncedAt || 0]));
      rows = sorted.filter((row) => !(row.item.source === 'storage' && gone.get(row.id) > (syncedAt.get(row.item.character.toLowerCase()) || 0))); canSave = saved.success === true;
      const notes = [`${fmt(rows.length)} ชิ้นจาก ${snapshots.length} ตัวละคร ไม่รวม Preset และของที่สวม · ${remote ? 'เปลี่ยนหมวดกับราคาได้ แล้วแอปรับไปใช้เอง' : 'ของในเกมจะขยับเมื่อกดยืนยันเท่านั้น'}`];
      if (presetUnknown.length) notes.push(`⚠ ยังแยก Preset ไม่ได้: ${presetUnknown.join(', ')} (เปิดเกมแล้วซิงก์ใหม่)`);
      if (!canSave) notes.push('⚠ อ่านหมวดที่เคยเปลี่ยนไว้ไม่ได้ จึงปิดปุ่มเปลี่ยนหมวดไว้ก่อน');
      setStatus(notes.join(' · ')); render(); keepPrices();
      return canSave;
    } catch (error) {
      if (turn !== loading) return false;
      console.warn('triage: refresh failed', error); setStatus('คัดของไม่สำเร็จ ลองกดคัดใหม่');
      return false;
    }
  }

  const COUNTED = [['shop', 'ขายร้าน'], ['salvage', 'ย่อย'], ['market', 'ลงตลาด']];

  // What pressing confirm would do, character by character. It follows the filters above, so it can be tried on a few pieces first.
  function renderRun() {
    runEl.hidden = !run;
    if (!run) return;
    if (run.lines) {
      const close = el('button', 'icon-action text-action', 'ปิด'); close.type = 'button'; close.addEventListener('click', () => { run = null; renderRun(); });
      const stop = el('button', 'icon-action text-action', run.stopping ? 'จะหยุดหลังตัวนี้' : 'หยุดหลังตัวนี้'); stop.type = 'button'; stop.disabled = run.stopping;
      stop.addEventListener('click', () => { run.stopping = true; renderRun(); });
      const actions = el('div', 'triage-run-actions'); if (!busy) actions.appendChild(close); else if (!run.storage) actions.appendChild(stop);
      if (!busy && run.rest?.length) {
        const next = el('button', 'icon-action text-action primary', `ทำตัวอื่นต่อ (${run.rest.length})`); next.type = 'button';
        const { rest, off } = run; next.addEventListener('click', () => { run = { bags: rest, off }; account = ''; render(); });
        actions.appendChild(next);
      }
      if (!busy && run.again) {
        const next = el('button', 'icon-action text-action primary', 'ทำต่อ'); next.type = 'button';
        const { again } = run; next.addEventListener('click', () => { run = again; render(); });
        actions.appendChild(next);
      }
      runEl.replaceChildren(el('strong', '', run.title), ...run.lines.map((line) => el('p', '', line)), actions);
      return;
    }
    if (run.place === 'storage' || account || run.bags.length === 1) { renderPlan(); return; }
    const nodes = [el('strong', '', 'ตรวจก่อนยืนยัน: ของในกระเป๋าตามตัวกรองด้านบน')]; let total = 0;
    const shown = run.bags.filter((bag) => !account || sameName(bag.name, account));
    if (!shown.length) nodes.push(el('p', '', `ยังไม่ได้อ่านกระเป๋าของ ${account} กด "จัดการกระเป๋าของ ${account}" ก่อน`));
    for (const bag of shown) {
      const mine = rows.filter((row) => row.item.source === 'bag' && sameName(row.item.character, bag.name) && inScope(row));
      if (bag.error) { nodes.push(el('p', '', `⚠ ${bag.name}: ${bag.error}`)); continue; }
      const ready = mine.filter(isReady); const unsure = mine.filter((row) => row.category !== 'keep' && isUnsure(row)).length;
      const unmatched = mine.filter((row) => row.category !== 'keep' && !isUnsure(row) && !row.item.gameId).length;
      const label = el('label'); const box = el('input'); box.type = 'checkbox'; box.checked = ready.length > 0 && !run.off.has(bag.name); box.disabled = !ready.length;
      box.addEventListener('change', () => { if (box.checked) run.off.delete(bag.name); else run.off.add(bag.name); renderRun(); });
      if (box.checked) total += ready.length;
      const parts = COUNTED.map(([id, text]) => [text, ready.filter((row) => row.category === id).length]).filter(([, count]) => count).map(([text, count]) => `${text} ${count}`);
      if (unsure) parts.push(`ไม่แน่ใจ ${unsure} (ไม่แตะ)`);
      if (unmatched) parts.push(`จับคู่กับของในเกมไม่ได้ ${unmatched} (ไม่แตะ)`);
      label.append(box, ` ${bag.name}: ${parts.join(' · ') || 'ไม่มีอะไรต้องทำ'}`);
      const line = el('div', 'triage-run-actions'); line.appendChild(label);
      if (ready.length && shown.length > 1) {
        const only = el('button', 'icon-action text-action', `ทำเฉพาะตัวนี้ ${fmt(ready.length)} ชิ้น`); only.type = 'button'; only.addEventListener('click', () => { void execute(bag); });
        line.appendChild(only);
      }
      nodes.push(line);
    }
    nodes.push(el('small', '', 'ขายร้านและย่อยแล้วเอาคืนไม่ได้ · ลงตลาดเสียค่าธรรมเนียม 2.5% ทันที · ของที่ไม่แน่ใจจะไม่ถูกแตะจนกว่าจะกดหมวดของชิ้นนั้น'));
    const go = el('button', 'icon-action text-action primary', `ยืนยันทำ${account ? ` ${account}` : 'ทุกตัวที่ติ๊ก'} ${fmt(total)} ชิ้น`); go.type = 'button'; go.disabled = !total; go.addEventListener('click', () => { void execute(); });
    const cancel = el('button', 'icon-action text-action', 'ยกเลิก'); cancel.type = 'button'; cancel.addEventListener('click', () => { run = null; renderRun(); });
    const actions = el('div', 'triage-run-actions'); actions.append(go, cancel); nodes.push(actions);
    runEl.replaceChildren(...nodes);
  }

  const statText = (row) => Object.entries(row.item.stats).map(([key, value]) => `${statLabel(key, false)} ${value}${key.endsWith('%') ? '%' : ''}`).join(' ');

  // The confirm box for one account: every kind of work with a tick, a number and the exact pieces.
  function renderPlan() {
    const storage = run.place === 'storage'; const where = storage ? 'คลัง' : 'กระเป๋า';
    const bag = run.bags.find((entry) => (account ? sameName(entry.name, account) : true));
    const cancel = el('button', 'icon-action text-action', 'ยกเลิก'); cancel.type = 'button'; cancel.addEventListener('click', () => { run = null; renderRun(); });
    const actions = el('div', 'triage-run-actions');
    if (!bag || bag.error) {
      actions.append(cancel);
      runEl.replaceChildren(el('p', '', bag ? `⚠ ${bag.name}: ${bag.error}` : `ยังไม่ได้อ่าน${where}ของ ${account} กดปุ่มอ่านของตัวนี้ก่อน`), actions); return;
    }
    const mine = rows.filter((row) => row.item.source === (storage ? 'storage' : 'bag') && sameName(row.item.character, bag.name) && inScope(row));
    const ready = mine.filter(readyRow); const leaving = mine.filter((row) => row.category !== 'keep');
    const unsure = leaving.filter(isUnsure).length; const unmatched = leaving.length - unsure - ready.length;
    run.plans ||= {}; const picks = run.plans[bag.name] ||= firstPicks(ready, storage ? 'storage' : 'bag');
    const nodes = [el('strong', '', `ตรวจก่อนยืนยัน: ${where}ของ ${bag.name} ตามตัวกรองด้านบน`), ...planNodes(ready, picks, { statText, priceOf, changed: renderRun })];
    if (!ready.length) nodes.push(el('p', '', `ไม่มีของใน${where}ที่ต้องทำตามตัวกรองนี้`));
    if (unsure) nodes.push(el('p', '', `ไม่แน่ใจ ${fmt(unsure)} ชิ้น (ไม่แตะ จนกว่าจะกดหมวดของชิ้นนั้น)`));
    if (unmatched) nodes.push(el('p', '', `จับคู่กับของในเกมไม่ได้ ${fmt(unmatched)} ชิ้น (ไม่แตะ)`));
    if (storage && run.note) nodes.push(el('p', '', run.note));
    nodes.push(el('small', '', `ขายร้านและย่อยแล้วเอาคืนไม่ได้ · ลงตลาดเสียค่าธรรมเนียม 2.5% ทันที${storage ? ' · เปิดคลังแต่ละครั้งเสีย 500 Silver · ชิ้นที่ขายหรือลงตลาดไม่สำเร็จจะฝากกลับคลัง' : ''}`));
    const list = picked(ready, picks);
    const go = el('button', 'icon-action text-action primary', `ยืนยันทำ ${fmt(list.length)} ชิ้น`); go.type = 'button'; go.disabled = !list.length;
    go.addEventListener('click', () => { void (storage ? executeStorage(bag, list, 'run') : execute(bag, list)); });
    actions.append(go);
    if (storage) {
      const test = el('button', 'icon-action text-action', 'ทดสอบถอน 1 ชิ้นแล้วฝากกลับ'); test.type = 'button'; test.disabled = !list.length; test.title = 'ถอนชิ้นแรกในรายการออกมาแล้วฝากกลับทันที ไม่ขายอะไร';
      test.addEventListener('click', () => { void executeStorage(bag, list.slice(0, 1), 'test'); });
      actions.append(test);
    }
    actions.append(cancel); nodes.push(actions); runEl.replaceChildren(...nodes);
  }

  // Reads one character's storage in the game and finds the listed pieces in it.
  async function readStorage() {
    if (busy) return;
    if (!account && online().length === 1) account = online()[0].characterName;
    if (!account) { setStatus('คลังทำได้ทีละตัว เลือกตัวละครด้านบนก่อน'); return; }
    const profile = online().find((entry) => sameName(entry.characterName, account));
    if (!profile) { setStatus(`${account} ไม่ได้ออนไลน์ เปิดเกมตัวนี้ก่อน`); return; }
    busy = true; readButton.disabled = true; run = null; render();
    try {
      setStatus(`กำลังอ่านคลังของ ${account} ในเกม`);
      const result = await api.runTriage(profile.id, { storage: 'read' }).catch((error) => ({ message: error.message || String(error) }));
      const listed = await refresh();
      if (!result?.success) { setStatus(`อ่านคลังของ ${account} ไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'}`); return; }
      if (!listed) return;
      const stored = matchStored(rows.filter((row) => row.item.source === 'storage' && sameName(row.item.character, account)), result.pieces, buildItems);
      const note = [`อ่านในเกมได้ ${fmt(result.pieces.length)} ชิ้น จับคู่กับรายการได้ ${fmt(stored.size)} ชิ้น`, result.complete ? '' : 'อาจอ่านคลังไม่ครบทุกแถว', ...(result.notes || [])].filter(Boolean).join(' · ');
      run = { place: 'storage', stored, note, bags: [{ id: profile.id, name: account, error: '' }], off: new Set() };
      if (category === 'keep') category = 'shop';
    } finally { busy = false; readButton.disabled = false; render(); }
  }

  // mode 'run' does the confirmed pieces; 'test' takes the one piece out and puts it back.
  async function executeStorage(bag, list, mode) {
    if (busy || !run?.stored || !list.length) return;
    const { stored, note, plans } = run;
    const jobs = { storage: mode };
    for (const [id] of COUNTED) jobs[id] = list.filter((row) => row.category === id).map((row) => ({ id: stored.get(row.id).id, label: stored.get(row.id).label, auto: row.auto.category, item: factsOf(row), ...(id === 'market' ? { price: priceOf(row) } : {}) }));
    busy = true; readButton.disabled = true;
    const current = { title: mode === 'test' ? 'กำลังทดสอบถอนแล้วฝากกลับ…' : 'กำลังจัดการของในคลัง…', lines: [`${bag.name}: ${list.length} ชิ้น ระหว่างนี้อย่าเพิ่งกดอะไรในเกมของตัวนี้`], storage: true }; run = current; render();
    try {
      const result = await api.runTriage(bag.id, jobs).catch((error) => ({ message: error.message || String(error) }));
      const finished = new Set((result?.done || []).map((entry) => entry.id)); const reasons = new Map((result?.skipped || []).map((entry) => [entry.id, entry.reason]));
      for (const row of list) if (finished.has(stored.get(row.id).id)) { gone.set(row.id, Date.now()); stored.delete(row.id); }
      const lines = mode === 'test' ? [result?.success ? `${bag.name}: ถอน ${list[0].item.name} ออกมาแล้วฝากกลับคลังได้ ใช้งานได้จริง` : `⚠ ${bag.name}: ${result?.message || 'ไม่สำเร็จ'}`] : [
        `${bag.name}: ${COUNTED.map(([id, text]) => `${text} ${(result?.done || []).filter((entry) => entry.action === id).length}`).join(' · ')}`, ...(result?.success ? [] : [`⚠ ${result?.message || 'ไม่สำเร็จ'}`])];
      if (mode !== 'test' && result?.failed) lines.push(`⚠ ยังอยู่ในกระเป๋า ${result.failed} ชิ้น ฝากกลับไม่สำเร็จ`);
      if (reasons.size) lines.push(`ข้าม ${reasons.size} ชิ้น (${[...new Set(reasons.values())].join(', ')})`);
      if (result?.notes?.length) lines.push(result.notes.join(' · '));
      current.lines = lines; current.title = mode === 'test' ? 'ทดสอบเสร็จแล้ว' : 'จัดการของในคลังเสร็จแล้ว';
      // What was read still holds for the other pieces, as long as everything went as planned.
      if (result?.success) current.again = { place: 'storage', stored, note, bags: [bag], off: new Set(), plans };
    } finally { busy = false; readButton.disabled = false; await refresh(); render(); }
  }

  async function readBags() {
    if (inStorage()) { await readStorage(); return; }
    if (busy) return;
    const targets = getProfiles().filter((profile) => profile.characterName && !profile.gameOff && (!account || sameName(profile.characterName, account)));
    if (!targets.length) { setStatus(account ? `${account} ไม่ได้ออนไลน์ เปิดเกมตัวนี้ก่อน` : 'ยังไม่มีตัวละครที่เปิดเกมอยู่'); return; }
    busy = true; readButton.disabled = true; run = null; renderAccounts(); renderRun();
    const bags = [];
    try {
      for (const [index, profile] of targets.entries()) {
        setStatus(`กำลังอ่านกระเป๋า ${index + 1}/${targets.length}: ${profile.characterName}`);
        const result = await api.readGear(profile.id).catch((error) => ({ message: error.message || String(error) }));
        const read = Number.isFinite(result?.bagGear) && result.bagComplete === true;
        bags.push({ id: profile.id, name: result?.characterName || profile.characterName, error: read ? '' : result?.message || result?.warnings?.at(-1) || 'อ่านกระเป๋าไม่ครบ' });
      }
      if (category === 'keep') category = 'shop';
      if (await refresh()) run = { bags, off: new Set() };
    } finally { busy = false; readButton.disabled = false; renderAccounts(); renderRun(); }
  }

  // only: the one account to do now; without it, every ticked account that is shown.
  // list: exactly these pieces of that account, from the confirm box; without it, all that is ready.
  async function execute(only = null, list = null) {
    if (busy || !run?.bags) return;
    const { bags, off } = run;
    const work = bags.filter((bag) => !bag.error && (only ? bag === only : !off.has(bag.name))).map((bag) => {
      const ready = list || rows.filter((row) => isReady(row) && inScope(row) && sameName(row.item.character, bag.name));
      const entries = (id) => ready.filter((row) => row.category === id).map((row) => ({ id: row.item.gameId, name: row.item.gameName, auto: row.auto.category, item: factsOf(row), ...(id === 'market' ? { price: priceOf(row) } : {}) }));
      return { ...bag, count: ready.length, jobs: Object.fromEntries(COUNTED.map(([id]) => [id, entries(id)])) };
    }).filter((bag) => bag.count);
    if (!work.length) return;
    busy = true; readButton.disabled = true;
    const current = { title: 'กำลังจัดการของในกระเป๋า…', lines: [], stopping: false, off, rest: bags.filter((bag) => !bag.error && !work.some((entry) => entry.id === bag.id)) }; run = current;
    renderAccounts();
    try {
      for (const [index, bag] of work.entries()) {
        if (current.stopping) { current.lines.push(`${bag.name}: ยังไม่ได้ทำ`); current.rest.push(bags.find((entry) => entry.id === bag.id)); continue; }
        current.lines.push(`${bag.name}: กำลังทำ ${bag.count} ชิ้น (${index + 1}/${work.length})`); renderRun();
        const result = await api.runTriage(bag.id, bag.jobs).catch((error) => ({ message: error.message || String(error) }));
        const parts = COUNTED.map(([id, text]) => [text, (result?.done || []).filter((entry) => entry.action === id).length]).filter(([, count]) => count).map(([text, count]) => `${text} ${count}`);
        if (!result?.success) parts.push(`⚠ ${result?.message || 'ไม่สำเร็จ'}`);
        if (result?.failed) parts.push(`⚠ ยังอยู่ในกระเป๋า ${result.failed}`);
        if (result?.skipped?.length) parts.push(`ข้าม ${result.skipped.length} (${[...new Set(result.skipped.map((entry) => entry.reason))].join(', ')})`);
        parts.push(...(result?.notes || []));
        current.lines[current.lines.length - 1] = `${bag.name}: ${parts.join(' · ') || 'ไม่มีอะไรเปลี่ยน'}`; renderRun();
      }
    } finally {
      current.title = 'จัดการของในกระเป๋าเสร็จแล้ว'; busy = false; readButton.disabled = false;
      await refresh(); renderAccounts(); renderRun();
    }
  }

  readButton.addEventListener('click', () => { void readBags(); });
  sourceSelect.addEventListener('change', () => { if (!busy && run && !run.lines && (run.place === 'storage') !== inStorage()) run = null; });
  for (const input of [slotSelect, sourceSelect, unsureBox, chosenBox]) input.addEventListener('change', () => { bulk = null; render(); });
  renderSets();
  return { refresh };
}
