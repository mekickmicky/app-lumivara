// "จัดของ": keep / sell / salvage / review advice for every Tier VI piece. Advice only: the user acts in the game.
const MIN_KEY = 'lumivara-triage-min-sell';
const GROUPS = [['sell', 'ขาย'], ['salvage', 'ย่อย'], ['review', 'รอดู'], ['keep', 'เก็บ']];
const SLOT_LABEL = { sword: 'อาวุธ', shield: 'มือซ้าย', head: 'หัวบน', face: 'หัวกลาง', mouth: 'หัวล่าง', armor: 'ลำตัว', garment: 'ผ้าคลุม', shoes: 'รองเท้า', ammo: 'กระสุน', accessory1: 'เครื่องประดับ', accessory2: 'เครื่องประดับ' };
const SET_NAME = { might: 'Warlord', arcana: 'Archmage', phantom: 'Phantom Dancer', hawkeye: 'Hawkeye', sage: 'Mystic Sage', fortune: 'Lucky Star', bastion: 'Iron Bastion', bloodlord: 'Blood Lord', executioner: 'Executioner', breaker: 'Armor Breaker', spellbreaker: 'Spell Breaker' };
const SOURCE_LABEL = { bag: 'กระเป๋า', storage: 'คลัง' };

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');

export function createTriageView({ api, root, setStatus }) {
  const listEl = root.querySelector('#triage-list');
  const summaryEl = root.querySelector('#triage-summary');
  const tabsEl = root.querySelector('#triage-tabs');
  const characterSelect = root.querySelector('#triage-character');
  const sourceSelect = root.querySelector('#triage-source');
  const minInput = root.querySelector('#triage-min');
  let items = []; let characters = []; let group = 'sell';
  try { const saved = Number(localStorage.getItem(MIN_KEY)); if (saved > 0) minInput.value = String(saved); } catch (error) { console.warn('triage: saved minimum price unreadable, using default', error); }

  const inScope = (item) => (characterSelect.value === 'all' || item.character === characterSelect.value)
    && (sourceSelect.value === 'all' || item.source === sourceSelect.value);
  const visible = () => items.filter((item) => item.group === group && inScope(item))
    .sort((a, b) => (b.estimate?.price || 0) - (a.estimate?.price || 0) || a.character.localeCompare(b.character));

  function renderTabs() {
    tabsEl.replaceChildren(...GROUPS.map(([id, label]) => {
      const count = items.filter((item) => item.group === id && inScope(item)).length;
      const button = el('button', `icon-action text-action${id === group ? ' active' : ''}`, `${label} ${count}`); button.type = 'button';
      button.addEventListener('click', () => { group = id; render(); });
      return button;
    }));
  }

  function renderSummary() {
    const rows = characters.filter((character) => characterSelect.value === 'all' || character.name === characterSelect.value).map((character) => {
      const mine = items.filter((item) => item.character === character.name);
      const count = (id) => mine.filter((item) => item.group === id).length;
      const hidden = character.gearHidden ? ' · ⚠ ซ่อนกระเป๋าไว้ใน Explorer' : '';
      return el('div', 'triage-char', `${character.name} (${character.classId || '?'}) · กระเป๋า ${character.bag} · คลัง ${character.storage} · ขาย ${count('sell')} · ย่อย ${count('salvage')} · รอดู ${count('review')} · เก็บ ${count('keep')}${hidden}`);
    });
    summaryEl.replaceChildren(...rows);
  }

  function renderRow(item) {
    const row = el('div', `triage-row triage-${item.group}`);
    const info = el('div', 'sell-info');
    info.appendChild(el('strong', '', item.name));
    info.appendChild(el('small', '', `${item.character} · ${SOURCE_LABEL[item.source] || item.source} · ${SLOT_LABEL[item.slot] || item.slot}${item.set ? ` · ${SET_NAME[item.set] || item.set}` : ''}`));
    const top = new Set(item.top || []);
    const stats = el('small', 'sell-stats');
    for (const [key, value] of Object.entries(item.bonuses || {}).sort((a, b) => b[1] - a[1])) stats.appendChild(el('span', top.has(key) ? 'sell-stat top' : 'sell-stat', `${key.toUpperCase()} ${value}`));
    info.appendChild(stats);
    info.appendChild(el('small', 'triage-reason', item.reason));
    const est = item.estimate || {};
    const price = el('div', 'sell-est');
    price.appendChild(el('b', '', est.price ? fmt(est.price) : '—'));
    price.appendChild(el('small', '', est.price ? `${fmt(est.low)}–${fmt(est.high)} · ${est.samples} ตัวอย่าง` : 'ไม่มีราคาเทียบ'));
    row.append(info, price);
    return row;
  }

  function render() {
    renderTabs(); renderSummary();
    const list = visible();
    listEl.replaceChildren(...(list.length ? list.map(renderRow) : [el('p', 'settings-status', items.length ? 'ไม่มีของในกลุ่มนี้' : 'ยังไม่มีข้อมูลอุปกรณ์ ไปกดซิงก์ที่หน้าคลังอุปกรณ์ก่อน')]));
  }

  function fillCharacters() {
    const current = characterSelect.value || 'all';
    const options = [el('option', '', 'ทุกตัวละคร')]; options[0].value = 'all';
    for (const character of characters) { const option = el('option', '', character.name); option.value = character.name; options.push(option); }
    characterSelect.replaceChildren(...options);
    characterSelect.value = characters.some((character) => character.name === current) ? current : 'all';
  }

  async function refresh() {
    setStatus('กำลังคัดของ…');
    const minSell = Number(minInput.value) || 0;
    const result = await api.getTriage({ minSell });
    items = result.items || []; characters = result.characters || [];
    fillCharacters();
    const age = result.updatedAt ? `ราคาตลาดอัปเดต ${new Date(result.updatedAt).toLocaleString('th-TH')}` : 'ยังไม่ได้ดึงประวัติขาย (ไปกด "อัปเดตราคาตลาด" ในหน้าขายของ)';
    setStatus(`Tier VI ${items.length} ชิ้น · ขายเมื่อราคา ≥ ${fmt(result.minSell || minSell)} · ${result.sales || 0} รายการขายที่ใช้เทียบ · ${age}`);
    render();
  }

  for (const select of [characterSelect, sourceSelect]) select.addEventListener('change', render);
  minInput.addEventListener('change', () => {
    try { localStorage.setItem(MIN_KEY, String(Number(minInput.value) || 0)); } catch (error) { console.warn('triage: could not save minimum price', error); }
    void refresh();
  });
  root.querySelector('#triage-copy').addEventListener('click', async () => {
    const lines = visible().map((item) => `${item.character}\t${SOURCE_LABEL[item.source] || item.source}\t${item.name}\t${item.serial || ''}\t${item.estimate?.price || ''}\t${item.reason}`);
    try { await navigator.clipboard.writeText(lines.join('\n')); setStatus(`คัดลอก ${lines.length} รายการแล้ว`); } catch (error) { console.warn('triage: clipboard write failed', error); setStatus('คัดลอกไม่สำเร็จ'); }
  });

  return { refresh };
}
