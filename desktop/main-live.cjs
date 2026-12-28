// What the web page shows: the cards of this computer as they are now, sent to the user's own Worker (cloud/worker.js).
// One row per computer is written over again, so a day at this pace is 5,760 written rows of the 100,000 free ones.
// Never sent: logins, tokens, chat. The page can only look.
// Reloaded while the app runs (see main-core.cjs): keep state in appState, call other functions through core.
const { app, shell, clipboard } = require('electron');
const { createHash, pbkdf2, randomBytes } = require('node:crypto');
const { promisify } = require('node:util');
const { gameAutoDesired } = require('./game-auto-preferences.cjs');
const { refreshRealMemory } = require('./real-memory.cjs');
const { readMemoryUsage } = require('./memory-trimmer.cjs');
const { core, appState, handle, define } = require('./main-core.cjs');

const LIVE_MS = 15_000;
const FRESH_MS = 20_000; // older samples of a game are not "now"
const RETRY_MS = 15 * 60_000;
const NEEDS_VERSION = 2; // of the Worker: the first one with the page

const BOSS = { CHECKING: 'กำลังตรวจสอบ', WAITING_FOR_EVENT: 'รอ World Boss', WAITING_FOR_QUOTA: 'รอโควตา', WAITING_FOR_EXIT_CONTROL: 'รอออกจากห้องบอส', WAITING_FOR_EXIT: 'กำลังออกจากห้องบอส',
  WAITING_FOR_FARM_POINT: 'รอจุดฟาร์มที่พร้อม', PREPARING: 'กำลังเตรียม', CONFIGURING: 'กำลังตั้งค่าในห้องบอส', ENTERING: 'กำลังเข้า World Boss', FIGHTING: 'กำลังต่อสู้', QUALIFYING: 'กำลังยืนยันสิทธิ์รับรางวัล',
  REVIVING: 'กำลังฟื้น', EXITING: 'กำลังออกจากห้อง', RETURNING: 'กำลังกลับจุดฟาร์ม', COMPLETE: 'กลับจุดฟาร์มแล้ว', ERROR: 'เกิดข้อผิดพลาด', WAITING_FOR_NEXT_EVENT: 'ทำรอบนี้แล้ว รอรอบถัดไป',
  WAITING_FOR_BREACH: 'รอเข้าห้องบอส', WAITING_FOR_ROOM_READBACK: 'รอยืนยันว่าอยู่ในห้องบอส', STOPPED_WAITING_FOR_RETURN: 'หยุดแล้ว', STOPPING: 'กำลังหยุด', RECOVERING: 'กำลังลองใหม่' };
const FARM = { STARTING: 'กำลังเริ่มกลับจุดฟาร์ม', RETURNING_TO_MAP: 'กำลังกลับไปแผนที่ฟาร์ม', WAITING_FOR_MAP: 'รอแผนที่ฟาร์มพร้อม', TOWN_TRIP_REQUESTED: 'กำลังเดินทางไปแผนที่ฟาร์ม',
  RETURNING_TO_POINT: 'กำลังกลับจุดฟาร์ม', MOVING_TO_POINT: 'กำลังเดินไปจุดฟาร์ม', DEATH_DETECTED: 'ตรวจพบว่าตาย', RETURNING_TO_TOWN: 'กำลังกลับเมืองเพื่อเกิดใหม่', WAITING_FOR_TOWN_REVIVE: 'รอเกิดใหม่ที่เมือง',
  WAITING_DEAD: 'ตายอยู่ รอกลับเมือง', RECOVERING: 'ไม่สำเร็จ กำลังรอลองใหม่', WAITING_FOR_TOWN_MAP: 'รอตำแหน่งหลังกลับเมือง', WAITING_FOR_LIFE_STATE: 'รอสถานะตัวละคร', WAITING_FOR_GAME_RETURN: 'รอเกมพากลับจุดฟาร์ม',
  VERIFYING_ARRIVAL: 'กำลังตรวจสอบตำแหน่ง', AT_FARM: 'อยู่ที่จุดฟาร์ม', AT_FARM_CHANNEL_MISMATCH: 'ถึงจุดฟาร์มแล้ว แต่ Channel ไม่ตรง', WAITING_FOR_LOCATION: 'รออ่านตำแหน่ง' };
const DAILY = { quest: 'Quest', daily: 'Daily', arena: 'Arena' };

const number = (value) => (Number.isFinite(value) ? value : null);
function amount(text) {
  const match = String(text || '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)\s*([kmb])?/i);
  return match ? Number(match[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] || 1) : null;
}
const nearlyFull = (count, max) => Number.isFinite(count) && max > 0 && count / max >= 0.9;

// state: in | dead | wait | problem | off
function gameState(profile, data) {
  const view = appState.gameViews.get(profile.id); const state = appState.accountStates.get(profile.id)?.state;
  if (profile.gameOff) return ['off', 'ปิดเกมอยู่'];
  if (state === 'crashed') return ['problem', 'หน้าเกมหยุดทำงาน'];
  if (state === 'error') return ['problem', 'เปิดหน้าเกมไม่สำเร็จ'];
  if (!view || view.webContents.isDestroyed()) return ['off', 'ยังไม่ได้เข้าเกม'];
  if (state === 'auth') return ['problem', 'ต้องล็อกอิน'];
  if (data?.characterSelectorVisible) return ['wait', 'อยู่หน้าเลือกตัวละคร'];
  if (!data?.characterName) return ['wait', data || !appState.dashboardErrors.get(profile.id) ? 'กำลังเข้าเกม' : 'อ่านหน้าเกมไม่ได้'];
  return data.lifeState === 'dead' ? ['dead', 'ตาย'] : ['in', 'อยู่ในเกม'];
}
// One row per automatic job, like the card in the app: [label, text, tone]
function jobRows(profile, playing) {
  const rows = [];
  if (playing) {
    const auto = appState.autoControlControllers.get(profile.id)?.snapshot() || {}; const wanted = gameAutoDesired(profile);
    const now = auto.actual === true ? 'เปิด' : auto.actual === false ? 'ปิด' : 'ยังอ่านไม่ได้';
    rows.push(auto.phase === 'ERROR' ? ['Auto', `ปรับไม่สำเร็จ ตอนนี้${now}`, 'bad'] : auto.phase === 'HELD' ? ['Auto', 'พักระหว่างเดินกลับจุดฟาร์ม', '']
      : ['Auto', auto.actual === wanted || auto.actual === null || auto.actual === undefined ? now : `${now} กำลังปรับเป็น${wanted ? 'เปิด' : 'ปิด'}`, auto.actual === true ? 'good' : '']);
    const farm = appState.autoFarmControllers.get(profile.id)?.snapshot();
    if (farm?.phase === 'ERROR') rows.push(['ฟาร์ม', 'กลับจุดฟาร์มไม่สำเร็จ', 'bad']);
    else if (farm?.enabled) rows.push(['ฟาร์ม', FARM[farm.phase] || 'กำลังทำงาน', farm.phase === 'AT_FARM' ? 'good' : '']);
  }
  if (profile.automation?.worldBossConfig?.enabled === true) {
    const phase = appState.worldBossControllers.get(profile.id)?.snapshot()?.phase;
    rows.push(['World Boss', playing ? BOSS[phase] || 'เปิด' : 'เปิดไว้', !playing ? '' : phase === 'ERROR' ? 'bad' : phase === 'FIGHTING' ? 'good' : '']);
  }
  const pk = core.pkWatchDashboardState(profile);
  if (pk.enabled) rows.push(['PK', pk.warning || 'เปิดสลับอาชีพ', pk.warning ? 'bad' : '']);
  for (const [kind, task] of Object.entries(core.ensureDailyTasks().snapshot(profile))) {
    if (!task.enabled) continue;
    rows.push([DAILY[kind] || kind, task.status === 'done' ? `เสร็จแล้ว${task.note ? ` · ${task.note}` : ''}` : task.note || (task.status === 'error' ? 'ทำไม่สำเร็จ' : 'รอคิว'), { error: 'bad', done: 'good' }[task.status] || '']);
  }
  return rows.map(([label, text, tone]) => [label, String(text).slice(0, 120), tone]);
}
function liveAccount(profile, { rates, ram, now }) {
  const sample = appState.dashboardData.get(profile.id);
  const data = sample && !profile.gameOff && now - Date.parse(sample.sampledAt) <= FRESH_MS ? sample : null;
  const info = data ? appState.accountInfos.get(profile.id) || {} : {};
  const [state, label] = gameState(profile, data);
  const playing = state === 'in' || state === 'dead';
  const junk = playing ? rates[String(profile.characterName || '').toLowerCase()] : null;
  const preset = appState.sharedFarmPresets.find((item) => item.id === profile.dashboardFarmPresetId);
  const point = profile.automation?.farmPoint;
  const rows = jobRows(profile, playing);
  const storageMax = data?.storageMax || 600; const bagMax = data?.bagMax || 300;
  const look = [['dead', 'problem'].includes(state) ? label : '', nearlyFull(data?.bagCount, bagMax) ? 'กระเป๋าใกล้เต็ม' : '', nearlyFull(data?.storage, storageMax) ? 'คลังใกล้เต็ม' : ''].filter(Boolean);
  return { id: profile.syncId || profile.id, name: profile.characterName || profile.name, job: profile.className || '', level: info.level || '', state, label, look, rows,
    farmPoint: preset?.name || (point ? `${point.mapName} (${point.x}, ${point.y})` : ''),
    ...(playing ? { hp: number(info.hpPercent), hpText: info.hpDisplay || '', sp: number(info.spPercent), spText: info.spDisplay || '', silver: number(data.silverNow) ?? amount(info.silverFull || info.silver),
      storage: number(data.storage), storageMax, bag: number(data.bagCount), bagMax, weight: number(data.weight), premium: number(data.premiumHours),
      aspd: String(data.statusDerived?.find((row) => row.key.toLowerCase() === 'aspd')?.value || ''),
      place: data.location ? `${data.location.mapName} (${data.location.x}, ${data.location.y})` : '',
      channel: data.location?.channel ? `${data.location.channelType === 'pk' ? 'PK ' : ''}CH ${data.location.channel}` : '',
      deaths: number(appState.dashboardDeaths.get(profile.id)?.count), ram: ram.get(profile.id) ?? null,
      farm: junk?.started ? { sec: junk.elapsedSec, perMin: number(junk.perMin), value: number(junk.value), kills: number(junk.killsPerMin) } : null } : {}) };
}
async function liveCards() {
  const now = Date.now();
  const rates = await appState.junkLoot?.rates().catch(() => null) || {};
  let usage = { totalMb: null, accounts: [] };
  try { await refreshRealMemory(); usage = readMemoryUsage(app, core.memoryEntries()); } catch { /* shown without RAM */ }
  const ram = new Map(usage.accounts.map((item) => [item.accountId, item.mb]));
  const order = appState.syncState?.localSeen?.accountOrder?.ids || [];
  const place = (id) => { const index = order.indexOf(id); return index < 0 ? order.length : index; };
  const accounts = appState.profiles.map((profile) => liveAccount(profile, { rates, ram, now })).sort((a, b) => place(a.id) - place(b.id));
  return { v: 1, open: true, ram: number(usage.totalMb), accounts };
}

const webReady = () => Boolean(appState.syncEngine) && appState.syncStoreVersion >= NEEDS_VERSION;
async function sendLive(changes = {}) {
  const answer = await appState.syncEngine.post('/v1/live', { value: JSON.stringify({ ...(await core.liveCards()), ...changes }) });
  if (changes.open !== false) core.picturesWanted(answer.wanted);
}
async function liveTick() {
  if (!core.webReady() || appState.liveSending || appState.resetInProgress || Date.now() < appState.liveRetryAt) return;
  appState.liveSending = true;
  try { await core.sendLive(); appState.liveFailures = 0; } catch (error) {
    appState.liveFailures += 1;
    appState.liveRetryAt = Date.now() + Math.min(RETRY_MS, LIVE_MS * 2 ** Math.min(appState.liveFailures, 6));
    if (appState.liveFailures === 1) console.warn('[App Lumivara] The web page could not be updated:', error.code || '', error.message);
  } finally { appState.liveSending = false; }
}
function startLive() { appState.liveTimer ||= setInterval(() => { void core.liveTick(); }, LIVE_MS); }
// The page then says that the app was closed, instead of waiting for news.
async function stopLive() {
  clearInterval(appState.liveTimer); appState.liveTimer = null;
  if (core.webReady()) await core.sendLive({ open: false }).catch(() => {});
}

// ---- Letting a phone in ----
const forMainPage = (work) => async (event, ...args) => {
  if (event.sender !== appState.windowRef?.webContents) return { success: false, message: 'คำสั่งไม่ถูกต้อง' };
  if (!core.webReady()) return { success: false, message: 'ต้องกด "อัปเดต" ตัวกลางบน Cloudflare ก่อน' };
  try { return { success: true, ...(await work(...args)) }; } catch (error) { return { success: false, message: error.code === 'offline' ? 'ต่ออินเทอร์เน็ตหรือ Cloudflare ไม่ได้' : `ทำไม่สำเร็จ: ${error.message}` }; }
};
// The code is behind the #, so it is never part of a request for the page. It works once, for 10 minutes.
async function newLink() {
  const code = randomBytes(24).toString('base64url');
  await appState.syncEngine.post('/v1/link', { hash: createHash('sha256').update(code).digest('hex') });
  void core.liveTick();
  return `${appState.syncUrl}/#${code}`;
}
handle('web:link', forMainPage(async () => ({ link: await newLink() })));
handle('web:open', forMainPage(async () => { await shell.openExternal(await newLink()); return {}; }));
// The PIN for the page. It is not kept anywhere: Cloudflare gets a hash of the stretched one (see setPin in worker.js).
const PIN_VERSION = 4; const ROUNDS = 600_000;
const proofOf = async (pin, salt) => (await promisify(pbkdf2)(pin, Buffer.from(salt, 'hex'), ROUNDS, 32, 'sha256')).toString('hex');
// 111111, 123456 and 654321 are what anybody tries first.
const easy = (pin) => { const steps = new Set([...pin].slice(1).map((digit, index) => digit - pin[index])); return steps.size === 1 && Math.abs([...steps][0]) <= 1; };
handle('web:pin', forMainPage(async (text) => {
  if (appState.syncStoreVersion < PIN_VERSION) throw new Error('ต้องกด "อัปเดต" ตัวกลางบน Cloudflare ก่อน');
  if (text === null) await appState.syncEngine.post('/v1/pin', { off: true });
  else {
    const pin = String(text || '').trim();
    if (!/^[0-9]{6}$/.test(pin)) return { success: false, message: 'PIN ต้องเป็นตัวเลข 6 ตัว' };
    if (easy(pin)) return { success: false, message: 'PIN นี้เดาง่ายเกินไป ลองเลขอื่น' };
    const salt = randomBytes(16).toString('hex');
    await appState.syncEngine.post('/v1/pin', { salt, rounds: ROUNDS, hash: createHash('sha256').update(await proofOf(pin, salt)).digest('hex') });
  }
  appState.webViewers = 0; appState.webPin = text !== null; core.publishSync();
  return { message: text === null ? 'เลิกใช้ PIN แล้ว' : 'ตั้ง PIN แล้ว เปิด url นี้แล้วใส่ PIN ได้จากทุกเบราว์เซอร์' };
}));
handle('web:copy', forMainPage(async () => { await clipboard.writeText(`${appState.syncUrl}/`); return { message: 'คัดลอก url แล้ว' }; }));
handle('web:close', forMainPage(async () => { await appState.syncEngine.post('/v1/unlink', {}); appState.webViewers = 0; core.publishSync(); return {}; }));

define({ liveCards, webReady, sendLive, liveTick, startLive, stopLive });
