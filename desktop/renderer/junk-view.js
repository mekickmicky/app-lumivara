// Junk loot page: junk value picked up per hour + the price table (prices are typed in by the user).
// Data from desktop/junk-loot.cjs. The packaged CSP blocks style attributes: only classes / element.style.

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '–');
const duration = (ms) => (ms >= 3_600_000 ? `${(ms / 3_600_000).toFixed(1)} ชม.` : `${Math.round(ms / 60_000)} นาที`);

export function createJunkView({ api, root, setStatus }) {
  const body = root.querySelector('#junk-body');
  let days = 1; let data = null; let filter = ''; let onlyUnpriced = false; let tab = 'rate';

  function tile(label, value, note) {
    const node = el('div', 'stats-tile'); node.append(el('span', 'stats-tile-label', label), el('strong', 'stats-tile-value', value));
    if (note) node.append(el('span', 'stats-tile-note', note)); return node;
  }
  function table(headers, rows) {
    const wrap = el('div', 'stats-table-wrap'); const t = el('table', 'stats-table');
    const head = el('tr'); headers.forEach((h, i) => head.append(el('th', i ? 'num' : '', h)));
    const thead = el('thead'); thead.append(head); const tbody = el('tbody');
    for (const row of rows) { const tr = el('tr'); row.forEach((cell, i) => { const td = el('td', i ? 'num' : ''); if (cell instanceof Node) td.append(cell); else td.textContent = cell ?? '–'; tr.append(td); }); tbody.append(tr); }
    if (!rows.length) { const tr = el('tr'); const td = el('td', 'stats-empty', 'ยังไม่มีข้อมูล'); td.colSpan = headers.length; tr.append(td); tbody.append(tr); }
    t.append(thead, tbody); wrap.append(t); return wrap;
  }
  function section(title, hint) {
    const node = el('section', 'stats-section'); const head = el('header', 'stats-section-head'); head.append(el('h3', '', title));
    if (hint) head.append(el('p', 'stats-hint', hint)); node.append(head); return node;
  }

  function priceTable() {
    const sec = section(`ราคาขยะ (Silver ต่อชิ้น) · ${data.catalog.length} รายการ`, 'ใส่ราคาแล้วระบบคิดย้อนหลังให้ทันที · เว้นว่าง/0 = ไม่นับ · รายการ ETC ทั้ง 88 ชิ้น');
    const bar = el('div', 'junk-filter');
    const search = el('input', 'junk-search'); search.type = 'search'; search.placeholder = 'ค้นหาชื่อไอเท็ม'; search.value = filter;
    search.addEventListener('input', () => { filter = search.value.trim().toLowerCase(); renderRows(); });
    const unpricedLabel = el('label', 'junk-check'); const check = el('input'); check.type = 'checkbox'; check.checked = onlyUnpriced;
    check.addEventListener('change', () => { onlyUnpriced = check.checked; renderRows(); });
    unpricedLabel.append(check, document.createTextNode(' เฉพาะที่ยังไม่มีราคา'));
    bar.append(search, unpricedLabel); sec.append(bar);
    // Move prices between computers: copy here, paste on the other one.
    const move = el('div', 'junk-filter');
    const box = el('textarea', 'junk-search'); box.rows = 2; box.placeholder = 'วางราคาที่คัดลอกมาจากอีกเครื่องตรงนี้ แล้วกด "นำเข้าราคา"';
    const copyButton = el('button', 'icon-action text-action', 'คัดลอกราคาทั้งหมด'); copyButton.type = 'button';
    copyButton.addEventListener('click', async () => { const text = await api.exportJunkPrices(); box.value = text || ''; box.select(); try { await navigator.clipboard.writeText(text || ''); setStatus('คัดลอกราคาแล้ว (อยู่ในช่องด้านข้างด้วย)'); } catch { setStatus('คัดลอกอัตโนมัติไม่ได้ ให้ copy จากช่องข้อความ'); } });
    const importButton = el('button', 'icon-action text-action', 'นำเข้าราคา'); importButton.type = 'button';
    importButton.addEventListener('click', async () => { const count = await api.importJunkPrices(box.value); setStatus(count >= 0 ? `นำเข้าราคาแล้ว ${count} รายการ` : 'ข้อความราคาไม่ถูกต้อง'); if (count >= 0) await refresh(); });
    move.append(box, copyButton, importButton); sec.append(move);
    const holder = el('div'); sec.append(holder);
    function renderRows() {
      holder.replaceChildren();
      const rows = [];
      for (const item of data.catalog) {
        if (filter && !item.id.includes(filter) && !item.label.toLowerCase().includes(filter)) continue;
        if (onlyUnpriced && item.price) continue;
        const input = el('input', 'junk-price'); input.type = 'number'; input.min = '0'; input.step = '1'; input.value = item.price ? String(item.price) : '';
        input.addEventListener('change', async () => { const ok = await api.setJunkPrice(item.id, input.value === '' ? 0 : Number(input.value)); setStatus(ok ? `บันทึกราคา ${item.label}` : 'บันทึกไม่สำเร็จ'); await refresh(); });
        rows.push([item.label, input]);
      }
      holder.append(table(['ไอเท็ม', 'ราคา'], rows));
    }
    renderRows(); return sec;
  }

  function render() {
    body.replaceChildren();
    const tabs = el('div', 'stats-segment');
    for (const [key, label] of [['rate', 'มูลค่าต่อชั่วโมง'], ['prices', 'ตั้งราคาขยะ']]) {
      const button = el('button', `icon-action text-action${tab === key ? ' active' : ''}`, label); button.type = 'button';
      button.addEventListener('click', () => { tab = key; render(); }); tabs.append(button);
    }
    body.append(tabs);
    if (data && tab === 'prices') { body.append(priceTable()); return; }
    if (!data) { body.append(el('p', 'stats-empty', 'ยังไม่มีข้อมูล')); return; }
    const tiles = el('div', 'stats-tiles');
    tiles.append(tile('มูลค่าขยะต่อชั่วโมง', `${fmt(data.perHour)} Silver`, `เฉลี่ยจากเวลาที่ติดตามจริง ${duration(data.totalMs)}`),
      tile('ได้ขยะรวมช่วงนี้', `${fmt(data.totalValue)} Silver`, days === 1 ? 'วันนี้ (24 ชม.)' : `${days} วัน`),
      tile('ยังไม่มีราคา', `${fmt(data.unpriced.length)} รายการ`, data.unpriced.length ? 'ใส่ราคาด้านล่างเพื่อให้นับรวม' : 'ครบแล้ว'));
    body.append(tiles);
    const acc = section('ต่อตัวละคร', 'นับของที่เข้ากระเป๋าจากข้อมูลที่เกมส่งมาแบบเรียลไทม์ นับเฉพาะของที่เพิ่มขึ้น (ขาย/ฝาก/ใช้แล้วจำนวนลดไม่นับ ของที่เก็บใหม่หลังขายจนเหลือ 0 นับต่อจาก 0) · ถ้าอ่านกระเป๋าไม่ได้ใช้ Explorer ทุก 5 นาทีแทน');
    acc.append(table(['ตัวละคร', 'Silver/นาที (ตั้งแต่เริ่มฟาร์ม)', 'ได้ตั้งแต่เริ่มฟาร์ม', 'เวลาที่นับ', 'Silver/ชม.', 'รวม', 'เวลาที่ติดตาม', 'ขยะในกระเป๋าตอนนี้'],
      data.accounts.map((a) => [a.name, fmt(a.perMin), fmt(a.sessionValue), a.sessionSec == null ? '–' : duration(a.sessionSec * 1000), fmt(a.perHour), fmt(a.value), duration(a.ms), fmt(data.holding[a.name.toLowerCase()]?.value)])));
    body.append(acc);
    const hourly = section('รายชั่วโมง');
    hourly.append(table(['ชั่วโมง', 'มูลค่าที่ได้', 'Silver/ชม. (ต่อเวลาที่ติดตาม)'],
      [...data.hours].reverse().slice(0, 48).map((h) => [h.hour.replace('T', ' ') + ':00', fmt(h.value), fmt(h.ms > 0 ? h.value / (h.ms / 3_600_000) : 0)])));
    body.append(hourly);
    const items = section('ของที่ได้', 'เรียงตามมูลค่า');
    items.append(table(['ไอเท็ม', 'จำนวนที่ได้', 'ราคา', 'มูลค่า'], data.items.slice(0, 60).map((i) => [i.label, fmt(i.count), i.price ? fmt(i.price) : 'ยังไม่ตั้ง', fmt(i.value)])));
    const now = section('ขยะในกระเป๋าตอนนี้ (ที่ระบบอ่านได้)', 'ใช้ตรวจว่าอ่านกระเป๋าถูกไหม · ชิ้นที่ยังไม่เคยอยู่ในกระเป๋าจะไม่โผล่ตรงนี้ แต่หาเจอในตารางราคา');
    now.append(table(['ไอเท็ม', 'จำนวน', 'ราคา', 'มูลค่า'], data.bagNow.map((i) => [i.label, fmt(i.count), i.price ? fmt(i.price) : 'ยังไม่ตั้ง', fmt(i.value)])));
    const log = section('การเปลี่ยนแปลงล่าสุด', 'ใช้ตรวจว่านับถูกไหม · เพิ่ม = นับเป็นของที่ได้, ลด = ไม่นับ (ขาย/ฝาก/ใช้)');
    log.append(table(['เวลา', 'ตัวละคร', 'ไอเท็ม', 'ก่อน → หลัง', 'มูลค่าที่นับ'],
      data.log.map((entry) => [new Date(entry.at).toLocaleTimeString('th-TH'), entry.name, entry.label, `${fmt(entry.from)} → ${fmt(entry.to)}`, entry.counted ? fmt(entry.value) : 'ไม่นับ'])));
    body.append(items, now, log);
  }

  async function refresh() {
    try { data = await api.getJunkLoot(days); setStatus(data ? '' : 'ยังไม่พร้อม'); } catch (error) { setStatus(`โหลดไม่สำเร็จ: ${String(error.message || error).slice(0, 80)}`); }
    render();
  }
  root.querySelectorAll('[data-junk-days]').forEach((button) => button.addEventListener('click', () => {
    days = Number(button.dataset.junkDays); root.querySelectorAll('[data-junk-days]').forEach((b) => b.classList.toggle('active', b === button)); void refresh();
  }));
  root.querySelector('#junk-refresh')?.addEventListener('click', async () => { setStatus('กำลังอ่านข้อมูลจาก Explorer…'); await api.refreshJunkLoot(); await refresh(); });
  return { refresh };
}
