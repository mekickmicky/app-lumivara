const fs = require('node:fs/promises');
const path = require('node:path');

const SILVER_URL = 'https://lumivaraonline.com/api/explorer/silver';
const DAY = 24 * 60 * 60 * 1000;

// Pulls completed equipment market sales from the game's public Explorer page data (same list as the "Silver Transactions" tab).
// It never touches the in-game market, so it adds no load or traffic to the game session.
async function fetchPage(before, fetchImpl = fetch) {
  const url = before ? `${SILVER_URL}?before=${encodeURIComponent(before)}` : SILVER_URL;
  const response = await fetchImpl(url, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json();
  if (!Array.isArray(body?.rows)) throw new Error('no data');
  return { rows: body.rows, next: Number.isFinite(body.next) ? body.next : null };
}

function numbers(value) {
  const out = {};
  for (const [key, number] of Object.entries(value && typeof value === 'object' ? value : {})) if (Number.isFinite(number)) out[String(key).slice(0, 24)] = number;
  return out;
}

// One sale per single-piece market receipt (direct trades and stacks of items are skipped).
function extractSales(rows) {
  const sales = [];
  for (const row of rows) {
    if (row?.kind !== 'gear' || !String(row.id || '').startsWith('market:') || !Number.isFinite(row.amount) || row.amount <= 0) continue;
    const got = Array.isArray(row.got) ? row.got : [];
    const gear = got.length === 1 && got[0]?.quantity === 1 ? got[0].gear : null;
    if (!gear || !gear.slot || !Number.isFinite(row.seq) || !Number.isFinite(row.time)) continue;
    sales.push({
      seq: row.seq, time: row.time, price: row.amount, slot: String(gear.slot).slice(0, 24), tier: Number.isFinite(gear.tier) ? gear.tier : 0,
      refine: Number.isFinite(gear.refine) ? gear.refine : 0, set: String(gear.set || '').slice(0, 24), bonuses: numbers(gear.bonuses),
    });
  }
  return sales;
}

async function loadHistory(file) {
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'));
    if (value && Array.isArray(value.sales)) return value;
  } catch { /* first run or unreadable cache */ }
  return { version: 1, sales: [], newestSeq: 0, oldestSeq: 0, oldestTime: 0, updatedAt: 0 };
}

async function saveHistory(file, history) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(`${file}.tmp`, JSON.stringify(history), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

// Incremental update: newest pages down to what is already cached, then older pages back to `maxAgeMs`.
// Resumable: stops after `maxPages` and continues from the cached position next time.
async function updateHistory(file, { maxAgeMs = 3 * DAY, maxPages = 1500, delayMs = 120, incrementalDelayMs = 1000, fetchImpl = fetch, now = Date.now(), onProgress = () => {} } = {}) {
  const history = await loadHistory(file);
  const bySeq = new Map(history.sales.map((sale) => [sale.seq, sale]));
  const cutoff = now - maxAgeMs;
  const knownNewest = history.newestSeq || 0;
  let oldestSeq = history.oldestSeq || 0;
  let oldestTime = history.oldestTime || 0;
  let pages = 0; let added = 0;
  // The first fill is quick; later top-ups are gentler on the site.
  const pause = () => new Promise((resolve) => setTimeout(resolve, knownNewest === 0 ? delayMs : Math.max(delayMs, incrementalDelayMs)));
  const take = (rows) => { for (const sale of extractSales(rows)) if (!bySeq.has(sale.seq)) { bySeq.set(sale.seq, sale); added += 1; } };

  // Phase 1: newest pages. On a first run this is also the walk back to the cutoff.
  let before = null; let walkedToKnown = knownNewest === 0;
  while (pages < maxPages) {
    const page = await fetchPage(before, fetchImpl); pages += 1;
    if (!page.rows.length) break;
    take(page.rows);
    const last = page.rows[page.rows.length - 1];
    history.newestSeq = Math.max(history.newestSeq || 0, page.rows[0].seq);
    if (knownNewest === 0) { oldestSeq = last.seq; oldestTime = last.time; }
    onProgress({ phase: 'new', pages, sales: bySeq.size });
    if (knownNewest !== 0 && last.seq <= knownNewest) { walkedToKnown = true; break; }
    if (knownNewest === 0 && last.time < cutoff) break;
    before = page.next; if (!before) break;
    await pause();
  }

  // Phase 2: continue backwards from the oldest cached page until the cutoff.
  if (knownNewest !== 0 && walkedToKnown && oldestTime > cutoff && oldestSeq) {
    let cursor = oldestSeq;
    while (pages < maxPages && cursor) {
      const page = await fetchPage(cursor, fetchImpl); pages += 1;
      if (!page.rows.length) break;
      take(page.rows);
      const last = page.rows[page.rows.length - 1];
      oldestSeq = last.seq; oldestTime = last.time;
      onProgress({ phase: 'old', pages, sales: bySeq.size });
      if (last.time < cutoff) break;
      cursor = page.next; await pause();
    }
  }

  history.oldestSeq = oldestSeq; history.oldestTime = oldestTime;
  // Kept permanently: later runs only fetch pages newer than the newest cached sale.
  history.sales = [...bySeq.values()].sort((a, b) => b.seq - a.seq);
  history.updatedAt = now;
  await saveHistory(file, history);
  return { pages, added, total: history.sales.length, coveredHours: oldestTime ? Math.round((now - Math.max(oldestTime, cutoff)) / 360000) / 10 : 0 };
}

module.exports = { fetchPage, extractSales, loadHistory, saveHistory, updateHistory };
