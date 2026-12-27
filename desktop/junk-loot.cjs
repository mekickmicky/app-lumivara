'use strict';
// Junk loot value tracker ("DPS" of junk): how much Silver of junk items a character picks up per hour.
// Source: the game's public Explorer API (bag + storage item counts), never the in-game market or UI.
// Gains = positive count changes of bag+storage together, so depositing/withdrawing does not count.
// Values are computed at read time from the current price table, so prices can be filled in later.

const path = require('node:path');

const KEEP_DAYS = 30;
const RECENT_MS = 30 * 60_000; // window of the live per-minute rate (long enough to settle, like the old in-game meter)
const MIN_RATE_SEC = 1; // only guards against dividing by zero: the rate is a true average from the first second
const GEAR = '__gear'; // pseudo item: number of equipment pieces in the bag
const CARD = '__card'; // pseudo price key shared by every *_card item
const BUILT_IN = { [GEAR]: 100, [CARD]: 1800 }; // user's rough values: 100 per equipment piece, ~1800 per card
const MAX_GAP_MS = 45 * 60_000; // a longer silence means the app was off: re-baseline instead of guessing
const MAX_PICKUP = 50; // one pickup is 1-20 pieces; more at once is a stack moved in (storage, trade, mail), not farming
const MAX_ITEM_PER_HOUR = 5000; // real farming reaches about 2,000 of one item per hour
const FULL_STACK = 9999;
// Hours saved before MAX_PICKUP existed can hold moved stacks: take whole stacks out when reading, the file is not changed.
function farmedCount(count) { if (count <= MAX_ITEM_PER_HOUR) return count; const rest = count % FULL_STACK; return rest <= MAX_ITEM_PER_HOUR ? rest : 0; }
const pad = (n) => String(n).padStart(2, '0');
const hourKey = (time) => { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}`; };

function itemLabel(id, catalog) { return catalog[id] || id; }

// The bag list of an Explorer player as { itemId: quantity } (storage is not included: depositing must look like selling, not like a loss).
function holdingsFromPlayer(player) {
  const out = {};
  const add = (list) => { for (const row of Array.isArray(list) ? list : []) if (row && /^[a-z0-9_]{1,80}$/.test(row.item) && Number.isFinite(row.quantity) && row.quantity > 0) out[row.item] = (out[row.item] || 0) + row.quantity; };
  add(player?.inventory);
  return out;
}

function cleanPrice(value) { const n = Math.round(Number(value)); return Number.isFinite(n) && n > 0 ? Math.min(n, 1e9) : 0; }

// others: hours counted on the user's other computers, [{ hour: { name: row } }]
function createJunkLoot({ dir, fs, defaults = {}, catalog: names = {}, maps = {}, others = async () => [] }) {
  const lootFile = path.join(dir, 'loot.json');
  const priceFile = path.join(dir, 'prices.json');
  let state = null; let prices = null; let dirty = false;
  const candidate = new Map(); // name -> last unconfirmed read; a read counts only once the next read agrees (filters bag re-render flicker)
  const sessions = new Map(); // name(lower) -> { startAt, items } : junk gained since this farm session started (like the old in-game meter)
  const changeLog = []; // newest last, for checking what was counted
  const recent = new Map(); // name -> [{ at, ms, items }] of the last RECENT_MS, for the live per-minute rate

  async function readJson(file, fallback) { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; } }
  async function writeJson(file, value) { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(`${file}.tmp`, JSON.stringify(value)); await fs.rename(`${file}.tmp`, file); }
  async function load() {
    if (!state) { const saved = await readJson(lootFile, {}); state = { last: saved.last || {}, hours: saved.hours || {}, seen: saved.seen || {} }; }
    if (!prices) prices = await readJson(priceFile, {});
  }
  // Which ETC items this map's monsters drop (from the wiki). Only those count while the character is on that map.
  const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const mapEtc = (mapKey, mapName) => {
    const wanted = [norm(mapKey), norm(mapName)].filter(Boolean);
    for (const [name, row] of Object.entries(maps)) if (wanted.includes(norm(name)) || wanted.includes(norm(row.key))) return new Set(row.etc);
    return null; // unknown map (town, PK, new area): count every ETC item
  };
  const isCard = (id) => /_card$/.test(id);
  const tracked = (id) => Object.hasOwn(names, id) || id === GEAR || isCard(id);
  const labelOf = (id) => (id === GEAR ? 'อุปกรณ์ในกระเป๋า (ต่อชิ้น)' : names[id] || (isCard(id) ? `${itemLabel(id.replace(/_card$/, ''), names)} Card`.replace(/(^|_)(\w)/g, (m, a, b) => b.toUpperCase()) : id));
  const priceOf = (id) => {
    if (Object.hasOwn(prices, id)) return cleanPrice(prices[id]);
    if (Object.hasOwn(defaults, id)) return cleanPrice(defaults[id]);
    const shared = isCard(id) ? CARD : id;
    if (Object.hasOwn(prices, shared)) return cleanPrice(prices[shared]);
    if (Object.hasOwn(defaults, shared)) return cleanPrice(defaults[shared]);
    return cleanPrice(BUILT_IN[shared]);
  };

  // holdings: { itemId: qty }. Returns the gains recorded for this observation.
  async function observe({ name, holdings, now = Date.now(), source = 'game', mapKey = '', mapName = '' }) {
    await load();
    const key = String(name).toLowerCase();
    holdings = Object.fromEntries(Object.entries(holdings).filter(([id]) => tracked(id)));
    const signature = JSON.stringify(Object.entries(holdings).sort());
    const pending = candidate.get(name);
    candidate.set(name, signature);
    if (pending !== signature && state.last[String(name).toLowerCase()]) return null; // changed since the previous read: wait for a confirming read (null = not accepted yet)
    const prev = state.last[key];
    state.last[key] = { at: now, source, items: { ...holdings } };
    dirty = true;
    // The game's bag and Explorer can disagree (stack splits, lag): never diff across two sources, start a new baseline instead.
    const lower = String(name).toLowerCase();
    if (!prev || now - prev.at > MAX_GAP_MS || now <= prev.at) sessions.set(lower, { startAt: now, ms: 0, items: {} }); // fresh start (or a long silence): new session
    else if (!sessions.has(lower)) sessions.set(lower, { startAt: prev.at, ms: 0, items: {} });
    if (!prev || (prev.source || 'game') !== source || now - prev.at > MAX_GAP_MS || now <= prev.at) return {};
    const gains = {};
    const onMap = mapEtc(mapKey, mapName);
    // The baseline always follows the whole bag; only the gains that count are limited to this map's own ETC drops (+ cards, gear).
    for (const [id, qty] of Object.entries(holdings)) { const gain = qty - (prev.items[id] || 0); if (gain > 0 && (!onMap || onMap.has(id) || !Object.hasOwn(names, id))) gains[id] = gain; }
    for (const id of new Set([...Object.keys(holdings), ...Object.keys(prev.items)])) {
      const from = prev.items[id] || 0; const to = holdings[id] || 0;
      if (from !== to) changeLog.push({ at: now, name, id, from, to });
    }
    if (changeLog.length > 200) changeLog.splice(0, changeLog.length - 200);
    // Spread the observed time and the gains over the hour(s) they fall in (gains go to the hour of the new sample).
    // One tick (about every 5 s): add this tick's new junk and this tick's time to the session, so rate = total gained / total counted time.
    const session = sessions.get(lower); session.ms += now - prev.at; session.at = now;
    for (const [id, gain] of Object.entries(gains)) session.items[id] = (session.items[id] || 0) + gain;
    const bucket = (state.hours[hourKey(now)] ||= {});
    const row = (bucket[name] ||= { ms: 0, items: {} });
    row.ms += now - prev.at;
    const list = recent.get(name) || []; list.push({ at: now, ms: now - prev.at, items: gains });
    recent.set(name, list.filter((entry) => now - entry.at <= RECENT_MS));
    for (const [id, gain] of Object.entries(gains)) row.items[id] = (row.items[id] || 0) + gain;
    return gains;
  }

  async function flush() {
    if (!state || !dirty) return;
    const cutoff = hourKey(Date.now() - KEEP_DAYS * 86_400_000);
    for (const hour of Object.keys(state.hours)) if (hour < cutoff) delete state.hours[hour];
    dirty = false;
    await writeJson(lootFile, state);
  }

  async function allHours() {
    let rest = [];
    try { rest = await others(); } catch (error) { console.warn('[junk] other computers could not be read:', error.message); }
    return [state.hours, ...rest].flatMap((hours) => Object.entries(hours));
  }
  async function hoursOf(day) { await load(); return Object.fromEntries(Object.entries(state.hours).filter(([hour]) => hour.startsWith(`${day}T`))); }
  // The whole price table as agreed with the other computers.
  async function replacePrices(table) {
    await load();
    prices = Object.fromEntries(Object.entries(table).filter(([id]) => /^[a-z0-9_]{1,80}$/.test(id)).map(([id, value]) => [id, cleanPrice(value)]));
    await writeJson(priceFile, prices);
  }

  async function setPrice(id, value) {
    await load();
    if (!/^[a-z0-9_]{1,80}$/.test(String(id))) return false;
    prices[id] = cleanPrice(value);
    await writeJson(priceFile, prices);
    return true;
  }

  // Whole price table in/out, to move the prices between computers (prices live in each computer's own app data).
  async function exportPrices() { await load(); return { ...prices }; }
  async function importPrices(table) {
    await load();
    let count = 0;
    for (const [id, value] of Object.entries(table && typeof table === 'object' ? table : {})) {
      if (!/^[a-z0-9_]{1,80}$/.test(id) || !(Object.hasOwn(names, id) || id === GEAR || id === CARD)) continue;
      prices[id] = cleanPrice(value); count += 1;
    }
    await writeJson(priceFile, prices);
    return count;
  }

  async function catalog() {
    await load();
    return [GEAR, CARD, ...Object.keys(names)].map((id) => ({ id, label: id === CARD ? 'การ์ดทุกใบ (ต่อใบ)' : id === GEAR ? labelOf(id) : names[id], price: priceOf(id), isDefault: !Object.hasOwn(prices, id) }));
  }

  // days: how many days back (1 = last 24h). Rates use only the time the app actually observed.
  async function summary({ days = 1, now = Date.now() } = {}) {
    await load();
    const since = hourKey(now - days * 86_400_000);
    const accounts = {}; const byHour = {}; const itemTotals = {};
    for (const [hour, names] of await allHours()) {
      if (hour < since) continue;
      for (const [name, row] of Object.entries(names)) {
        const acc = (accounts[name] ||= { name, ms: 0, value: 0, items: {} });
        acc.ms += row.ms;
        let value = 0;
        for (const [id, count] of Object.entries(row.items)) {
          const price = priceOf(id); value += price * count;
          acc.items[id] = (acc.items[id] || 0) + count; itemTotals[id] = (itemTotals[id] || 0) + count;
        }
        acc.value += value;
        const slot = (byHour[hour] ||= { hour, value: 0, ms: 0 }); slot.value += value; slot.ms += row.ms;
      }
    }
    const liveRate = (name) => {
      const list = (recent.get(name) || []).filter((entry) => now - entry.at <= RECENT_MS);
      const ms = list.reduce((sum, entry) => sum + entry.ms, 0);
      if (ms < 2 * 60_000) return null; // too little time observed for a live rate
      const value = list.reduce((sum, entry) => sum + Object.entries(entry.items).reduce((inner, [id, count]) => inner + priceOf(id) * count, 0), 0);
      return Math.round(value / (ms / 60_000));
    };
    const list = Object.values(accounts).map((acc) => {
      const perHour = acc.ms > 0 ? Math.round(acc.value / (acc.ms / 3_600_000)) : 0;
      // perMin: since the farm session started (like the old meter); falls back to the last 10 min, then the period average.
      const sess = sessionRate(acc.name, now);
      return { ...acc, perHour, sessionValue: sess?.value ?? null, sessionSec: sess?.elapsedSec ?? null, perMin: sessionRate(acc.name, now)?.perMin ?? liveRate(acc.name) ?? Math.round(perHour / 60) };
    });
    const totalMs = list.reduce((sum, acc) => sum + acc.ms, 0);
    const totalValue = list.reduce((sum, acc) => sum + acc.value, 0);
    const unpriced = Object.keys(itemTotals).filter((id) => !priceOf(id));
    // Current junk held (bag + storage) at today's prices.
    const holding = {};
    for (const [key, snap] of Object.entries(state.last)) {
      let value = 0; for (const [id, qty] of Object.entries(snap.items)) value += priceOf(id) * qty;
      holding[key] = { value, at: snap.at };
    }
    const bagNow = {};
    for (const snap of Object.values(state.last)) for (const [id, qty] of Object.entries(snap.items)) bagNow[id] = (bagNow[id] || 0) + qty;
    return {
      bagNow: Object.entries(bagNow).map(([id, count]) => ({ id, label: labelOf(id), count, price: priceOf(id), value: priceOf(id) * count })).sort((a, b) => b.value - a.value || b.count - a.count),
      log: changeLog.slice(-60).reverse().map((entry) => ({ ...entry, label: labelOf(entry.id), counted: entry.increase ? true : entry.to > entry.from, value: entry.increase ? entry.to * priceOf(entry.id) : Math.max(0, entry.to - entry.from) * priceOf(entry.id) })),
      days, accounts: list.sort((a, b) => b.value - a.value), hours: Object.values(byHour).sort((a, b) => (a.hour < b.hour ? -1 : 1)),
      totalValue, totalMs, perHour: totalMs > 0 ? Math.round(totalValue / (totalMs / 3_600_000)) : 0,
      items: Object.entries(itemTotals).map(([id, count]) => ({ id, label: labelOf(id), count, price: priceOf(id), value: priceOf(id) * count })).sort((a, b) => b.value - a.value || b.count - a.count),
      unpriced, holding,
    };
  }

  // Value of what each character picked up between two times (whole clock hours), for the stats page ranking.
  async function farmed({ from, to = Date.now() }) {
    await load();
    const first = hourKey(from); const last = hourKey(to);
    const accounts = new Map(); const spots = new Map(); const unpriced = new Set();
    const worth = (items) => Object.entries(items || {}).reduce((sum, [id, count]) => {
      const price = priceOf(id); if (!price) unpriced.add(id);
      return sum + price * farmedCount(count);
    }, 0);
    for (const [hour, rows] of await allHours()) {
      if (hour < first || hour > last) continue;
      for (const [name, row] of Object.entries(rows)) {
        const key = name.toLowerCase();
        const acc = accounts.get(key) || { name, value: 0, ms: 0 };
        acc.value += worth(row.items); acc.ms += row.ms || 0; accounts.set(key, acc);
        for (const [spotName, part] of Object.entries(row.spots || {})) {
          const s = spots.get(spotName) || { spot: spotName, value: 0, ms: 0, names: new Set() };
          s.value += worth(part.items); s.ms += part.ms || 0; s.names.add(name); spots.set(spotName, s);
        }
      }
    }
    return { accounts: [...accounts.values()], spots: [...spots.values()].map(({ names: who, ...s }) => ({ ...s, accounts: [...who] })), unpriced: [...unpriced].map(labelOf) };
  }

  // Event path (real time): every increase the page saw on the websocket, with its own timestamp. No diffing, no confirmation reads.
  async function addGains({ name, gains = [], kills = [], bag = null, now = Date.now(), mapKey = '', mapName = '' }) {
    await load();
    const lower = String(name).toLowerCase();
    const last = state.last[lower];
    let session = sessions.get(lower);
    // A session's clock starts at the first junk it receives (startAt stays null until then), not at the reset / app start.
    if (!session || now - (session.at || session.startAt || 0) > MAX_GAP_MS) { session = newSession(now); sessions.set(lower, session); }
    const bucket = (state.hours[hourKey(now)] ||= {});
    const row = (bucket[name] ||= { ms: 0, items: {} });
    const elapsed = Math.min(now - (session.at || now), 60_000);
    row.ms += elapsed;
    const spot = mapName ? ((row.spots ||= {})[mapName] ||= { ms: 0, items: {} }) : null;
    if (spot) spot.ms += elapsed;
    session.at = now;
    const onMap = mapEtc(mapKey, mapName);
    const counted = {};
    for (const gain of gains) {
      if (gain.n > MAX_PICKUP) continue;
      if (!tracked(gain.id) || (onMap && Object.hasOwn(names, gain.id) && !onMap.has(gain.id))) continue;
      counted[gain.id] = (counted[gain.id] || 0) + gain.n;
      changeLog.push({ at: gain.at, name, id: gain.id, from: 0, to: gain.n, increase: true });
    }
    if (session.startAt === null && Object.keys(counted).length) session.startAt = Math.min(...gains.filter((gain) => counted[gain.id]).map((gain) => gain.at));
    for (const [id, count] of Object.entries(counted)) {
      session.items[id] = (session.items[id] || 0) + count; row.items[id] = (row.items[id] || 0) + count;
      if (spot) spot.items[id] = (spot.items[id] || 0) + count;
      const list = recent.get(name) || []; list.push({ at: now, ms: 0, items: { [id]: count } }); recent.set(name, list);
    }
    // Own monster kills (socket "defeat" events): their own clock, started at the first kill, like the junk clock.
    const killTimes = (Array.isArray(kills) ? kills : []).filter((at) => Number.isFinite(at));
    if (killTimes.length) { session.kills = (session.kills || 0) + killTimes.length; if (session.killStartAt === null || session.killStartAt === undefined) session.killStartAt = Math.min(...killTimes); }
    if (changeLog.length > 200) changeLog.splice(0, changeLog.length - 200);
    if (bag) state.last[lower] = { at: now, source: 'socket', items: Object.fromEntries(Object.entries(bag).filter(([id]) => tracked(id))) };
    dirty = true;
    return counted;
  }

  // Rate for the dashboard cards, like the old in-game meter: Silver of junk gained since the session started
  // / minutes since it started. The clock keeps running, so the number drifts down between pickups, jumps up on a pickup,
  // and settles the longer you farm. A session starts when the app first reads the bag (or after a long silence) or on reset.
  function sessionRate(name, now) {
    const session = sessions.get(String(name).toLowerCase());
    if (!session) return null;
    let value = 0; let unpriced = false;
    for (const [id, count] of Object.entries(session.items)) { const price = priceOf(id); value += price * count; if (!price) unpriced = true; }
    const kills = session.kills || 0;
    const killSec = Number.isFinite(session.killStartAt) ? Math.max(0, (now - session.killStartAt) / 1000) : null;
    const killRate = { kills, killsPerMin: killSec === null ? null : Math.round(kills / (Math.max(killSec, MIN_RATE_SEC) / 60)), killSec: killSec === null ? 0 : Math.round(killSec) };
    if (session.startAt === null || session.startAt === undefined) return { perMin: 0, value: 0, unpriced: false, elapsedSec: 0, started: false, ...killRate };
    const elapsedSec = Math.max(0, (now - session.startAt) / 1000); // wall clock since the session started: the number moves every second
    // True average since the start (value / seconds * 60). It may spike early (one 1,800 card after 20 s = 5,400/min) and settles as farming goes on.
    return { perMin: Math.round(value / (Math.max(elapsedSec, MIN_RATE_SEC) / 60)), value, unpriced, elapsedSec: Math.round(elapsedSec), started: true, ...killRate };
  }
  async function rates({ now = Date.now() } = {}) {
    await load();
    const out = {};
    for (const name of sessions.keys()) out[name] = sessionRate(name, now);
    return out;
  }
  function newSession(now) { return { startAt: null, ms: 0, items: {}, at: now, kills: 0, killStartAt: null }; }
  // Restart the session clock (used when the game's farm meter is reset). No name = every character.
  function resetSession(name, now = Date.now()) {
    for (const key of name ? [String(name).toLowerCase()] : [...sessions.keys()]) if (sessions.has(key)) sessions.set(key, newSession(now)); // the clocks restart with the next junk / kill received
  }

  return { observe, flush, setPrice, catalog, summary, farmed, rates, resetSession, addGains, exportPrices, importPrices, replacePrices, hoursOf };
}

module.exports = { createJunkLoot, holdingsFromPlayer, hourKey };
