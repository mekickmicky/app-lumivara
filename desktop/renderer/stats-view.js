// Stats page: RAM/CPU per process, silver ranking, farm time vs lost time, PK, activity log.
// Data comes from desktop/stats-recorder.cjs via api.getStats(days). Local only.
// Note: the packaged CSP blocks style attributes, so only element.style / SVG attributes are used.

const SVG = 'http://www.w3.org/2000/svg';
// Categorical slots (dark steps), fixed order, validated on #101821.
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef', '#eb6263'];
const OTHER_COLOR = '#7d8a9c';
const TIME_STATES = [
  ['farming', 'ฟาร์มจริง', '#0aac23'], ['walking', 'เดินกลับ/วาป', '#d28e05'], ['dead', 'ตาย/รอฟื้น', '#9b3c48'],
  ['offline', 'หลุด/ไม่ได้เปิด', '#9887ef'], ['idle', 'ว่าง', '#5b6878'],
];
const CATEGORY = { pk: 'PK', death: 'ตาย', unlock: 'Save Mode', farm: 'ฟาร์ม/เดินกลับ', worldboss: 'World Boss', shortcut: 'คีย์ลัด', ram: 'RAM',
  connection: 'โหลด/หลุด', ui: 'เปิดแท็บ', buff: 'Buff', other: 'อื่นๆ' };
const MARKER_CATS = new Set(['unlock', 'pk', 'death', 'worldboss', 'ram']);

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const svg = (tag, attrs = {}) => { const node = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v)); return node; };
const fmt = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '–');
const hours = (sec) => (sec >= 3600 ? `${(sec / 3600).toFixed(1)} ชม.` : `${Math.round(sec / 60)} นาที`);
const clock = (t, withDate) => new Date(t).toLocaleString('th-TH', withDate ? { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { hour: '2-digit', minute: '2-digit' });

function tile(label, value, note) {
  const node = el('div', 'stats-tile');
  node.append(el('span', 'stats-tile-label', label), el('strong', 'stats-tile-value', value));
  if (note) node.append(el('span', 'stats-tile-note', note));
  return node;
}
function section(title, hint) {
  const node = el('section', 'stats-section');
  const head = el('header', 'stats-section-head'); head.append(el('h3', '', title));
  if (hint) head.append(el('p', 'stats-hint', hint));
  node.append(head); return node;
}
function table(headers, rows, numericFrom = 1) {
  const wrap = el('div', 'stats-table-wrap'); const t = el('table', 'stats-table');
  const head = el('tr'); headers.forEach((h, i) => head.append(el('th', i >= numericFrom ? 'num' : '', h)));
  const thead = el('thead'); thead.append(head); const tbody = el('tbody');
  for (const row of rows) {
    const tr = el('tr');
    row.forEach((cell, i) => { const td = el('td', i >= numericFrom ? 'num' : ''); if (cell instanceof Node) td.append(cell); else td.textContent = cell ?? '–'; tr.append(td); });
    tbody.append(tr);
  }
  if (!rows.length) { const tr = el('tr'); const td = el('td', 'stats-empty', 'ยังไม่มีข้อมูล'); td.colSpan = headers.length; tr.append(td); tbody.append(tr); }
  t.append(thead, tbody); wrap.append(t); return wrap;
}
function inlineBar(value, max, color = SERIES[0]) {
  const box = el('span', 'stats-inline-bar');
  const s = svg('svg', { width: 90, height: 8, viewBox: '0 0 90 8', 'aria-hidden': 'true' });
  s.append(svg('rect', { x: 0, y: 0, width: 90, height: 8, rx: 4, fill: '#1d2a38' }));
  const w = max > 0 ? Math.max(2, (value / max) * 90) : 0;
  if (w) s.append(svg('rect', { x: 0, y: 0, width: w, height: 8, rx: 4, fill: color }));
  box.append(s); return box;
}

// Splits a series into runs of points; a longer silence than `gap` starts a new run.
export function lineRuns(times, values, gap) {
  const runs = []; let prev = null;
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) { prev = null; return; }
    if (prev === null || times[i] - prev > gap) runs.push([]);
    runs.at(-1).push([times[i], v]); prev = times[i];
  });
  return runs;
}
// At least 1.5 steps between points, so a day with only 1-3 hours is still joined.
export function lineGap(times, from, to) {
  const step = times.slice(1).reduce((min, t, i) => Math.min(min, t - times[i]), Infinity);
  return Math.max((to - from) / Math.max(10, times.length) * 3, Number.isFinite(step) ? step * 1.5 : 0);
}
// Multi-series line chart with a crosshair tooltip and activity markers under the plot.
function lineChart({ times, series, unit, markers = [], from, to, signed = false }) {
  const W = 900, H = 270, L = 60, R = 12, T = 24, B = 46;
  const root = el('div', 'stats-chart');
  if (!times.length) { root.append(el('p', 'stats-empty', 'ยังไม่มีตัวอย่าง (เก็บทุก 30 วินาทีหลังเปิดโปรแกรม)')); return root; }
  const values = series.flatMap((s) => s.values.filter(Number.isFinite));
  const nice = (v) => { if (v <= 0) return 0; const p = 10 ** Math.floor(Math.log10(v)); return Math.ceil(v / p) * p; };
  const niceMax = Math.max(1, nice(Math.max(0, ...values)));
  const niceMin = -nice(-Math.min(0, ...values));
  const x = (t) => L + ((t - from) / Math.max(1, to - from)) * (W - L - R);
  const y = (v) => T + (1 - (v - niceMin) / (niceMax - niceMin)) * (H - T - B);
  const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'stats-svg', role: 'img', 'aria-label': `กราฟ ${unit}` });
  for (let i = 0; i <= 4; i++) {
    const v = niceMin + ((niceMax - niceMin) / 4) * i;
    chart.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: '#223142', 'stroke-width': 1 }));
    const label = svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end', fill: '#8a9bb0', 'font-size': 11 }); label.textContent = fmt(v); chart.append(label);
  }
  const multiDay = to - from > 36 * 3600_000;
  // Ticks on whole hours (or whole days for long ranges).
  const unitMs = multiDay ? 86_400_000 : 3_600_000;
  const step = Math.max(1, Math.ceil((to - from) / unitMs / 6)) * unitMs;
  const firstTick = multiDay ? new Date(from).setHours(24, 0, 0, 0) : Math.ceil(from / 3_600_000) * 3_600_000;
  for (let t = firstTick; t <= to; t += step) {
    const label = svg('text', { x: x(t), y: H - B + 16, 'text-anchor': 'middle', fill: '#8a9bb0', 'font-size': 11 });
    label.textContent = multiDay ? new Date(t).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' }) : clock(t); chart.append(label);
    chart.append(svg('line', { x1: x(t), x2: x(t), y1: H - B, y2: H - B + 4, stroke: '#3a4b5e', 'stroke-width': 1 }));
  }
  if (niceMin < 0) chart.append(svg('line', { x1: L, x2: W - R, y1: y(0), y2: y(0), stroke: '#5b6878', 'stroke-width': 1.5 }));
  const unitLabel = svg('text', { x: 4, y: 12, fill: '#8a9bb0', 'font-size': 11 }); unitLabel.textContent = unit; chart.append(unitLabel);
  const gap = lineGap(times, from, to);
  for (const s of series) {
    const runs = lineRuns(times, s.values, gap);
    const d = runs.map((run) => run.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('')).join('');
    // A single point has no line to draw, so show it as a dot.
    for (const [[t, v]] of runs.filter((run) => run.length === 1)) chart.append(svg('circle', { cx: x(t), cy: y(v), r: 3.5, fill: s.color }));
    chart.append(svg('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.bold ? 2.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round', 'stroke-dasharray': s.dash || '' }));
  }
  // Activity markers: short ticks in a lane under the plot.
  const laneY = H - B + 26;
  for (const m of markers) {
    if (m.t < from || m.t > to) continue;
    const g = svg('g', { class: 'stats-marker' });
    g.append(svg('line', { x1: x(m.t), x2: x(m.t), y1: laneY, y2: laneY + 12, stroke: m.color, 'stroke-width': 2, 'stroke-linecap': 'round' }));
    g.append(svg('rect', { x: x(m.t) - 4, y: laneY - 2, width: 8, height: 16, fill: 'transparent' }));
    const title = svg('title'); title.textContent = `${clock(m.t, multiDay)} · ${m.name ? `${m.name} · ` : ''}${m.text}`; g.append(title);
    chart.append(g);
  }
  const cross = svg('line', { y1: T, y2: H - B, stroke: '#8a9bb0', 'stroke-width': 1, visibility: 'hidden' });
  chart.append(cross);
  const tip = el('div', 'stats-tooltip'); tip.hidden = true;
  const hit = svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
  hit.addEventListener('mousemove', (event) => {
    const box = chart.getBoundingClientRect();
    const px = ((event.clientX - box.left) / box.width) * W;
    const t = from + ((px - L) / (W - L - R)) * (to - from);
    let index = 0; let best = Infinity;
    times.forEach((time, i) => { const dist = Math.abs(time - t); if (dist < best) { best = dist; index = i; } });
    cross.setAttribute('x1', x(times[index])); cross.setAttribute('x2', x(times[index])); cross.setAttribute('visibility', 'visible');
    tip.replaceChildren(el('b', '', clock(times[index], multiDay)));
    for (const s of series) {
      const v = s.values[index]; if (!Number.isFinite(v)) continue;
      const row = el('div', 'stats-tooltip-row'); const sw = el('i', 'stats-swatch'); sw.style.background = s.color;
      row.append(sw, el('span', '', s.label), el('strong', '', `${signed && v > 0 ? '+' : ''}${fmt(v)} ${unit}`)); tip.append(row);
    }
    tip.hidden = false;
    const left = ((x(times[index])) / W) * box.width;
    tip.style.left = `${Math.min(box.width - 230, Math.max(0, left + 12))}px`;
  });
  hit.addEventListener('mouseleave', () => { tip.hidden = true; cross.setAttribute('visibility', 'hidden'); });
  chart.append(hit);
  root.append(chart, tip);
  const legend = el('div', 'stats-legend');
  for (const s of series) { const item = el('span', 'stats-legend-item'); const sw = el('i', 'stats-swatch'); sw.style.background = s.color; item.append(sw, el('span', '', s.label)); legend.append(item); }
  if (markers.length) { const item = el('span', 'stats-legend-item stats-legend-note', 'ขีดใต้กราฟ = เหตุการณ์ (ชี้เพื่อดู)'); legend.append(item); }
  root.append(legend);
  return root;
}

export function createStatsView({ api, root, setStatus }) {
  const body = root.querySelector('#stats-body');
  let days = 1; let metric = 'mb'; let walletMetric = 'net'; let tab = 'hourly'; let catFilter = ''; let data = null;
  const colorByKey = new Map();
  const colorFor = (key) => {
    if (key === 'total') return '#e5edf7';
    if (!colorByKey.has(key)) colorByKey.set(key, colorByKey.size < SERIES.length ? SERIES[colorByKey.size] : OTHER_COLOR);
    return colorByKey.get(key);
  };

  for (const button of root.querySelectorAll('[data-stats-days]')) {
    button.addEventListener('click', () => { days = Number(button.dataset.statsDays); void refresh(); });
  }

  function renderOverview() {
    const ram = data.ram;
    const lossNote = 'ตาย 1 ครั้ง = ค่าซ่อม ~4,600 · ถ้าโดน PK เสียให้คนฆ่าอีก ~4,600';
    const row = el('div', 'stats-tiles');
    row.append(
      tile('มูลค่าของที่ฟาร์มได้', fmt(data.totalSilver), 'ของที่เก็บได้ × ราคาที่ตั้งไว้'),
      tile('เสียจากการตาย (ประมาณ)', data.totalLoss ? `−${fmt(data.totalLoss)}` : '0', lossNote),
      tile('สุทธิ', fmt(data.totalSilver - data.totalLoss)),
      tile('RAM ตอนนี้', ram.latest ? `${fmt(ram.latest.total)} MB` : '–', ram.peak ? `สูงสุดในช่วงนี้ ${fmt(ram.peak)} MB` : ''),
      tile('เจอ PK', `${fmt(data.pk.encounters)} ครั้ง`, `โดนฆ่า ${fmt(data.pk.pkDeaths)} ครั้ง`),
    );
    return row;
  }

  function renderRam() {
    const ram = data.ram;
    const node = section('RAM และ CPU แต่ละส่วนของโปรแกรม', 'เก็บทุก 30 วินาที · "เกม: ชื่อ" คือหน้าเกมของแต่ละบัญชี · ขีดใต้กราฟคือเหตุการณ์ เช่น ปลด Save Mode, PK, ตาย');
    const toggle = el('div', 'stats-segment');
    for (const [key, label] of [['mb', 'RAM (MB)'], ['cpu', 'CPU (%)']]) {
      const b = el('button', `icon-action text-action${metric === key ? ' active' : ''}`, label); b.type = 'button';
      b.addEventListener('click', () => { metric = key; render(); }); toggle.append(b);
    }
    node.querySelector('header').append(toggle);
    const series = ram.series.slice().sort((a, b) => (a.kind === 'game' ? 0 : 1) - (b.kind === 'game' ? 0 : 1) || a.label.localeCompare(b.label))
      .map((s) => ({ label: s.label, color: colorFor(s.key), values: s[metric] }));
    if (metric === 'mb') series.unshift({ label: 'รวมทั้งหมด', color: colorFor('total'), values: ram.total, bold: true, dash: '6 4' });
    const markers = data.activity.recent.filter((a) => MARKER_CATS.has(a.cat)).map((a) => ({ t: a.t, name: a.name, text: `${CATEGORY[a.cat] || a.cat}: ${a.text}`,
      color: a.cat === 'unlock' ? '#d28e05' : a.cat === 'ram' ? '#e76624' : a.cat === 'death' ? '#eb6263' : a.cat === 'pk' ? '#e24d8b' : '#9887ef' }));
    node.append(lineChart({ times: ram.times, series, unit: metric === 'mb' ? 'MB' : '% CPU', markers, from: data.from, to: data.to }));
    const rows = ram.byAccount.map((a) => [a.label, fmt(a.lockedAvg), fmt(a.lockedMax), fmt(a.unlockedAvg), fmt(a.unlockedMax),
      Number.isFinite(a.lockedAvg) && Number.isFinite(a.unlockedAvg) ? `+${fmt(a.unlockedAvg - a.lockedAvg)}` : '–']);
    node.append(el('h4', 'stats-subhead', 'หน้าเกมแต่ละบัญชี: Save Mode เปิด vs ปลดล็อก'));
    node.append(table(['บัญชี', 'Save Mode เฉลี่ย', 'สูงสุด', 'ปลดล็อกเฉลี่ย', 'สูงสุด', 'ปลดล็อกแล้วเพิ่ม'], rows));
    if (ram.latest) {
      const latest = ram.latest.procs.slice().sort((a, b) => b.mb - a.mb).map((p) => [p.label, fmt(p.mb), Number.isFinite(p.cpu) ? p.cpu.toFixed(1) : '–']);
      node.append(el('h4', 'stats-subhead', `ตอนนี้ (${clock(ram.latest.t)})`));
      node.append(table(['ส่วนของโปรแกรม', 'RAM (MB)', 'CPU (%)'], latest));
    }
    return node;
  }

  function renderWalletHourly() {
    const w = data.wallet;
    const node = section('Silver ต่อชั่วโมง (จากเงินในตัวละคร)', 'คิดจากยอด silver ของตัวละครที่อ่านได้ทุก 10 วินาที · ได้ = ยอดเพิ่ม (ฟาร์ม, ขายของ) · เสีย = ยอดลด (ซ่อม, ตาย, ซื้อของ) · สุทธิ = ได้ − เสีย');
    const toggle = el('div', 'stats-segment');
    for (const [key, label] of [['net', 'สุทธิ'], ['gain', 'ได้'], ['loss', 'เสีย']]) {
      const b = el('button', `icon-action text-action${walletMetric === key ? ' active' : ''}`, label); b.type = 'button';
      b.addEventListener('click', () => { walletMetric = key; render(); }); toggle.append(b);
    }
    node.querySelector('header').append(toggle);
    if (!w || !w.accounts.length) { node.append(el('p', 'stats-empty', 'ยังไม่มีข้อมูล (เริ่มเก็บเมื่อเปิดโปรแกรมพร้อมหน้าเกม)')); return node; }
    const nowHour = w.hours.length - 1;
    const tiles = el('div', 'stats-tiles');
    const totalNet = w.total.net.reduce((a, b) => a + b, 0);
    const active = w.total.net.filter((v, i) => v !== 0 || w.total.gain[i] || w.total.loss[i]).length;
    tiles.append(
      tile('ชั่วโมงนี้ (รวม)', `${w.total.net[nowHour] > 0 ? '+' : ''}${fmt(w.total.net[nowHour])}`, `ได้ ${fmt(w.total.gain[nowHour])} · เสีย ${fmt(w.total.loss[nowHour])}`),
      tile('สุทธิทั้งช่วง', `${totalNet > 0 ? '+' : ''}${fmt(totalNet)}`, `ได้ ${fmt(w.total.gain.reduce((a, b) => a + b, 0))} · เสีย ${fmt(w.total.loss.reduce((a, b) => a + b, 0))}`),
      tile('เฉลี่ยต่อชั่วโมง', active ? fmt(totalNet / active) : '–', `จาก ${active} ชั่วโมงที่มีการเปลี่ยนแปลง`),
    );
    node.append(tiles);
    const series = [{ label: 'รวมทุกตัวละคร', color: '#e5edf7', values: w.total[walletMetric], bold: true, dash: '6 4' },
      ...w.accounts.map((a) => ({ label: a.name || a.accountId, color: colorFor(`wallet:${a.accountId}`), values: a[walletMetric] }))];
    const from = w.hours[0]; const to = w.hours[w.hours.length - 1] + 3_600_000;
    node.append(lineChart({ times: w.hours.map((t) => t + 1_800_000), series, unit: 'silver', from, to, signed: walletMetric === 'net' }));
    const rows = w.hours.map((t, i) => ({ t, i })).filter(({ i }) => w.total.gain[i] || w.total.loss[i]).reverse().slice(0, 48)
      .map(({ t, i }) => [`${clock(t, days > 1)}–${clock(t + 3_600_000)}`, fmt(w.total.gain[i]), fmt(w.total.loss[i]), `${w.total.net[i] > 0 ? '+' : ''}${fmt(w.total.net[i])}`,
        ...w.accounts.map((a) => (a.net[i] ? `${a.net[i] > 0 ? '+' : ''}${fmt(a.net[i])}` : '–'))]);
    node.append(el('h4', 'stats-subhead', 'รายชั่วโมง (สุทธิแยกตัวละคร)'));
    node.append(table(['ชั่วโมง', 'ได้', 'เสีย', 'สุทธิ', ...w.accounts.map((a) => a.name || a.accountId)], rows));
    return node;
  }

  function renderSilver() {
    const node = section('อันดับการฟาร์ม: บัญชีและจุดฟาร์ม', 'มูลค่าของที่เก็บได้ คูณราคาที่ตั้งไว้ในหน้าขยะ · ไม่ใช่เงินในตัว และไม่นับของก้อนใหญ่ที่ย้ายเข้ามา');
    if (data.unpriced?.length) node.append(el('p', 'stats-empty', `ยังไม่ได้ตั้งราคา ${data.unpriced.length} ชนิด จึงนับเป็น 0: ${data.unpriced.slice(0, 8).join(', ')}${data.unpriced.length > 8 ? ' …' : ''}`));
    const maxA = Math.max(0, ...data.accounts.map((a) => a.silver));
    node.append(el('h4', 'stats-subhead', 'ต่อบัญชี'));
    node.append(table(['#', 'บัญชี', 'มูลค่าที่ฟาร์มได้', '', 'ต่อชั่วโมงที่เปิดเกม', 'ตาย (PK)', 'เสียจากการตาย', 'สุทธิ'],
      data.accounts.map((a, i) => [String(i + 1), a.name || a.accountId, fmt(a.silver), inlineBar(a.silver, maxA), fmt(a.silverPerHour), `${a.deaths} (${a.pkDeaths})`, (a.deathLoss ? `−${fmt(a.deathLoss)}` : '0'), fmt(a.net)]), 2));
    const maxS = Math.max(0, ...data.spots.map((s) => s.silver));
    node.append(el('h4', 'stats-subhead', 'ต่อจุดฟาร์ม (แมพ)'));
    if (!data.spots.length) node.append(el('p', 'stats-empty', 'ยังไม่มีข้อมูล (เริ่มแยกแมพหลังอัปเดตนี้)'));
    node.append(table(['#', 'จุดฟาร์ม', 'มูลค่าที่ฟาร์มได้', '', 'ต่อชั่วโมง', 'เวลาฟาร์ม', 'บัญชีที่ฟาร์ม'],
      data.spots.map((s, i) => [String(i + 1), s.spot, fmt(s.silver), inlineBar(s.silver, maxS, SERIES[2]), fmt(s.silverPerHour), hours(s.sec), s.accounts.join(', ')]), 2));
    return node;
  }

  function renderTime() {
    const tl = data.timeline;
    const node = section('Timeline เวลาฟาร์ม (เมื่อวาน + วันนี้)', 'แต่ละแถบคือ 0–24 น. ของวันนั้น ขีดทุก 3 ชั่วโมง · ขีดแดงคือเวลาที่ตาย ชี้เพื่อดูว่าใครฆ่า · ส่วนที่ยังไม่ถึงเวลาจะว่างไว้');
    const legend = el('div', 'stats-legend');
    for (const [, label, color] of TIME_STATES) { const item = el('span', 'stats-legend-item'); const sw = el('i', 'stats-swatch'); sw.style.background = color; item.append(sw, el('span', '', label)); legend.append(item); }
    const deathItem = el('span', 'stats-legend-item'); const deathSw = el('i', 'stats-swatch stats-swatch-death'); deathSw.style.background = '#ff5c5c';
    deathItem.append(deathSw, el('span', '', 'ตาย')); legend.append(deathItem);
    node.append(legend);
    if (!tl || !tl.accounts.length) { node.append(el('p', 'stats-empty', 'ยังไม่มีข้อมูล (เริ่มเก็บตั้งแต่เปิดโปรแกรมเวอร์ชันนี้)')); return node; }
    const colorOf = Object.fromEntries(TIME_STATES.map(([key, , color]) => [key, color]));
    const labelOf = Object.fromEntries(TIME_STATES.map(([key, label]) => [key, label]));
    const W = 960, L = 0, BAR = 22, H = 46;
    for (const account of tl.accounts) {
      const card = el('div', 'stats-timeline-account');
      card.append(el('h4', 'stats-subhead', account.name || account.accountId));
      account.days.forEach((day, index) => {
        const meta = tl.days[index]; const dayStart = meta.start; const dayEnd = dayStart + 86_400_000;
        const x = (t) => L + ((Math.min(dayEnd, Math.max(dayStart, t)) - dayStart) / 86_400_000) * (W - L);
        const row = el('div', 'stats-timeline-row');
        const dateLabel = new Date(dayStart).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' });
        row.append(el('span', 'stats-timeline-day', `${index === 1 ? 'วันนี้' : 'เมื่อวาน'} · ${dateLabel}`));
        const chart = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'stats-timeline-svg', role: 'img', 'aria-label': `timeline ${account.name} ${dateLabel}` });
        chart.append(svg('rect', { x: 0, y: 0, width: W, height: BAR, rx: 4, fill: '#18232f' }));
        if (index === 1 && tl.now < dayEnd) chart.append(svg('rect', { x: x(tl.now), y: 0, width: W - x(tl.now), height: BAR, fill: '#0d141c' }));
        const totals = {};
        for (const seg of day.segments) {
          const x1 = x(seg.s); const x2 = x(seg.e); if (x2 - x1 <= 0) continue;
          totals[seg.st] = (totals[seg.st] || 0) + (seg.e - seg.s) / 1000;
          const rect = svg('rect', { x: x1, y: 0, width: Math.max(0.8, x2 - x1), height: BAR, fill: colorOf[seg.st] || '#5b6878' });
          const title = svg('title'); title.textContent = `${labelOf[seg.st] || seg.st}: ${clock(seg.s)}–${clock(seg.e)} (${hours((seg.e - seg.s) / 1000)})`; rect.append(title);
          chart.append(rect);
        }
        for (let h = 0; h <= 24; h += 3) {
          const tx = x(dayStart + h * 3_600_000);
          chart.append(svg('line', { x1: tx, x2: tx, y1: 0, y2: BAR + 4, stroke: '#3a4b5e', 'stroke-width': 1 }));
          const label = svg('text', { x: tx, y: BAR + 16, 'text-anchor': h === 0 ? 'start' : h === 24 ? 'end' : 'middle', fill: '#8a9bb0', 'font-size': 11 });
          label.textContent = `${h}`; chart.append(label);
        }
        for (const death of day.deaths) {
          const dx = x(death.t);
          const g = svg('g');
          g.append(svg('line', { x1: dx, x2: dx, y1: -2, y2: BAR + 2, stroke: '#ff5c5c', 'stroke-width': 3, 'stroke-linecap': 'round' }));
          g.append(svg('rect', { x: dx - 6, y: 0, width: 12, height: BAR, fill: 'transparent' }));
          const title = svg('title'); title.textContent = `ตาย ${clock(death.t)}${death.killer ? ` · ฆ่าโดย ${death.killer}` : ''}${death.cause ? ` · ${death.cause}` : ''}${death.spot ? ` · ${death.spot}` : ''}`; g.append(title);
          chart.append(g);
        }
        row.append(chart);
        const farmSec = totals.farming || 0;
        const summary = el('div', 'stats-timeline-summary');
        summary.append(el('span', '', `ฟาร์ม ${hours(farmSec)}`), el('span', '', `ตาย ${day.deaths.length} ครั้ง`));
        for (const death of day.deaths) summary.append(el('span', 'stats-death-chip', `${clock(death.t)} ${death.killer ? `โดน ${death.killer}` : death.cause ? death.cause.slice(0, 40) : 'ไม่ทราบสาเหตุ'}`));
        row.append(summary);
        card.append(row);
      });
      node.append(card);
    }
    return node;
  }

  function renderPk() {
    const pk = data.pk;
    const node = section('PK', 'นับ 1 ครั้งต่อการเจอคนในรายชื่อเฝ้าดู · "ทัน" = สลับอาชีพสำเร็จก่อนตาย');
    const row = el('div', 'stats-tiles');
    row.append(
      tile('เจอ PK', fmt(pk.encounters)),
      tile('สลับอาชีพทัน', `${fmt(pk.switchedInTime)} / ${fmt(pk.encounters)}`),
      tile('ใช้เวลาสลับเฉลี่ย', Number.isFinite(pk.avgSwitchMs) ? `${(pk.avgSwitchMs / 1000).toFixed(1)} วินาที` : '–'),
      tile('โดน PK ฆ่า', fmt(pk.pkDeaths), `เสียประมาณ ${fmt(pk.pkDeaths * 9200)} silver`),
      tile('ตายก่อนสลับ', fmt(pk.diedWithoutSwitch)),
    );
    node.append(row);
    if (!pk.encounters && !pk.pkDeaths) node.append(el('p', 'stats-empty', `ยังไม่มี PK ${days === 1 ? 'วันนี้ (นับจากเที่ยงคืน) ลองดูช่วง 7 วัน' : 'ในช่วงนี้'} · การเจอ PK นับเฉพาะบัญชีที่เปิดระบบ PK และคนในรายชื่อเฝ้าดู`));
    node.append(el('h4', 'stats-subhead', 'ใครมาบ่อย'));
    node.append(table(['ผู้เล่น', 'ฆ่าเรา', 'เจอ'], pk.killers.map((k) => [k.name, fmt(k.kills), fmt(k.seen)])));
    node.append(el('h4', 'stats-subhead', 'ล่าสุด'));
    node.append(table(['เวลา', 'บัญชี', 'เจอใคร', 'สลับอาชีพ', 'ผล'], pk.recent.map((e) => [clock(e.t, days > 1), e.name, (e.foes || []).join(', '),
      Number.isFinite(e.switchMs) ? `${(e.switchMs / 1000).toFixed(1)} วิ` : 'ไม่ได้สลับ', e.died ? `ตาย${e.killer ? ` (${e.killer})` : ''}` : 'รอด']), 5));
    return node;
  }

  function renderActivity() {
    const act = data.activity;
    const node = section('Activity ที่มีผลในเกม', 'สิ่งที่โปรแกรมทำกับเกม เช่น สลับอาชีพ PK, ปลด Save Mode หลังตาย, World Boss, เดินกลับจุดฟาร์ม');
    const chips = el('div', 'stats-chips');
    const allChip = el('button', `stats-chip${catFilter ? '' : ' active'}`, `ทั้งหมด ${fmt(act.recent.length)}`); allChip.type = 'button';
    allChip.addEventListener('click', () => { catFilter = ''; render(); }); chips.append(allChip);
    for (const [cat, count] of Object.entries(act.counts).sort((a, b) => b[1] - a[1])) {
      const chip = el('button', `stats-chip${catFilter === cat ? ' active' : ''}`, `${CATEGORY[cat] || cat} ${fmt(count)}`); chip.type = 'button';
      chip.addEventListener('click', () => { catFilter = cat; render(); }); chips.append(chip);
    }
    node.append(chips);
    const rows = act.recent.filter((a) => !catFilter || a.cat === catFilter).slice(0, 200)
      .map((a) => [clock(a.t, days > 1), a.name || '', CATEGORY[a.cat] || a.cat, a.text]);
    node.append(table(['เวลา', 'บัญชี', 'ประเภท', 'รายละเอียด'], rows, 9));
    return node;
  }

  function render() {
    for (const button of root.querySelectorAll('[data-stats-days]')) button.classList.toggle('active', Number(button.dataset.statsDays) === days);
    if (!data) { body.replaceChildren(el('p', 'stats-empty', 'ยังไม่มีข้อมูลสถิติ')); return; }
    const tabs = [['overview', 'ภาพรวม', renderOverview], ['hourly', 'Silver รายชั่วโมง', renderWalletHourly], ['silver', 'อันดับ Silver', renderSilver],
      ['time', 'เวลาฟาร์ม', renderTime], ['pk', 'PK', renderPk], ['ram', 'RAM / CPU', renderRam], ['activity', 'Activity', renderActivity]];
    const bar = el('nav', 'stats-tabs'); bar.setAttribute('role', 'tablist');
    for (const [key, label] of tabs) {
      const b = el('button', `stats-tab${tab === key ? ' active' : ''}`, label); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(tab === key));
      b.addEventListener('click', () => { tab = key; body.scrollTop = 0; render(); }); bar.append(b);
    }
    const scroll = body.scrollTop;
    const current = tabs.find(([key]) => key === tab) || tabs[0];
    body.replaceChildren(bar, current[2]());
    body.scrollTop = scroll;
  }

  async function refresh() {
    setStatus('กำลังโหลดสถิติ…');
    try {
      data = await api.getStats(days);
      setStatus(data ? `ข้อมูลเก็บในเครื่องนี้เท่านั้น · อัปเดต ${clock(Date.now())}` : 'อ่านสถิติไม่ได้');
    } catch (error) { setStatus(`อ่านสถิติไม่ได้: ${error.message || error}`); }
    render();
  }

  return { refresh };
}
