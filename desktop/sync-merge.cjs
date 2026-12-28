'use strict';
// Joining the same document from two computers. No files, no network.
// base = what both sides last agreed on, local = this computer now, remote = what the other computer sent.
const { createHash } = require('node:crypto');

const isMap = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
// Same text for the same content, whatever order the keys were written in.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item === undefined ? null : item)).join(',')}]`;
  if (isMap(value)) return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}
const same = (a, b) => (a === undefined || b === undefined ? a === b : canonical(a) === canonical(b));
const hashOf = (value) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 32);

// Losing most of a list at once is a file that could not be read, not a person deleting: those entries are kept.
const MASS_LOSS = 5;
function lostTooMuch(base, local) {
  const keys = Object.keys(base || {});
  const missing = keys.filter((key) => local[key] === undefined).length;
  return missing >= MASS_LOSS && missing > keys.length / 2;
}

// Entry by entry: the side that changed an entry wins it. Changed on both sides: mergeField decides, else the later side.
// Edited on one side and deleted on the other: the edit stays.
// guard: a list where most entries missing at once means a file problem (see lostTooMuch).
function mergeMaps({ base = {}, local = {}, remote = {}, localIsLater = false, mergeField = null, guard = false }) {
  const out = {};
  const keepMissing = guard && lostTooMuch(base, local);
  for (const key of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const b = base[key]; const r = remote[key];
    const l = local[key] === undefined && keepMissing ? b : local[key];
    let value;
    // The same change on both computers is one change, but a counter that went up on both went up twice.
    if (same(l, r)) value = mergeField && b !== undefined && l !== undefined && !same(l, b) ? mergeField(b, l, r, localIsLater, key) : l;
    else if (same(l, b)) value = r;
    else if (same(r, b)) value = l;
    else if (l === undefined || r === undefined) value = l ?? r;
    else if (mergeField) value = mergeField(b, l, r, localIsLater, key);
    else value = localIsLater ? l : r;
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const count = (value) => (Number.isFinite(value) ? value : 0);
// A counter both computers added to: what the other one has, plus what was added here since the last agreement.
const addCounts = (b, l, r) => Math.max(0, count(r) + count(l) - count(b));
const later = (a, b) => (String(a || '') > String(b || '') ? a : b) || null;

function mergePkEntry(base, local, remote, localIsLater) {
  const newer = localIsLater ? local : remote;
  const pick = (key) => (same(local[key], base?.[key]) ? remote[key] : same(remote[key], base?.[key]) ? local[key] : base ? newer[key] : local[key] === true || remote[key] === true);
  const byAccount = {};
  for (const id of new Set([...Object.keys(remote.byAccount || {}), ...Object.keys(local.byAccount || {})])) {
    const b = base?.byAccount?.[id]; const l = local.byAccount?.[id]; const r = remote.byAccount?.[id];
    byAccount[id] = !l || !r ? l || r : { ...r, kills: addCounts(b?.kills, l.kills, r.kills), seen: addCounts(b?.seen, l.seen, r.seen), lastSeenAt: later(l.lastSeenAt, r.lastSeenAt), lastKillAt: later(l.lastKillAt, r.lastKillAt) };
  }
  const first = [local.firstBy, remote.firstBy].filter(Boolean).sort((a, b) => String(a.at).localeCompare(String(b.at)))[0] || null;
  return { name: newer.name, kills: addCounts(base?.kills, local.kills, remote.kills), watched: pick('watched') === true, manual: pick('manual') === true, firstBy: first, byAccount };
}
function mergeDeaths(base, local, remote) {
  return { count: addCounts(base?.count, local.count, remote.count), log: [...new Set([...(local.log || []), ...(remote.log || [])])].sort().reverse().slice(0, 50) };
}
// The category of one piece: the later choice counts, whichever computer (or the web page) it was made on. The same choice
// once with and once without the line the web page left in it (triage-choices.cjs): without, that line has been taken.
function mergeChoice(_base, local, remote) {
  const l = count(local.at); const r = count(remote.at);
  return l !== r ? (l > r ? local : remote) : local.web ? remote : local;
}
// Fields of one account; `names` only ever grows.
function mergeAccountField(_base, local, remote, localIsLater, key) {
  if (key === 'names') return [...new Set([...local, ...remote])].sort();
  return localIsLater ? local : remote;
}

// Adds the days another computer counted to the ones counted here (stats page). Both lists already use this computer's account ids.
function joinTimeline(lists) {
  const busy = lists.flat().filter((part) => part.st !== 'offline').sort((a, b) => a.s - b.s);
  const out = [...busy];
  // "Offline" on one computer means nothing while the other one was playing the character.
  for (const part of lists.flat().filter((item) => item.st === 'offline').sort((a, b) => a.s - b.s)) {
    let start = part.s;
    const blocks = [...busy, ...out.filter((item) => item.st === 'offline')].filter((item) => item.e > part.s && item.s < part.e).sort((a, b) => a.s - b.s);
    for (const block of blocks) { if (block.s > start) out.push({ s: start, e: block.s, st: 'offline' }); start = Math.max(start, block.e); }
    if (start < part.e) out.push({ s: start, e: part.e, st: 'offline' });
  }
  return out.sort((a, b) => a.s - b.s);
}
function joinTotals(list) {
  if (list.length === 1) return list[0];
  const out = { accounts: {}, killers: {}, episodes: [], wallet: {}, timeline: {}, deathLog: {} };
  const plus = (target, source, keys) => { for (const key of keys) target[key] = count(target[key]) + count(source?.[key]); };
  for (const day of list) {
    for (const [id, row] of Object.entries(day.accounts || {})) {
      const to = out.accounts[id] ||= { name: row.name, silver: 0, spots: {}, time: {}, deaths: 0, pkDeaths: 0 };
      if (row.name) to.name = row.name;
      plus(to, row, ['silver', 'deaths', 'pkDeaths']); plus(to.time, row.time, Object.keys(row.time || {}));
      for (const [spot, value] of Object.entries(row.spots || {})) plus(to.spots[spot] ||= {}, value, ['silver', 'sec']);
    }
    for (const [name, row] of Object.entries(day.killers || {})) plus(out.killers[name] ||= {}, row, ['kills', 'seen']);
    out.episodes.push(...(day.episodes || []));
    for (const [id, row] of Object.entries(day.wallet || {})) {
      const to = out.wallet[id] ||= { name: row.name, hours: {} };
      if (row.name) to.name = row.name;
      for (const [hour, value] of Object.entries(row.hours || {})) { const slot = to.hours[hour] ||= { gain: 0, loss: 0, last: value.last }; plus(slot, value, ['gain', 'loss']); }
    }
    for (const [id, rows] of Object.entries(day.deathLog || {})) (out.deathLog[id] ||= []).push(...rows);
  }
  out.episodes.sort((a, b) => a.t - b.t);
  for (const rows of Object.values(out.deathLog)) rows.sort((a, b) => a.t - b.t);
  for (const id of new Set(list.flatMap((day) => Object.keys(day.timeline || {})))) {
    const lists = list.map((day) => day.timeline?.[id]).filter((rows) => rows?.length);
    out.timeline[id] = joinTimeline(lists);
    if (lists.length > 1 && out.accounts[id]) out.accounts[id].time.offline = out.timeline[id].filter((part) => part.st === 'offline').reduce((sum, part) => sum + (part.e - part.s) / 1000, 0);
  }
  return out;
}

module.exports = { isMap, canonical, same, hashOf, lostTooMuch, mergeMaps, mergePkEntry, mergeDeaths, mergeChoice, mergeAccountField, joinTimeline, joinTotals };
