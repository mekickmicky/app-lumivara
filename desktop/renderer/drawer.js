import './drawer.css';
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
  RETRYING: 'ลองสั่งใหม่', WAITING_FOR_LOCATION: 'รออ่านตำแหน่ง',
  AT_FARM_CHANNEL_MISMATCH: 'ถึงจุดแล้ว แต่ Channel ไม่ตรง', RECONFIGURING: 'กำลังปรับจุดฟาร์ม',
  STOPPING: 'กำลังหยุด Auto Farm',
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
  for (const event of events.slice(-30).reverse()) {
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

function addEvent(event) {
  if (!event?.accountId || !Number.isInteger(event.sequence)) return;
  const events = eventsByAccount.get(event.accountId) || [];
  if (events.some((item) => item.sequence === event.sequence)) return;
  events.push(event);
  events.sort((a, b) => a.sequence - b.sequence);
  if (events.length > 80) events.splice(0, events.length - 80);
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

function renderAutomation() {
  const snapshot = automationByAccount.get(activeAccountId) || {};
  const point = snapshot.farmPoint;
  const pointDetails = document.getElementById('farm-point-details');
  if (!farmPointDetailsOpenByAccount.has(activeAccountId)) farmPointDetailsOpenByAccount.set(activeAccountId, !point);
  pointDetails.open = farmPointDetailsOpenByAccount.get(activeAccountId);
  const signature = JSON.stringify(point || null);
  if (pointFormAccountId !== activeAccountId || pointFormSignature !== signature) {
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
  document.getElementById('auto-farm-state').textContent = `สถานะ: ${featureLabels[autoFarm.phase] || autoFarm.phase || featureLabels[autoFarm.status] || autoFarm.status}${autoFarm.error ? ` · ${automationFailureLabel(autoFarm.error)}` : ''}${effectsSummary ? ` · ${effectsSummary}` : ''}${effects.rangeError ? ` · พื้นที่: ${effects.rangeError}` : ''}${effects.dashError ? ` · Dash: ${effects.dashError}` : ''}${effects.canvasError ? ` · Canvas: ${effects.canvasError}` : ''}`;
  const buffPhase = featureLabels[buff.phase] || buff.phase;
  document.getElementById('buff-state').textContent = `สถานะ: ${featureLabels[buff.status] || buff.status}${buff.status === 'ON' && buffPhase ? ` · ${buffPhase}` : ''}${buff.error ? ` · ${automationFailureLabel(buff.error)}` : ''}`;
  renderBuffCountdown();
  document.getElementById('toggle-auto-farm').checked = autoFarm.status !== 'OFF';
  document.getElementById('toggle-buff').checked = buff.status !== 'OFF';
  const secondsInput = document.getElementById('buff-seconds');
  if (document.activeElement !== secondsInput) secondsInput.value = String(snapshot.buffSeconds || 50);
  const rotation = snapshot.buffRotation || { enabled: false, characterIndex: 0 };
  const farmConfig = snapshot.farmConfig || { rangeEnabled: false, rangeRadius: 300, dashEnabled: false, canvasDisabled: false };
  for (const [id, value] of [['farm-range-enabled', farmConfig.rangeEnabled], ['farm-dash-enabled', farmConfig.dashEnabled], ['farm-canvas-disabled', farmConfig.canvasDisabled]]) {
    const input = document.getElementById(id);
    if (document.activeElement !== input) input.checked = value === true;
  }
  const radiusInput = document.getElementById('farm-range-radius');
  if (document.activeElement !== radiusInput) radiusInput.value = String(farmConfig.rangeRadius || 300);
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
  for (const id of ['read-farm-point', 'save-farm-point', 'toggle-auto-farm', 'toggle-buff']) {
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

function renderFarmPresets(snapshot = {}) {
  const list = document.getElementById('farm-preset-list');
  if (!list) return;
  list.replaceChildren();
  const presets = snapshot.farmPresets || [];
  if (!presets.length) {
    const empty = document.createElement('p'); empty.className = 'empty-state'; empty.textContent = 'ยังไม่มี Preset'; list.append(empty); return;
  }
  for (const preset of presets) {
    const row = document.createElement('div'); row.className = 'preset-row';
    const summary = document.createElement('span'); summary.textContent = `${preset.name} · ${preset.point.mapName} · X ${preset.point.x}, Y ${preset.point.y} · จำกัดพื้นที่ ${preset.farmConfig?.rangeEnabled ? 'เปิด' : 'ปิด'} · รัศมี ${preset.farmConfig?.rangeRadius ?? 300}px`;
    const apply = document.createElement('button'); apply.type = 'button'; apply.textContent = 'ใช้';
    apply.addEventListener('click', async () => {
      const accountId = activeAccountId;
      try {
        const result = await api.saveAutomationSettings(accountId, { applyFarmPresetId: preset.id });
        if (!result?.success) throw new Error(result?.reason || 'ใช้ Preset ไม่สำเร็จ');
        updateAutomation(result);
        setAccountActionMessage(accountId, 'auto-farm-message', `ใช้ Preset ${preset.name} แล้ว`);
      } catch (error) { setAccountActionMessage(accountId, 'auto-farm-message', error.message || 'ใช้ Preset ไม่สำเร็จ', true); }
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'ลบ';
    remove.addEventListener('click', () => saveAutomationSettings({ farmPresets: presets.filter((item) => item.id !== preset.id) }));
    row.append(summary, apply, remove); list.append(row);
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
    const summary = document.createElement('span');
    const point = preset.point;
    const channel = point.channel ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : '';
    summary.textContent = `${preset.name} · ${point.mapName} · X ${point.x}, Y ${point.y}${channel} · tolerance ${preset.anchorTolerance}`;
    const apply = document.createElement('button'); apply.type = 'button'; apply.textContent = 'ใช้';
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
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'ลบ';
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
  for (const id of ['farm-point-message', 'auto-farm-message', 'buff-message']) {
    setActionMessage(id, '');
  }
  if (activeAccountId) {
    for (const event of payload.events || []) addEvent(event);
    if (payload.automation) updateAutomation(payload.automation);
  }
  renderEvents();
  renderLowResourceStatus();
  renderAutomation();
  if (previousAccountId !== activeAccountId) syncFarmMinimapPreview();
}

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
  syncFarmMinimapPreview();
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
    const suffix = skipped ? ` · ข้าม ${skipped} รายการ` : '';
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
document.getElementById('farm-point-details').addEventListener('toggle', (event) => {
  if (activeAccountId) farmPointDetailsOpenByAccount.set(activeAccountId, event.currentTarget.open);
});
lowResourceButton.addEventListener('click', applyLowResourceSettings);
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
    const snapshot = automationByAccount.get(activeAccountId) || {};
    const previous = snapshot.farmConfig || {};
    void saveAutomationSettings({ farmConfig: {
      ...previous,
      rangeEnabled: document.getElementById('farm-range-enabled').checked,
      rangeRadius: Number(document.getElementById('farm-range-radius').value),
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

for (const [buttonId, feature, messageId] of [
  ['toggle-auto-farm', 'auto-farm', 'auto-farm-message'],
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
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && activeFunction) showFunction(null);
});

if (api) {
  api.on('drawer:state', setAccount);
  api.on('drawer:event', addEvent);
  api.on('drawer:automation', updateAutomation);
  api.getState().then(setAccount).catch(() => {
    accountLabel.textContent = 'โหลดบัญชีไม่สำเร็จ';
  });
  api.setExpanded(false);
} else {
  lowResourceButton.disabled = true;
  accountLabel.textContent = 'กรุณาเปิดผ่าน Electron';
}

window.setInterval(renderBuffCountdown, 1000);
