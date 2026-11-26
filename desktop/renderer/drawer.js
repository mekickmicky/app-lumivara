import './drawer.css';
import { FARM_MAPS } from '../../../packages/lumivara-core/src/domain/map-catalog.mjs';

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
let pointFormAccountId = null;
let pointFormSignature = null;
let buffLogTab = 'history';

const farmMapSelect = document.getElementById('farm-point-map');
for (const [area, name] of FARM_MAPS) {
  const option = document.createElement('option');
  option.value = area;
  option.textContent = name;
  farmMapSelect.append(option);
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

function renderAutomation() {
  const snapshot = automationByAccount.get(activeAccountId) || {};
  const point = snapshot.farmPoint;
  const signature = JSON.stringify(point || null);
  if (pointFormAccountId !== activeAccountId || pointFormSignature !== signature) {
    fillPointForm(point);
    pointFormAccountId = activeAccountId;
    pointFormSignature = signature;
  }
  document.getElementById('farm-point-state').textContent = point
    ? `${point.mapName} · X ${point.x}, Y ${point.y}${point.channel ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : ''}`
    : 'ยังไม่ได้บันทึก Map / X,Y / Channel';
  const autoFarm = snapshot.autoFarm || { status: 'OFF' };
  const buff = snapshot.buff || { status: 'OFF' };
  document.getElementById('farm-target-summary').textContent = point
    ? `${point.mapName} · X ${point.x}, Y ${point.y}` : 'ยังไม่ได้ตั้งจุดฟาร์ม';
  document.getElementById('auto-farm-state').textContent = `สถานะ: ${featureLabels[autoFarm.status] || autoFarm.status}${autoFarm.error ? ` · ${autoFarm.error}` : ''}`;
  document.getElementById('buff-state').textContent = `สถานะ: ${featureLabels[buff.status] || buff.status}${buff.error ? ` · ${buff.error}` : ''}`;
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
    const summary = document.createElement('span'); summary.textContent = `${preset.name} · ${preset.point.mapName} · X ${preset.point.x}, Y ${preset.point.y}`;
    const apply = document.createElement('button'); apply.type = 'button'; apply.textContent = 'ใช้';
    apply.addEventListener('click', async () => {
      try {
        const result = await api.saveFarmPoint(activeAccountId, preset.point);
        updateAutomation(result);
        if (preset.farmConfig) updateAutomation(await api.saveAutomationSettings(activeAccountId, { farmConfig: preset.farmConfig }));
        setAccountActionMessage(activeAccountId, 'farm-point-message', `ใช้ Preset ${preset.name} แล้ว`);
      } catch (error) { setAccountActionMessage(activeAccountId, 'farm-point-message', error.message || 'ใช้ Preset ไม่สำเร็จ', true); }
    });
    const remove = document.createElement('button'); remove.type = 'button'; remove.textContent = 'ลบ';
    remove.addEventListener('click', () => saveAutomationSettings({ farmPresets: presets.filter((item) => item.id !== preset.id) }));
    row.append(summary, apply, remove); list.append(row);
  }
}

async function saveAutomationSettings(patch) {
  const accountId = activeAccountId;
  if (!accountId) return;
  try { updateAutomation(await api.saveAutomationSettings(accountId, patch)); }
  catch (error) { setAccountActionMessage(accountId, 'auto-farm-message', error.message || 'บันทึกตัวเลือกไม่สำเร็จ', true); }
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
}

function showFunction(name) {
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
lowResourceButton.addEventListener('click', applyLowResourceSettings);
document.getElementById('read-farm-point').addEventListener('click', async () => {
  const accountId = activeAccountId;
  if (!accountId) return;
  const button = document.getElementById('read-farm-point');
  button.disabled = true;
  setAccountActionMessage(accountId, 'farm-point-message', 'กำลังอ่านตำแหน่งเกม...');
  try {
    fillPointForm(await api.readCurrentFarmLocation(accountId));
    setAccountActionMessage(accountId, 'farm-point-message', 'อ่านตำแหน่งปัจจุบันแล้ว');
  } catch (error) {
    setAccountActionMessage(accountId, 'farm-point-message', error.message || 'อ่านตำแหน่งไม่สำเร็จ', true);
  } finally {
    button.disabled = !activeAccountId;
  }
});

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
  button.disabled = true;
  setAccountActionMessage(accountId, 'farm-point-message', 'กำลังบันทึกจุดฟาร์ม...');
  try {
    updateAutomation(await api.saveFarmPoint(accountId, point));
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
  const name = `Preset ${presets.length + 1}`;
  const preset = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name, point: { ...point }, farmConfig: { ...(snapshot.farmConfig || {}) },
  };
  await saveAutomationSettings({ farmPresets: [...presets, preset] });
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
  ['toggle-auto-farm', 'autoFarm', 'auto-farm-message'],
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
      updateAutomation(await api.toggleAutomation(accountId, feature, enabled,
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
          characterIndex: Number(document.getElementById('buff-character-index').value) }));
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
