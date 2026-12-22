import { buildItems, iconFor, loadIcons, onlineSnapshots, statLabel, SET_GROUPS, SLOT_LABEL, SOURCE_LABEL } from './inventory-view.js';
import { setIdOf } from './set-builder-core.mjs';
import { CATEGORIES, isReady, isUnsure, presetUnknownFor, sortItems } from './triage-core.mjs';

// "จัดของ": every piece in bags and storage sorted into four categories, which the user can change.
// Sorting never touches the game. Only "ยืนยันทำ" does, and only with the bag pieces listed in the confirm box.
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

export function createTriageView({ api, root, getProfiles, setStatus }) {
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
  const runEl = root.querySelector('#triage-run');
  const readButton = root.querySelector('#triage-read');
  let prices = {}; // market price typed by the user, by piece
  try { prices = JSON.parse(localStorage.getItem(PRICE_KEY) || '{}') || {}; } catch (error) { console.warn('triage: saved prices unreadable', error); }
  let recorded = {}; // prices already written to the history file
  try { recorded = JSON.parse(localStorage.getItem(PRICE_SAVED_KEY) || '{}') || {}; } catch (error) { console.warn('triage: recorded prices unreadable', error); }
  const priceOf = (row) => Number(prices[row.id]) || row.marketPrice;
  // The confirm box. bags: characters whose bag was just read in the game; off: characters the user unticked.
  let run = null; let busy = false;

  slotSelect.replaceChildren(...SLOT_FILTERS.map(([id, label]) => { const option = el('option', '', label); option.value = id; return option; }));

  const inScope = (row) => (!sets.size || sets.has(setIdOf(row.item) || NO_SET))
    && (slotSelect.value === 'all' || row.item.slot.replace(/\d$/, '') === slotSelect.value)
    && (sourceSelect.value === 'all' || row.item.source === sourceSelect.value)
    && (!unsureBox.checked || isUnsure(row)) && (!chosenBox.checked || row.chosen);

  function renderCounts() {
    const scoped = rows.filter(inScope);
    tabsEl.replaceChildren(...CATEGORIES.map((id) => {
      const button = el('button', `icon-action text-action${id === category ? ' active' : ''}`, `${CATEGORY_LABEL[id]} ${fmt(scoped.filter((row) => row.category === id).length)}`);
      button.type = 'button'; button.setAttribute('aria-pressed', String(id === category));
      button.addEventListener('click', () => { category = id; render(); });
      return button;
    }));
    const mine = scoped.filter((row) => row.category === category);
    const total = (value) => fmt(mine.reduce((sum, row) => sum + value(row), 0));
    const money = category === 'shop' ? ` · ได้ประมาณ ${total((row) => row.shopPrice)} Silver` : category === 'market' ? ` · ราคาตั้งขายรวม ${total(priceOf)} Silver` : '';
    summaryEl.textContent = `${CATEGORY_LABEL[category]} ${fmt(mine.length)} ชิ้น · ไม่แน่ใจ ${fmt(mine.filter(isUnsure).length)} ชิ้น · คุณเลือกเองไว้ทั้งหมด ${fmt(rows.filter((row) => row.chosen).length)} ชิ้น${money}`;
    renderRun();
  }

  function renderSets() {
    const chip = (id, label, rarity) => {
      const button = el('button', rarity ? `inv-chip set-chip set-${rarity}` : 'inv-chip', label); button.type = 'button'; button.setAttribute('aria-pressed', String(sets.has(id)));
      button.addEventListener('click', () => { if (!sets.delete(id)) sets.add(id); button.setAttribute('aria-pressed', String(sets.has(id))); render(); });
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
    const result = await api.saveTriageChoice({
      id: row.id, choiceId: row.choiceId, character: item.character, signature: row.signature, from: row.category, to, auto: row.auto.category, reason: row.auto.reason, unsure: row.auto.unsure,
      price: priceOf(row), suggested: row.marketPrice, item: factsOf(row),
    }).catch(() => null);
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
    renderCounts();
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
    setStatus('กำลังคัดของ…');
    try {
      const snapshots = onlineSnapshots(await api.listInventory(), getProfiles());
      const presetUnknown = presetUnknownFor(snapshots);
      const items = buildItems(snapshots);
      try { await loadIcons(api, items); } catch { /* icons are optional */ }
      // Read last: loading icons takes a while, and a category changed meanwhile must not go back to the old one.
      const saved = await api.getTriageChoices();
      if (turn !== loading) return false;
      const sorted = sortItems(items, { choices: saved.choices, presetUnknown });
      rows = sorted; canSave = saved.success === true;
      const notes = [`${fmt(rows.length)} ชิ้นจาก ${snapshots.length} ตัวละคร ไม่รวม Preset และของที่สวม · ของในเกมจะขยับเมื่อกดยืนยันเท่านั้น`];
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

  const sameName = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const COUNTED = [['shop', 'ขายร้าน'], ['salvage', 'ย่อย'], ['market', 'ลงตลาด']];

  // What pressing confirm would do, character by character. It follows the filters above, so it can be tried on a few pieces first.
  function renderRun() {
    runEl.hidden = !run;
    if (!run) return;
    if (run.lines) {
      const close = el('button', 'icon-action text-action', 'ปิด'); close.type = 'button'; close.addEventListener('click', () => { run = null; renderRun(); });
      const stop = el('button', 'icon-action text-action', run.stopping ? 'จะหยุดหลังตัวนี้' : 'หยุดหลังตัวนี้'); stop.type = 'button'; stop.disabled = run.stopping;
      stop.addEventListener('click', () => { run.stopping = true; renderRun(); });
      const actions = el('div', 'triage-run-actions'); actions.appendChild(busy ? stop : close);
      runEl.replaceChildren(el('strong', '', run.title), ...run.lines.map((line) => el('p', '', line)), actions);
      return;
    }
    const nodes = [el('strong', '', 'ตรวจก่อนยืนยัน: ของในกระเป๋าตามตัวกรองด้านบน')]; let total = 0;
    for (const bag of run.bags) {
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
      label.append(box, ` ${bag.name}: ${parts.join(' · ') || 'ไม่มีอะไรต้องทำ'}`); nodes.push(label);
    }
    nodes.push(el('small', '', 'ขายร้านและย่อยแล้วเอาคืนไม่ได้ · ลงตลาดเสียค่าธรรมเนียม 2.5% ทันที · ของที่ไม่แน่ใจจะไม่ถูกแตะจนกว่าจะกดหมวดของชิ้นนั้น'));
    const go = el('button', 'icon-action text-action primary', `ยืนยันทำ ${fmt(total)} ชิ้น`); go.type = 'button'; go.disabled = !total; go.addEventListener('click', () => { void execute(); });
    const cancel = el('button', 'icon-action text-action', 'ยกเลิก'); cancel.type = 'button'; cancel.addEventListener('click', () => { run = null; renderRun(); });
    const actions = el('div', 'triage-run-actions'); actions.append(go, cancel); nodes.push(actions);
    runEl.replaceChildren(...nodes);
  }

  async function readBags() {
    if (busy) return;
    const targets = getProfiles().filter((profile) => profile.characterName && !profile.gameOff);
    if (!targets.length) { setStatus('ยังไม่มีตัวละครที่เปิดเกมอยู่'); return; }
    busy = true; readButton.disabled = true; run = null; renderRun();
    const bags = [];
    try {
      for (const [index, profile] of targets.entries()) {
        setStatus(`กำลังอ่านกระเป๋า ${index + 1}/${targets.length}: ${profile.characterName}`);
        const result = await api.readGear(profile.id).catch((error) => ({ message: error.message || String(error) }));
        const read = Number.isFinite(result?.bagGear) && result.bagComplete === true;
        bags.push({ id: profile.id, name: result?.characterName || profile.characterName, error: read ? '' : result?.message || result?.warnings?.at(-1) || 'อ่านกระเป๋าไม่ครบ' });
      }
      sourceSelect.value = 'bag';
      if (category === 'keep') category = 'shop';
      if (await refresh()) run = { bags, off: new Set() };
    } finally { busy = false; readButton.disabled = false; renderRun(); }
  }

  async function execute() {
    if (busy || !run?.bags) return;
    const work = run.bags.filter((bag) => !bag.error && !run.off.has(bag.name)).map((bag) => {
      const ready = rows.filter((row) => isReady(row) && inScope(row) && sameName(row.item.character, bag.name));
      const entries = (id) => ready.filter((row) => row.category === id).map((row) => ({ id: row.item.gameId, name: row.item.gameName, auto: row.auto.category, item: factsOf(row), ...(id === 'market' ? { price: priceOf(row) } : {}) }));
      return { ...bag, count: ready.length, jobs: Object.fromEntries(COUNTED.map(([id]) => [id, entries(id)])) };
    }).filter((bag) => bag.count);
    if (!work.length) return;
    busy = true; readButton.disabled = true;
    const current = { title: 'กำลังจัดการของในกระเป๋า…', lines: [], stopping: false }; run = current;
    try {
      for (const [index, bag] of work.entries()) {
        if (current.stopping) { current.lines.push(`${bag.name}: ยังไม่ได้ทำ`); continue; }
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
      await refresh(); renderRun();
    }
  }

  readButton.addEventListener('click', () => { void readBags(); });
  for (const input of [slotSelect, sourceSelect, unsureBox, chosenBox]) input.addEventListener('change', render);
  renderSets();
  return { refresh };
}
