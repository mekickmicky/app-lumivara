import './drawer.css';
import { setIcon } from './icons.js';
import { createPassiveView } from './passive-view.js';
import { createLabLoopView } from './lab-loop-view.js';
import { FARM_MAPS } from '../../src/domain/map-catalog.mjs';
import { buffCountdownLabel } from '../../src/domain/buff-presentation.mjs';

const api = window.lumivaraDrawer;
const content = document.getElementById('drawer-content');
const title = document.getElementById('drawer-title');
const accountLabel = document.getElementById('drawer-account');
const tabs = document.querySelector('.drawer-tabs');
const lowResourceButton = document.getElementById('apply-low-resource-settings');
const lowResourceStatus = document.getElementById('low-resource-status');
const activityCount = document.getElementById('activity-count');
const activityList = document.getElementById('activity-list');
const eventsByAccount = new Map();
const lowResourceStatusByAccount = new Map();
const automationByAccount = new Map();
const farmPointDetailsOpenByAccount = new Map();
const featureLabels = {
  OFF: 'ปิด', STARTING: 'กำลังเริ่ม', ACTIVE: 'ทำงาน', TRAVELING: 'กำลังกลับจุดฟาร์ม',
  WAITING: 'รอรอบถัดไป', CASTING: 'กำลังบัพ', WAITING_FOR_GAME: 'รอหน้าเกม',
  WAITING_FOR_FARM: 'รออยู่ที่จุดฟาร์ม', TRAVEL_UNAVAILABLE: 'ยังเดินทางไม่ได้', ERROR: 'ผิดพลาด',
  WAITING_FOR_CHANNEL: 'Channel ไม่ตรงกับจุดฟาร์ม',
  OPENING_MAP: 'กำลังเปิด World Map', SELECTING_MAP: 'กำลังเลือก Map',
  WAITING_FOR_MAP: 'รอเข้า Map เป้าหมาย', WALKING_TO_FARM: 'กำลังเดินไปจุดฟาร์ม',
  WAITING_FOR_GAME_RETURN: 'รอเกมเดินทางกลับจุดฟาร์ม',
  CHECK_AREA: 'ตรวจพื้นที่ฟาร์ม', CHECK_CHANNEL: 'ตรวจ Channel', RECOVER_SP: 'ตรวจ SP',
  WAIT_IMMUNITY_WINDOW: 'รอช่วงอมตะ', STAND_BEFORE_BUFF: 'เตรียมบัพ', CAST_FIRST_BUFF: 'กำลังบัพ',
  SWITCH_CLASS: 'สลับอาชีพ', WAIT_TARGET_CLASS: 'รอยืนยันอาชีพ', CAST_SECOND_BUFF: 'กำลังบัพ',
  OPEN_SELECTOR: 'เปิดหน้าเลือกตัวละคร', WAIT_SELECTOR_COOLDOWN: 'รอเปลี่ยนตัวละคร',
  LOGIN_SLOT: 'เข้าเกม', WAIT_GAME_READY: 'รอเกมพร้อม', WAIT_POST_LOGIN_IMMUNITY: 'รอช่วงอมตะ',
  REVIVING: 'กำลังเกิดใหม่', WAITING_FOR_PARTY: 'รอสมาชิกปาร์ตี้เข้า Map',
  PREPARING_SCREEN_SAVER: 'ปลด Screen saver', TRAVELING: 'กำลังกลับจุดฟาร์ม',
  FOLLOWING_PARTY_CHANNEL: 'ตาม Channel ปาร์ตี้',
  RETURNING_TO_MAP: 'กำลังกลับเข้า Map', TOWN_TRIP_REQUESTED: 'ส่งคำสั่งกลับ Map แล้ว',
  RETURNING_TO_POINT: 'กำลังกลับพิกัด', MOVING_TO_POINT: 'กำลังเดินไปพิกัด',
  VERIFYING_ARRIVAL: 'ตรวจยืนยันจุดถึงแล้ว', AT_FARM: 'อยู่ที่จุดฟาร์ม',
  DEATH_DETECTED: 'ตรวจพบตัวละครล้ม', REVIVE_REQUESTED: 'ส่งคำสั่งเกิดใหม่แล้ว',
  RETURNING_TO_TOWN: 'กำลังกลับเมืองเพื่อเกิดใหม่', WAITING_FOR_TOWN_REVIVE: 'รอคำสั่งเกิดใหม่ที่เมือง', WAITING_DEAD: 'ตายอยู่ รอครบ 30 วินาทีก่อนกลับเมือง', RECOVERING: 'ขั้นตอนไม่สำเร็จ รอ 20 วินาทีแล้วเริ่มใหม่', CHANGING_CHANNEL: 'Channel ซ้ำกับ account อื่น กำลังย้าย',
  WAITING_FOR_REVIVE_READBACK: 'รอยืนยันว่าฟื้นแล้ว', WAITING_FOR_TOWN_MAP: 'รออ่านตำแหน่งหลังกลับเมือง',
  WAITING_FOR_LIFE_STATE: 'รอสถานะตัวละครจากเกม',
  RETRYING: 'ลองสั่งใหม่', WAITING_FOR_LOCATION: 'รออ่านตำแหน่ง',
  AT_FARM_CHANNEL_MISMATCH: 'ถึงจุดแล้ว แต่ Channel ไม่ตรง', RECONFIGURING: 'กำลังปรับจุดฟาร์ม',
  STOPPING: 'กำลังหยุด Auto Farm',
  CHECKING: 'กำลังตรวจสอบ World Boss', WAITING_FOR_FARM_POINT: 'รอตำแหน่งพร้อมเข้าบอส', WAITING_FOR_QUOTA: 'รอข้อมูลโควตา', WAITING_FOR_EVENT: 'รอ World Boss',
  WAITING_FOR_NEXT_EVENT: 'รอรอบ World Boss ถัดไป', WAITING_FOR_EXIT_CONTROL: 'ปุ่มออกจากห้องบอสยังไม่พร้อม', WAITING_FOR_EXIT: 'กำลังยืนยันการออกจากห้องบอส',
  QUALIFYING: 'คะแนนถึงเกณฑ์ กำลังจับเวลา', FIGHTING: 'กำลังต่อสู้', REVIVE_REQUIRED: 'รอฟื้นที่จุดเกิด',
  READY: 'พร้อม', REQUEST_SENT: 'ส่งคำสั่งแล้ว', PAUSED_FOR_TRAVEL: 'หยุดชั่วคราวระหว่างเดินทาง',
  WAITING_FOR_PAGE: 'รอหน้าเกม', ACTIVE: 'ทำงาน', OFF: 'ปิด',
  APPLYING: 'กำลังตั้งค่า', WAITING_FOR_CONTROLS: 'รอตัวเลือกในเกม', WAITING_FOR_WORLD_BOSS: 'รอ World Boss จบ',
};
const titles = {
  'farm-point': 'จุดฟาร์มร่วม',
  'auto-farm': 'Auto Farm',
  buff: 'Buff',
  settings: 'ตั้งค่าเกม',
  activity: 'เหตุการณ์บัญชี',
  pk: 'PK', 'pk-list': 'รายชื่อ PK',
  'world-boss': 'World Boss',
  market: 'ค้นหาตลาด',
  passive: 'Passive',
  'lab-loop': 'Lab Loop',
};

let activeAccountId = null;
let activeFunction = null;
let selectionVersion = -1;
let farmPreviewTimer = null;
let farmPreviewSession = 0;
let farmPreviewAccountId = null;
let farmPreviewInFlight = false;
let latestFarmPreviewFrame = null;
let pointFormAccountId = null;
let pointFormSignature = null;
let buffPointFormAccountId = null;
const observedPointsByAccount = new Map();
let buffLogTab = 'history';
let pkFormAccountId = null;

const farmMapSelect = document.getElementById('farm-point-map');
const buffMapSelect = document.getElementById('buff-point-map');
for (const [area, name] of FARM_MAPS) {
  const option = document.createElement('option');
  option.value = area;
  option.textContent = name;
  farmMapSelect.append(option);
  const buffOption = document.createElement('option'); buffOption.value = area; buffOption.textContent = name; buffMapSelect.append(buffOption);
}

function fillPointForm(point) {
  const mapKey = point?.mapKey || '';
  if (mapKey && ![...farmMapSelect.options].some((option) => option.value === mapKey)) {
    const option = document.createElement('option');
    option.value = mapKey;
    option.textContent = point.mapName || mapKey;
    farmMapSelect.append(option);
  }
  farmMapSelect.value = mapKey;
  document.getElementById('farm-point-x').value = point?.x ?? '';
  document.getElementById('farm-point-y').value = point?.y ?? '';
  document.getElementById('farm-point-channel').value = point?.channel ?? '';
  document.getElementById('farm-point-channel-type').value = point?.channelType === 'pk' ? 'pk' : 'normal';
}

function fillBuffPointForm(point) {
  const select = buffMapSelect; const key = point?.mapKey || '';
  if (key && ![...select.options].some((option) => option.value === key)) { const option = document.createElement('option'); option.value = key; option.textContent = point.mapName || key; select.append(option); }
  select.value = key;
  document.getElementById('buff-point-x').value = point?.x ?? '';
  document.getElementById('buff-point-y').value = point?.y ?? '';
  document.getElementById('buff-point-channel').value = point?.channel ?? '';
  document.getElementById('buff-point-channel-type').value = point?.channelType === 'pk' ? 'pk' : 'normal';
}

function renderBuffLog() {
  const list = document.getElementById('buff-log-list');
  const entries = (eventsByAccount.get(activeAccountId) || [])
    .filter((event) => event.message.startsWith('Buff:')
      && (buffLogTab === 'history' || event.level === 'error'))
    .slice(-20).reverse();
  list.replaceChildren();
  if (!entries.length) {
    const empty = document.createElement('li');
    empty.className = 'empty-state';
    empty.textContent = buffLogTab === 'errors' ? 'ยังไม่มีข้อผิดพลาดบัพ' : 'ยังไม่มีเหตุการณ์บัพ';
    list.append(empty);
    return;
  }
  for (const event of entries) {
    const item = document.createElement('li');
    item.dataset.level = event.level;
    item.textContent = `${new Date(event.at).toLocaleTimeString('th-TH')} · ${event.message}`;
    list.append(item);
  }
}

function renderEvents() {
  const events = eventsByAccount.get(activeAccountId) || [];
  activityCount.textContent = String(events.length);
  activityList.replaceChildren();
  for (const event of events.slice(-MAX_ACCOUNT_EVENTS).reverse()) {
    const item = document.createElement('li');
    item.dataset.level = event.level;
    const time = document.createElement('time');
    time.dateTime = event.at;
    time.textContent = new Date(event.at).toLocaleTimeString('th-TH', {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    const message = document.createElement('span');
    message.textContent = event.message;
    item.append(time, message);
    activityList.append(item);
  }
  renderBuffLog();
}

const MAX_ACCOUNT_EVENTS = 500;
function addEvent(event) {
  if (!event?.accountId || !Number.isInteger(event.sequence)) return;
  const events = eventsByAccount.get(event.accountId) || [];
  if (events.some((item) => item.sequence === event.sequence)) return;
  events.push(event);
  events.sort((a, b) => a.sequence - b.sequence);
  if (events.length > MAX_ACCOUNT_EVENTS) events.splice(0, events.length - MAX_ACCOUNT_EVENTS);
  eventsByAccount.set(event.accountId, events);
  if (event.accountId === activeAccountId) renderEvents();
}

function renderLowResourceStatus() {
  const status = lowResourceStatusByAccount.get(activeAccountId);
  lowResourceStatus.textContent = status?.message || '';
  lowResourceStatus.hidden = !status?.message;
  lowResourceStatus.dataset.error = String(status?.error === true);
}

function setActionMessage(id, message, error = false) {
  const element = document.getElementById(id);
  element.textContent = message || '';
  element.hidden = !message;
  element.dataset.error = String(error);
}

function automationFailureLabel(reason) {
  const labels = {
    'town-revive-unavailable': 'ไม่มีคำสั่งที่ยืนยันได้ว่าจะเกิดใหม่ที่เมือง',
    'town-revive-control-unavailable': 'ไม่พบปุ่มกลับเมืองที่ใช้งานได้',
    'town-revive-readback-timeout': 'ยังยืนยันการกลับเมืองและฟื้นคืนชีพไม่ได้ จึงหยุดการเดินทาง',
    'character-life-state-unavailable': 'อ่านสถานะการมีชีวิตของตัวละครไม่ได้ จึงหยุดการเดินทาง',
    'farm-point-not-saved': 'จุดฟาร์มยังไม่ได้บันทึกสำหรับบัญชีนี้ อ่านตำแหน่งแล้วกด “บันทึกจุด” ก่อนเริ่ม Buff',
    'farm-anchor-readback-failed': 'เดินถึงตำแหน่งที่ตั้งไว้ไม่ได้ กรุณาตรวจ Map และพิกัดจุดฟาร์ม',
    'character-slot-1-unavailable': 'ไม่พบตัวละครช่อง 1 ในหน้าเลือกตัวละคร ตรวจช่องที่เลือกแล้วลองใหม่',
    'character-slot-2-unavailable': 'ไม่พบตัวละครช่อง 2 ในหน้าเลือกตัวละคร ตรวจช่องที่เลือกแล้วลองใหม่',
    'character-slot-3-unavailable': 'ไม่พบตัวละครช่อง 3 ในหน้าเลือกตัวละคร ตรวจช่องที่เลือกแล้วลองใหม่',
    'character-slot-1-unavailable-or-selector-not-ready': 'หน้าเลือกตัวละครหรือช่อง 1 ยังไม่พร้อม ระบบจะลองใหม่เมื่อหน้าพร้อม',
    'character-slot-2-unavailable-or-selector-not-ready': 'หน้าเลือกตัวละครหรือช่อง 2 ยังไม่พร้อม ระบบจะลองใหม่เมื่อหน้าพร้อม',
    'character-slot-3-unavailable-or-selector-not-ready': 'หน้าเลือกตัวละครหรือช่อง 3 ยังไม่พร้อม ระบบจะลองใหม่เมื่อหน้าพร้อม',
    'bridge-response-mismatch-login-state-unconfirmed': 'หน้าเกมกำลังเปลี่ยนหลังเลือกตัวละคร แต่ยังยืนยันว่าเข้าเกมไม่สำเร็จ ระบบจะลองใหม่',
    'bridge-response-mismatch-selector-unconfirmed': 'หน้าเกมกำลังเปลี่ยนหลังเปิดหน้าเลือกตัวละคร แต่ยังอ่านช่องตัวละครไม่ได้ ระบบจะลองใหม่',
    'character-selector-slot-1-unavailable': 'เปิดหน้าเลือกตัวละครแล้ว แต่ไม่พบช่อง 1 ระบบจะลองใหม่',
    'character-selector-slot-2-unavailable': 'เปิดหน้าเลือกตัวละครแล้ว แต่ไม่พบช่อง 2 ระบบจะลองใหม่',
    'character-selector-slot-3-unavailable': 'เปิดหน้าเลือกตัวละครแล้ว แต่ไม่พบช่อง 3 ระบบจะลองใหม่',
    'character-selector-readback-timeout': 'ยังยืนยันหน้าเลือกตัวละครไม่ได้ ระบบจะลองใหม่',
    'control-unavailable': 'ไม่พบปุ่มเปิดหน้าเลือกตัวละคร กรุณาตรวจว่าหน้าเกมพร้อม',
  };
  return labels[reason] || reason || 'สั่งงานไม่สำเร็จ';
}

// Plain-Thai wording for farm effect errors shown in the status card.
const farmEffectErrorLabels = {
  'dash-scene-unavailable': 'ยังกด Dash ไม่ได้ (รอเกมพร้อม)', 'dash-unavailable': 'ยังกด Dash ไม่ได้', 'dash-request-failed': 'สั่ง Dash ไม่สำเร็จ จะลองใหม่',
  'farm-range-controls-unavailable': 'ยังไม่เจอตัวตั้งค่าพื้นที่ในเกม', 'farm-range-apply-failed': 'ตั้งพื้นที่ไม่สำเร็จ จะลองใหม่',
  'farm-range-readback-failed': 'ตั้งพื้นที่แล้วแต่ยังยืนยันไม่ได้', 'farm-range-radius-invalid': 'รัศมีไม่ถูกต้อง', 'farm-range-enabled-invalid': 'ค่าจำกัดพื้นที่ไม่ถูกต้อง',
  'world-boss-room-active': 'อยู่ในห้อง World Boss', 'world-boss-transaction-active': 'กำลังทำ World Boss',
  'canvas-setting-failed': 'ปิด Canvas ไม่สำเร็จ', 'background-canvas-setting-failed': 'ปิด Canvas เบื้องหลังไม่สำเร็จ',
  'original-canvas-parent-unavailable': 'คืนภาพเกมไม่สำเร็จ', 'game-not-ready': 'รอเกมพร้อม',
  'game-page-unavailable': 'ยังไม่ได้เปิดหน้าเกม', 'bridge-unavailable': 'ยังเชื่อมต่อหน้าเกมไม่ได้', 'page-changed-during-command': 'หน้าเกมโหลดใหม่ระหว่างสั่งงาน',
};
const farmEffectErrorLabel = (reason) => farmEffectErrorLabels[reason] || reason;
const farmStatusTone = (status, error) => {
  if (error || status === 'ERROR') return 'bad';
  if (!status || status === 'OFF') return 'off';
  if (['ACTIVE', 'AT_FARM', 'READY', 'REQUEST_SENT', 'ON'].includes(status)) return 'good';
  return 'wait';
};
function renderAutoFarmStatus(autoFarm, effects, farmConfig) {
  const container = document.getElementById('auto-farm-state');
  const rows = [];
  const farmStatus = autoFarm.phase || autoFarm.status || 'OFF';
  rows.push({ label: autoFarm.oneShot ? 'เดินกลับจุดฟาร์ม (ครั้งเดียว)' : 'กลับจุดฟาร์ม', value: autoFarm.status === 'OFF' ? 'ปิด' : (featureLabels[farmStatus] || farmStatus), tone: autoFarm.status === 'OFF' ? 'off' : farmStatusTone(farmStatus, autoFarm.error),
    note: autoFarm.error ? automationFailureLabel(autoFarm.error) : '' });
  const rangeOn = effects.rangeEnabled === true || farmConfig.rangeEnabled === true;
  rows.push({ label: 'จำกัดพื้นที่', value: rangeOn ? `เปิด · รัศมี ${effects.rangeRadius || farmConfig.rangeRadius || 300} px${effects.rangeStatus && !['ACTIVE', 'OFF'].includes(effects.rangeStatus) ? ` · ${featureLabels[effects.rangeStatus] || effects.rangeStatus}` : ''}` : 'ปิด',
    tone: rangeOn ? farmStatusTone(effects.rangeStatus === 'OFF' ? 'ACTIVE' : effects.rangeStatus, effects.rangeError && effects.rangeStatus === 'ERROR') : 'off',
    note: effects.rangeError ? farmEffectErrorLabel(effects.rangeError) : '' });
  const dashOn = effects.dashEnabled === true;
  rows.push({ label: 'Auto Dash', value: !dashOn ? 'ปิด' : ['READY', 'REQUEST_SENT'].includes(effects.dashStatus) ? 'ทำงาน' : (featureLabels[effects.dashStatus] || effects.dashStatus || 'รอ'),
    tone: dashOn ? farmStatusTone(effects.dashStatus) : 'off', note: dashOn && effects.dashError ? farmEffectErrorLabel(effects.dashError) : '' });
  const canvasOn = effects.canvasDisabled === true;
  rows.push({ label: 'ปิด Canvas', value: !canvasOn ? 'ปิด' : effects.canvasStatus === 'OFF' ? 'เปิด (ทำงานเมื่อบัญชีอยู่เบื้องหลัง)' : (featureLabels[effects.canvasStatus] || effects.canvasStatus || 'รอ'),
    tone: canvasOn ? farmStatusTone(effects.canvasStatus === 'OFF' ? 'READY' : effects.canvasStatus, effects.canvasError) : 'off', note: canvasOn && effects.canvasError ? farmEffectErrorLabel(effects.canvasError) : '' });
  container.replaceChildren();
  container.classList.add('farm-status-card');
  for (const row of rows) {
    const line = document.createElement('div'); line.className = `farm-status-row ${row.tone}`;
    const dot = document.createElement('span'); dot.className = 'farm-status-dot'; dot.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span'); label.className = 'farm-status-label'; label.textContent = row.label;
    const value = document.createElement('span'); value.className = 'farm-status-value'; value.textContent = row.value;
    line.append(dot, label, value);
    container.append(line);
    if (row.note) { const note = document.createElement('div'); note.className = 'farm-status-note'; note.textContent = row.note; container.append(note); }
  }
}

const WORLD_BOSS_FALLBACK_JOBS = ['swordman', 'mage', 'archer', 'acolyte', 'merchant', 'thief', 'mamushi', 'nekobaku', 'kensei', 'ironfist', 'king', 'sinister', 'harvestknight'];
let worldBossJobsAccountId = null;
let worldBossJobsTriedAccountId = null;
let worldBossJobsTriedAt = 0;
let worldBossJobsLoading = false;
let lastWorldBossConfig = null;
function renderAutomation() {
  const snapshot = automationByAccount.get(activeAccountId) || {};
  document.getElementById('save-mode-on-switch').checked = snapshot.saveModeOnTabSwitch !== false;
  const point = snapshot.farmPoint;
  const pointDetails = document.getElementById('farm-point-details');
  if (!farmPointDetailsOpenByAccount.has(activeAccountId)) farmPointDetailsOpenByAccount.set(activeAccountId, !point);
  pointDetails.open = farmPointDetailsOpenByAccount.get(activeAccountId);
  const signature = JSON.stringify(point || null);
  if (!editingFarmPresetId && (pointFormAccountId !== activeAccountId || pointFormSignature !== signature)) {
    fillPointForm(point);
    pointFormAccountId = activeAccountId;
    pointFormSignature = signature;
  }
  document.getElementById('farm-point-state').textContent = point
    ? `${point.mapName} · X ${point.x}, Y ${point.y}${point.channel ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : ''} · ${point.source === 'game-read' ? 'อ่านจากหน้าเกม' : 'กรอกเอง'}`
    : 'ยังไม่ได้บันทึก Map / X,Y / Channel';
  const buffPoint = snapshot.buffPoint;
  if (buffPointFormAccountId !== activeAccountId || !document.getElementById('buff-point-form').contains(document.activeElement)) fillBuffPointForm(buffPoint);
  buffPointFormAccountId = activeAccountId;
  const buffPointState = document.getElementById('buff-point-state');
  if (buffPointState) buffPointState.textContent = buffPoint ? `${buffPoint.mapName} · X ${buffPoint.x}, Y ${buffPoint.y}${buffPoint.channel ? ` · CH ${buffPoint.channel}` : ''} · ${buffPoint.source === 'game-read' ? 'อ่านจากหน้าเกม' : 'กรอกเอง'}` : 'ยังไม่ได้บันทึกจุดบัพ';
  const autoFarm = snapshot.autoFarm || { status: 'OFF' };
  const effects = snapshot.farmEffects || {};
  const buff = snapshot.buff || { status: 'OFF' };
  document.getElementById('farm-target-summary').textContent = point
    ? `${point.mapName} · X ${point.x}, Y ${point.y}` : 'ยังไม่ได้ตั้งจุดฟาร์ม';
  const effectsSummary = [
    effects.rangeStatus && effects.rangeStatus !== 'OFF' ? `พื้นที่ ${featureLabels[effects.rangeStatus] || effects.rangeStatus}${effects.rangeMethod ? ' (ตั้งผ่าน UI)' : ''}` : '',
    effects.dashEnabled ? `Dash ${featureLabels[effects.dashStatus] || effects.dashStatus || 'รอ'}` : '',
    effects.canvasDisabled ? `Canvas ${featureLabels[effects.canvasStatus] || effects.canvasStatus || 'รอ'}` : '',
  ].filter(Boolean).join(' · ');
  void effectsSummary;
  renderAutoFarmStatus(autoFarm, effects, snapshot.farmConfig || {});
  const buffPhase = featureLabels[buff.phase] || buff.phase;
  document.getElementById('buff-state').textContent = `สถานะ: ${featureLabels[buff.status] || buff.status}${buff.status === 'ON' && buffPhase ? ` · ${buffPhase}` : ''}${buff.error ? ` · ${automationFailureLabel(buff.error)}` : ''}`;
  renderBuffCountdown();
  // A one-time walk (action / Dashboard / open list) is not farm mode: the toggle stays off.
  document.getElementById('toggle-auto-farm').checked = autoFarm.status !== 'OFF' && autoFarm.oneShot !== true;
  const worldBoss = snapshot.worldBoss || { enabled: false, phase: 'OFF' };
  const bossCountdown = worldBoss.qualifyingSince ? ` · ${Math.max(0, 10 - Math.floor((Date.now() - worldBoss.qualifyingSince) / 1000))} วินาที` : '';
  const bossQuota = worldBoss.quota ? ` · โควตา ${worldBoss.quota.count}/${worldBoss.quota.limit}` : '';
  const worldBossErrorLabel = worldBoss.error === 'world-boss-exit-control-unavailable' ? 'ปุ่มออกจากห้องบอสยังไม่พร้อม'
    : worldBoss.error === 'world-boss-exit-window-unavailable' ? 'เปิดหน้าต่าง World Boss ไม่ได้'
      : worldBoss.error === 'world-boss-exit-unconfirmed' ? 'ยังยืนยันการออกจากห้องไม่ได้'
        : worldBoss.error && worldBoss.phase === 'WAITING_FOR_FARM_POINT' ? worldBoss.error : '';
  document.getElementById('world-boss-state').textContent = `World Boss: ${featureLabels[worldBoss.phase] || worldBoss.phase || 'ปิด'}${worldBossErrorLabel ? ` · ${worldBossErrorLabel}` : ''}${bossQuota}${worldBoss.phase === 'QUALIFYING' ? bossCountdown : ''}`;
  document.getElementById('toggle-world-boss').checked = worldBoss.enabled === true;
  lastWorldBossConfig = snapshot.worldBossConfig || lastWorldBossConfig;
  void refreshWorldBossJobs();
  document.getElementById('toggle-buff').checked = buff.status !== 'OFF';
  const secondsInput = document.getElementById('buff-seconds');
  if (document.activeElement !== secondsInput) secondsInput.value = String(snapshot.buffSeconds || 50);
  const rotation = snapshot.buffRotation || { enabled: false, characterIndex: 0 };
  const farmConfig = snapshot.farmConfig || { rangeEnabled: false, rangeRadius: 300, dashEnabled: false, canvasDisabled: false };
  // While a preset is being edited, the range toggle/radius show the preset's values, not the account's.
  const rangeInputs = editingFarmPresetId ? [] : [['farm-range-enabled', farmConfig.rangeEnabled]];
  for (const [id, value] of [...rangeInputs, ['farm-dash-enabled', farmConfig.dashEnabled], ['farm-canvas-disabled', farmConfig.canvasDisabled]]) {
    const input = document.getElementById(id);
    if (document.activeElement !== input) input.checked = value === true;
  }
  const radiusInput = document.getElementById('farm-range-radius');
  if (!editingFarmPresetId && document.activeElement !== radiusInput) radiusInput.value = String(farmConfig.rangeRadius || 300);
  renderFarmPresets(snapshot);
  renderBuffPresets(snapshot);
  const buffConfig = snapshot.buffConfig || {};
  const checkboxConfig = {
    'buff-farm-anchor-enabled': buffConfig.farmAnchorEnabled !== false,
    'buff-channel-fixed-enabled': buffConfig.channelFixedEnabled,
    'buff-character-rotation-enabled': buffConfig.characterRotationEnabled ?? rotation.characterRotationEnabled,
    'buff-sit-after-login': buffConfig.sitAfterLogin,
    'buff-party-leader-channel-follow-enabled': buffConfig.partyLeaderChannelFollowEnabled,
    'buff-return-to-original-class': buffConfig.returnToOriginalClass !== false,
    'buff-assist-marker-enabled': buffConfig.assistMarkerEnabled,
    'buff-first-party-map-check-enabled': buffConfig.firstPartyMemberMapCheckEnabled,
    'buff-screen-saver-enabled': buffConfig.screenSaverEnabled,
  };
  for (const [id, value] of Object.entries(checkboxConfig)) {
    const input = document.getElementById(id);
    if (document.activeElement !== input) input.checked = value === true;
  }
  syncBuffControls();
  document.getElementById('buff-character-index').value = String(buffConfig.characterIndex ?? rotation.characterIndex ?? 0);
  document.getElementById('buff-farm-anchor-tolerance').value = String(buffConfig.farmAnchorTolerance ?? 3);
  for (const id of ['read-farm-point', 'save-farm-point', 'toggle-auto-farm', 'toggle-world-boss', 'toggle-buff', 'walk-to-farm-once']) {
    document.getElementById(id).disabled = !activeAccountId;
  }
}

function renderBuffCountdown() {
  const output = document.getElementById('buff-countdown');
  if (!output) return;
  const buff = automationByAccount.get(activeAccountId)?.buff || {};
  const label = buffCountdownLabel(buff);
  output.textContent = label || '';
  output.hidden = !label;
}

function syncBuffControls() {
  const rotation = document.getElementById('buff-character-rotation-enabled').checked;
  const fixed = document.getElementById('buff-channel-fixed-enabled').checked;
  for (const id of ['buff-return-to-original-class', 'buff-assist-marker-enabled', 'buff-first-party-map-check-enabled', 'buff-screen-saver-enabled']) {
    const input = document.getElementById(id);
    input.disabled = rotation;
    if (rotation) input.checked = false;
  }
  document.getElementById('buff-sit-after-login').disabled = !rotation;
  const partyFollow = document.getElementById('buff-party-leader-channel-follow-enabled');
  partyFollow.disabled = !rotation || fixed;
  if (!rotation || fixed) partyFollow.checked = false;
}

let editingFarmPresetId = null;


function setFarmPresetEditMode(preset) {
  editingFarmPresetId = preset?.id || null;
  const banner = document.getElementById('farm-preset-edit');
  const saveButton = document.getElementById('save-farm-point');
  banner.hidden = !preset;
  document.getElementById('farm-point-form').classList.toggle('editing-preset', Boolean(preset));
  const label = preset ? 'บันทึกทับ Preset' : 'บันทึกจุดฟาร์ม';
  saveButton.title = label; saveButton.setAttribute('aria-label', label);
  if (preset) {
    document.getElementById('farm-preset-edit-name').value = preset.name;
    fillPointForm(preset.point);
    document.getElementById('farm-range-enabled').checked = preset.farmConfig?.rangeEnabled === true;
    document.getElementById('farm-range-radius').value = String(preset.farmConfig?.rangeRadius || 300);
  } else {
    const snapshot = automationByAccount.get(activeAccountId) || {};
    fillPointForm(snapshot.farmPoint);
    document.getElementById('farm-range-enabled').checked = snapshot.farmConfig?.rangeEnabled === true;
    document.getElementById('farm-range-radius').value = String(snapshot.farmConfig?.rangeRadius || 300);
    pointFormAccountId = activeAccountId;
    pointFormSignature = JSON.stringify(snapshot.farmPoint || null);
  }
  renderFarmPresets(automationByAccount.get(activeAccountId) || {});
}

function startFarmPresetEdit(preset) {
  setFarmPresetEditMode(preset);
  const details = document.getElementById('farm-point-details');
  details.open = true;
  if (activeAccountId) farmPointDetailsOpenByAccount.set(activeAccountId, true);
  details.scrollIntoView({ behavior: 'smooth', block: 'start' });
  setActionMessage('farm-point-message', `กำลังแก้ Preset ${preset.name} · แก้ค่าหรือกดอ่านตำแหน่ง แล้วกดบันทึกเพื่อเขียนทับ`);
}

function renderFarmPresets(snapshot = {}) {
  const list = document.getElementById('farm-preset-list');
  if (!list) return;
  list.replaceChildren();
  const presets = snapshot.farmPresets || [];
  if (editingFarmPresetId && !presets.some((item) => item.id === editingFarmPresetId)) { editingFarmPresetId = null; document.getElementById('farm-preset-edit').hidden = true; document.getElementById('farm-point-form').classList.remove('editing-preset'); }
  if (!presets.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'ยังไม่มี Preset'; list.append(empty); return;
  }
  for (const preset of presets) {
    const row = document.createElement('div'); row.className = 'preset-row';
    const summary = document.createElement('span'); summary.className = 'preset-summary';
    const point = preset.point;
    const channel = point.channel ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : '';
    const mapLine = document.createElement('small'); mapLine.textContent = point.mapName;
    const meta = document.createElement('small');
    meta.textContent = `X ${point.x}, Y ${point.y}${channel}${preset.farmConfig?.rangeEnabled ? ` · รัศมี ${preset.farmConfig?.rangeRadius ?? 300}` : ''}`;
    summary.title = `${preset.name} · ${point.mapName} · ${meta.textContent}`;
    const presetName = document.createElement('strong'); presetName.textContent = preset.name;
    summary.append(presetName, mapLine, meta);
    if (editingFarmPresetId === preset.id) row.classList.add('editing');
    const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'icon-action'; setIcon(apply, 'check'); apply.setAttribute('aria-label', `ใช้ Preset ${preset.name}`); apply.title = `ใช้ Preset ${preset.name}`;
    apply.addEventListener('click', async () => {
      const accountId = activeAccountId;
      try {
        const result = await api.saveAutomationSettings(accountId, { applyFarmPresetId: preset.id });
        if (!result?.success) throw new Error(result?.reason || 'ใช้ Preset ไม่สำเร็จ');
        updateAutomation(result);
        setAccountActionMessage(accountId, 'auto-farm-message', `ใช้ Preset ${preset.name} แล้ว`);
      } catch (error) { setAccountActionMessage(accountId, 'auto-farm-message', error.message || 'ใช้ Preset ไม่สำเร็จ', true); }
    });
    const rename = document.createElement('button'); rename.type = 'button'; rename.className = 'icon-action'; setIcon(rename, 'pencil');
    rename.setAttribute('aria-label', `แก้ไข Preset ${preset.name}`); rename.title = `แก้ไข Preset ${preset.name} ในฟอร์มจุดฟาร์ม`;
    rename.addEventListener('click', () => startFarmPresetEdit(preset));
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon-action'; setIcon(remove, 'x'); remove.setAttribute('aria-label', `ลบ Preset ${preset.name}`); remove.title = `ลบ Preset ${preset.name}`;
    remove.addEventListener('click', () => saveAutomationSettings({ farmPresets: presets.filter((item) => item.id !== preset.id) }));
    const actions = document.createElement('div'); actions.className = 'preset-actions'; actions.append(apply, rename, remove);
    row.append(summary, actions); list.append(row);
  }
}

function renderBuffPresets(snapshot = {}) {
  const list = document.getElementById('buff-preset-list');
  if (!list) return;
  list.replaceChildren();
  const presets = Array.isArray(snapshot.buffPresets) ? snapshot.buffPresets : [];
  if (!presets.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'ยังไม่มี Preset จุดบัพ'; list.append(empty); return;
  }
  for (const preset of presets) {
    if (!preset?.point) continue;
    const row = document.createElement('div'); row.className = 'preset-row';
    const summary = document.createElement('span'); summary.className = 'preset-summary';
    const point = preset.point;
    const channel = point.channel ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : '';
    const presetName = document.createElement('strong'); presetName.textContent = preset.name;
    const meta = document.createElement('small'); meta.textContent = `${point.mapName} (${point.x}, ${point.y})${channel} · ระยะ ${preset.anchorTolerance}`;
    summary.title = `${preset.name} · ${meta.textContent}`;
    summary.append(presetName, meta);
    const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'icon-action'; setIcon(apply, 'check'); apply.setAttribute('aria-label', `ใช้ Preset ${preset.name}`); apply.title = `ใช้ Preset ${preset.name}`;
    apply.addEventListener('click', async () => {
      const accountId = activeAccountId;
      if (!accountId) return;
      try {
        const result = await api.saveAutomationSettings(accountId, { applyBuffPresetId: preset.id });
        if (!result?.success) throw new Error(result?.reason || 'ใช้ Preset จุดบัพไม่สำเร็จ');
        updateAutomation(result);
        setAccountActionMessage(accountId, 'buff-message', result.buffPointDeferred
          ? `ใช้ Preset ${preset.name} ในการเริ่มครั้งถัดไปแล้ว · Buff ที่กำลังทำงานยังใช้จุดเดิม`
          : `ใช้ Preset ${preset.name} แล้ว`);
      } catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'ใช้ Preset จุดบัพไม่สำเร็จ', true); }
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon-action'; setIcon(remove, 'x'); remove.setAttribute('aria-label', `ลบ Preset ${preset.name}`); remove.title = `ลบ Preset ${preset.name}`;
    remove.addEventListener('click', async () => {
      const accountId = activeAccountId;
      const current = automationByAccount.get(accountId) || {};
      const next = (current.buffPresets || []).filter((item) => item.id !== preset.id);
      try {
        const result = await api.saveAutomationSettings(accountId, { buffPresets: next });
        if (!result?.success) throw new Error(result?.reason || 'ลบ Preset จุดบัพไม่สำเร็จ');
        updateAutomation(result);
        setAccountActionMessage(accountId, 'buff-message', `ลบ Preset ${preset.name} แล้ว`);
      } catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'ลบ Preset จุดบัพไม่สำเร็จ', true); }
    });
    row.append(summary, apply, remove); list.append(row);
  }
}

async function saveAutomationSettings(patch) {
  const accountId = activeAccountId;
  if (!accountId) return false;
  try { const result = await api.saveAutomationSettings(accountId, patch); if (!result?.success) throw new Error(result?.reason || 'บันทึกตัวเลือกไม่สำเร็จ'); updateAutomation(result); return true; }
  catch (error) { setAccountActionMessage(accountId, 'auto-farm-message', error.message || 'บันทึกตัวเลือกไม่สำเร็จ', true); return false; }
}

function updateAutomation(snapshot) {
  if (!snapshot?.accountId) return;
  automationByAccount.set(snapshot.accountId, snapshot);
  if (snapshot.accountId === activeAccountId) renderAutomation();
}

function setAccountActionMessage(accountId, id, message, error = false) {
  if (accountId === activeAccountId) setActionMessage(id, message, error);
}

function setAccount(payload) {
  if ((payload?.selectionVersion ?? 0) < selectionVersion) return;
  const previousAccountId = activeAccountId;
  selectionVersion = payload?.selectionVersion ?? 0;
  activeAccountId = payload?.accountId || null;
  accountLabel.textContent = payload?.name || '';
  for (const id of ['farm-point-message', 'auto-farm-message', 'buff-message', 'world-boss-message']) {
    setActionMessage(id, '');
  }
  if (activeAccountId) {
    for (const event of payload.events || []) addEvent(event);
    void refreshPkState();
    if (payload.automation) updateAutomation(payload.automation);
  }
  renderEvents();
  renderLowResourceStatus();
  renderAutomation();
  if (previousAccountId !== activeAccountId) { passiveView.setAccount(activeAccountId); labLoopView.setAccount(activeAccountId, activeFunction === 'lab-loop'); }
  if (previousAccountId !== activeAccountId) syncFarmMinimapPreview();
}

let lastPkEntries = [];
async function refreshPkState() {
  const accountId = activeAccountId;
  try {
    const state = await api.getPkState(accountId); if (activeAccountId !== accountId || !state) return;
    const enabled = document.getElementById('pk-enabled'); enabled.checked = state.settings.enabled === true;
    for (const [id, key] of [['pk-use-divine-scroll', 'useDivineScroll'], ['pk-use-berserk', 'useBerserk'], ['pk-watch-leader', 'watchLeader']]) {
      const input = document.getElementById(id); if (document.activeElement !== input) input.checked = state.settings[key] === true;
    }
    lastPkEntries = state.entries || [];
    const threatSelect = document.getElementById('pk-threat-class'); const safeSelect = document.getElementById('pk-safe-class');
    const sameAccount = pkFormAccountId === accountId; const previousThreat = sameAccount ? threatSelect.value : '';
    const previousSafe = sameAccount ? safeSelect.value : '';
    const threat = sameAccount ? previousThreat : state.settings.threatClassId;
    const safe = sameAccount ? previousSafe : state.settings.safeClassId;
    const hasSavedClassPair = Boolean(state.settings.threatClassId && state.settings.safeClassId && state.settings.threatClassId !== state.settings.safeClassId);
    const names = new Map((state.jobs || []).map((job) => [job.classId, job.label || job.classId]));
    for (const [select, selected] of [[threatSelect, threat], [safeSelect, safe]]) {
      select.replaceChildren(new Option('เลือกอาชีพ', ''));
      for (const job of state.jobs || []) select.add(new Option(`${job.label} · ${job.classId}`, job.classId));
      if (selected && ![...select.options].some((option) => option.value === selected)) select.add(new Option(`${selected} · ไม่มีในรายการนี้`, selected));
      select.value = selected || '';
    }
    pkFormAccountId = accountId;
    const draftStatus = document.getElementById('pk-status');
    if (state.settings.legacyClassKeys) draftStatus.textContent = 'กรุณาเลือกอาชีพเตือนและอาชีพปลอดภัยใหม่';
    else if (!state.jobCatalogAvailable && !hasSavedClassPair) draftStatus.textContent = 'ยังไม่มีรายการอาชีพ · เปิดเมนูเลือกอาชีพในเกมหนึ่งครั้ง';
    else if (threat && safe && threat === safe) draftStatus.textContent = 'เลือกอาชีพเตือนและปลอดภัยให้ต่างกัน';
    for (const option of threatSelect.options) option.disabled = Boolean(option.value && option.value === safe);
    for (const option of safeSelect.options) option.disabled = Boolean(option.value && option.value === threat);
    const runtime = state.runtime || {};
    const absentAge = Number.isFinite(runtime.absentSince) ? Math.max(0, Date.now() - runtime.absentSince) : null;
    const safeReturnDone = runtime.safeReturnCompletedEpoch !== undefined
      && runtime.safeReturnCompletedEpoch === runtime.safeEpoch
      && ['save-mode-left-unchanged', 'save-mode-restored-and-confirmed'].includes(runtime.saverRestoreStatus);
    const nearbyStatus = runtime.safeTargetLatched ? `ครบ 30 วินาที · ตรวจ/คืนอาชีพ ${names.get(state.settings.safeClassId) || 'ปลอดภัย'}`
      : absentAge !== null ? `ไม่พบผู้เล่นเป้าหมาย · เหลือ ${Math.ceil(Math.max(0, 30000 - absentAge) / 1000)} วินาที` : '';
    if (state.settings.legacyClassKeys || (!state.jobCatalogAvailable && !hasSavedClassPair) || threat && safe && threat === safe) { renderPkDiagnostics(state.diagnostics || {}, state.jobs || [], state.runtime || {}); renderPkList(state.entries || []); return; }
    document.getElementById('pk-status').textContent = !state.settings.enabled ? 'ปิดการเฝ้าดูสำหรับบัญชีนี้'
      : runtime.accessError ? `เตรียมเกมไม่สำเร็จ: ${runtime.accessError}`
        : runtime.error ? `ยังยืนยันการสลับอาชีพไม่ได้: ${runtime.error}`
          : runtime.safeReturnTxn ? `กำลังคืนอาชีพปลอดภัย: ${runtime.safeReturnTxn.phase || runtime.safeReturnPhase || 'กำลังดำเนินการ'}`
          : safeReturnDone ? `ยืนยันอาชีพปลอดภัย ${names.get(runtime.safeReturnCompletedTarget || state.settings.safeClassId) || runtime.safeReturnCompletedTarget || 'ปลอดภัย'} · Save Mode คงเดิม`
            : runtime.safeReturnPhase === 'already-current' ? 'อาชีพปลอดภัยถูกเลือกอยู่แล้ว'
              : runtime.active ? 'กำลังสลับอาชีพโดยคง Save Mode ไว้'
            : nearbyStatus || (state.diagnostics?.foesAvailable ? 'อ่านรายชื่อใกล้เคียงได้ กำลังเฝ้าดู' : 'Save Mode/แผงรายชื่อไม่พร้อม · การไม่มีชื่อยังไม่ยืนยัน');
    renderPkDiagnostics(state.diagnostics || {}, state.jobs || [], state.runtime || {});
    renderPkList(state.entries || []);
  } catch { document.getElementById('pk-status').textContent = 'อ่านสถานะ PK ไม่สำเร็จ'; }
}

function renderPkDiagnostics(diagnostic, jobs, runtime = {}) {
  const output = document.getElementById('pk-diagnostics');
  const saver = diagnostic.screenSaver === true ? 'เปิด' : diagnostic.screenSaver === false ? 'ปิด' : 'ไม่ทราบ';
  const panel = !diagnostic.foePanelPresent ? 'ไม่มี #foe-panel' : diagnostic.foePanelVisible ? 'แสดงอยู่' : 'มี DOM แต่ซ่อนอยู่';
  const list = !diagnostic.foeListPresent ? 'ไม่มี .foe-list' : diagnostic.foeListVisible ? 'แสดงอยู่' : 'มี DOM แต่ซ่อนอยู่';
  const timestamp = (value) => { const time = Date.parse(value); return Number.isFinite(time) ? new Date(time).toLocaleTimeString() : 'ไม่ทราบ'; };
  const ageSeconds = Number.isFinite(Date.parse(diagnostic.sampledAt)) ? Math.max(0, Math.floor((Date.now() - Date.parse(diagnostic.sampledAt)) / 1000)) : null;
  const lifeState = diagnostic.lifeState === 'alive' ? 'มีชีวิต' : diagnostic.lifeState === 'dead' ? 'ตาย' : 'ไม่ทราบ';
  const foes = (diagnostic.nearbyFoes || []).map((foe) => foe.name).join(', ') || 'ไม่มีชื่อในตัวอย่าง';
  const currentName = diagnostic.className || 'ไม่ทราบ';
  const classNames = new Map((jobs || []).map((job) => [job.classId, job.label || job.classId]));
  const attempt = runtime.lastAttempt;
  const targetName = classNames.get(runtime.target) || runtime.target || '—';
  const reasonLabel = (reason) => ({ 'class-id-unresolved': 'หา class ID ไม่พบ', 'class-id-unavailable': 'อาชีพนี้ไม่พร้อมในบัญชี', 'class-id-unsupported': 'อาชีพนี้ยังไม่รองรับ packet', 'class-packet-unavailable': 'ส่ง packet ไม่ได้', 'game-page-unavailable': 'หน้าเกมไม่พร้อม', 'class-readback-retries-exhausted': 'ส่งแล้วแต่ยังอ่านอาชีพกลับไม่ตรง', 'character-dead': 'ตัวละครล้มอยู่', 'class-switch-not-ready': 'เกมยังไม่พร้อมสลับอาชีพ' }[reason] || reason || 'ไม่ทราบเหตุผล');
  const sendLine = attempt ? `ส่ง ${attempt.sent ? 'packet แล้ว' : `ไม่สำเร็จ: ${reasonLabel(attempt.sentReason || runtime.blockedReason)}`} · ${classNames.get(attempt.target) || attempt.target}${attempt.classId ? ` (${attempt.classId})` : ''}` : `ยังไม่ส่ง · ${reasonLabel(runtime.blockedReason || 'รอเป้าหมาย')}`;
  const readbackLine = attempt?.sent ? `อ่านกลับ ${attempt.actualClass || (attempt.verifiedAt ? 'ยืนยันแล้ว' : 'รอ')} · ${timestamp(attempt.verifiedAt)}` : `อ่านกลับ —${runtime.retryStatus ? ' · ลองครบ 3 ครั้ง' : ''}`;
  void foes;
  void ageSeconds;
  output.textContent = `อาชีพปัจจุบัน: ${currentName} (${diagnostic.classId || 'ID ไม่ทราบ'}) · ตัวละคร ${lifeState} · Save Mode ${saver}\nเป้าหมาย: ${targetName} · ${sendLine}\n${readbackLine}`;
  const container = document.getElementById('pk-nearby-list'); container.replaceChildren();
  const rows = Array.isArray(diagnostic.nearbyFoes) ? diagnostic.nearbyFoes : [];
  if (!rows.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state';
    empty.textContent = diagnostic.foesAvailable ? 'ไม่มีแถวใน DOM ขณะสุ่ม · DOM เปลี่ยนล่าสุดไม่ยืนยันว่าเซิร์ฟเวอร์ส่งข้อมูลใหม่' : 'ไม่มีแถวใน DOM ที่อ่านได้ · ตรวจสถานะเกมก่อนถือว่าไม่มีผู้เล่น';
    container.append(empty); return;
  }
  const watchedKeys = new Set(lastPkEntries.filter((entry) => entry.watched).map((entry) => entry.key));
  for (const foe of rows) {
    const row = document.createElement('div'); row.className = 'preset-row pk-foe-row';
    const name = document.createElement('span'); name.className = 'pk-foe-name'; name.textContent = foe.name;
    row.append(name);
    if (watchedKeys.has(String(foe.name).toLocaleLowerCase())) {
      const watched = document.createElement('span'); watched.className = 'pk-foe-watched'; watched.textContent = 'รายชื่อ PK'; row.append(watched);
    }
    const job = document.createElement('span'); job.className = 'pk-foe-job'; job.textContent = foe.job ? (classNames.get(foe.job) || foe.job) : 'ไม่ทราบอาชีพ';
    const status = document.createElement('span'); status.className = `pk-foe-state ${foe.pk ? 'pk' : 'safe'}`; status.textContent = foe.pk ? 'ตี PK อยู่' : 'ปลอดภัย';
    row.append(job, status); container.append(row);
  }
}

function renderPkList(entries) {
  const list = document.getElementById('pk-list'); list.replaceChildren();
  if (!entries.length) { const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'ยังไม่มีรายชื่อ'; list.append(empty); return; }
  for (const entry of entries) {
    const row = document.createElement('div'); row.className = 'preset-row pk-list-row';
    const summary = document.createElement('div'); summary.className = 'pk-list-info';
    const title = document.createElement('span'); title.textContent = `${entry.name} · ฆ่ารวม ${entry.kills} ครั้ง · ${entry.watched ? 'เฝ้าดู' : 'นับเพิ่มอีก 1 ครั้งเพื่อเริ่มเฝ้าดู'}`;
    summary.append(title);
    const when = (iso) => { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''; };
    if (entry.firstBy) {
      const first = document.createElement('small'); first.className = 'pk-list-detail';
      first.textContent = `พบครั้งแรกโดย ${entry.firstBy.name} · ${entry.firstBy.how === 'manual' ? 'เพิ่มเอง' : entry.firstBy.how === 'seen' ? 'เจอใกล้ตัว' : 'ถูกฆ่า'} · ${when(entry.firstBy.at)}`;
      summary.append(first);
    }
    for (const account of entry.byAccount || []) {
      const line = document.createElement('small'); line.className = 'pk-list-detail';
      line.textContent = `${account.name}: ถูกฆ่า ${account.kills} · เจอ ${account.seen}${account.lastSeenAt ? ` · ล่าสุด ${when(account.lastSeenAt)}` : ''}`;
      summary.append(line);
    }
    const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'icon-action'; setIcon(remove, 'x'); remove.setAttribute('aria-label', `ลบ ${entry.name}`);
    remove.addEventListener('click', async () => { await api.deletePkName(entry.key); void refreshPkState(); });
    row.append(summary, remove); list.append(row);
  }
}

async function refreshWorldBossJobs(force = false) {
  const accountId = activeAccountId;
  if (!accountId || worldBossJobsLoading || (!force && worldBossJobsAccountId === accountId)) return;
  if (!force && worldBossJobsTriedAccountId === accountId && Date.now() - worldBossJobsTriedAt < 5000) return;
  worldBossJobsTriedAccountId = accountId; worldBossJobsTriedAt = Date.now();
  const bossSelect = document.getElementById('world-boss-class'); const returnSelect = document.getElementById('world-boss-return-class');
  if (document.activeElement === bossSelect || document.activeElement === returnSelect) return;
  worldBossJobsLoading = true;
  try {
    const state = await api.getPkState(accountId); if (activeAccountId !== accountId || !state) return;
    const config = lastWorldBossConfig || {};
    for (const [select, emptyLabel, selected] of [[bossSelect, 'ไม่เปลี่ยนอาชีพ', config.bossClassId || ''], [returnSelect, 'อาชีพเดิมก่อนเข้าบอส', config.returnClassId || '']]) {
      select.replaceChildren(new Option(emptyLabel, ''));
      // Always offer every job, even before the in-game job menu has been read (World Boss off or tab not opened yet).
      const liveJobs = state.jobs || [];
      const jobs = liveJobs.length ? liveJobs : WORLD_BOSS_FALLBACK_JOBS.map((classId) => ({ classId, label: classId.charAt(0).toUpperCase() + classId.slice(1) }));
      for (const job of jobs) select.add(new Option(`${job.label} · ${job.classId}`, job.classId));
      if (selected && ![...select.options].some((option) => option.value === selected)) select.add(new Option(`${selected} · ไม่มีในรายการนี้`, selected));
      select.value = selected;
    }
    // Keep retrying until the real job list from the game is available.
    worldBossJobsAccountId = (state.jobs || []).length ? accountId : null;
  } catch {} finally { worldBossJobsLoading = false; }
}
for (const id of ['world-boss-class', 'world-boss-return-class']) {
  document.getElementById(id).addEventListener('focus', () => { worldBossJobsAccountId = null; });
  document.getElementById(id).addEventListener('change', async () => {
    if (!activeAccountId) return;
    const result = await api.saveWorldBossJobs(activeAccountId, { bossClassId: document.getElementById('world-boss-class').value,
      returnClassId: document.getElementById('world-boss-return-class').value }).catch(() => null);
    if (!result?.success) document.getElementById('world-boss-state').textContent = 'World Boss: บันทึกอาชีพไม่สำเร็จ';
    else lastWorldBossConfig = { ...(lastWorldBossConfig || {}), bossClassId: result.bossClassId, returnClassId: result.returnClassId };
  });
}

async function savePkSettings() {
  if (!activeAccountId) return;
  const threatClassId = document.getElementById('pk-threat-class').value;
  const safeClassId = document.getElementById('pk-safe-class').value;
  const enabled = document.getElementById('pk-enabled').checked;
  if ((enabled && (!threatClassId || !safeClassId)) || (threatClassId && safeClassId && threatClassId === safeClassId)) {
    document.getElementById('pk-status').textContent = threatClassId && safeClassId ? 'เลือกอาชีพเตือนและปลอดภัยให้ต่างกัน' : 'เลือกอาชีพเตือนและอาชีพปลอดภัยก่อนบันทึก';
    return;
  }
  try {
    const result = await api.savePkSettings(activeAccountId, { enabled,
      threatClassId, safeClassId });
    if (!result?.success) throw new Error(result?.reason === 'buff-controller-active' ? 'หยุดระบบบัพก่อนเปิด PK'
      : result?.reason === 'pk-classes-required' ? 'เลือกอาชีพเตือนและอาชีพปลอดภัยให้ต่างกัน'
        : result?.reason === 'pk-job-list-unavailable' ? 'เปิดเมนูเลือกอาชีพในเกมหนึ่งครั้งก่อนบันทึก'
          : result?.reason === 'pk-class-unavailable' ? 'อาชีพนี้ไม่มีในรายการบัญชีปัจจุบัน · กรุณาเลือกใหม่' : 'บันทึกการตั้งค่าไม่สำเร็จ');
    void refreshPkState();
  } catch (error) { document.getElementById('pk-status').textContent = error.message || 'บันทึกการตั้งค่าไม่สำเร็จ'; }
}

document.getElementById('pk-enabled').addEventListener('change', () => { void savePkSettings(); });
for (const id of ['pk-use-divine-scroll', 'pk-use-berserk', 'pk-watch-leader']) document.getElementById(id).addEventListener('change', async () => {
  if (!activeAccountId) return;
  const result = await api.savePkBuffItems(activeAccountId, { useDivineScroll: document.getElementById('pk-use-divine-scroll').checked,
    useBerserk: document.getElementById('pk-use-berserk').checked, watchLeader: document.getElementById('pk-watch-leader').checked }).catch(() => null);
  if (!result?.success) document.getElementById('pk-status').textContent = id === 'pk-watch-leader' ? 'บันทึกการตรวจดู leader ไม่สำเร็จ' : 'บันทึกการใช้ไอเทมไม่สำเร็จ';
});
for (const id of ['pk-threat-class', 'pk-safe-class']) document.getElementById(id).addEventListener('change', () => { void savePkSettings(); });
document.getElementById('pk-add-form').addEventListener('submit', async (event) => {
  event.preventDefault(); const input = document.getElementById('pk-add-name');
  const result = await api.addPkName(input.value); if (result?.success) input.value = '';
  document.getElementById('pk-list-status').textContent = result?.success ? 'เพิ่มชื่อและเริ่มเฝ้าดูแล้ว' : 'กรอกชื่อผู้เล่นก่อน';
  void refreshPkState();
});

const passiveView = createPassiveView({ api, panel: content.querySelector('[data-function-panel="passive"]'), badge: document.getElementById('passive-set-badge') });
const labLoopView = createLabLoopView({ api, panel: content.querySelector('[data-function-panel="lab-loop"]') });

function showFunction(name) {
  if (name === 'buff') name = null;
  activeFunction = name && name !== activeFunction && titles[name] ? name : null;
  content.hidden = !activeFunction;
  title.textContent = titles[activeFunction] || 'ฟังก์ชัน';
  for (const button of tabs.querySelectorAll('[data-function-tab]')) {
    button.setAttribute('aria-expanded', String(button.dataset.functionTab === activeFunction));
  }
  for (const section of content.querySelectorAll('[data-function-panel]')) {
    section.hidden = section.dataset.functionPanel !== activeFunction;
  }
  api?.setExpanded(Boolean(activeFunction));
  api?.setSharedListOpen(activeFunction === 'pk-list');
  syncFarmMinimapPreview();
  if (activeFunction === 'pk' || activeFunction === 'pk-list') void refreshPkState();
  if (activeFunction === 'world-boss') { void refreshWorldBossJobs(true); void refreshWorldBossLog(); }
  if (activeFunction === 'market') void loadMarketPresets();
  if (activeFunction === 'passive') void passiveView.open();
  if (activeFunction === 'lab-loop') void labLoopView.refresh();
}

// Steps of one World Boss round, in the order the app runs them. Each step is judged by the latest log
// entry carrying one of its keys in the current round: info = done, warning/error = failed, none = not reached.
const WORLD_BOSS_CHECKLIST = [
  { label: 'พบ World Boss เกิด', ok: ['spawned'] },
  { label: 'เข้าห้องบอส', ok: ['enter-ok'], fail: ['enter-failed', 'enter-timeout', 'no-quota'] },
  { label: 'ยืนยันว่าอยู่ในห้องบอส', ok: ['room-confirmed'], fail: ['room-unconfirmed', 'room-unconfirmed-exit'] },
  { label: 'ปิดระยะในห้องบอส', ok: ['range-off'] },
  { label: 'เปลี่ยนอาชีพตอนเข้าบอส', ok: ['job-set', 'check-job'] },
  { label: 'เดินถึงระยะตีบอส', ok: ['walk-center', 'check-position'] },
  { label: 'เปิด Auto', ok: ['check-auto'] },
  { label: 'ได้สิทธิ์รับรางวัล แล้วตีต่อ 10 วินาที', ok: ['qualified'], pending: ['qualifying'] },
  { label: 'สลับอาชีพกลับ', ok: ['job-restored'] },
  { label: 'คืนระยะ', ok: ['range-restored'] },
  { label: 'ออกจากห้องบอส', ok: ['left-room'] },
  { label: 'กลับถึงจุดฟาร์ม', ok: ['complete'] },
];
function renderWorldBossChecklist(steps) {
  const list = document.getElementById('world-boss-checklist');
  let start = -1;
  for (let index = steps.length - 1; index >= 0; index -= 1) if (steps[index].key === 'spawned') { start = index; break; }
  const round = start >= 0 ? steps.slice(start) : [];
  document.getElementById('world-boss-round-at').textContent = start >= 0
    ? `(เริ่ม ${new Date(steps[start].at).toLocaleString('th-TH', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })})` : '(ยังไม่มีรอบที่บันทึกไว้)';
  const items = WORLD_BOSS_CHECKLIST.map((entry, index) => {
    const keys = [...entry.ok, ...(entry.fail || []), ...(entry.pending || [])];
    let latest = null;
    for (const row of round) if (keys.includes(row.key)) latest = row;
    let status = 'todo'; let mark = '○';
    if (latest && (entry.fail || []).includes(latest.key)) { status = 'fail'; mark = '✗'; }
    else if (latest && (entry.pending || []).includes(latest.key)) { status = 'doing'; mark = '…'; }
    else if (latest) { status = latest.level === 'info' ? 'ok' : 'fail'; mark = latest.level === 'info' ? '✓' : '✗'; }
    const item = document.createElement('li');
    item.dataset.status = status;
    const head = document.createElement('span');
    head.textContent = `${mark} ${index + 1}. ${entry.label}`;
    item.append(head);
    if (latest && status !== 'ok') { const why = document.createElement('small'); why.textContent = latest.message; item.append(why); }
    return item;
  });
  list.replaceChildren(...items);
}

async function refreshWorldBossLog() {
  const accountId = activeAccountId;
  if (!accountId || activeFunction !== 'world-boss') return;
  const result = await api.getWorldBossLog(accountId).catch(() => null);
  if (activeAccountId !== accountId || activeFunction !== 'world-boss') return;
  const methodLabels = { packet: 'packet ของเกม', socket: 'websocket ตรง', button: 'ปุ่มหน้าต่าง', pointer: 'pointer event', trusted: 'คลิกเมาส์จริง' };
  const stats = result?.entryStats || {};
  document.getElementById('world-boss-entry-methods').textContent = `ลำดับวิธีเข้าห้องตอนบอสเกิด: ${(result?.entryOrder || Object.keys(methodLabels))
    .map((method, index) => `${index + 1}. ${methodLabels[method] || method} (สำเร็จ ${stats[method]?.ok || 0} / ไม่สำเร็จ ${stats[method]?.fail || 0})`).join(' · ')}`;
  const list = document.getElementById('world-boss-log');
  const steps = result?.steps || [];
  renderWorldBossChecklist(steps);
  document.getElementById('world-boss-log-count').textContent = String(steps.length);
  const items = steps.slice().reverse().map((step) => {
    const item = document.createElement('li');
    item.dataset.level = step.level;
    const time = document.createElement('time');
    time.dateTime = step.at;
    const at = new Date(step.at);
    time.textContent = `${at.toLocaleDateString('th-TH', { day: '2-digit', month: '2-digit' })} ${at.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    const message = document.createElement('span');
    message.textContent = step.message;
    item.append(time, message);
    return item;
  });
  if (!items.length) { const empty = document.createElement('li'); const span = document.createElement('span'); span.textContent = 'ยังไม่มีบันทึก'; empty.append(document.createElement('time'), span); items.push(empty); }
  list.replaceChildren(...items);
}

function stopFarmMinimapPreview() {
  farmPreviewSession += 1;
  if (farmPreviewTimer !== null) clearTimeout(farmPreviewTimer);
  farmPreviewTimer = null;
  farmPreviewInFlight = false;
  const previousAccount = farmPreviewAccountId;
  farmPreviewAccountId = null;
  latestFarmPreviewFrame = null;
  const image = document.getElementById('farm-minimap-preview');
  image.hidden = true;
  image.removeAttribute('src');
  document.getElementById('farm-minimap-status').textContent = 'เปิดหน้าเกมเพื่อแสดงแผนที่';
  if (previousAccount) void api?.setFarmMinimapPreview(previousAccount, false).catch(() => {});
}

function syncFarmMinimapPreview() {
  const accountId = activeFunction === 'auto-farm' ? activeAccountId : null;
  if (!accountId) { if (farmPreviewAccountId || latestFarmPreviewFrame) stopFarmMinimapPreview(); return; }
  if (farmPreviewAccountId === accountId) return;
  stopFarmMinimapPreview();
  const session = ++farmPreviewSession;
  farmPreviewAccountId = accountId;
  document.getElementById('farm-minimap-status').textContent = 'กำลังเชื่อมต่อแผนที่เกม…';
  void api.setFarmMinimapPreview(accountId, true).then((active) => {
    if (session !== farmPreviewSession || farmPreviewAccountId !== accountId) return;
    if (!active) { document.getElementById('farm-minimap-status').textContent = 'เปิดแผงฟาร์มเพื่อแสดงแผนที่'; return; }
    void captureFarmMinimap(session, accountId);
  }).catch(() => {
    if (session === farmPreviewSession) document.getElementById('farm-minimap-status').textContent = 'อ่านแผนที่เกมไม่ได้';
  });
}

async function captureFarmMinimap(session, accountId) {
  if (session !== farmPreviewSession || farmPreviewInFlight || farmPreviewAccountId !== accountId || activeFunction !== 'auto-farm') return;
  farmPreviewInFlight = true;
  try {
    const frame = await api.readFarmMinimap(accountId);
    if (session !== farmPreviewSession || farmPreviewAccountId !== accountId || activeAccountId !== accountId || activeFunction !== 'auto-farm') return;
    if (!frame?.success || typeof frame.dataUrl !== 'string' || !frame.dataUrl.startsWith('data:image/png;base64,')) {
      latestFarmPreviewFrame = null;
      document.getElementById('farm-minimap-preview').hidden = true;
      document.getElementById('farm-minimap-status').textContent = minimapFailureLabel(frame?.reason);
      return;
    }
    latestFarmPreviewFrame = frame;
    const image = document.getElementById('farm-minimap-preview');
    image.src = frame.dataUrl;
    image.hidden = false;
    document.getElementById('farm-minimap-status').textContent = `${frame.mapName || frame.mapKey} · แผนที่สด`;
  } catch {
    if (session === farmPreviewSession) document.getElementById('farm-minimap-status').textContent = 'อ่านแผนที่เกมไม่ได้';
  } finally {
    if (session === farmPreviewSession) {
      farmPreviewInFlight = false;
      farmPreviewTimer = setTimeout(() => captureFarmMinimap(session, accountId), 1000);
    }
  }
}

function minimapFailureLabel(reason) {
  const labels = {
    'minimap-canvas-unavailable': 'ไม่พบแผนที่ย่อในหน้าเกม',
    'minimap-not-visible': 'แผนที่ย่อยังไม่พร้อม',
    'minimap-map-dimensions-unavailable': 'ยังไม่รองรับขนาด Map นี้',
    'game-page-unavailable': 'เปิดหน้าเกมเพื่อแสดงแผนที่',
    'bridge-unavailable': 'กำลังรอ Game Bridge',
    'minimap-preview-inactive': 'เปิดแผงฟาร์มเพื่อแสดงแผนที่',
    'minimap-frame-stale': 'ภาพแผนที่เปลี่ยนแล้ว กรุณาแตะอีกครั้ง',
    'minimap-viewport-moved': 'ตำแหน่งแผนที่ขยับแล้ว กรุณาแตะอีกครั้ง',
    'world-map-open': 'กำลังปิด World Map ก่อนเดิน',
    'modal-open': 'ปิดหน้าต่างเกมก่อนเดิน',
    'character-sitting': 'ยืนก่อนเดิน',
    'auto-lock-active': 'ปิด Auto Lock ก่อนเดิน',
  };
  return labels[reason] || 'อ่านแผนที่เกมไม่ได้';
}

function setLowResourceStatus(accountId, message, error = false) {
  lowResourceStatusByAccount.set(accountId, { message, error });
  if (accountId === activeAccountId) renderLowResourceStatus();
}

async function applyLowResourceSettings() {
  const accountId = activeAccountId;
  if (!accountId) return;
  lowResourceButton.disabled = true;
  setLowResourceStatus(accountId, 'กำลังปรับค่าในหน้าเกม...');
  try {
    const result = await api.applyLowResourceSettings(accountId);
    if (result?.error) {
      setLowResourceStatus(accountId, result.error, true);
      return;
    }
    const changed = Number(result?.changedCount || 0);
    const alreadySet = Number(result?.alreadySetCount || 0);
    const skipped = (result?.missing?.length || 0) + (result?.unsupported?.length || 0);
    const languageNote = result?.language === 'changed' ? ' · เปลี่ยนภาษาเป็นไทยแล้ว'
      : result?.language === 'already' ? ' · ภาษาไทยอยู่แล้ว' : ' · ไม่พบตัวเลือกภาษาในหน้าตั้งค่า';
    const suffix = `${skipped ? ` · ข้าม ${skipped} รายการ` : ''}${languageNote}`;
    setLowResourceStatus(accountId,
      `ส่งค่าประหยัดให้เกมแล้ว ${changed + alreadySet} รายการ (เปลี่ยน ${changed})${suffix}`,
      skipped > 0);
  } catch (error) {
    setLowResourceStatus(accountId, error.message || 'ปรับค่าตั้งค่าไม่สำเร็จ', true);
  } finally {
    lowResourceButton.disabled = false;
  }
}

for (const button of tabs.querySelectorAll('[data-function-tab]')) {
  button.addEventListener('click', () => showFunction(button.dataset.functionTab));
}
document.getElementById('close-drawer').addEventListener('click', () => showFunction(null));
const farmMinimapPreview = document.getElementById('farm-minimap-preview');
farmMinimapPreview.addEventListener('click', async (event) => {
  const accountId = activeAccountId;
  const frame = latestFarmPreviewFrame;
  if (!accountId || !frame || frame.accountId !== accountId || farmPreviewAccountId !== accountId || farmMinimapPreview.hidden) return;
  if (Date.now() - frame.capturedAt > 1800) {
    document.getElementById('farm-minimap-status').textContent = 'ภาพแผนที่เก่า กำลังอัปเดต…';
    return;
  }
  const rect = farmMinimapPreview.getBoundingClientRect();
  const scale = Math.min(rect.width / farmMinimapPreview.naturalWidth, rect.height / farmMinimapPreview.naturalHeight);
  const drawnWidth = farmMinimapPreview.naturalWidth * scale;
  const drawnHeight = farmMinimapPreview.naturalHeight * scale;
  const offsetX = (rect.width - drawnWidth) / 2;
  const offsetY = (rect.height - drawnHeight) / 2;
  const xFraction = (event.clientX - rect.left - offsetX) / drawnWidth;
  const yFraction = (event.clientY - rect.top - offsetY) / drawnHeight;
  if (![xFraction, yFraction].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) return;
  document.getElementById('farm-minimap-status').textContent = 'กำลังส่งคำสั่งเดิน…';
  const session = farmPreviewSession;
  try {
    const result = await api.clickFarmMinimap(accountId, frame.frameId, xFraction, yFraction);
    if (session !== farmPreviewSession || activeAccountId !== accountId || activeFunction !== 'auto-farm') return;
    document.getElementById('farm-minimap-status').textContent = result?.success
      ? 'ส่งคำสั่งเดินแล้ว' : minimapFailureLabel(result?.reason);
  } catch {
    if (session === farmPreviewSession) document.getElementById('farm-minimap-status').textContent = 'ส่งคำสั่งเดินไม่ได้';
  }
});
document.getElementById('farm-preset-edit-cancel').addEventListener('click', () => {
  setFarmPresetEditMode(null);
  setActionMessage('farm-point-message', 'ยกเลิกการแก้ Preset แล้ว');
});
document.getElementById('farm-point-details').addEventListener('toggle', (event) => {
  if (activeAccountId) farmPointDetailsOpenByAccount.set(activeAccountId, event.currentTarget.open);
});
lowResourceButton.addEventListener('click', applyLowResourceSettings);
document.getElementById('save-mode-on-switch').addEventListener('change', async (event) => {
  const accountId = activeAccountId; const input = event.currentTarget; const enabled = input.checked;
  if (!accountId || !api) return;
  input.disabled = true;
  try {
    const result = await api.setSaveModeOnTabSwitch(accountId, enabled);
    if (!result?.success) throw new Error('save-failed');
    const snapshot = automationByAccount.get(accountId);
    if (snapshot) snapshot.saveModeOnTabSwitch = result.enabled;
    setAccountActionMessage(accountId, 'save-mode-on-switch-status', result.enabled ? 'จะเข้า Save Mode เมื่อสลับ Tab' : 'จะไม่เข้า Save Mode เมื่อสลับ Tab');
  } catch {
    if (accountId === activeAccountId) input.checked = !enabled;
    setAccountActionMessage(accountId, 'save-mode-on-switch-status', 'บันทึกไม่สำเร็จ', true);
  } finally { input.disabled = false; }
});
document.getElementById('read-farm-point').addEventListener('click', async () => {
  const accountId = activeAccountId;
  if (!accountId) return;
  const button = document.getElementById('read-farm-point');
  button.disabled = true;
  setAccountActionMessage(accountId, 'farm-point-message', 'กำลังอ่านตำแหน่งเกม...');
  try {
    const result = await api.readCurrentFarmLocation(accountId);
    if (!result?.success) throw new Error(locationFailureLabel(result?.reason));
    fillPointForm(result.point);
    observedPointsByAccount.set(accountId, result.point);
    setAccountActionMessage(accountId, 'farm-point-message', 'อ่านแล้ว — กด “บันทึกจุด” เพื่อบันทึกจุดฟาร์ม');
  } catch (error) {
    setAccountActionMessage(accountId, 'farm-point-message', error.message || 'อ่านตำแหน่งไม่สำเร็จ', true);
  } finally {
    button.disabled = !activeAccountId;
  }
});

function locationFailureLabel(reason) {
  const labels = {
    'game-page-unavailable': 'บัญชีนี้ยังไม่ได้เปิดหน้าเกม',
    'bridge-unavailable': 'ยังติดตั้ง Game Bridge ในหน้าเกมไม่สำเร็จ',
    'map-unavailable': 'ยังอ่าน Map จากหน้าเกมไม่ได้',
    'coordinates-unavailable': 'ยังอ่านพิกัด X/Y จากหน้าเกมไม่ได้',
    'coordinates-invalid': 'พิกัดจากหน้าเกมไม่อยู่ในช่วง 0–100',
    'account-unavailable': 'ไม่พบบัญชีนี้',
    'page-changed-during-command': 'หน้าเกมเปลี่ยนระหว่างอ่านตำแหน่ง กรุณาลองอีกครั้ง',
  };
  return labels[reason] || `อ่านตำแหน่งไม่สำเร็จ (${reason || 'unknown'})`;
}

document.getElementById('farm-point-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const accountId = activeAccountId;
  if (!accountId) return;
  const button = document.getElementById('save-farm-point');
  const point = {
    mapKey: farmMapSelect.value,
    mapName: farmMapSelect.selectedOptions[0]?.textContent?.trim() || farmMapSelect.value,
    x: document.getElementById('farm-point-x').value,
    y: document.getElementById('farm-point-y').value,
    channel: document.getElementById('farm-point-channel').value,
    channelType: document.getElementById('farm-point-channel-type').value,
  };
  const observed = observedPointsByAccount.get(accountId);
  const sameAsObserved = observed
    && observed.mapKey === point.mapKey
    && observed.mapName === point.mapName
    && Number(observed.x) === Number(point.x)
    && Number(observed.y) === Number(point.y)
    && (observed.channel ?? '') === (point.channel === '' ? '' : Number(point.channel))
    && observed.channelType === point.channelType;
  if (sameAsObserved) {
    point.source = 'game-read';
    point.observedAt = observed.observedAt;
  }
  if (editingFarmPresetId) {
    const presets = (automationByAccount.get(accountId) || {}).farmPresets || [];
    const target = presets.find((item) => item.id === editingFarmPresetId);
    const nameInput = document.getElementById('farm-preset-edit-name');
    const name = nameInput.value.trim();
    if (!target) { setFarmPresetEditMode(null); setAccountActionMessage(accountId, 'farm-point-message', 'ไม่พบ Preset นี้แล้ว', true); return; }
    if (!name) { nameInput.focus(); setAccountActionMessage(accountId, 'farm-point-message', 'กรอกชื่อ Preset ก่อนบันทึก', true); return; }
    button.disabled = true;
    setAccountActionMessage(accountId, 'farm-point-message', `กำลังบันทึกทับ Preset ${name}...`);
    try {
      const farmConfig = {
        rangeEnabled: document.getElementById('farm-range-enabled').checked,
        rangeRadius: Number(document.getElementById('farm-range-radius').value),
      };
      const next = presets.map((item) => (item.id === target.id ? { ...item, id: item.id, name, point, farmConfig } : item));
      const result = await api.saveAutomationSettings(accountId, { farmPresets: next });
      if (!result?.success) throw new Error(result?.reason || 'บันทึก Preset ไม่สำเร็จ');
      updateAutomation(result);
      setFarmPresetEditMode(null);
      setAccountActionMessage(accountId, 'farm-point-message', `บันทึกทับ Preset ${name} แล้ว`);
    } catch (error) {
      setAccountActionMessage(accountId, 'farm-point-message', error.message || 'บันทึก Preset ไม่สำเร็จ', true);
    } finally { button.disabled = !activeAccountId; }
    return;
  }
  button.disabled = true;
  setAccountActionMessage(accountId, 'farm-point-message', 'กำลังบันทึกจุดฟาร์ม...');
  try {
    const result = await api.saveFarmPoint(accountId, point);
    if (!result?.success) throw new Error(result?.reason || 'บันทึกจุดฟาร์มไม่สำเร็จ');
    updateAutomation(result);
    setAccountActionMessage(accountId, 'farm-point-message', 'บันทึกจุดฟาร์มแล้ว');
  } catch (error) {
    setAccountActionMessage(accountId, 'farm-point-message', error.message || 'บันทึกจุดฟาร์มไม่สำเร็จ', true);
  } finally {
    button.disabled = !activeAccountId;
  }
});

for (const id of ['farm-range-enabled', 'farm-range-radius', 'farm-dash-enabled', 'farm-canvas-disabled']) {
  document.getElementById(id).addEventListener('change', () => {
    // Editing a preset: range toggle/radius belong to the preset and are saved with ✓, not to the account.
    const editingRange = Boolean(editingFarmPresetId);
    if (editingRange && (id === 'farm-range-enabled' || id === 'farm-range-radius')) return;
    const snapshot = automationByAccount.get(activeAccountId) || {};
    const previous = snapshot.farmConfig || {};
    void saveAutomationSettings({ farmConfig: {
      ...previous,
      rangeEnabled: editingRange ? previous.rangeEnabled === true : document.getElementById('farm-range-enabled').checked,
      rangeRadius: editingRange ? Number(previous.rangeRadius || 300) : Number(document.getElementById('farm-range-radius').value),
      dashEnabled: document.getElementById('farm-dash-enabled').checked,
      canvasDisabled: document.getElementById('farm-canvas-disabled').checked,
    } });
  });
}

document.getElementById('add-farm-preset').addEventListener('click', async () => {
  const snapshot = automationByAccount.get(activeAccountId) || {};
  const point = snapshot.farmPoint;
  if (!point) { setAccountActionMessage(activeAccountId, 'auto-farm-message', 'บันทึกจุดฟาร์มก่อนสร้าง Preset', true); return; }
  const presets = snapshot.farmPresets || [];
  const nameInput = document.getElementById('farm-preset-name');
  const name = nameInput.value.trim();
  if (!name) { nameInput.focus(); setAccountActionMessage(activeAccountId, 'auto-farm-message', 'กรอกชื่อ Preset ก่อนบันทึก', true); return; }
  const preset = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name, point: { ...point }, farmConfig: {
      rangeEnabled: document.getElementById('farm-range-enabled').checked,
      rangeRadius: Number(document.getElementById('farm-range-radius').value),
    },
  };
  const saved = await saveAutomationSettings({ farmPresets: [...presets, preset] });
  if (saved) nameInput.value = '';
});

document.getElementById('add-buff-preset')?.addEventListener('click', async () => {
  const accountId = activeAccountId;
  const snapshot = automationByAccount.get(accountId) || {};
  const point = snapshot.buffPoint;
  const name = document.getElementById('buff-preset-name').value.trim();
  if (!accountId || !point) { setAccountActionMessage(accountId, 'buff-message', 'บันทึกจุดบัพก่อนสร้าง Preset', true); return; }
  if (!name) { setAccountActionMessage(accountId, 'buff-message', 'กรอกชื่อ Preset จุดบัพก่อนบันทึก', true); return; }
  const presets = Array.isArray(snapshot.buffPresets) ? snapshot.buffPresets : [];
  if (presets.length >= 50) { setAccountActionMessage(accountId, 'buff-message', 'บันทึกได้สูงสุด 50 Preset จุดบัพต่อบัญชี', true); return; }
  const id = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const preset = {
    id, name, point: { ...point },
    anchorTolerance: Number(snapshot.buffConfig?.farmAnchorTolerance ?? 3),
  };
  try {
    const result = await api.saveAutomationSettings(accountId, { buffPresets: [...presets, preset] });
    if (!result?.success) throw new Error(result?.reason || 'บันทึก Preset จุดบัพไม่สำเร็จ');
    updateAutomation(result);
    document.getElementById('buff-preset-name').value = '';
    setAccountActionMessage(accountId, 'buff-message', `บันทึก Preset ${name} แล้ว`);
  } catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'บันทึก Preset จุดบัพไม่สำเร็จ', true); }
});

document.getElementById('buff-point-copy-farm')?.addEventListener('click', async () => {
  const accountId = activeAccountId;
  const point = automationByAccount.get(accountId)?.farmPoint;
  if (!accountId || !point) { setAccountActionMessage(accountId, 'buff-message', 'ยังไม่มีจุดฟาร์มให้คัดลอก', true); return; }
  try { updateAutomation(await api.saveFarmPoint(accountId, point, 'buff')); }
  catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'คัดลอกจุดไม่สำเร็จ', true); }
});

document.getElementById('read-buff-point')?.addEventListener('click', async () => {
  const accountId = activeAccountId; if (!accountId) return;
  try { const result = await api.readCurrentFarmLocation(accountId); if (!result?.success) throw new Error(locationFailureLabel(result?.reason)); fillBuffPointForm(result.point); observedPointsByAccount.set(`${accountId}:buff`, result.point); }
  catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'อ่านจุดบัพไม่สำเร็จ', true); }
});
document.getElementById('buff-point-form')?.addEventListener('submit', async (event) => {
  event.preventDefault(); const accountId = activeAccountId; if (!accountId) return;
  const selected = buffMapSelect.selectedOptions[0]; const point = { mapKey: buffMapSelect.value, mapName: selected?.textContent?.trim() || buffMapSelect.value, x: document.getElementById('buff-point-x').value, y: document.getElementById('buff-point-y').value, channel: document.getElementById('buff-point-channel').value, channelType: document.getElementById('buff-point-channel-type').value };
  const observed = observedPointsByAccount.get(`${accountId}:buff`);
  if (observed && observed.mapKey === point.mapKey && observed.mapName === point.mapName && Number(observed.x) === Number(point.x) && Number(observed.y) === Number(point.y) && (observed.channel ?? '') === (point.channel === '' ? '' : Number(point.channel)) && observed.channelType === point.channelType) { point.source = 'game-read'; point.observedAt = observed.observedAt; }
  try { updateAutomation(await api.saveFarmPoint(accountId, point, 'buff')); setAccountActionMessage(accountId, 'buff-message', 'บันทึกจุดบัพแล้ว'); }
  catch (error) { setAccountActionMessage(accountId, 'buff-message', error.message || 'บันทึกจุดบัพไม่สำเร็จ', true); }
});

for (const id of [
  'buff-farm-anchor-enabled', 'buff-channel-fixed-enabled', 'buff-character-rotation-enabled',
  'buff-sit-after-login', 'buff-party-leader-channel-follow-enabled', 'buff-return-to-original-class',
  'buff-assist-marker-enabled', 'buff-first-party-map-check-enabled', 'buff-screen-saver-enabled',
  'buff-character-index', 'buff-farm-anchor-tolerance', 'buff-seconds',
]) {
  document.getElementById(id).addEventListener('change', () => {
    if (id === 'buff-character-rotation-enabled' || id === 'buff-channel-fixed-enabled') syncBuffControls();
    const current = automationByAccount.get(activeAccountId)?.buffConfig || {};
    const read = (key, fallback = false) => document.getElementById(key)?.checked ?? fallback;
    void saveAutomationSettings({ buffConfig: {
      ...current,
      seconds: Number(document.getElementById('buff-seconds').value),
      farmAnchorEnabled: read('buff-farm-anchor-enabled', true),
      farmAnchorTolerance: Number(document.getElementById('buff-farm-anchor-tolerance').value),
      channelFixedEnabled: read('buff-channel-fixed-enabled'),
      characterRotationEnabled: read('buff-character-rotation-enabled'),
      characterIndex: Number(document.getElementById('buff-character-index').value),
      sitAfterLogin: read('buff-sit-after-login'),
      partyLeaderChannelFollowEnabled: read('buff-party-leader-channel-follow-enabled'),
      returnToOriginalClass: read('buff-return-to-original-class', true),
      assistMarkerEnabled: read('buff-assist-marker-enabled'),
      firstPartyMemberMapCheckEnabled: read('buff-first-party-map-check-enabled'),
      screenSaverEnabled: read('buff-screen-saver-enabled'),
    } });
  });
}

const walkOnceErrors = {
  'farm-point-not-saved': 'บันทึกจุดฟาร์มก่อน',
  'farm-mode-already-on': 'โหมดกลับจุดฟาร์มเปิดอยู่แล้ว ระบบเดินกลับให้เอง',
  'farm-walk-already-running': 'กำลังเดินไปจุดฟาร์มอยู่',
  'world-boss-transaction-active': 'World Boss กำลังทำงานอยู่',
  'in-dungeon': 'อยู่ในดันเจี้ยน ไม่เดินไปจุดฟาร์ม',
  'party-sync-member-follows-leader': 'บัญชีนี้เดินตามหัวปาร์ตี้ (Party Sync)',
  'buff-controller-active': 'หยุดระบบบัพก่อน',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม',
};
document.getElementById('walk-to-farm-once').addEventListener('click', async () => {
  const accountId = activeAccountId;
  if (!accountId) return;
  const button = document.getElementById('walk-to-farm-once');
  button.disabled = true;
  setAccountActionMessage(accountId, 'auto-farm-message', 'กำลังเดินไปจุดฟาร์ม...');
  try {
    const result = await api.walkToFarmOnce(accountId);
    updateAutomation(result);
    if (!result?.success) throw new Error(walkOnceErrors[result?.reason] || result?.reason || 'สั่งเดินไม่สำเร็จ');
    setAccountActionMessage(accountId, 'auto-farm-message', 'เริ่มเดินไปจุดฟาร์มแล้ว ถึงแล้วจะเปิด Auto ให้');
  } catch (error) {
    setAccountActionMessage(accountId, 'auto-farm-message', error.message || 'สั่งเดินไม่สำเร็จ', true);
  } finally { button.disabled = !activeAccountId; }
});

for (const [buttonId, feature, messageId] of [
  ['toggle-auto-farm', 'auto-farm', 'auto-farm-message'],
  ['toggle-world-boss', 'world-boss', 'world-boss-message'],
  ['toggle-buff', 'buff', 'buff-message'],
]) {
  document.getElementById(buttonId).addEventListener('change', async () => {
    const accountId = activeAccountId;
    if (!accountId) return;
    const button = document.getElementById(buttonId);
    const enabled = button.checked;
    button.disabled = true;
    setAccountActionMessage(accountId, messageId, enabled ? 'กำลังเริ่ม...' : 'กำลังหยุด...');
    try {
      const result = await api.toggleAutomation(accountId, feature, enabled,
        { seconds: Number(document.getElementById('buff-seconds').value),
          farmAnchorEnabled: document.getElementById('buff-farm-anchor-enabled').checked,
          farmAnchorTolerance: Number(document.getElementById('buff-farm-anchor-tolerance').value),
          channelFixedEnabled: document.getElementById('buff-channel-fixed-enabled').checked,
          characterRotationEnabled: document.getElementById('buff-character-rotation-enabled').checked,
          sitAfterLogin: document.getElementById('buff-sit-after-login').checked,
          partyLeaderChannelFollowEnabled: document.getElementById('buff-party-leader-channel-follow-enabled').checked,
          returnToOriginalClass: document.getElementById('buff-return-to-original-class').checked,
          assistMarkerEnabled: document.getElementById('buff-assist-marker-enabled').checked,
          firstPartyMemberMapCheckEnabled: document.getElementById('buff-first-party-map-check-enabled').checked,
          screenSaverEnabled: document.getElementById('buff-screen-saver-enabled').checked,
          characterIndex: Number(document.getElementById('buff-character-index').value) });
      updateAutomation(result);
      if (!result?.success) throw new Error(feature === 'buff'
        ? automationFailureLabel(result?.reason)
        : result?.reason || 'สั่งงานไม่สำเร็จ');
      setAccountActionMessage(accountId, messageId, enabled ? 'เริ่มทำงานแล้ว' : 'หยุดแล้ว');
    } catch (error) {
      button.checked = !enabled;
      setAccountActionMessage(accountId, messageId, error.message || 'สั่งงานไม่สำเร็จ', true);
    } finally {
      button.disabled = !activeAccountId;
    }
  });
}
for (const button of document.querySelectorAll('[data-buff-log-tab]')) {
  button.addEventListener('click', () => {
    buffLogTab = button.dataset.buffLogTab;
    for (const candidate of document.querySelectorAll('[data-buff-log-tab]')) {
      candidate.setAttribute('aria-pressed', String(candidate === button));
    }
    renderBuffLog();
  });
}
// ---- Market search presets ----
let marketPresetsLoaded = false;
let marketBusy = false;
const marketStatus = (text) => { document.getElementById('market-status').textContent = text; };
function setMarketBusy(busy) {
  marketBusy = busy;
  for (const button of document.querySelectorAll('#market-presets button, #market-reset')) button.disabled = busy;
}
async function loadMarketPresets() {
  if (marketPresetsLoaded || !api?.getMarketPresets) return;
  const data = await api.getMarketPresets().catch(() => null);
  if (!data?.presets) { marketStatus('โหลด preset ไม่สำเร็จ'); return; }
  marketPresetsLoaded = true;
  const box = document.getElementById('market-presets');
  box.replaceChildren();
  const groups = new Map();
  for (const preset of data.presets) {
    if (!groups.has(preset.group)) {
      const group = document.createElement('details'); group.className = 'market-preset-group';
      const summary = document.createElement('summary'); summary.textContent = preset.group; group.append(summary);
      // Accordion: one class open at a time.
      group.addEventListener('toggle', () => { if (group.open) for (const other of box.querySelectorAll('details[open]')) if (other !== group) other.open = false; });
      groups.set(preset.group, group); box.append(group);
    }
    const line = document.createElement('div'); line.className = 'market-preset-line';
    const name = document.createElement('em'); name.textContent = `${preset.label} · ${preset.stats.map((stat) => data.labels[stat] || stat).join('/')}`;
    line.append(name);
    for (const set of [...(preset.sets || []), 'all']) {
      const button = document.createElement('button'); button.type = 'button';
      button.className = `set-chip set-${data.rarity?.[set] || 'any'}`;
      button.textContent = data.sets?.[set] || set;
      button.addEventListener('click', () => { void runMarketSearch(preset.id, set); });
      line.append(button);
    }
    groups.get(preset.group).append(line);
  }
}
for (const toggle of document.querySelectorAll('.market-toggle')) {
  toggle.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-value]'); if (!button) return;
    for (const item of toggle.querySelectorAll('button')) item.setAttribute('aria-pressed', String(item === button));
  });
}
const toggleValue = (id) => document.querySelector(`#${id} button[aria-pressed="true"]`)?.dataset.value;
function renderMarketResults(result) {
  const list = document.getElementById('market-results');
  list.replaceChildren();
  for (const row of result.rows || []) {
    const li = document.createElement('li');
    const price = document.createElement('b'); price.textContent = row.price.toLocaleString('th-TH');
    const name = document.createElement('strong'); name.textContent = row.name;
    const stats = document.createElement('small'); stats.textContent = row.stats;
    li.append(price, name, stats); list.append(li);
  }
  const summary = document.getElementById('market-summary');
  const s = result.summary;
  summary.hidden = !s;
  if (s) summary.textContent = `ราคาโดยประมาณ (เห็นใน 7 วัน ${s.count} ชิ้น): ต่ำสุด ${s.low.toLocaleString('th-TH')} · กลาง ${s.median.toLocaleString('th-TH')} · สูงสุด ${s.high.toLocaleString('th-TH')}`;
}
async function runMarketSearch(presetId, set) {
  const accountId = activeAccountId;
  if (!accountId || marketBusy) return;
  const input = {
    presetId,
    set,
    category: document.getElementById('market-category').value,
    sort: toggleValue('market-sort-pick') || 'priceAsc',
    lines: toggleValue('market-lines') || '0',
    special: document.getElementById('market-special').checked,
    extras: [...document.querySelectorAll('#market-extras input:checked')].map((box) => box.value),
  };
  setMarketBusy(true); marketStatus('กำลังค้นหา…');
  const result = await api.marketSearch(accountId, input).catch((error) => ({ error: error.message }));
  setMarketBusy(false);
  if (accountId !== activeAccountId) return;
  if (result?.error) { marketStatus(result.error); return; }
  const missing = result.missing?.length ? ` · หาตัวเลือกไม่เจอ: ${result.missing.join(', ')}` : '';
  const rules = result.rules?.length ? ` · ตัวกรองในเกม: ${result.rules.join(', ')}` : '';
  marketStatus(`${result.label}${input.special ? ' · ออปพิเศษ' : ''}: ${result.rows.length} รายการแรก${result.total ? ` จาก ${result.total.toLocaleString('th-TH')}` : ''}${missing}${rules}`);
  renderMarketResults(result);
}
document.getElementById('market-reset').addEventListener('click', async () => {
  const accountId = activeAccountId;
  if (!accountId || marketBusy) return;
  setMarketBusy(true); marketStatus('กำลังล้างตัวเลือก…');
  const result = await api.marketReset(accountId).catch((error) => ({ error: error.message }));
  setMarketBusy(false);
  marketStatus(result?.error || 'ล้างตัวเลือกในตลาดแล้ว');
  if (!result?.error) { document.getElementById('market-results').replaceChildren(); document.getElementById('market-summary').hidden = true; }
});
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeFunction) showFunction(null);
});

if (api) {
  api.on('drawer:state', setAccount);
  api.on('drawer:event', addEvent);
  api.on('drawer:automation', updateAutomation);
  api.on('drawer:open-panel', (name) => showFunction(name));
  api.on('drawer:passives', (snapshot) => passiveView.update(snapshot));
  api.on('drawer:dismiss', () => showFunction(null));
  api.getState().then(setAccount).catch(() => {
    accountLabel.textContent = 'โหลดบัญชีไม่สำเร็จ';
  });
  api.setExpanded(false);
} else {
  lowResourceButton.disabled = true;
  accountLabel.textContent = 'กรุณาเปิดผ่าน Electron';
}

window.setInterval(renderBuffCountdown, 1000);
window.setInterval(() => { if (activeFunction === 'lab-loop') void labLoopView.refresh(); }, 1000);
window.setInterval(() => { if (activeFunction === 'pk' || activeFunction === 'pk-list') void refreshPkState(); }, 3000);
window.setInterval(() => { if (activeFunction === 'world-boss') void refreshWorldBossLog(); }, 3000);

// After any action in the drawer (buttons, toggles, picking from a list), keyboard focus goes back to the visible game so
// its keys work right away (user 2026-12-22). Typing fields keep focus; the drawer itself stays open.
{
  const isTypingField = (node) => Boolean(node && (node.isContentEditable || node instanceof HTMLTextAreaElement
    || (node instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(node.type))));
  const returnFocusToGame = (target) => {
    if (!api?.focusGame || !(target instanceof Element) || target.closest('dialog') || isTypingField(target)) return;
    window.setTimeout(() => { if (!isTypingField(document.activeElement) && !document.querySelector('dialog[open]')) api.focusGame(); }, 150);
  };
  document.addEventListener('click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('button, [role="button"], a[href], input[type="checkbox"], input[type="radio"]') : null;
    if (control) returnFocusToGame(control);
  });
  document.addEventListener('change', (event) => {
    if (event.target instanceof HTMLSelectElement || event.target?.type === 'checkbox' || event.target?.type === 'radio') returnFocusToGame(event.target);
  });
}
