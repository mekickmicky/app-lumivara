import { buildDetailNodes, buildItems, iconFor, loadIcons, statLabel } from './inventory-view.js';

// Worn equipment of one character, read from the game's own equipment window and laid out like
// the "ไอเทมที่สวมใส่" block on the game's Explorer page.
const COLUMNS = [['head', 'mouth', 'sword', 'garment', 'accessory1'], ['face', 'armor', 'shield', 'shoes', 'accessory2']];
const SLOT_NAME = { head: 'ศีรษะบน', face: 'ศีรษะกลาง', mouth: 'ศีรษะล่าง', sword: 'มือขวา', shield: 'มือซ้าย', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', accessory1: 'เครื่องประดับ 1', accessory2: 'เครื่องประดับ 2' };
const CLASS_NAME = { novice: 'Novice', swordman: 'Swordsman', mage: 'Mage', archer: 'Archer', acolyte: 'Cleric', merchant: 'Merchant', thief: 'Thief', mamushi: 'Mamushi', nekobaku: 'Nekobaku', kensei: 'Kensei', ironfist: 'Iron Fist', necromancer: 'Wicked Necromancer', king: 'The King', sinister: 'Sinister', templar: 'Templar', angler: 'Angler', harvestknight: 'HarvestKnight', berserker: 'Blood Cutting', battlechef: 'Battle Chef', mechanist: 'Mechanist', spellblade: 'Spellblade', plaguedoctor: 'Plague Doctor' };
const TIER = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const timeText = (value) => value ? new Date(value).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
const slotAsset = (slot) => `slot-${slot.startsWith('accessory') ? 'accessory' : slot}`;

function wornBySlot(snapshot) {
  const slots = {};
  if (!snapshot?.equipment) return slots;
  for (const item of buildItems([{ characterName: snapshot.characterName, gear: [], worn: snapshot.equipment.items }])) if (item.at) slots[item.at] = item;
  return slots;
}

function nameNodes(item) {
  const nodes = [];
  if (item.refine) nodes.push(document.createTextNode(`+${item.refine} `));
  if (item.tier) { const tier = el('b', 'ex-eq-tier', TIER[item.tier]); tier.dataset.rarity = String(item.tier); nodes.push(tier, document.createTextNode(' ')); }
  nodes.push(document.createTextNode(`${item.base} ${/(?:\[[^\]]*\])+$/.exec(item.name)?.[0] || ''}`.trim()));
  return nodes;
}

export function createEquipmentView({ api, root, getProfiles }) {
  const select = root.querySelector('#equipment-character');
  const reload = root.querySelector('#equipment-reload');
  const status = root.querySelector('#equipment-status');
  const frame = root.querySelector('#equipment-frame');
  const detail = root.querySelector('#equipment-detail');
  const assets = new Map();
  let accountId = ''; let snapshot = null; let slots = {}; let selected = 'sword'; let run = 0;

  const setStatus = (message, error = false) => { status.textContent = message; status.classList.toggle('error', error); };
  // A two-handed weapon also fills the left hand.
  const itemAt = (slot) => slots[slot] || (slot === 'shield' && slots.sword?.twoHand ? slots.sword : undefined);

  function iconNode(item, slot) {
    const icon = el('i', 'ex-eq-icon'); if (item) icon.dataset.rarity = String(item.tier || 1);
    const src = item ? iconFor(item) || assets.get(slotAsset(slot)) : assets.get(slotAsset(slot));
    if (src) { const img = el('img'); img.src = src; img.alt = ''; icon.append(img); }
    if (item?.refine) icon.append(el('b', 'ex-eq-refine', `+${item.refine}`));
    return icon;
  }

  function closeDetail() { detail.classList.remove('open'); detail.replaceChildren(); }
  function openDetail(item) { detail.replaceChildren(...buildDetailNodes(item, closeDetail)); detail.classList.add('open'); }

  function pick(slot) {
    selected = slot;
    const item = itemAt(slot);
    for (const button of frame.querySelectorAll('.ex-eq-slot')) button.setAttribute('aria-pressed', String(button.dataset.slot === slot));
    const title = el('strong'); const line = el('span', 'ex-eq-line');
    if (!item) { title.textContent = `${SLOT_NAME[slot]} · ยังไม่ได้สวมใส่`; line.textContent = 'คลิกที่ช่องเพื่อดูรายละเอียด'; }
    else {
      title.append(...nameNodes(item));
      if (item !== slots[slot]) line.textContent = 'อาวุธสองมือ · ถือด้วยมือซ้ายด้วย';
      else for (const [key, value] of Object.entries(item.stats).filter(([, amount]) => amount)) {
        if (line.childNodes.length) line.append(' · ');
        line.append(el('span', item.topKeys.has(key) ? 'ex-top' : '', `${statLabel(key, false)} ${value > 0 ? '+' : ''}${value}${key.endsWith('%') ? '%' : ''}`));
      }
    }
    const picked = el('span', 'ex-eq-picked'); picked.append(iconNode(item, slot));
    const text = el('div'); text.append(title, line);
    const open = el('button', 'ex-eq-open', 'ดูรายละเอียด'); open.type = 'button'; open.disabled = !item;
    open.addEventListener('click', () => { if (item) openDetail(item); });
    frame.querySelector('.ex-eq-detail').replaceChildren(picked, text, open);
    if (detail.classList.contains('open')) { if (item) openDetail(item); else closeDetail(); }
  }

  function render() {
    const profile = getProfiles().find((item) => item.id === accountId);
    const name = snapshot?.characterName || profile?.characterName || profile?.name || '';
    const title = el('h2', 'ex-eq-title'); title.id = 'equipment-title'; const small = el('small', '', 'อุปกรณ์'); small.setAttribute('aria-hidden', 'true');
    title.append(el('span', '', 'ไอเทมที่สวมใส่'), small);
    const columns = COLUMNS.map((names, index) => {
      const column = el('div', `ex-eq-col${index ? ' ex-eq-right' : ''}`);
      for (const slot of names) {
        const item = itemAt(slot);
        const button = el('button', `ex-eq-slot${item ? '' : ' ex-eq-empty'}${item && item !== slots[slot] ? ' ex-eq-two-hand' : ''}`); button.type = 'button'; button.dataset.slot = slot;
        const text = el('span'); const label = el('strong'); if (item) label.append(...nameNodes(item)); else label.textContent = 'ว่าง';
        text.append(el('small', '', SLOT_NAME[slot]), label); button.append(iconNode(item, slot), text);
        button.addEventListener('click', () => pick(slot));
        column.append(button);
      }
      return column;
    });
    const doll = el('div', 'ex-eq-doll'); doll.setAttribute('aria-hidden', 'true');
    const classId = snapshot?.equipment?.classId || '';
    const spriteUrl = assets.get(`class-${classId}`);
    if (spriteUrl) { const sprite = el('i', 'ex-eq-sprite'); sprite.dataset.classId = classId; sprite.style.backgroundImage = `url("${spriteUrl}")`; doll.append(sprite); }
    else if (profile?.avatar) { const avatar = el('img', 'ex-eq-avatar'); avatar.src = profile.avatar; avatar.alt = ''; doll.append(avatar); }
    const badge = snapshot?.equipment?.classText || (CLASS_NAME[classId] || profile?.className || '').toUpperCase();
    if (badge) doll.append(el('b', 'ex-eq-class', badge));
    const plaque = el('div', 'ex-eq-plaque', 'LUMIVARA ONLINE'); plaque.setAttribute('aria-hidden', 'true');
    if (assets.get('frame')) frame.style.setProperty('--eq-frame', `url("${assets.get('frame')}")`);
    frame.replaceChildren(title, el('p', 'ex-eq-plate', name), ...columns, doll, el('div', 'ex-eq-detail'), plaque);
    pick(selected);
  }

  async function show(found, token, keepSelection) {
    snapshot = found?.equipment ? found : null; slots = wornBySlot(snapshot);
    if (!keepSelection) selected = slots.sword ? 'sword' : COLUMNS.flat().find((slot) => itemAt(slot)) || 'sword';
    render();
    const classId = snapshot?.equipment.classId;
    const ids = [...new Set(['frame', ...COLUMNS.flat().map(slotAsset), ...(classId ? [`class-${classId}`] : [])])].filter((id) => !assets.has(id));
    const [loaded] = await Promise.all([ids.length ? api.getEquipmentAssets(ids) : {}, loadIcons(api, Object.values(slots))]);
    for (const [id, url] of Object.entries(loaded || {})) assets.set(id, url);
    if (token === run) render();
  }

  function describe() {
    if (!snapshot) return 'ยังไม่เคยอ่านของสวมใส่ของตัวละครนี้';
    const { readAt, preset, items } = snapshot.equipment;
    return `อ่านจากในเกมเมื่อ ${timeText(readAt)}${preset ? ` · Preset ${preset}` : ''}${items.length ? '' : ' · ไม่ได้สวมอุปกรณ์'}`;
  }

  // The last read shows at once, then the game's own equipment window is opened and read again.
  async function load({ keepSelection = false } = {}) {
    const token = ++run;
    const profile = getProfiles().find((item) => item.id === accountId);
    if (!keepSelection) closeDetail();
    reload.disabled = true;
    if (!profile) { await show(null, token, false); if (token === run) setStatus('ยังไม่มีบัญชีเกม', true); return; }
    setStatus('กำลังเปิดหน้าอุปกรณ์ในเกม…');
    try {
      const reading = api.readEquipment(accountId).catch((error) => ({ success: false, message: error.message || String(error) }));
      const wanted = String(profile.characterName || '').toLowerCase();
      const saved = wanted ? (await api.listInventory()).find((item) => item.characterName.toLowerCase() === wanted) : null;
      if (token !== run) return;
      await show(saved, token, keepSelection);
      const result = await reading;
      if (token !== run) return;
      if (result?.success) await show(result.snapshot, token, true);
      if (token === run) setStatus(result?.success ? describe() : `อ่านจากในเกมไม่ได้: ${result?.message || 'ไม่ทราบสาเหตุ'} · ${describe()}`, !result?.success);
    } catch (error) {
      if (token === run) setStatus(`โหลดของสวมใส่ไม่สำเร็จ: ${error.message || error}`, true);
    } finally { if (token === run) reload.disabled = false; }
  }

  select.addEventListener('change', () => { accountId = select.value; void load(); });
  reload.addEventListener('click', () => { void load({ keepSelection: true }); });

  return {
    open(id) {
      const profiles = getProfiles();
      accountId = profiles.some((profile) => profile.id === id) ? id : profiles[0]?.id || '';
      select.replaceChildren(...profiles.map((profile) => new Option(profile.characterName || profile.name, profile.id)));
      select.value = accountId;
      return load();
    },
    // Esc closes the item details first, then the panel.
    closeDetail() { const open = detail.classList.contains('open'); closeDetail(); return open; },
    stop() { run += 1; closeDetail(); },
  };
}
