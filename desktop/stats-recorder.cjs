// Local-only statistics for the stats page: RAM per process, in-game-affecting app
// activity, silver farmed per account/spot, farm time vs lost time, and PK.
// Everything stays in userData/stats. With sync on, the daily totals go to the user's own store (main-sync.cjs) and
// `others` gives the totals of the user's other computers; RAM and activity stay on this one.

const path = require('node:path');
const { joinTotals } = require('./sync-merge.cjs');

const KEEP_DAYS = 30;
const DEATH_REPAIR_COST = 4600; // repair after any death
const PK_DEATH_PAYOUT = 4600; // silver handed to the killer on a PK death
const RAM_SPIKE_MB = 100;
const MAX_EPISODES_PER_DAY = 300;
const TIME_STATES = ['farming', 'walking', 'dead', 'offline', 'idle'];
const WALKING_PHASES = new Set(['DEATH_DETECTED', 'RETURNING_TO_TOWN', 'WAITING_FOR_TOWN_REVIVE', 'WAITING_FOR_LIFE_STATE', 'WAITING_FOR_REVIVE_READBACK',
  'WAITING_FOR_TOWN_MAP', 'WAITING_FOR_GAME_RETURN', 'WAITING_FOR_MAP', 'RETURNING_TO_MAP', 'RETURNING_TO_POINT', 'MOVING_TO_POINT', 'VERIFYING_ARRIVAL',
  'TOWN_TRIP_REQUESTED', 'RETRYING', 'WAITING_FOR_LOCATION', 'AT_FARM_CHANNEL_MISMATCH', 'CHANGING_CHANNEL']);
const PHASE_LABEL = { DEATH_DETECTED: 'พบว่าตาย', RETURNING_TO_TOWN: 'กลับเมือง', WAITING_FOR_TOWN_REVIVE: 'รอฟื้นในเมือง', WAITING_FOR_GAME_RETURN: 'รอ Auto ของเกมพากลับ',
  WAITING_FOR_MAP: 'รอเปลี่ยนแมพ', RETURNING_TO_MAP: 'กำลังไปแมพฟาร์ม', RETURNING_TO_POINT: 'เดินกลับจุดฟาร์ม', MOVING_TO_POINT: 'เดินกลับจุดฟาร์ม',
  VERIFYING_ARRIVAL: 'ตรวจว่าถึงจุดฟาร์ม', AT_FARM: 'ถึงจุดฟาร์ม', RETRYING: 'ลองใหม่', ERROR: 'หยุดเพราะผิดพลาด', STARTING: 'เริ่มทำงาน', OFF: 'ปิด',
  TOWN_TRIP_REQUESTED: 'วาปกลับเมือง', WAITING_DEAD: 'ตายอยู่ รอกลับเมือง', CHANGING_CHANNEL: 'ย้าย Channel' };

const pad = (n) => String(n).padStart(2, '0');
function dayKey(time) { const d = new Date(time); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

function parseAmount(value) {
  const match = typeof value === 'string' ? value.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([kmb])?/i) : null;
  if (!match) return NaN;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] || 1;
  return Math.round(Number(match[1]) * scale);
}

// Farm meter "Silver รวม" only grows until the player resets it. A big drop means a
// reset (count the new value), a tiny drop is display rounding (ignore it).
function silverDelta(previous, current) {
  if (!Number.isFinite(current) || current < 0) return { delta: 0, baseline: previous };
  if (!Number.isFinite(previous)) return { delta: 0, baseline: current };
  if (current >= previous) return { delta: current - previous, baseline: current };
  if (current < previous * 0.5) return { delta: current, baseline: current };
  return { delta: 0, baseline: previous };
}

function classifyEvent(message, level) {
  const text = String(message || '');
  if (/^PK:/.test(text)) return 'pk';
  if (/^ตาย:/.test(text)) return 'death';
  if (/^Farm shortcut/i.test(text)) return 'shortcut';
  if (/^ลด RAM/.test(text)) return 'ram';
  if (/^Buff:/.test(text)) return level === 'error' ? 'buff' : null; // buff info is too chatty
  if (/แท็บบัญชี/.test(text)) return 'ui';
  if (/โหลด|WebView|ล็อกอิน|หน้าเกม/.test(text)) return 'connection';
  if (/Bridge/.test(text)) return null;
  return 'other';
}

function timeState({ online, data, phase }) {
  if (!online || !data) return 'offline';
  if (data.lifeState === 'dead') return 'dead';
  if (phase && WALKING_PHASES.has(phase)) return 'walking';
  // The game's own farm meter may be missing, so recent kills also mean farming.
  if (phase === 'AT_FARM' || data.farmMeter?.running || data.killTimes?.length > 0) return 'farming';
  return 'idle';
}

function emptyAccount(name) {
  return { name: name || '', silver: 0, spots: {}, time: Object.fromEntries(TIME_STATES.map((key) => [key, 0])), deaths: 0, pkDeaths: 0 };
}
function emptyTotals() { return { accounts: {}, killers: {}, episodes: [], wallet: {}, timeline: {}, deathLog: {} }; }
const MAX_SEGMENTS = 3000;
const MAX_WALLET_STEP = 50_000_000; // ignore misreads bigger than this between two samples

function createStatsRecorder({ dir, fs, now = Date.now, others = async () => [] }) {
  let totalsDay = null; let totals = emptyTotals(); let dirty = false; let ready = null;
  const live = new Map(); // accountId -> { silverBaseline, lifeState, screenSaver, phase, episode }
  let lastRam = new Map();

  const ensureDir = () => { ready ||= fs.mkdir(dir, { recursive: true }).catch(() => {}); return ready; };
  const file = (kind, day) => path.join(dir, `${kind}-${day}.${kind === 'totals' ? 'json' : 'jsonl'}`);
  async function readTotals(day) {
    try { const parsed = JSON.parse(await fs.readFile(file('totals', day), 'utf8')); return { ...emptyTotals(), ...parsed }; } catch { return emptyTotals(); }
  }
  async function allTotals(day) {
    const own = day === totalsDay ? totals : await readTotals(day);
    let rest = [];
    try { rest = await others(day); } catch (error) { console.warn('[stats] other computers could not be read:', error.message); }
    return joinTotals([own, ...rest]);
  }
  async function currentTotals() {
    const day = dayKey(now());
    if (totalsDay !== day) {
      if (totalsDay && dirty) await flush();
      totalsDay = day; totals = await readTotals(day); dirty = false;
    }
    return totals;
  }
  function account(store, accountId, name) {
    store.accounts[accountId] ||= emptyAccount(name);
    if (name) store.accounts[accountId].name = name;
    return store.accounts[accountId];
  }
  async function append(kind, row) {
    await ensureDir();
    try { await fs.appendFile(file(kind, dayKey(row.t)), `${JSON.stringify(row)}\n`, 'utf8'); } catch { /* stats are best effort */ }
  }
  async function flush() {
    if (!dirty || !totalsDay) return;
    await ensureDir();
    const target = file('totals', totalsDay); const temp = `${target}.tmp`;
    dirty = false;
    try { await fs.writeFile(temp, JSON.stringify(totals), 'utf8'); await fs.rename(temp, target); } catch { dirty = true; }
  }

  function recordActivity({ accountId = '', name = '', cat, text, level = 'info', t = now() }) {
    if (!cat || !text) return;
    void append('activity', { t, accountId, name, cat, level, text: String(text).slice(0, 300) });
  }

  // Called every few seconds per account with the latest dashboard read.
  async function observeAccount({ accountId, name, online, data, phase, elapsedSec }) {
    const store = await currentTotals();
    const row = account(store, accountId, name);
    const state = live.get(accountId) || {}; live.set(accountId, state);
    const status = timeState({ online, data, phase });
    const seconds = Math.max(0, Math.min(60, elapsedSec || 0));
    row.time[status] = (row.time[status] || 0) + seconds;
    // Timeline: consecutive ticks with the same state extend one segment.
    {
      const t = now(); const dayStart = new Date(t).setHours(0, 0, 0, 0);
      store.timeline ||= {};
      const segments = store.timeline[accountId] ||= [];
      const last = segments[segments.length - 1];
      if (last && last.st === status && t - last.e <= 60_000) last.e = t;
      else if (segments.length < MAX_SEGMENTS) segments.push({ s: Math.max(dayStart, t - seconds * 1000), e: t, st: status });
    }
    const spotName = data?.location?.mapName || '';
    if (spotName && status === 'farming') {
      const spot = row.spots[spotName] ||= { silver: 0, sec: 0 };
      spot.sec += seconds;
    }
    if (data) {
      const meter = parseAmount(data.farmMeter?.silverTotal);
      const { delta, baseline } = silverDelta(state.silverBaseline, meter);
      state.silverBaseline = baseline;
      if (delta > 0 && delta < 5_000_000) {
        row.silver += delta;
        if (spotName) { const spot = row.spots[spotName] ||= { silver: 0, sec: 0 }; spot.silver += delta; }
      }
      if (data.lifeState === 'dead' && state.lifeState === 'alive') {
        row.deaths += 1;
        store.deathLog ||= {};
        const deathLog = store.deathLog[accountId] ||= [];
        const cause = (data.deathCause || '').slice(0, 120);
        // The PK killer can be read a few seconds before this tick sees the death.
        const early = deathLog.find((d) => d.killer && !d.observed && now() - d.t < 60_000);
        if (early) Object.assign(early, { observed: true, cause, spot: spotName });
        else deathLog.push({ t: now(), cause, spot: spotName, killer: '', observed: true });
        recordActivity({ accountId, name, cat: 'death', level: 'warning', text: `ตาย${data.deathCause ? ` · ${data.deathCause.slice(0, 100)}` : ''}${spotName ? ` · ${spotName}` : ''}` });
        if (state.episode && !state.episode.died) state.episode.died = true;
      }
      if (data.lifeState !== 'unknown') state.lifeState = data.lifeState;
      if (typeof data.screenSaver === 'boolean') {
        if (state.screenSaver === true && data.screenSaver === false) recordActivity({ accountId, name, cat: 'unlock', text: 'ปลด Save Mode (หน้าเกมเริ่มวาดภาพ)' });
        if (state.screenSaver === false && data.screenSaver === true) recordActivity({ accountId, name, cat: 'unlock', text: 'กลับเข้า Save Mode' });
        state.screenSaver = data.screenSaver;
      }
    }
    if ((phase || 'OFF') !== (state.phase || 'OFF')) {
      if (state.phase !== undefined || phase !== 'OFF') recordActivity({ accountId, name, cat: 'farm', text: `ฟาร์มอัตโนมัติ: ${PHASE_LABEL[phase] || phase || 'ปิด'}` });
      state.phase = phase || 'OFF';
    }
    dirty = true;
  }

  // Wallet silver per hour (the game no longer shows silver per minute): every change of
  // the character's silver between two reads counts as gain or loss for that hour.
  async function observeWallet({ accountId, name, amount }) {
    if (!Number.isFinite(amount) || amount < 0) return;
    const store = await currentTotals();
    const state = live.get(accountId) || {}; live.set(accountId, state);
    // Another character on the same account has its own silver: start again instead of counting the difference.
    const previous = (state.walletName || '') === (name || '') ? state.wallet : NaN;
    state.wallet = amount; state.walletName = name || '';
    if (!Number.isFinite(previous) || previous === amount) return;
    const delta = amount - previous;
    if (Math.abs(delta) > MAX_WALLET_STEP) return;
    const hour = String(new Date(now()).getHours());
    store.wallet ||= {};
    const acc = store.wallet[accountId] ||= { name: name || '', hours: {} };
    if (name) acc.name = name;
    const bucket = acc.hours[hour] ||= { gain: 0, loss: 0, last: amount };
    if (delta > 0) bucket.gain += delta; else bucket.loss += -delta;
    bucket.last = amount;
    dirty = true;
  }

  async function pkSeen(accountId, name, foes) {
    const store = await currentTotals();
    const state = live.get(accountId) || {}; live.set(accountId, state);
    // One episode lasts until the watched players are gone (pkEnded).
    if (state.episode && !state.episode.closed && now() - state.episode.t < 30 * 60_000) return;
    for (const foe of foes) { const k = store.killers[foe] ||= { kills: 0, seen: 0 }; k.seen += 1; }
    state.episode = { t: now(), accountId, name, foes: foes.slice(0, 5), switchMs: null, died: false };
    if (store.episodes.length < MAX_EPISODES_PER_DAY) store.episodes.push(state.episode);
    dirty = true;
  }
  async function pkSwitched(accountId) {
    await currentTotals();
    const episode = live.get(accountId)?.episode;
    if (!episode || episode.switchMs !== null) return;
    episode.switchMs = Math.max(0, now() - episode.t); episode.switchedBeforeDeath = !episode.died; dirty = true;
  }
  async function pkEnded(accountId) { const episode = live.get(accountId)?.episode; if (episode) episode.closed = true; }
  async function pkKilled(accountId, name, killer) {
    const store = await currentTotals();
    const row = account(store, accountId, name);
    row.pkDeaths += 1;
    store.deathLog ||= {};
    const log = store.deathLog[accountId] ||= [];
    const recentDeath = [...log].reverse().find((d) => !d.killer && now() - d.t < 10 * 60_000);
    if (recentDeath) recentDeath.killer = killer; else log.push({ t: now(), cause: '', spot: '', killer });
    const k = store.killers[killer] ||= { kills: 0, seen: 0 }; k.kills += 1;
    const episode = live.get(accountId)?.episode;
    if (episode && now() - episode.t < 10 * 60_000) { episode.died = true; episode.killer = killer; }
    else if (store.episodes.length < MAX_EPISODES_PER_DAY) store.episodes.push({ t: now(), accountId, name, foes: [killer], switchMs: null, died: true, killer, unseen: true });
    dirty = true;
  }

  // processes: [{ key, label, kind, accountId?, mb, cpu }]
  function recordRam({ totalMb, processes, visible, unlocked, names = {} }) {
    const t = now();
    for (const proc of processes) {
      if (!proc.accountId || !Number.isFinite(proc.mb)) continue;
      const before = lastRam.get(proc.accountId);
      if (Number.isFinite(before) && proc.mb - before >= RAM_SPIKE_MB) {
        recordActivity({ accountId: proc.accountId, name: names[proc.accountId] || proc.label, cat: 'ram', level: 'warning', t,
          text: `RAM เพิ่ม +${proc.mb - before} MB (${before} → ${proc.mb} MB)${unlocked.includes(proc.accountId) ? ' · Save Mode ปิดอยู่' : ''}${visible === proc.accountId ? ' · เปิดดูแท็บนี้อยู่' : ''}` });
      }
    }
    lastRam = new Map(processes.filter((proc) => proc.accountId && Number.isFinite(proc.mb)).map((proc) => [proc.accountId, proc.mb]));
    void append('ram', { t, total: totalMb, view: visible || '', unlocked, procs: processes.map(({ key, label, kind, accountId, mb, cpu }) => ({ key, label, kind, accountId: accountId || undefined, mb, cpu })) });
  }

  async function prune(keepDays = KEEP_DAYS) {
    await ensureDir();
    const cutoff = dayKey(now() - keepDays * 86_400_000);
    try {
      for (const name of await fs.readdir(dir)) {
        const match = name.match(/^(?:ram|activity|totals)-(\d{4}-\d{2}-\d{2})\./);
        if (match && match[1] < cutoff) await fs.unlink(path.join(dir, name)).catch(() => {});
      }
    } catch { /* ignore */ }
  }

  async function readLines(kind, day) {
    try { return (await fs.readFile(file(kind, day), 'utf8')).split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean); }
    catch { return []; }
  }

  async function summary({ days = 1 } = {}) {
    await flush();
    const span = Math.max(1, Math.min(KEEP_DAYS, Math.round(days)));
    const to = now(); const from = days === 1 ? new Date(new Date(to).setHours(0, 0, 0, 0)).getTime() : to - span * 86_400_000;
    const dayList = []; for (let t = from; dayKey(t) <= dayKey(to); t += 86_400_000) dayList.push(dayKey(t));
    if (!dayList.includes(dayKey(to))) dayList.push(dayKey(to));
    const merged = emptyTotals();
    let ramRows = []; let activities = []; const walletRows = [];
    for (const day of dayList) {
      const dayTotals = await allTotals(day);
      for (const [id, src] of Object.entries(dayTotals.accounts || {})) {
        const row = account(merged, id, src.name);
        row.silver += src.silver || 0; row.deaths += src.deaths || 0; row.pkDeaths += src.pkDeaths || 0;
        for (const key of TIME_STATES) row.time[key] += src.time?.[key] || 0;
        for (const [spot, value] of Object.entries(src.spots || {})) { const s = row.spots[spot] ||= { silver: 0, sec: 0 }; s.silver += value.silver || 0; s.sec += value.sec || 0; }
      }
      for (const [killer, value] of Object.entries(dayTotals.killers || {})) { const k = merged.killers[killer] ||= { kills: 0, seen: 0 }; k.kills += value.kills || 0; k.seen += value.seen || 0; }
      merged.episodes.push(...(dayTotals.episodes || []));
      const [yy, mm, dd] = day.split('-').map(Number);
      for (const [accountId, acc] of Object.entries(dayTotals.wallet || {})) {
        for (const [hour, value] of Object.entries(acc.hours || {})) walletRows.push({ t: new Date(yy, mm - 1, dd, Number(hour)).getTime(), accountId, name: acc.name, ...value });
      }
      ramRows = ramRows.concat((await readLines('ram', day)).filter((row) => row.t >= from));
      activities = activities.concat((await readLines('activity', day)).filter((row) => row.t >= from));
    }
    // Timeline is always yesterday + today, whatever range is picked.
    const timelineDays = [dayKey(new Date(to).setHours(0, 0, 0, 0) - 86_400_000), dayKey(to)];
    const timeline = new Map();
    for (const day of timelineDays) {
      const dayTotals = await allTotals(day);
      const ids = new Set([...Object.keys(dayTotals.timeline || {}), ...Object.keys(dayTotals.deathLog || {})]);
      for (const id of ids) {
        const entry = timeline.get(id) || { accountId: id, name: dayTotals.accounts?.[id]?.name || '', days: {} };
        if (dayTotals.accounts?.[id]?.name) entry.name = dayTotals.accounts[id].name;
        entry.days[day] = { segments: dayTotals.timeline?.[id] || [], deaths: dayTotals.deathLog?.[id] || [] };
        timeline.set(id, entry);
      }
    }
    const timelineOut = { days: timelineDays.map((day) => { const [y, m, d] = day.split('-').map(Number); return { day, start: new Date(y, m - 1, d).getTime() }; }),
      now: to, accounts: [...timeline.values()].map((entry) => ({ ...entry, days: timelineDays.map((day) => entry.days[day] || { segments: [], deaths: [] }) })) };
    return { from, to, timeline: timelineOut, ...summarizeTotals(merged), ram: summarizeRam(ramRows, from, to), activity: summarizeActivity(activities), wallet: summarizeWallet(walletRows, from, to) };
  }

  return { observeWallet, observeAccount, recordActivity, recordRam, pkSeen, pkSwitched, pkEnded, pkKilled, flush, prune, summary };
}

function summarizeTotals(merged) {
  const accounts = Object.entries(merged.accounts).map(([accountId, row]) => {
    const deathLoss = row.deaths * DEATH_REPAIR_COST + row.pkDeaths * PK_DEATH_PAYOUT;
    const farmSec = row.time.farming || 0;
    return { accountId, name: row.name, silver: row.silver, deathLoss, net: row.silver - deathLoss, deaths: row.deaths, pkDeaths: row.pkDeaths,
      time: row.time, silverPerHour: farmSec >= 60 ? Math.round(row.silver / (farmSec / 3600)) : null };
  }).sort((a, b) => b.silver - a.silver);
  const spotMap = new Map();
  for (const [accountId, row] of Object.entries(merged.accounts)) {
    for (const [spot, value] of Object.entries(row.spots)) {
      const s = spotMap.get(spot) || { spot, silver: 0, sec: 0, accounts: new Set() };
      s.silver += value.silver; s.sec += value.sec; if (value.silver > 0 || value.sec > 0) s.accounts.add(row.name || accountId);
      spotMap.set(spot, s);
    }
  }
  const spots = [...spotMap.values()].map((s) => ({ spot: s.spot, silver: s.silver, sec: s.sec, accounts: [...s.accounts],
    silverPerHour: s.sec >= 60 ? Math.round(s.silver / (s.sec / 3600)) : null })).sort((a, b) => b.silver - a.silver);
  const episodes = merged.episodes;
  const switched = episodes.filter((e) => Number.isFinite(e.switchMs));
  const killers = Object.entries(merged.killers).map(([name, value]) => ({ name, ...value })).filter((k) => k.kills || k.seen)
    .sort((a, b) => b.kills - a.kills || b.seen - a.seen).slice(0, 20);
  const totalSilver = accounts.reduce((sum, a) => sum + a.silver, 0);
  const totalLoss = accounts.reduce((sum, a) => sum + a.deathLoss, 0);
  return {
    accounts, spots, totalSilver, totalLoss,
    pk: { encounters: episodes.filter((e) => !e.unseen).length, pkDeaths: accounts.reduce((sum, a) => sum + a.pkDeaths, 0),
      switched: switched.length, switchedInTime: switched.filter((e) => e.switchedBeforeDeath).length,
      diedWithoutSwitch: episodes.filter((e) => e.died && !Number.isFinite(e.switchMs)).length,
      avgSwitchMs: switched.length ? Math.round(switched.reduce((sum, e) => sum + e.switchMs, 0) / switched.length) : null,
      killers, recent: episodes.slice(-30).reverse() },
  };
}

// Line-chart series per process label, averaged into at most `points` buckets.
function summarizeRam(rows, from, to, points = 240) {
  const labels = new Map(); const width = Math.max(1, (to - from) / points);
  const buckets = new Map();
  const unlockedStats = new Map();
  for (const row of rows) {
    const index = Math.min(points - 1, Math.floor((row.t - from) / width));
    const bucket = buckets.get(index) || { n: 0, total: 0, procs: new Map() };
    bucket.n += 1; bucket.total += row.total || 0;
    for (const proc of row.procs || []) {
      if (!labels.has(proc.key)) labels.set(proc.key, { key: proc.key, label: proc.label, kind: proc.kind });
      else labels.get(proc.key).label = proc.label;
      const p = bucket.procs.get(proc.key) || { mb: 0, cpu: 0, n: 0 }; p.mb += proc.mb || 0; p.cpu += proc.cpu || 0; p.n += 1; bucket.procs.set(proc.key, p);
      if (proc.accountId && Number.isFinite(proc.mb)) {
        const u = unlockedStats.get(proc.accountId) || { label: proc.label, locked: [0, 0, 0], unlocked: [0, 0, 0] };
        const side = (row.unlocked || []).includes(proc.accountId) ? u.unlocked : u.locked;
        side[0] += proc.mb; side[1] += 1; side[2] = Math.max(side[2], proc.mb);
        unlockedStats.set(proc.accountId, u);
      }
    }
    buckets.set(index, bucket);
  }
  const indexes = [...buckets.keys()].sort((a, b) => a - b);
  const times = indexes.map((i) => Math.round(from + (i + 0.5) * width));
  const series = [...labels.values()].map((meta) => ({ ...meta,
    mb: indexes.map((i) => { const p = buckets.get(i).procs.get(meta.key); return p ? Math.round(p.mb / p.n) : null; }),
    cpu: indexes.map((i) => { const p = buckets.get(i).procs.get(meta.key); return p ? Math.round((p.cpu / p.n) * 10) / 10 : null; }) }));
  const total = indexes.map((i) => Math.round(buckets.get(i).total / buckets.get(i).n));
  const peak = rows.reduce((max, row) => Math.max(max, row.total || 0), 0);
  const byAccount = [...unlockedStats.entries()].map(([accountId, u]) => ({ accountId, label: u.label,
    lockedAvg: u.locked[1] ? Math.round(u.locked[0] / u.locked[1]) : null, lockedMax: u.locked[1] ? u.locked[2] : null,
    unlockedAvg: u.unlocked[1] ? Math.round(u.unlocked[0] / u.unlocked[1]) : null, unlockedMax: u.unlocked[1] ? u.unlocked[2] : null }));
  const latest = rows.at(-1) || null;
  return { samples: rows.length, times, total, series, peak, byAccount,
    latest: latest ? { t: latest.t, total: latest.total, procs: latest.procs } : null };
}

// One point per clock hour in the range (gaps = 0), per character and overall.
function summarizeWallet(rows, from, to) {
  const start = new Date(from); start.setMinutes(0, 0, 0);
  const hours = []; for (let t = start.getTime(); t <= to; t += 3_600_000) hours.push(t);
  const index = new Map(hours.map((t, i) => [t, i]));
  const accounts = new Map();
  for (const row of rows) {
    const i = index.get(row.t); if (i === undefined) continue;
    const acc = accounts.get(row.accountId) || { accountId: row.accountId, name: row.name, gain: hours.map(() => 0), loss: hours.map(() => 0), last: null };
    acc.gain[i] += row.gain || 0; acc.loss[i] += row.loss || 0; if (row.name) acc.name = row.name;
    if (Number.isFinite(row.last) && (!acc.lastT || row.t >= acc.lastT)) { acc.last = row.last; acc.lastT = row.t; }
    accounts.set(row.accountId, acc);
  }
  const list = [...accounts.values()].map((acc) => ({ accountId: acc.accountId, name: acc.name, gain: acc.gain, loss: acc.loss,
    net: acc.gain.map((g, i) => g - acc.loss[i]), totalGain: acc.gain.reduce((a, b) => a + b, 0), totalLoss: acc.loss.reduce((a, b) => a + b, 0), balance: acc.last }))
    .sort((a, b) => (b.totalGain - b.totalLoss) - (a.totalGain - a.totalLoss));
  const sum = (key) => hours.map((_, i) => list.reduce((total, acc) => total + acc[key][i], 0));
  return { hours, accounts: list, total: { gain: sum('gain'), loss: sum('loss'), net: sum('net') } };
}

function summarizeActivity(rows) {
  const counts = {};
  for (const row of rows) counts[row.cat] = (counts[row.cat] || 0) + 1;
  return { counts, recent: rows.slice(-400).reverse() };
}

module.exports = { createStatsRecorder, parseAmount, silverDelta, classifyEvent, timeState, summarizeRam, summarizeTotals, dayKey,
  DEATH_REPAIR_COST, PK_DEATH_PAYOUT };
