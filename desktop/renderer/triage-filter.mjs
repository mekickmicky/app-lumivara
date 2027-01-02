import { matchesFilter, statLabel, SLOT_LABEL } from './inventory-view.js';
import { isLetGo } from './triage-core.mjs';
import { HELD, isHeld, likeMarket } from './silver-hold.mjs';

// The detailed filters of the "จัดของ" page. Same choices as the inventory page, tested by the same matchesFilter, but on the
// rolled values the sorting uses: refine bonuses off and two-handed weapons halved, so 16 means the same for every piece.
const MAIN = ['str', 'agi', 'vit', 'int', 'dex', 'luk'];
const COMBAT = new Set(['atk', 'matk', 'def', 'mdef', 'hit', 'flee', 'crit', 'mcrit', 'aspd', 'hp', 'sp', 'maxhp', 'maxsp', 'hpregen', 'spregen', 'movespeed']);
const GROUPS = [['main', 'สเตตัสหลัก', '#5aa0ff'], ['combat', 'สเตตัสต่อสู้', '#ff6b5e'], ['special', 'พิเศษ / %', '#f2b84b']];
const TRAITS = { twoMain: 'มีสเตตัสหลัก 2 อย่าง', special: 'มีออปชันพิเศษ', topRoll: 'มีค่าสูงสุดของ Tier', refined: 'ตีบวกแล้ว', carded: 'มีการ์ด' };
const JOBS = ['Novice', 'Swordsman', 'Mage', 'Archer', 'Cleric', 'Merchant', 'Thief', 'Mamushi', 'Nekobaku', 'Kensei', 'Iron Fist', 'Wicked Necromancer', 'The King', 'Sinister', 'Templar', 'HarvestKnight'];
// What the rules say about selling, see armor-rules.mjs. The first one stands alone, the others are alternatives.
const MARKS = [['letGo', 'กติกาใหม่ย้ายออกจากเก็บ', isLetGo], ['held', `Silver ${HELD}`, isHeld], ['likeMarket', 'Silver ที่คล้ายของที่คุณย้ายไปตลาด', likeMarket], ['now', 'ลงได้ตอนนี้', (row) => row.queue === 'now'], ['wait', 'รอคิว', (row) => row.queue === 'wait'], ['flooded', 'ตลาดล้น', (row) => row.queue === 'wait' && row.worth?.flooded === true]];
const HANDS = new Set(['sword', 'shield', 'ammo', 'accessory']);
const PRESETS_KEY = 'lumivara-inventory-filter-presets'; // the inventory page's saved filters
const CLOSED_KEY = 'lumivara-triage-filter-closed';

const groupOf = (key) => (MAIN.includes(key) ? 'main' : COMBAT.has(key) ? 'combat' : 'special');
const slotOf = (item) => item.slot.replace(/^(accessory)\d$/, '$1');
const blank = () => ({ refineMin: 0, refineMax: 10, traits: [], tiers: [], jobs: [], sets: [], slots: [], sources: [], bases: [], lines: [], marks: [], priceMin: '', priceMax: '', text: '', stats: {}, needs: { main: 1, combat: 1, special: 1 } });
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };

// sets: the page's own set choice, filled when a saved filter is loaded. valueOf(row): its price. changed(): draw the page again.
export function createTriageFilter({ sets, valueOf, changed }) {
  const panel = el('aside', 'inv-filters triage-filters'); panel.setAttribute('aria-label', 'ตัวกรองละเอียด');
  const marksEl = el('div', 'inv-chips triage-marks'); marksEl.setAttribute('role', 'group'); marksEl.setAttribute('aria-label', 'กรองตามสถานะการขาย');
  let filter = blank(); let chosenPreset = '';
  const closed = new Set(read(CLOSED_KEY, ['tiers', 'jobs', 'slots', 'stats-combat']));
  const rolled = new WeakMap(); let baseNames = [];

  // "Runic Catalyst" and "Catalyst" are one kind: the shortest name in the list that the piece's name ends with.
  const baseOf = (item) => baseNames.find((name) => item.base === name || item.base.endsWith(` ${name}`)) || item.base;
  const marked = (row) => {
    const on = MARKS.filter(([id]) => filter.marks.includes(id)); const others = on.filter(([id]) => id !== 'letGo');
    return (on.length === others.length || isLetGo(row)) && (!others.length || others.some(([, , test]) => test(row)));
  };
  const inPrice = (row) => (!filter.priceMin || valueOf(row) >= Number(filter.priceMin)) && (!filter.priceMax || valueOf(row) <= Number(filter.priceMax));
  const matches = (row) => {
    if (!marked(row) || !inPrice(row) || (filter.lines.length && !filter.lines.includes(String(Math.min(row.roll.count, 6))))) return false;
    if (!rolled.has(row)) rolled.set(row, { ...row.item, stats: row.roll.lines });
    return matchesFilter(rolled.get(row), filter) && (!filter.bases.length || (HANDS.has(slotOf(row.item)) && filter.bases.includes(baseOf(row.item))));
  };
  const ruleText = ([key, rule]) => `${statLabel(key)}${rule.min ? ` ≥${rule.min}` : ''}`;
  // What is on: a label and how to take it off. top: its control is above the list, not in the panel.
  const active = () => {
    const each = (key, labelOf) => filter[key].map((value) => ({ label: labelOf(value), clear: () => { filter[key] = filter[key].filter((entry) => entry !== value); } }));
    return [
      ...MARKS.filter(([id]) => filter.marks.includes(id)).map(([id, label]) => ({ label, clear: () => { filter.marks = filter.marks.filter((entry) => entry !== id); } })),
      filter.lines.length && { label: `${[...filter.lines].sort().join(', ')} ออฟ`, clear: () => { filter.lines = []; } },
      (filter.priceMin || filter.priceMax) && { label: `ราคา ${filter.priceMin ? Number(filter.priceMin).toLocaleString('en-US') : '0'} ถึง ${filter.priceMax ? Number(filter.priceMax).toLocaleString('en-US') : 'ไม่จำกัด'}`, clear: () => { filter.priceMin = ''; filter.priceMax = ''; } },
      filter.text.trim() && { label: `"${filter.text.trim()}"`, top: true, clear: () => { filter.text = ''; } },
      ...each('bases', (name) => name), ...each('slots', (slot) => SLOT_LABEL[slot] || slot), ...each('traits', (id) => TRAITS[id]),
      ...each('tiers', (tier) => (tier === '0' ? 'ไม่มี Tier' : `Tier ${tier}`)), ...each('jobs', (job) => job),
      (filter.refineMin > 0 || filter.refineMax < 10) && { label: `+${filter.refineMin} ถึง +${filter.refineMax}`, clear: () => { filter.refineMin = 0; filter.refineMax = 10; } },
      ...GROUPS.map(([group]) => {
        const on = Object.entries(filter.stats).filter(([key, rule]) => rule.on && groupOf(key) === group);
        return on.length && { label: on.map(ruleText).join(Math.min(filter.needs[group], on.length) >= on.length ? ' และ ' : ' หรือ '), clear: () => { for (const [key] of on) filter.stats[key] = { ...filter.stats[key], on: false }; } };
      }),
    ].filter(Boolean);
  };
  const search = el('input', 'inv-text triage-search'); search.type = 'search'; search.placeholder = 'ค้นหาชื่อ / เซต / การ์ด'; search.setAttribute('aria-label', 'ค้นหา');
  search.addEventListener('input', () => { filter.text = search.value; changed(); });

  const section = (key, title, summary) => {
    const node = el('details', 'inv-section'); node.dataset.key = key; node.open = !closed.has(key);
    const head = el('summary'); head.append(el('span', 'inv-sum-title', title)); if (summary) head.append(el('span', 'inv-sum-sel', summary)); node.append(head);
    node.addEventListener('toggle', () => { if (node.open) closed.delete(key); else closed.add(key); localStorage.setItem(CLOSED_KEY, JSON.stringify([...closed])); });
    return node;
  };
  const chips = (key, title, values, labelOf, countOf) => {
    const node = section(key, title, filter[key].map(labelOf).join(', ')); const row = el('div', 'inv-chips');
    for (const value of [...new Set([...values, ...filter[key]])]) {
      const count = countOf?.(value); const button = el('button', 'inv-chip', count === undefined ? labelOf(value) : `${labelOf(value)} (${count})`); button.type = 'button';
      button.setAttribute('aria-pressed', String(filter[key].includes(value)));
      button.addEventListener('click', () => { filter[key] = filter[key].includes(value) ? filter[key].filter((entry) => entry !== value) : [...filter[key], value]; changed(); });
      row.append(button);
    }
    node.append(row); return node;
  };
  const statSection = ([group, title, color], count) => {
    const keys = [...new Set([...(group === 'main' ? MAIN : []), ...count.keys(), ...Object.keys(filter.stats)])].filter((key) => groupOf(key) === group && (group === 'main' || count.has(key) || filter.stats[key]?.on))
      .sort((a, b) => (group === 'main' ? 0 : (count.get(b) || 0) - (count.get(a) || 0)));
    if (!keys.length) return null;
    const node = section(`stats-${group}`, title, Object.entries(filter.stats).filter(([key, rule]) => rule.on && groupOf(key) === group).map(ruleText).join(', ')); node.style.setProperty('--grp', color);
    const need = el('label', 'inv-need', 'ต้องตรงอย่างน้อย '); const select = el('select');
    for (let n = 0; n <= Math.max(keys.length, Number(filter.needs[group]) || 1); n += 1) { const option = el('option', '', n ? `${n} อย่าง` : 'ไม่บังคับ'); option.value = String(n); select.append(option); }
    select.value = String(filter.needs[group] ?? 1); select.addEventListener('change', () => { filter.needs = { ...filter.needs, [group]: Number(select.value) }; changed(); });
    need.append(select); const list = el('div', 'inv-stats');
    for (const key of keys) {
      const rule = filter.stats[key] || { on: false, min: '', pin: false };
      const row = el('div', `inv-stat${rule.on ? ' on' : ''}`); const label = el('label'); const box = el('input'); box.type = 'checkbox'; box.checked = rule.on;
      label.append(box, ` ${statLabel(key)} `, el('small', 'inv-cnt', String(count.get(key) || 0)));
      const min = el('input', 'inv-min'); min.type = 'number'; min.min = '0'; min.placeholder = '≥'; min.value = rule.min; min.setAttribute('aria-label', `${statLabel(key)} อย่างน้อย`);
      const pin = el('button', 'inv-pin', '📌'); pin.type = 'button'; pin.title = 'ต้องมีในทุกชิ้น'; pin.setAttribute('aria-pressed', String(rule.pin));
      const save = (values) => { filter.stats[key] = { ...(filter.stats[key] || rule), ...values }; changed(); };
      box.addEventListener('change', () => save({ on: box.checked }));
      min.addEventListener('input', () => { if (min.value) box.checked = true; row.classList.toggle('on', box.checked); save({ min: min.value, on: box.checked }); });
      pin.addEventListener('click', () => save({ pin: !rule.pin, on: true }));
      row.append(label, min, pin); list.append(row);
    }
    node.append(need, list); return node;
  };
  const presetBar = () => {
    const bar = el('div', 'inv-presets'); const saved = read(PRESETS_KEY, {});
    const select = el('select'); select.setAttribute('aria-label', 'ตัวกรองที่บันทึกไว้');
    for (const name of ['', ...Object.keys(saved)]) { const option = el('option', '', name || '— ตัวกรองที่บันทึกไว้ —'); option.value = name; select.append(option); }
    select.value = Object.hasOwn(saved, chosenPreset) ? chosenPreset : '';
    select.addEventListener('change', () => {
      chosenPreset = select.value; const picked = read(PRESETS_KEY, {})[chosenPreset]; if (!picked) return;
      filter = { ...blank(), ...JSON.parse(JSON.stringify(picked)) };
      filter.slots = [...new Set(filter.slots.map((slot) => slotOf({ slot })))];
      // Sets and "ที่เก็บ" have their own controls on this page.
      sets.clear(); for (const id of filter.sets) sets.add(id);
      filter.sets = []; filter.sources = []; changed(true);
    });
    const name = el('input'); name.type = 'text'; name.maxLength = 40; name.placeholder = 'ชื่อตัวกรอง'; name.setAttribute('aria-label', 'ชื่อตัวกรองที่จะบันทึก');
    const save = el('button', 'icon-action text-action', 'บันทึก'); save.type = 'button';
    save.addEventListener('click', () => {
      const label = name.value.trim(); if (!label) return;
      localStorage.setItem(PRESETS_KEY, JSON.stringify({ ...read(PRESETS_KEY, {}), [label]: { ...filter, sets: [...sets].filter((id) => id !== 'none') } })); chosenPreset = label; draw(lastRows, true);
    });
    bar.append(select, el('span'), name, save); return bar;
  };

  const priceSection = () => {
    const node = section('price', 'ช่วงราคา'); const range = el('div', 'inv-range');
    for (const [key, label] of [['priceMin', 'ราคาต่ำสุด'], ['priceMax', 'ราคาสูงสุด']]) {
      const input = el('input'); input.type = 'number'; input.min = '0'; input.step = '1000'; input.placeholder = label; input.value = filter[key]; input.setAttribute('aria-label', label);
      input.addEventListener('input', () => { filter[key] = input.value; changed(); });
      range.append(input);
    }
    node.append(range); return node;
  };
  // How many of the rows each state has; one without any is only shown while it is on.
  const drawMarks = (rows) => marksEl.replaceChildren(...MARKS.map(([id, label, test]) => [id, label, rows.filter(test).length]).filter(([id, , count]) => count || filter.marks.includes(id)).map(([id, label, count]) => {
    const button = el('button', 'inv-chip', `${label} ${count.toLocaleString('en-US')}`); button.type = 'button'; button.setAttribute('aria-pressed', String(filter.marks.includes(id)));
    button.addEventListener('click', () => { filter.marks = filter.marks.includes(id) ? filter.marks.filter((entry) => entry !== id) : [...filter.marks, id]; changed(); });
    return button;
  }));

  const toggleMark = (id) => { filter.marks = filter.marks.includes(id) ? filter.marks.filter((entry) => entry !== id) : [...filter.marks, id]; changed(); };
  let lastRows = [];
  // rows: the chosen account's pieces, for the choices and their counts. Not redrawn while something is being typed in it.
  function draw(rows, force = false) {
    lastRows = rows; if (document.activeElement !== search) search.value = filter.text;
    const hands = rows.filter((row) => HANDS.has(slotOf(row.item)));
    const all = [...new Set(hands.map((row) => row.item.base))].sort((a, b) => a.length - b.length || a.localeCompare(b));
    baseNames = all.filter((name) => !all.some((other) => other.length < name.length && name.endsWith(` ${other}`)));
    const active = document.activeElement;
    if (!force && panel.contains(active) && /^(number|search|text)$/.test(active.type)) return;
    const tally = (keyOf, list = rows) => { const count = new Map(); for (const row of list) for (const key of keyOf(row)) count.set(key, (count.get(key) || 0) + 1); return count; };
    const lineCount = tally((row) => [String(Math.min(row.roll.count, 6))]);
    const statCount = tally((row) => Object.keys(row.roll.lines)); const slotCount = tally((row) => [slotOf(row.item)]); const baseCount = tally((row) => [baseOf(row.item)], hands);
    const refine = section('refine', 'ระดับตีบวก', `+${filter.refineMin} ถึง +${filter.refineMax}`); const range = el('div', 'inv-range');
    for (const [key, label] of [['refineMin', 'ตีบวกต่ำสุด'], ['refineMax', 'ตีบวกสูงสุด']]) {
      const input = el('input'); input.type = 'range'; input.min = '0'; input.max = '10'; input.value = String(filter[key]); input.setAttribute('aria-label', label);
      input.addEventListener('change', () => { filter[key] = Number(input.value); if (filter.refineMin > filter.refineMax) filter[key === 'refineMin' ? 'refineMax' : 'refineMin'] = filter[key]; changed(); });
      range.append(input);
    }
    refine.append(range);
    const top = panel.scrollTop;
    panel.replaceChildren(presetBar(),
      chips('bases', 'ชนิดแหวน / อาวุธ / มือซ้าย', [...baseCount.keys()].sort((a, b) => baseCount.get(b) - baseCount.get(a)), (name) => name, (name) => baseCount.get(name) || 0),
      chips('lines', 'จำนวนออฟ (นับ DEF/MDEF)', ['1', '2', '3', '4', '5', '6'], (value) => `${value} ออฟ`, (value) => lineCount.get(value) || 0), priceSection(),
      ...GROUPS.map((group) => statSection(group, statCount)).filter(Boolean),
      chips('traits', 'ลักษณะ (ต้องตรงทุกข้อ)', Object.keys(TRAITS), (id) => TRAITS[id]), chips('slots', 'ช่องสวมใส่', [...slotCount.keys()], (slot) => SLOT_LABEL[slot] || slot, (slot) => slotCount.get(slot) || 0),
      chips('jobs', 'อาชีพ', JOBS, (job) => job), chips('tiers', 'คุณภาพ (Tier)', ['0', '1', '2', '3', '4', '5', '6'], (tier) => (tier === '0' ? 'ทั่วไป' : `Tier ${tier}`)), refine);
    panel.scrollTop = top;
  }
  return { panel, marks: marksEl, search, drawMarks, matches, active, toggleMark, draw, clear: () => { filter = blank(); chosenPreset = ''; } };
}
