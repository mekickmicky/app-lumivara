// Market price log: every listing seen by the 🛒 market search presets (desktop/market-search.cjs).
// Read-only record for price research. The packaged CSP blocks style attributes: only classes.

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '–');
const when = (t) => new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function createMarketLogView({ api, root, setStatus }) {
  const list = root.querySelector('#market-log-list');
  const summaryBox = root.querySelector('#market-log-summary');
  const groupSelect = root.querySelector('#market-log-group');
  const setSelect = root.querySelector('#market-log-set');
  const search = root.querySelector('#market-log-search');
  const sortSelect = root.querySelector('#market-log-sort');
  let data = { items: [], sets: {}, rarity: {} };

  const fillSelect = (select, values, labelOf, allLabel) => {
    const current = select.value;
    select.replaceChildren(new Option(allLabel, ''));
    for (const value of values) select.append(new Option(labelOf(value), value));
    select.value = values.includes(current) ? current : '';
  };

  function filtered() {
    const group = groupSelect.value; const set = setSelect.value; const text = search.value.trim().toLowerCase();
    const items = data.items.filter((item) => (!group || item.group === group) && (!set || item.set === set)
      && (!text || `${item.name} ${item.stats}`.toLowerCase().includes(text)));
    const sort = sortSelect.value;
    if (sort === 'priceAsc') items.sort((a, b) => a.price - b.price);
    else if (sort === 'priceDesc') items.sort((a, b) => b.price - a.price);
    else items.sort((a, b) => b.lastSeen - a.lastSeen);
    return items;
  }

  function renderSummary(items) {
    summaryBox.replaceChildren();
    const buckets = new Map();
    for (const item of items) {
      const key = `${item.group || '?'} ${item.build || ''}|${item.set}`;
      if (!buckets.has(key)) buckets.set(key, { label: `${item.group || '?'} ${item.build || ''}`, set: item.set, prices: [] });
      buckets.get(key).prices.push(item.price);
    }
    for (const bucket of [...buckets.values()].sort((a, b) => a.label.localeCompare(b.label))) {
      const prices = bucket.prices.sort((a, b) => a - b);
      const card = el('div', 'market-log-tile');
      card.append(el('strong', '', bucket.label), el('span', `market-log-set set-${data.rarity[bucket.set] || 'any'}`, data.sets[bucket.set] || bucket.set),
        el('small', '', `${prices.length} ชิ้น · ต่ำสุด ${fmt(prices[0])} · กลาง ${fmt(prices[Math.floor(prices.length / 2)])} · สูงสุด ${fmt(prices[prices.length - 1])}`));
      summaryBox.append(card);
    }
  }

  function render() {
    const items = filtered();
    renderSummary(items);
    list.replaceChildren();
    for (const item of items.slice(0, 500)) {
      const row = el('div', 'market-log-row');
      const info = el('div', 'market-log-info');
      const head = el('div', 'market-log-head');
      head.append(el('strong', '', item.name), el('span', `market-log-set set-${data.rarity[item.set] || 'any'}`, data.sets[item.set] || item.set),
        el('span', 'market-log-build', `${item.group || ''} ${item.build || ''}`));
      info.append(head, el('small', '', item.stats));
      const price = el('div', 'market-log-price');
      price.append(el('b', '', fmt(item.price)), el('small', '', `เห็นล่าสุด ${when(item.lastSeen)}`));
      row.append(info, price);
      list.append(row);
    }
    setStatus(items.length ? `${items.length.toLocaleString('en-US')} รายการ${items.length > 500 ? ' (แสดง 500 แรก)' : ''}` : 'ยังไม่มีข้อมูล · กดค้นหาจากแท็บ 🛒 ด้านขวาของเกมเพื่อเก็บราคา');
  }

  async function refresh() {
    setStatus('กำลังโหลด…');
    const result = await api.getMarketObservations().catch(() => null);
    if (!result) { setStatus('โหลดข้อมูลไม่สำเร็จ'); return; }
    data = { items: result.items || [], sets: result.sets || {}, rarity: result.rarity || {} };
    fillSelect(groupSelect, [...new Set(data.items.map((item) => item.group).filter(Boolean))].sort(), (v) => v, 'ทุกอาชีพ');
    fillSelect(setSelect, [...new Set(data.items.map((item) => item.set).filter(Boolean))], (v) => data.sets[v] || v, 'ทุกเซต');
    render();
  }

  for (const control of [groupSelect, setSelect, sortSelect]) control.addEventListener('change', render);
  search.addEventListener('input', render);
  return { refresh };
}
