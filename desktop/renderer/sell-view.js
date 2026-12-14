const PRICE_KEY = 'lumivara-sell-prices';
const MAX_SELECT = 50;
const CONFIDENCE = { high: 'แม่น', medium: 'พอใช้', low: 'คร่าวๆ', none: 'ไม่มีข้อมูล' };
const SLOT_LABEL = { sword: 'อาวุธ', shield: 'มือซ้าย', head: 'หัวบน', face: 'หัวกลาง', mouth: 'หัวล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', ammo: 'กระสุน' };
const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];
const SET_NAME = { might: 'Warlord', arcana: 'Archmage', phantom: 'Phantom Dancer', hawkeye: 'Hawkeye', sage: 'Mystic Sage', fortune: 'Lucky Star', bastion: 'Iron Bastion', bloodlord: 'Blood Lord', executioner: 'Executioner', breaker: 'Armor Breaker', spellbreaker: 'Spell Breaker' };

const iconIds = (item) => (['sword', 'shield'].includes(item.slot) ? [String(item.name).replace(/^\+\d+ /, '').replace(/^(?:I|II|III|IV|V|VI) /, '').replace(/\s*\[.*\]$/, '').split(' ').pop().toLowerCase(), item.slot] : [item.slot]);
const iconCache = new Map();
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');
const loadPrices = () => { try { return JSON.parse(localStorage.getItem(PRICE_KEY) || '{}'); } catch { return {}; } };

export function finalPrice(item, overrides) {
  const typed = Number(overrides[item.key]);
  return Number.isFinite(typed) && typed > 0 ? typed : item.estimate?.price || 0;
}

export function createSellView({ api, root, setStatus }) {
  const listEl = root.querySelector('#sell-list');
  const summaryEl = root.querySelector('#sell-summary');
  const minInput = root.querySelector('#sell-min');
  const sourceSelect = root.querySelector('#sell-source');
  const unknownBox = root.querySelector('#sell-show-unknown');
  let items = []; let overrides = loadPrices(); const selected = new Set();
  let meta = { sales: 0, updatedAt: 0 };

  async function loadIcons(list) {
    const wanted = [...new Set(list.flatMap(iconIds))].filter((id) => /^[a-z0-9_]+$/.test(id) && !iconCache.has(id));
    for (let i = 0; i < wanted.length; i += 100) {
      const chunk = wanted.slice(i, i + 100);
      const found = await api.getItemIcons(chunk);
      for (const id of chunk) iconCache.set(id, found[id] || '');
    }
  }

  const saveOverrides = () => { try { localStorage.setItem(PRICE_KEY, JSON.stringify(overrides)); } catch { /* storage unavailable */ } };
  const visibleItems = () => {
    const min = Number(minInput.value) || 0;
    return items.filter((item) => {
      const price = finalPrice(item, overrides);
      if (!price) return unknownBox.checked;
      return price >= min;
    }).sort((a, b) => finalPrice(b, overrides) - finalPrice(a, overrides));
  };

  function renderSummary(visible) {
    const chosen = items.filter((item) => selected.has(item.key));
    const total = chosen.reduce((sum, item) => sum + finalPrice(item, overrides), 0);
    summaryEl.textContent = `เลือกแล้ว ${chosen.length}/${MAX_SELECT} ชิ้น · รวม ${fmt(total)} Silver · แสดง ${visible.length} จาก ${items.length} ชิ้น`;
  }

  function renderRow(item) {
    const row = el('div', 'sell-row'); row.classList.toggle('sell-picked', selected.has(item.key));
    const box = el('input'); box.type = 'checkbox'; box.checked = selected.has(item.key); box.setAttribute('aria-label', `เลือก ${item.name}`);
    box.addEventListener('change', () => {
      if (box.checked && selected.size >= MAX_SELECT) { box.checked = false; setStatus(`เลือกได้สูงสุด ${MAX_SELECT} ชิ้น`); return; }
      if (box.checked) selected.add(item.key); else selected.delete(item.key);
      row.classList.toggle('sell-picked', box.checked); renderSummary(visibleItems());
    });
    const thumb = el('div', 'sell-icon');
    const src = iconIds(item).map((id) => iconCache.get(id)).find(Boolean);
    if (src) { const img = el('img'); img.src = src; img.alt = ''; thumb.appendChild(img); } else thumb.textContent = (item.slot || '?').slice(0, 2).toUpperCase();
    const info = el('div', 'sell-info');
    info.appendChild(el('strong', '', item.name));
    info.appendChild(el('small', '', `${item.character} · ${SLOT_LABEL[item.slot] || item.slot} · Tier ${ROMAN[item.tier] || item.tier}${item.set ? ` · ${SET_NAME[item.set] || item.set}` : ''}${item.source === 'storage' ? ' · คลัง' : ''}`));
    const top = new Set(item.top || []);
    const statLine = el('small', 'sell-stats');
    for (const [key, value] of Object.entries(item.bonuses || {}).sort((a, b) => b[1] - a[1])) {
      statLine.appendChild(el('span', top.has(key) ? 'sell-stat top' : 'sell-stat', `${key.toUpperCase()} ${value}`));
    }
    if (!statLine.childNodes.length) statLine.textContent = 'ไม่มีสเตตัส';
    info.appendChild(statLine);
    const est = item.estimate || {};
    const estCell = el('div', 'sell-est');
    estCell.title = (est.comps || []).map((comp) => `${fmt(comp.price)} · ${SET_NAME[comp.set] || comp.set || 'ไม่มีเซต'} · ${Object.entries(comp.bonuses || {}).map(([key, value]) => `${key} ${value}`).join(' ')}`).join('\n');
    estCell.appendChild(el('b', '', est.price ? fmt(est.price) : '—'));
    estCell.appendChild(el('small', '', est.price ? `${fmt(est.low)}–${fmt(est.high)} · ${est.samples} ตัวอย่าง · ${CONFIDENCE[est.confidence]}` : 'ไม่มีราคาเทียบ'));
    const input = el('input', 'sell-price'); input.type = 'number'; input.min = '0'; input.step = '1000';
    input.placeholder = est.price ? String(est.price) : '0'; input.value = overrides[item.key] || '';
    input.setAttribute('aria-label', `ราคาที่ต้องการของ ${item.name}`);
    const commit = (value) => {
      const number = Math.max(0, Math.round(Number(value) || 0));
      if (number) overrides[item.key] = number; else delete overrides[item.key];
      saveOverrides(); input.value = number || ''; renderSummary(visibleItems());
    };
    input.addEventListener('change', () => commit(input.value));
    const buttons = el('div', 'sell-steps');
    for (const [label, step] of [['+1k', 1000], ['+10k', 10000], ['+100k', 100000]]) {
      const button = el('button', 'icon-action text-action', label); button.type = 'button';
      button.addEventListener('click', () => commit((Number(overrides[item.key]) || 0) + step));
      buttons.appendChild(button);
    }
    const ok = el('button', 'icon-action text-action primary', est.price ? 'OK' : 'ล้าง'); ok.type = 'button';
    ok.title = est.price ? 'ใช้ราคาประเมิน' : 'ล้างราคาที่ใส่';
    ok.addEventListener('click', () => commit(0)); buttons.appendChild(ok);
    const pick = el('div', 'sell-pick-area'); pick.append(thumb, info, estCell);
    // Clicking anywhere on the item's info toggles its checkbox.
    pick.addEventListener('click', () => box.click());
    row.append(box, pick, input, buttons);
    return row;
  }

  function render() {
    const visible = visibleItems();
    listEl.replaceChildren(...(visible.length ? visible.map(renderRow) : [el('p', 'settings-status', items.length ? 'ไม่มีของที่ราคาถึงเกณฑ์' : 'ยังไม่มีข้อมูลอุปกรณ์ ไปซิงก์ที่หน้าคลังอุปกรณ์ก่อน')]));
    renderSummary(visible);
  }

  async function reload() {
    const result = await api.getSellList({ sources: sourceSelect.value === 'both' ? ['bag', 'storage'] : ['bag'] });
    items = result.items || []; meta = result;
    try { await loadIcons(items); } catch { /* icons are optional */ }
    for (const key of [...selected]) if (!items.some((item) => item.key === key)) selected.delete(key);
    const age = meta.updatedAt ? `อัปเดตราคา ${new Date(meta.updatedAt).toLocaleString('th-TH')}` : 'ยังไม่ได้ดึงประวัติขาย';
    setStatus(`${meta.sales} รายการขายที่ใช้เทียบ · ${age}`);
    render();
  }

  async function updateHistory() {
    const button = root.querySelector('#sell-update'); button.disabled = true;
    const off = api.onMarketHistoryProgress?.((progress) => setStatus(`กำลังดึงประวัติขาย… ${progress.pages} หน้า · ${progress.sales} รายการ`));
    setStatus('กำลังดึงประวัติขาย…');
    try {
      const result = await api.updateMarketHistory();
      if (!result?.success) setStatus(`ดึงประวัติไม่สำเร็จ: ${result?.reason || 'ไม่ทราบสาเหตุ'}`);
      else await reload();
    } finally { off?.(); button.disabled = false; }
  }

  root.querySelector('#sell-update').addEventListener('click', () => { void updateHistory(); });
  root.querySelector('#sell-pick').addEventListener('click', () => {
    selected.clear();
    for (const item of visibleItems().filter((entry) => finalPrice(entry, overrides) > 0).slice(0, MAX_SELECT)) selected.add(item.key);
    render();
  });
  root.querySelector('#sell-clear').addEventListener('click', () => { selected.clear(); render(); });
  root.querySelector('#sell-copy').addEventListener('click', async () => {
    const lines = items.filter((item) => selected.has(item.key)).map((item) => `${item.character}\t${item.name}\t${item.serial || ''}\t${finalPrice(item, overrides)}`);
    try { await navigator.clipboard.writeText(lines.join('\n')); setStatus(`คัดลอก ${lines.length} รายการแล้ว`); } catch { setStatus('คัดลอกไม่สำเร็จ'); }
  });
  for (const control of [minInput, sourceSelect, unknownBox]) control.addEventListener('change', () => { if (control === sourceSelect) void reload(); else render(); });

  return { refresh: reload };
}
