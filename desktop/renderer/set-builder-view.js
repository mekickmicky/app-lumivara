import { buildItems, iconFor, loadIcons, onlineSnapshots, statLabel } from './inventory-view.js';
import {
  ALL_SLOTS, ARMOR_SLOTS, MAIN_STATS, SET_BONUS, WEAPON_OPTIONS,
  attackKeyOf, balancedOptions, buildSet, candidatesFor, freeItems, needsHit, setIdOf, targetPieces,
} from './set-builder-core.mjs';
import { createSetMail } from './set-mail.mjs';

const STORE_KEY = 'lumivara-set-builder'; // choices per class under `job:<class id>`; plain names are from when they were kept per character
const JOB_KEY = 'lumivara-set-builder-job';
const PRESET_KEY = 'lumivara-set-builder-use-presets';
const TIER_KEY = 'lumivara-set-builder-tiers';
// Lower tiers are never offered. The number is the level a piece can be worn from.
const TIERS = [[5, 'V', 100], [6, 'VI', 121]];
const SLOT_NAME = { head: 'หัวบน', face: 'หัวกลาง', mouth: 'หัวล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', sword: 'อาวุธ', shield: 'มือซ้าย', accessory1: 'แหวน 1', accessory2: 'แหวน 2' };
const SOURCE_NAME = { storage: 'คลัง', bag: 'กระเป๋า', preset: 'Preset' };
// Class names as weapon-jobs.json spells them.
const JOB = { novice: 'Novice', swordman: 'Swordsman', mage: 'Mage', archer: 'Archer', acolyte: 'Cleric', merchant: 'Merchant', thief: 'Thief', mamushi: 'Mamushi', nekobaku: 'Nekobaku', kensei: 'Kensei', ironfist: 'Iron Fist', necromancer: 'Wicked Necromancer', king: 'The King', sinister: 'Sinister', templar: 'Templar', angler: 'Angler', harvestknight: 'HarvestKnight', berserker: 'Berserker', battlechef: 'Battlechef', spellblade: 'Spellblade', mechanist: 'Mechanist' };
const MAGIC = ['mage', 'nekobaku', 'necromancer'];
const RARITY = { breaker: 'legend', spellbreaker: 'legend', executioner: 'legend', fortune: 'rare', bastion: 'rare', bloodlord: 'rare' };
// ATK/MATK per point as given by the player. The wiki names no number, so both stay editable.
const PER_POINT = { str: 5, int: 3 };
const PIECES = ARMOR_SLOTS.length;
const CANDIDATES_SHOWN = 60;

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const button = (className, text, onClick) => { const node = el('button', className, text); node.type = 'button'; node.addEventListener('click', onClick); return node; };
const statText = (key, value) => `${statLabel(key, false)} ${value > 0 ? '+' : ''}${value}${key.endsWith('%') ? '%' : ''}`;
const sum = (counts) => Object.values(counts).reduce((total, value) => total + value, 0);

function loadStore() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {}; } catch (error) { console.warn('set builder: saved choices could not be read, starting empty', error); return {}; }
}

function loadTiers() {
  const all = TIERS.map(([tier]) => tier);
  try { const saved = JSON.parse(localStorage.getItem(TIER_KEY) || 'null'); const kept = all.filter((tier) => saved?.includes?.(tier)); return kept.length ? kept : all; }
  catch (error) { console.warn('set builder: saved tiers could not be read, using V and VI', error); return all; }
}

export function createSetBuilderView({ api, root, getProfiles, getAllProfiles, setStatus }) {
  const jobEl = root.querySelector('#set-builder-job');
  const configEl = root.querySelector('#set-builder-config');
  const resultEl = root.querySelector('#set-builder-result');
  const store = loadStore();
  const mail = getAllProfiles ? createSetMail({ api, buildItems, getProfiles, getAllProfiles, statText }) : null; // not on the web page, which has no game
  let tiers = loadTiers(); let usePresets = localStorage.getItem(PRESET_KEY) === '1'; let items = []; let wornItems = [];
  let snapshots = []; let free = []; let job = JOB[localStorage.getItem(JOB_KEY)] ? localStorage.getItem(JOB_KEY) : ''; let pins = {}; let picking = ''; let pickSet = '';

  const blank = () => ({ main: MAGIC.includes(job) ? 'int' : 'str', subs: {}, targets: {}, auto: true, options: [], perPoint: { ...PER_POINT } });
  function config() {
    const key = `job:${job}`;
    if (!store[key]) {
      // A class that was never set up starts from what was once chosen for a character of it.
      const earlier = snapshots.filter((item) => item.classId === job).map((item) => store[item.characterName]).find((choice) => choice && sum({ ...choice.subs, ...choice.targets }));
      store[key] = earlier ? structuredClone(earlier) : blank();
    }
    return store[key];
  }
  const save = () => { try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (error) { console.warn('set builder: choices could not be saved', error); } };
  const optionsOf = (choice) => (choice.auto ? balancedOptions(choice.main, choice.targets) : choice.options);
  function solverConfig() {
    const choice = config();
    return { main: choice.main, subs: choice.subs, targets: choice.targets, options: optionsOf(choice), perPoint: Number(choice.perPoint[choice.main]) || 0, job: JOB[job], level: 0 }; // no level: the tiers chosen say what may be used
  }
  const change = () => { save(); render(); };

  function stepper(label, value, canAdd, set, className = '', title = '') {
    const row = el('div', `sb-step ${className}${value ? ' on' : ''}`); if (title) row.title = title;
    const minus = button('sb-step-btn', '−', () => set(value - 1)); minus.disabled = !value; minus.setAttribute('aria-label', `ลด ${label}`);
    const plus = button('sb-step-btn', '+', () => set(value + 1)); plus.disabled = !canAdd; plus.setAttribute('aria-label', `เพิ่ม ${label}`);
    row.append(el('span', '', label), minus, el('b', '', String(value)), plus);
    return row;
  }
  function section(title, note, ...nodes) {
    const box = el('section', 'sb-section'); const head = el('h3', '', title);
    if (note) head.append(el('small', '', note));
    box.append(head, ...nodes); return box;
  }

  function renderConfig() {
    const choice = config();
    const used = targetPieces(choice.targets);
    const sets = el('div', 'sb-steps');
    for (const [id, set] of Object.entries(SET_BONUS)) {
      const times = choice.targets[id] || 0;
      const gives = Object.entries(set.gives).map(([key, value]) => statText(key, value)).join(' · ') || set.text;
      sets.append(stepper(set.name, times, times < set.max && used + set.pieces <= PIECES, (value) => {
        if (value) choice.targets[id] = value; else delete choice.targets[id];
        change();
      }, `set-${RARITY[id] || 'common'}`, `${set.pieces} ชิ้นต่อ 1 โบนัส: ${gives}`));
    }

    const mains = el('div', 'inv-chips');
    for (const key of MAIN_STATS) {
      const chip = button('inv-chip', key.toUpperCase(), () => { choice.main = key; delete choice.subs[key]; change(); });
      chip.setAttribute('aria-pressed', String(choice.main === key)); mains.append(chip);
    }
    const attack = attackKeyOf(choice.main);
    if (attack) {
      const label = el('label', 'sb-point', `1 ${choice.main.toUpperCase()} = `); const input = el('input'); input.type = 'number'; input.min = '0'; input.step = '0.5';
      input.value = choice.perPoint[choice.main] ?? ''; input.placeholder = '?';
      input.addEventListener('change', () => { choice.perPoint[choice.main] = Math.max(0, Number(input.value) || 0); change(); });
      label.append(input, ` ${attack.toUpperCase()}`); label.title = 'ใช้เทียบอาวุธกับแหวนที่มี ATK/MATK ต่างกัน';
      mains.append(label);
    }

    const subs = el('div', 'sb-steps'); const subTotal = sum(choice.subs);
    for (const key of MAIN_STATS.filter((name) => name !== choice.main)) {
      subs.append(stepper(key.toUpperCase(), choice.subs[key] || 0, subTotal < PIECES, (value) => { if (value) choice.subs[key] = value; else delete choice.subs[key]; change(); }));
    }

    const options = el('div', 'inv-chips');
    const auto = button('inv-chip', 'อัตโนมัติ', () => { if (choice.auto) choice.options = optionsOf(choice); choice.auto = !choice.auto; change(); });
    auto.setAttribute('aria-pressed', String(choice.auto)); auto.title = 'เซตเจาะใช้ ATK%/MATK% · เซต ATK/MATK ใช้เจาะ'; options.append(auto);
    const chosen = optionsOf(choice);
    for (const key of WEAPON_OPTIONS) {
      const at = chosen.indexOf(key);
      const chip = button('inv-chip', at >= 0 ? `${at + 1}. ${statLabel(key)}` : statLabel(key), () => {
        choice.options = at >= 0 ? chosen.filter((name) => name !== key) : [...chosen, key].slice(0, 4);
        choice.auto = false; change();
      });
      chip.setAttribute('aria-pressed', String(at >= 0)); options.append(chip);
    }

    const presets = el('div', 'inv-chips');
    for (const [value, text] of [[false, 'ไม่ใช้ของใน Preset'], [true, 'ใช้ของใน Preset ด้วย']]) {
      const chip = button('inv-chip', text, () => {
        usePresets = value;
        try { localStorage.setItem(PRESET_KEY, value ? '1' : '0'); } catch (error) { console.warn('set builder: preset choice could not be saved', error); }
        sourceChanged();
      });
      chip.setAttribute('aria-pressed', String(usePresets === value)); presets.append(chip);
    }

    const tierChips = el('div', 'inv-chips');
    for (const [tier, name, level] of TIERS) {
      const on = tiers.includes(tier);
      const chip = button('inv-chip', `Tier ${name}`, () => {
        tiers = on ? tiers.filter((value) => value !== tier) : [...tiers, tier];
        try { localStorage.setItem(TIER_KEY, JSON.stringify(tiers)); } catch (error) { console.warn('set builder: tier choice could not be saved', error); }
        sourceChanged();
      });
      chip.setAttribute('aria-pressed', String(on)); chip.disabled = on && tiers.length === 1; chip.title = `ใส่ได้ตั้งแต่ Lv.${level}`; tierChips.append(chip);
    }

    const reset = button('icon-action text-action', 'ล้างค่าที่เลือก', () => { store[`job:${job}`] = blank(); pins = {}; picking = ''; change(); });
    configEl.replaceChildren(
      section('ของที่ใช้จัด', 'ไม่ใช้ของที่สวมอยู่', presets, tierChips),
      section('เซต', `${used}/${PIECES} ชิ้น`, sets),
      section('Stat หลัก', 'ต้องมีก่อนเสมอ', mains),
      section('Stat รอง', `${subTotal}/${PIECES} ชิ้น ไม่รวมอาวุธกับแหวน`, subs),
      section('อาวุธและแหวน', 'กดเรียงลำดับความสำคัญ', options),
      reset,
    );
  }

  function itemNode(item, choice) {
    const box = el('div', 'sb-item');
    const thumb = el('div', `inv-d-icon tier-${item.tier}`); const icon = iconFor(item);
    if (icon) { const img = el('img'); img.src = icon; img.alt = ''; thumb.append(img); }
    const info = el('div', 'sb-info'); const title = el('strong', '', item.name);
    const id = setIdOf(item); if (id) title.append(el('span', `sb-set set-${RARITY[id] || 'common'}`, SET_BONUS[id].name));
    const stats = el('div', 'sb-stats'); const wanted = [choice.main, ...Object.keys(choice.subs), ...choice.options];
    const order = (key) => { const at = wanted.indexOf(key); return at < 0 ? 99 : at; };
    for (const [key, value] of Object.entries(item.stats).filter(([, amount]) => amount).sort((a, b) => order(a[0]) - order(b[0]))) stats.append(el('span', wanted.includes(key) ? 'on' : '', statText(key, value)));
    info.append(title, el('small', '', `${item.character} · ${SOURCE_NAME[item.source] || item.source}${item.cards.length ? ` · ${item.cards.join(', ')}` : ''}`), stats);
    box.append(thumb, info); return box;
  }

  function renderPicker(slot, choice, current) {
    const box = el('div', 'sb-picker');
    const all = candidatesFor(free, slot, choice).filter((item) => !Object.entries(pins).some(([other, pinned]) => other !== slot && pinned.key === item.key));
    if (ARMOR_SLOTS.includes(slot)) {
      const select = el('select'); select.setAttribute('aria-label', 'กรองตามเซต');
      select.append(new Option('ทุกเซต', ''), ...Object.entries(SET_BONUS).map(([id, set]) => new Option(set.name, id))); select.value = pickSet;
      select.addEventListener('change', () => { pickSet = select.value; render(); }); box.append(select);
    }
    const shown = all.filter((item) => !pickSet || !ARMOR_SLOTS.includes(slot) || setIdOf(item) === pickSet);
    const list = el('div', 'sb-list');
    for (const item of shown.slice(0, CANDIDATES_SHOWN)) {
      const row = button(`sb-choice${current?.key === item.key ? ' on' : ''}`, undefined, () => { pins = { ...pins, [slot]: item }; picking = ''; render(); });
      row.append(itemNode(item, choice)); list.append(row);
    }
    if (!shown.length) list.append(el('p', 'inv-hint', 'ไม่มีของที่ใส่ช่องนี้ได้'));
    box.append(el('small', '', `ดีที่สุดก่อน · แสดง ${Math.min(shown.length, CANDIDATES_SHOWN)} จาก ${shown.length} ชิ้น`), list);
    return { box, items: shown.slice(0, CANDIDATES_SHOWN) };
  }

  function renderSummary(plan, choice) {
    const box = el('section', 'sb-summary');
    const line = el('p', 'sb-score', `คะแนนชุด ${plan.score}`); line.title = 'stat หลัก + stat รอง ของชุด 6 ชิ้น ไม่รวมตีบวก';
    box.append(line);
    const bonuses = plan.bonuses.map(({ id, times }) => `${SET_BONUS[id].name}${times > 1 ? ` ×${times}` : ''}: ${Object.entries(SET_BONUS[id].gives).map(([key, value]) => statText(key, value * times)).join(' · ') || SET_BONUS[id].text}`);
    box.append(el('p', '', bonuses.length ? bonuses.join(' | ') : 'ยังไม่ครบโบนัสเซตไหน'));
    if (plan.missing.length) box.append(el('p', 'sb-missing', `ของไม่พอ: ${plan.missing.map(({ kind, id, have, need }) => `${kind === 'set' ? SET_BONUS[id].name : id.toUpperCase()} ${have}/${need} ชิ้น`).join(' · ')}`));
    const keys = [...new Set([choice.main, ...Object.keys(choice.subs), ...choice.options, attackKeyOf(choice.main), 'flee', needsHit(choice.main) ? 'hit' : '', 'hp'].filter(Boolean))];
    const table = el('div', 'sb-totals');
    for (const key of keys) table.append(el('span', '', statText(key, plan.totals[key] || 0)));
    box.append(table, el('small', '', 'รวมตีบวกและโบนัสเซต ไม่รวมการ์ด'));
    return box;
  }

  function render() {
    if (!snapshots.length) { configEl.replaceChildren(); resultEl.replaceChildren(el('p', 'inv-hint', 'ยังไม่มีข้อมูลของ กด "ซิงก์ข้อมูล" ในหน้าคลังก่อน')); return; }
    renderConfig();
    const choice = solverConfig(); const plan = buildSet(free, choice, pins);
    const visible = Object.values(plan.picks).map((pick) => pick.item);
    const rows = el('div', 'sb-rows'); let opened = null;
    for (const slot of ALL_SLOTS) {
      const item = plan.picks[slot]?.item;
      const row = el('div', `sb-row${pins[slot] ? ' pinned' : ''}`);
      const actions = el('div', 'sb-actions');
      actions.append(button('icon-action text-action', picking === slot ? 'ปิด' : 'เลือกเอง', () => { picking = picking === slot ? '' : slot; pickSet = ''; render(); }));
      if (pins[slot]) actions.append(button('icon-action text-action', 'ให้แอปเลือก', () => { const { [slot]: dropped, ...rest } = pins; pins = rest; render(); }));
      const twoHanded = slot === 'shield' && plan.picks.sword?.item.twoHand;
      row.append(el('span', 'sb-slot', SLOT_NAME[slot]), item ? itemNode(item, choice) : el('p', 'inv-hint', twoHanded ? 'อาวุธสองมือ' : 'ไม่มีของที่ตรง'), actions);
      rows.append(row);
      if (picking === slot) { opened = renderPicker(slot, choice, item); rows.append(opened.box); }
    }
    const scroll = resultEl.scrollTop;
    const summary = renderSummary(plan, choice);
    if (mail && visible.length) { const open = button('icon-action text-action primary', 'ส่งของทั้งเซตทางจดหมาย', () => { mail.start(visible); mail.root.scrollIntoView({ block: 'start' }); }); open.title = 'รวมของในเซตนี้ไปไว้ที่ตัวเดียว ยังไม่ส่งจนกว่าจะกดยืนยัน'; summary.append(open); }
    resultEl.replaceChildren(summary, ...(mail ? [mail.root] : []), rows); resultEl.scrollTop = scroll;
    const waiting = [...visible, ...(opened?.items || [])].filter((item) => !iconFor(item) && !item.iconAsked);
    if (waiting.length) {
      for (const item of waiting) item.iconAsked = true;
      loadIcons(api, waiting).then(render).catch((error) => console.warn('set builder: item pictures could not be loaded', error));
    }
  }

  // A piece picked by hand may just have become unavailable.
  function sourceChanged() { applySource(); pins = Object.fromEntries(Object.entries(pins).filter(([, item]) => free.includes(item))); render(); }

  function applySource() {
    free = freeItems(items, wornItems, usePresets).filter((item) => tiers.includes(item.tier));
    // Worn and preset pieces can only be told apart for characters that have been read inside the game.
    const unread = snapshots.filter((item) => item.gear?.length && (!item.equipment || !item.bagReadAt)).map((item) => item.characterName);
    const presets = items.filter((item) => item.source === 'preset').length;
    setStatus(`เลือกจาก ${free.length.toLocaleString('th-TH')} ชิ้นของทุกตัวละคร · ไม่รวมของที่สวมอยู่ · ${usePresets ? 'รวม' : 'ไม่รวม'}ของใน Preset ${presets} ชิ้น${unread.length ? ` · ยังไม่ได้อ่านในเกม อาจมีของที่สวมหรือ Preset ปนมา: ${unread.join(', ')}` : ''}`);
  }

  // stay = the page is being used: pieces picked by hand stay as long as they are still there.
  async function refresh({ stay = false } = {}) {
    setStatus('กำลังโหลดของ…');
    try {
      snapshots = onlineSnapshots(await api.listInventory(), getProfiles());
      const worn = snapshots.filter((item) => item.equipment?.items?.length)
        .map((item) => ({ characterName: item.characterName, gear: [], worn: item.equipment.items }));
      items = buildItems(snapshots); wornItems = buildItems(worn);
      // Every class that can wear these tiers, the ones the user plays first.
      const played = (id) => snapshots.filter((item) => item.classId === id).length;
      const jobs = Object.keys(JOB).filter((id) => id !== 'novice').sort((a, b) => played(b) - played(a) || JOB[a].localeCompare(JOB[b]));
      const kept = stay && jobs.includes(job); if (!jobs.includes(job)) [job] = jobs;
      jobEl.replaceChildren(...jobs.map((id) => new Option(played(id) ? `${JOB[id]} (มี ${played(id)} ตัว)` : JOB[id], id))); jobEl.value = job;
      applySource();
      const same = (old) => free.find((item) => item.key === old.key && item.name === old.name && JSON.stringify(item.stats) === JSON.stringify(old.stats));
      pins = kept ? Object.fromEntries(Object.entries(pins).map(([slot, item]) => [slot, same(item)]).filter(([, item]) => item)) : {}; if (!kept) picking = '';
      render(); return true;
    } catch (error) { console.error('set builder: load failed', error); setStatus(`โหลดของไม่สำเร็จ: ${error.message || error}`); return false; }
  }

  jobEl.addEventListener('change', () => {
    job = jobEl.value; pins = {}; picking = '';
    try { localStorage.setItem(JOB_KEY, job); } catch (error) { console.warn('set builder: class could not be saved', error); }
    render();
  });
  return { refresh, closeInner() { const open = Boolean(picking); if (open) { picking = ''; render(); } return open; } };
}
