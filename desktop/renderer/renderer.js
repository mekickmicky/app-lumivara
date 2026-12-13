import './style.css';
import { createAccountTabs } from './account-tabs.js';
import { dashboardWarning } from './dashboard-warning.mjs';

const api = window.lumivaraApp;
const addButton = document.getElementById('add-account');
const formError = document.getElementById('account-form-error');
const tabs = document.getElementById('account-tabs');
const accountCount = document.getElementById('account-count');
const emptyState = document.getElementById('empty-state');
const panel = document.getElementById('account-panel');
const panelName = document.getElementById('active-account-name');
const panelState = document.getElementById('active-account-state');
const panelError = document.getElementById('panel-error');
const viewport = document.getElementById('game-viewport');
const dashboardPanel = document.getElementById('dashboard-panel');
const dashboardAccounts = document.getElementById('dashboard-accounts');
const dashboardTotals = document.getElementById('dashboard-totals');
const stateByAccount = new Map();
const infoByAccount = new Map();
const readinessByAccount = new Map();
const entryStatusByAccount = new Map();
const buffOverlayByAccount = new Map();
const dashboardByAccount = new Map();
const dashboardMaintenanceByAccount = new Map();
const dashboardSelectedFarmPresetByAccount = new Map();
const dashboardFarmCommandByAccount = new Map();
const dashboardFarmCommandInFlight = new Set();
const dashboardAutoDesiredByAccount = new Map();
const dashboardAutoRequestByAccount = new Map();
const dashboardAutoInFlight = new Set();
const dashboardAutoErrorByAccount = new Map();
const dashboardCardNodes = new Map();

function dashboardNodeKey(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  return node.getAttribute('data-dashboard-key') || '';
}

function sameDashboardNode(left, right) {
  if (left.nodeType !== right.nodeType) return false;
  if (left.nodeType !== Node.ELEMENT_NODE) return true;
  return left.tagName === right.tagName && left.className === right.className;
}

function syncDashboardNode(existing, next) {
  if (existing.nodeType === Node.TEXT_NODE) {
    if (existing.nodeValue !== next.nodeValue) existing.nodeValue = next.nodeValue;
    return;
  }
  const nextAttrs = new Map([...next.attributes].map((attribute) => [attribute.name, attribute.value]));
  for (const attribute of [...existing.attributes]) if (!nextAttrs.has(attribute.name)) existing.removeAttribute(attribute.name);
  for (const [name, value] of nextAttrs) if (existing.getAttribute(name) !== value) existing.setAttribute(name, value);
  if (existing instanceof HTMLSelectElement && document.activeElement === existing) return;
  syncDashboardChildren(existing, next);
  if (existing instanceof HTMLInputElement && existing.type === 'checkbox') existing.checked = next.checked;
  if (existing instanceof HTMLSelectElement) existing.value = next.value;
}

function syncDashboardChildren(parent, nextParent) {
  const existingNodes = [...parent.childNodes];
  const used = new Set();
  const nextNodes = [...nextParent.childNodes];
  for (let index = 0; index < nextNodes.length; index += 1) {
    const next = nextNodes[index];
    const key = dashboardNodeKey(next);
    let existing = key ? existingNodes.find((node) => !used.has(node) && dashboardNodeKey(node) === key) : null;
    if (!existing && !key) {
      const compatible = (node) => !used.has(node) && !dashboardNodeKey(node) && sameDashboardNode(node, next);
      const atIndex = existingNodes[index];
      if (atIndex && compatible(atIndex)) existing = atIndex;
      else existing = existingNodes.find(compatible);
    }
    const currentAtIndex = parent.childNodes[index] || null;
    if (!existing) {
      used.add(next);
      parent.insertBefore(next, currentAtIndex);
      continue;
    }
    used.add(existing);
    if (existing !== currentAtIndex) parent.insertBefore(existing, currentAtIndex);
    syncDashboardNode(existing, next);
  }
  for (const existing of existingNodes) if (!used.has(existing) && existing.parentNode === parent) parent.removeChild(existing);
}
const accountTabs = createAccountTabs(tabs, selectAccount, removeAccount);

let profiles = [];
let activeAccountId = null;
let layoutFrame = 0;
let showingDashboard = true;

function showError(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function requestLayout() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = requestAnimationFrame(() => {
    if (!api) return;
    const activeProfile = profiles.find((profile) => profile.id === activeAccountId);
    if (!activeProfile || panel.hidden) {
      api.setViewport(null);
      return;
    }
    const rect = viewport.getBoundingClientRect();
    api.setViewport({
      accountId: activeAccountId,
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    });
  });
}

function focusAccountGame(accountId = activeAccountId) {
  requestAnimationFrame(() => {
    if (!api || accountId !== activeAccountId || showingDashboard || panel.hidden) return;
    void api.focusAccount(accountId);
  });
}

function accountState(accountId) {
  return stateByAccount.get(accountId) || { state: 'loading', label: 'กำลังเริ่ม' };
}

function renderTabs() {
  accountTabs.render(profiles, activeAccountId, accountState, infoByAccount, buffOverlayByAccount);
}

function renderPanel() {
  const profile = profiles.find((item) => item.id === activeAccountId);
  dashboardPanel.hidden = !showingDashboard;
  emptyState.hidden = showingDashboard || Boolean(profile);
  panel.hidden = showingDashboard || !profile;
  const dashboardNavButton = document.getElementById('show-dashboard-nav');
  dashboardNavButton.setAttribute('aria-pressed', String(showingDashboard));
  if (profile) {
    const state = accountState(profile.id);
    const readiness = readinessByAccount.get(profile.id);
    panelName.textContent = profile.characterName || profile.name;
    const gameLabel = readiness?.game?.state === 'ready' ? 'ตรวจพบ socket เปิดและตัวละครแล้ว'
      : readiness?.game?.state === 'unavailable' ? 'ตรวจ Game Bridge ไม่สำเร็จ'
        : 'สถานะเกมยังไม่ยืนยัน';
    panelState.textContent = entryStatusByAccount.get(profile.id)?.message || `${state.label} · ${gameLabel}`;
    panelState.dataset.state = state.state;
  }
  requestLayout();
}

function renderDashboard() {
  const now = Date.now();
  let storage = 0, storageMax = 0, storageAccounts = 0, bag = 0, bagMax = 0, bagAccounts = 0, deaths = 0, deathAccounts = 0;
  const accountIds = new Set(profiles.map((profile) => profile.id));
  for (const [accountId, card] of dashboardCardNodes) {
    if (accountIds.has(accountId)) continue;
    card.remove();
    dashboardCardNodes.delete(accountId);
  }
  for (const profile of profiles) {
    const snapshot = dashboardByAccount.get(profile.id) || {};
    const fresh = snapshot.data && now - Date.parse(snapshot.data.sampledAt) <= 15_000;
    const data = fresh ? snapshot.data : null;
    const death = snapshot.deaths || { observed: false, count: 0, log: [] };
    if (Number.isFinite(data?.storage)) {
      storage += data.storage;
      storageAccounts++;
    }
    storageMax += Number.isFinite(data?.storageMax) && data.storageMax > 0 ? data.storageMax : 600;
    if (Number.isFinite(data?.bagCount)) { bag += data.bagCount; bagAccounts++; }
    bagMax += Number.isFinite(data?.bagMax) && data.bagMax > 0 ? data.bagMax : 300;
    if (death.observed) { deaths += Number(death.count) || 0; deathAccounts++; }
    const card = document.createElement('article');
    card.className = 'dashboard-card';
    card.dataset.accountId = profile.id;
    const heading = document.createElement('div'); heading.className = 'dashboard-card-heading'; heading.dataset.dashboardKey = 'heading';
    const title = document.createElement('button'); title.type = 'button'; title.className = 'dashboard-account-link';
    title.dataset.dashboardKey = 'account-link';
    title.textContent = profile.characterName || profile.name;
    title.setAttribute('aria-label', `เปิดเกมบัญชี ${title.textContent}`);
    title.addEventListener('click', () => selectAccount(profile.id));
    const state = accountState(profile.id);
    const status = document.createElement('span'); status.className = `dashboard-state ${state.state || 'loading'}`; status.dataset.dashboardKey = 'account-state'; status.textContent = state.label || 'กำลังเริ่ม';
    heading.append(title, status); card.append(heading);
    const metrics = document.createElement('div'); metrics.className = 'dashboard-metrics'; metrics.dataset.dashboardKey = 'metrics';
    const storageMaxValue = Number.isFinite(data?.storageMax) && data.storageMax > 0 ? data.storageMax : 600;
    const bagMaxValue = Number.isFinite(data?.bagMax) && data.bagMax > 0 ? data.bagMax : 300;
    const values = [
      ['คลัง', `${Number.isFinite(data?.storage) ? data.storage.toLocaleString() : '—'} / ${storageMaxValue.toLocaleString()}`, dashboardWarning(Number.isFinite(data?.storage) && data.storageMax > 0 ? data.storage / data.storageMax * 100 : null)],
      ['น้ำหนัก', data && Number.isFinite(data.weight) ? `${data.weight}%` : 'ไม่ทราบ', dashboardWarning(data && Number.isFinite(data.weight) ? data.weight : null)],
      ['กระเป๋า', `${Number.isFinite(data?.bagCount) ? data.bagCount.toLocaleString() : '—'} / ${bagMaxValue.toLocaleString()} ช่อง`, dashboardWarning(Number.isFinite(data?.bagCount) && data.bagMax > 0 ? data.bagCount / data.bagMax * 100 : null)],
      ['ตาย', death.observed ? `${Number(death.count) || 0} ครั้ง` : 'ไม่ทราบ', ''],
    ];
    for (const [metricIndex, [label, value, warningClass]] of values.entries()) { const item = document.createElement('div'); item.className = `dashboard-metric${warningClass}`; item.dataset.dashboardKey = `metric-${metricIndex}`; const small = document.createElement('span'); small.textContent = label; const strong = document.createElement('strong'); strong.textContent = value; item.append(small, strong); metrics.append(item); }
    card.append(metrics);
    const locationText = (point) => {
      if (!point || typeof point.mapName !== 'string' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return 'ไม่ทราบ';
      const channel = Number.isSafeInteger(point.channel) && point.channel > 0
        ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : ' · CH ไม่ทราบ';
      return `${point.mapName} (${point.x}, ${point.y})${channel}`;
    };
    const currentLocation = data?.location;
    const savedPoint = snapshot.farmPoint;
    const location = document.createElement('p'); location.className = 'dashboard-location'; location.dataset.dashboardKey = 'current-location';
    location.textContent = `ตำแหน่งปัจจุบัน: ${locationText(currentLocation)}`; card.append(location);
    const samePoint = currentLocation && savedPoint
      && currentLocation.mapKey === savedPoint.mapKey
      && currentLocation.x === savedPoint.x && currentLocation.y === savedPoint.y
      && currentLocation.channel === savedPoint.channel
      && (currentLocation.channelType || 'normal') === (savedPoint.channelType || 'normal');
    if (savedPoint && !samePoint) {
      const farm = document.createElement('p'); farm.className = 'dashboard-location'; farm.dataset.dashboardKey = 'saved-location';
      farm.textContent = `จุดฟาร์มที่บันทึก: ${locationText(savedPoint)}`; card.append(farm);
    }
    const autoControl = snapshot.gameAuto || { desired: false, actual: null, phase: 'WAITING_FOR_GAME', error: '' };
    const autoRow = document.createElement('div'); autoRow.className = 'dashboard-auto-control'; autoRow.dataset.dashboardKey = 'game-auto';
    const autoLabel = document.createElement('label'); autoLabel.className = 'dashboard-auto-toggle'; autoLabel.dataset.dashboardKey = 'game-auto-label';
    const autoToggle = document.createElement('input'); autoToggle.type = 'checkbox'; autoToggle.dataset.dashboardKey = 'game-auto-toggle';
    autoToggle.checked = dashboardAutoDesiredByAccount.has(profile.id) ? dashboardAutoDesiredByAccount.get(profile.id) : autoControl.desired === true;
    autoToggle.setAttribute('aria-label', `ควบคุม Auto เกมของ ${title.textContent}`);
    autoToggle.title = 'ควบคุม Auto ของเกมบัญชีนี้ แยกจาก Auto Farm ที่เดินกลับจุด';
    autoToggle.addEventListener('change', () => { void setDashboardGameAuto(profile.id, autoToggle.checked); });
    const autoText = document.createElement('span'); autoText.dataset.dashboardKey = 'game-auto-text'; autoText.textContent = 'Auto เกม';
    autoLabel.append(autoToggle, autoText); autoRow.append(autoLabel);
    const observedAuto = autoControl.actual === true ? 'เปิด' : autoControl.actual === false ? 'ปิด' : 'ยังอ่านไม่ได้';
    const autoStatus = document.createElement('span'); autoStatus.className = 'dashboard-auto-status'; autoStatus.dataset.dashboardKey = 'game-auto-status';
    const autoError = dashboardAutoErrorByAccount.get(profile.id);
    const accessState = snapshot.gameAccess || {};
    const accessErrors = {
      'game-page-not-ready': 'หน้าเกมยังไม่พร้อม',
      'game-not-ready': 'เกมยังไม่พร้อม',
      'save-mode-state-unavailable': 'อ่านสถานะ Save Mode ไม่ได้',
      'save-mode-unlock-failed': 'ปลด Save Mode ไม่สำเร็จ',
      'save-mode-unlock-unconfirmed': 'เกมยังยืนยันการปลด Save Mode ไม่ได้',
      'game-readiness-unconfirmed': 'ปลด Save Mode แล้ว แต่หน้าเกมยังไม่พร้อม',
      'dashboard-maintenance-cleanup-timeout': 'รอการดูแลบัญชีเดิมนานเกินไป',
      'save-mode-restore-not-confirmed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
      'save-mode-restore-failed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
    };
    autoStatus.textContent = accessState.phase === 'error' ? `เข้าเกมเพื่อสั่งงานไม่สำเร็จ: ${accessErrors[accessState.error] || accessState.error || 'ไม่ทราบสาเหตุ'}`
      : accessState.phase === 'unlocking' ? 'กำลังปลด Save Mode เพื่อสั่งงาน…'
        : accessState.phase === 'preparing' ? 'กำลังรอหยุดงานดูแลบัญชีก่อน…'
          : accessState.phase === 'restoring-save-mode' ? 'กำลังคืน Save Mode…'
            : dashboardAutoInFlight.has(profile.id) ? 'กำลังบันทึก…'
      : autoError ? autoError
        : autoControl.phase === 'ERROR' ? `ตรวจ Auto ไม่สำเร็จ: ${autoControl.error || 'ไม่ทราบสาเหตุ'}`
          : autoControl.phase === 'WAITING_FOR_GAME' ? `รอเกมพร้อม · ต้องการ${autoToggle.checked ? 'เปิด' : 'ปิด'} / ขณะนี้${observedAuto}`
            : `${autoControl.phase === 'SYNCED' ? 'ตรงกับสวิตช์' : 'กำลังปรับ'} · ต้องการ${autoToggle.checked ? 'เปิด' : 'ปิด'} / ขณะนี้${observedAuto}`;
    if (autoError || autoControl.phase === 'ERROR' || accessState.phase === 'error') autoStatus.classList.add('error');
    autoRow.append(autoStatus); card.append(autoRow);
    const presets = snapshot.farmPresets || [];
    const farmControls = document.createElement('div'); farmControls.className = 'dashboard-farm-controls'; farmControls.dataset.dashboardKey = 'farm-controls';
    const presetSelect = document.createElement('select'); presetSelect.dataset.dashboardKey = 'farm-preset-select'; presetSelect.setAttribute('aria-label', `เลือก Farm Point ของ ${title.textContent}`);
    const placeholder = document.createElement('option'); placeholder.dataset.dashboardKey = 'preset-placeholder'; placeholder.value = ''; placeholder.textContent = presets.length ? 'เลือก Farm Point' : 'ไม่มี Farm Point preset'; presetSelect.append(placeholder);
    for (const preset of presets) { const option = document.createElement('option'); option.dataset.dashboardKey = `preset-${preset.id}`; option.value = preset.id; option.textContent = preset.name; presetSelect.append(option); }
    const rememberedPreset = dashboardSelectedFarmPresetByAccount.get(profile.id);
    if (rememberedPreset && presets.some((item) => item.id === rememberedPreset)) presetSelect.value = rememberedPreset;
    const farmButton = document.createElement('button'); farmButton.type = 'button'; farmButton.dataset.dashboardKey = 'farm-command-button';
    farmButton.textContent = dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังเริ่ม…' : 'สั่งเดินไปฟาร์ม';
    farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
    farmButton.title = presetSelect.value ? 'เริ่ม Auto Farm กลับไปยัง Preset นี้' : presets.length ? 'เลือก Farm Point preset ก่อน' : 'ยังไม่มี Farm Point preset';
    presetSelect.addEventListener('change', () => {
      dashboardSelectedFarmPresetByAccount.set(profile.id, presetSelect.value);
      if (dashboardFarmCommandByAccount.get(profile.id)?.error) {
        dashboardFarmCommandByAccount.delete(profile.id);
        farmCommandStatus.textContent = '';
        farmCommandStatus.hidden = true;
        farmCommandStatus.classList.remove('error');
      }
      farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
      farmButton.title = presetSelect.value ? 'เริ่ม Auto Farm กลับไปยัง Preset นี้' : presets.length ? 'เลือก Farm Point preset ก่อน' : 'ยังไม่มี Farm Point preset';
    });
    farmButton.addEventListener('click', () => { void commandDashboardFarm(profile.id, presetSelect.value); });
    farmControls.append(presetSelect, farmButton); card.append(farmControls);
    const farmCommandStatus = document.createElement('p'); farmCommandStatus.className = 'dashboard-farm-command-status'; farmCommandStatus.dataset.dashboardKey = 'farm-command-status';
    const liveFarm = snapshot.autoFarm || {};
    const commandStatus = dashboardFarmCommandByAccount.get(profile.id);
    const farmPhases = {
      STARTING: 'กำลังเริ่มกลับจุดฟาร์ม', RETURNING_TO_MAP: 'กำลังกลับไปยังแผนที่ฟาร์ม',
      WAITING_FOR_MAP: 'รอแผนที่ฟาร์มพร้อม', TOWN_TRIP_REQUESTED: 'กำลังเดินทางไปแผนที่ฟาร์ม',
      RETURNING_TO_POINT: 'กำลังกลับไปยังจุดฟาร์ม', MOVING_TO_POINT: 'กำลังเดินไปยังจุดฟาร์ม',
      VERIFYING_ARRIVAL: 'กำลังตรวจสอบตำแหน่ง', AT_FARM: 'ถึงจุดฟาร์มแล้ว · Auto Farm ทำงานอยู่',
      AT_FARM_CHANNEL_MISMATCH: 'ถึงจุดฟาร์มแล้ว แต่ Channel ไม่ตรง', WAITING_FOR_LOCATION: 'รออ่านตำแหน่งจากเกม',
      ERROR: `กลับจุดฟาร์มไม่สำเร็จ: ${liveFarm.error || 'unknown'}`,
    };
    farmCommandStatus.textContent = dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังตรวจสอบและเริ่มคำสั่ง…'
      : commandStatus?.error ? commandStatus.error
        : liveFarm.phase === 'ERROR' ? `กลับจุดฟาร์มไม่สำเร็จ: ${dashboardFarmErrorLabels[liveFarm.error] || liveFarm.error || 'ไม่ทราบสาเหตุ'}`
          : liveFarm.enabled ? (farmPhases[liveFarm.phase] || 'Auto Farm กำลังทำงาน')
            : commandStatus?.message || '';
    farmCommandStatus.hidden = !farmCommandStatus.textContent;
    if (commandStatus?.error || liveFarm.phase === 'ERROR') farmCommandStatus.classList.add('error');
    card.append(farmCommandStatus);
    const maintenance = dashboardMaintenanceByAccount.get(profile.id) || snapshot.maintenance;
    const maintenanceLabel = maintenance?.status === 'running'
      ? (maintenance.task === 'storage-refresh' ? 'กำลังเปิดคลังเพื่ออ่านข้อมูล' : 'กำลังปรับ Save Mode')
      : maintenance?.status === 'complete' && maintenance.task === 'storage-refresh'
        ? `อ่านคลังแล้ว ${maintenance.completedAt ? new Date(maintenance.completedAt).toLocaleTimeString() : ''}`
        : maintenance?.status === 'complete' && maintenance.task === 'mode-sync'
          ? (maintenance.saveMode ? 'Save Mode เปิดอยู่' : 'บัญชีที่เลือกปลด Save Mode แล้ว')
        : maintenance?.status === 'deferred-automation' ? 'รอ Automation ทำงานเสร็จ แล้วลองใหม่'
          : maintenance?.status === 'deferred' ? `รอลองใหม่: ${maintenance.reason || 'บัญชียังไม่พร้อม'}`
            : maintenance?.status === 'canceling' ? 'กำลังหยุดงานและคืนสถานะบัญชี' : '';
    const sample = document.createElement('p'); sample.className = 'dashboard-sample'; sample.dataset.dashboardKey = 'sample-status';
    sample.textContent = maintenanceLabel || (snapshot.error ? `อ่านข้อมูลไม่สำเร็จ: ${snapshot.error}`
      : data ? `อัปเดต ${new Date(data.sampledAt).toLocaleTimeString()}` : 'กำลังรอข้อมูลจากหน้าเกม');
    if (snapshot.error) sample.classList.add('error');
    card.append(sample);
    const log = document.createElement('p'); log.className = 'dashboard-death-log'; log.dataset.dashboardKey = 'death-log'; log.textContent = `บันทึกตาย: ${(death.log || []).slice(0, 3).join(' · ') || '—'}`; card.append(log);
    const existingCard = dashboardCardNodes.get(profile.id);
    if (existingCard) syncDashboardNode(existingCard, card);
    else {
      dashboardCardNodes.set(profile.id, card);
      dashboardAccounts.append(card);
    }
  }
  dashboardTotals.textContent = `บัญชี ${profiles.length} · คลัง ${storageAccounts ? `${storage.toLocaleString()} / ${storageMax.toLocaleString()} (${storageAccounts}/${profiles.length} อ่านได้)` : `— / ${storageMax.toLocaleString()}`} · กระเป๋า ${bagAccounts ? `${bag.toLocaleString()} / ${bagMax.toLocaleString()} ช่อง (${bagAccounts}/${profiles.length} อ่านได้)` : `— / ${bagMax.toLocaleString()} ช่อง`} · ตาย ${deathAccounts ? `${deaths} ครั้ง (${deathAccounts} บัญชี)` : 'ไม่ทราบ'}`;
}

function setDashboard(snapshot) {
  if (!snapshot?.accountId || !profiles.some((profile) => profile.id === snapshot.accountId)) return;
  const previous = dashboardByAccount.get(snapshot.accountId) || {};
  dashboardByAccount.set(snapshot.accountId, { ...previous, ...snapshot,
    autoFarm: snapshot.autoFarm ?? previous.autoFarm,
    gameAuto: snapshot.gameAuto ? { ...(previous.gameAuto || {}), ...snapshot.gameAuto } : previous.gameAuto });
  renderDashboard();
}

async function setDashboardGameAuto(accountId, enabled) {
  if (!accountId || !api) return;
  const requestVersion = (dashboardAutoRequestByAccount.get(accountId) || 0) + 1;
  dashboardAutoRequestByAccount.set(accountId, requestVersion);
  dashboardAutoDesiredByAccount.set(accountId, enabled === true);
  dashboardAutoErrorByAccount.delete(accountId);
  dashboardAutoInFlight.add(accountId);
  renderDashboard();
  try {
    const result = await api.setGameAuto(accountId, enabled === true);
    if (dashboardAutoRequestByAccount.get(accountId) !== requestVersion) return;
    if (!result?.success) {
      const detail = result?.detail || result?.reason || 'unknown';
      throw new Error(result?.reason === 'preference-save-failed' ? 'บันทึกการตั้งค่า Auto ไม่สำเร็จ'
        : result?.reason === 'game-auto-not-applied' ? `ตั้งค่า Auto ไม่สำเร็จ: ${dashboardFarmErrorLabels[detail] || detail}`
          : `ตั้งค่า Auto ไม่สำเร็จ (${dashboardFarmErrorLabels[detail] || detail})`);
    }
    const current = dashboardByAccount.get(accountId) || { accountId };
    setDashboard({ ...current, gameAuto: result.gameAuto || { ...(current.gameAuto || {}), desired: result.enabled === true } });
  } catch (error) {
    if (dashboardAutoRequestByAccount.get(accountId) === requestVersion) {
      dashboardAutoDesiredByAccount.delete(accountId);
      dashboardAutoErrorByAccount.set(accountId, error.message || 'ตั้งค่า Auto ไม่สำเร็จ');
    }
  } finally {
    if (dashboardAutoRequestByAccount.get(accountId) === requestVersion) {
      dashboardAutoInFlight.delete(accountId);
      dashboardAutoDesiredByAccount.delete(accountId);
    }
    renderDashboard();
  }
}

const dashboardFarmErrorLabels = {
  'unauthorized-dashboard-command': 'คำสั่งมาจากหน้าต่างที่ไม่อนุญาต',
  'account-unavailable': 'ไม่พบบัญชีนี้',
  'farm-preset-not-found': 'ไม่พบ Preset นี้ กรุณาเลือกใหม่',
  'game-page-not-ready': 'บัญชีนี้ยังไม่พร้อม กรุณารอหน้าเกมโหลด',
  'game-not-ready': 'เกมยังไม่พร้อม',
  'save-mode-unlock-failed': 'ปลด Save Mode ไม่สำเร็จ',
  'save-mode-unlock-unconfirmed': 'เกมยังยืนยันการปลด Save Mode ไม่ได้',
  'game-readiness-unconfirmed': 'ปลด Save Mode แล้ว แต่หน้าเกมยังไม่พร้อม',
  'dashboard-maintenance-cleanup-timeout': 'รอการดูแลบัญชีเดิมนานเกินไป',
  'save-mode-restore-not-confirmed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
  'save-mode-restore-failed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
  'dashboard-maintenance-active': 'บัญชีนี้กำลังปรับ Save Mode หรืออ่านคลัง',
  'buff-controller-active': 'กรุณาหยุดระบบบัพของบัญชีนี้ก่อน',
  'auto-farm-stopping': 'กำลังหยุด Auto Farm กรุณาลองอีกครั้ง',
  'dashboard-command-in-progress': 'กำลังเริ่มคำสั่งของบัญชีนี้อยู่',
  'farm-point-not-saved': 'ไม่พบจุดฟาร์มใน Preset นี้',
  'game-page-unavailable': 'หน้าเกมของบัญชีนี้ยังไม่พร้อม',
  'bridge-unavailable': 'Game Bridge ของบัญชีนี้ยังไม่พร้อม',
};

async function commandDashboardFarm(accountId, presetId) {
  if (!accountId || !presetId || dashboardFarmCommandInFlight.has(accountId)) return;
  dashboardFarmCommandInFlight.add(accountId);
  dashboardFarmCommandByAccount.set(accountId, { message: '' });
  renderDashboard();
  try {
    const result = await api.commandDashboardFarm(accountId, presetId);
    if (!result?.success) throw new Error(dashboardFarmErrorLabels[result?.reason] || `เริ่มกลับจุดฟาร์มไม่สำเร็จ (${result?.reason || 'unknown'})`);
    dashboardFarmCommandByAccount.set(accountId, { message: `รับคำสั่งแล้ว · กำลังกลับไป ${result.presetName || 'จุดฟาร์ม'}` });
    if (result.automation) {
      const current = dashboardByAccount.get(accountId) || { accountId };
      setDashboard({ ...current, farmPoint: result.automation.farmPoint, autoFarm: result.autoFarm || { enabled: true, phase: 'STARTING', error: '' } });
    }
  } catch (error) {
    dashboardFarmCommandByAccount.set(accountId, { error: error.message || 'เริ่มกลับจุดฟาร์มไม่สำเร็จ' });
  } finally {
    dashboardFarmCommandInFlight.delete(accountId);
    renderDashboard();
  }
}

function setDashboardMaintenance(status) {
  if (!status?.accountId || !profiles.some((profile) => profile.id === status.accountId)) return;
  dashboardMaintenanceByAccount.set(status.accountId, status);
  renderDashboard();
}

function renderAccounts(nextProfiles) {
  profiles = Array.isArray(nextProfiles) ? nextProfiles : [];
  const ids = new Set(profiles.map((profile) => profile.id));
  for (const id of stateByAccount.keys()) if (!ids.has(id)) stateByAccount.delete(id);
  for (const id of infoByAccount.keys()) if (!ids.has(id)) infoByAccount.delete(id);
  for (const id of readinessByAccount.keys()) if (!ids.has(id)) readinessByAccount.delete(id);
  for (const id of entryStatusByAccount.keys()) if (!ids.has(id)) entryStatusByAccount.delete(id);
  for (const id of buffOverlayByAccount.keys()) if (!ids.has(id)) buffOverlayByAccount.delete(id);
  for (const id of dashboardByAccount.keys()) if (!ids.has(id)) dashboardByAccount.delete(id);
  for (const id of dashboardMaintenanceByAccount.keys()) if (!ids.has(id)) dashboardMaintenanceByAccount.delete(id);
  for (const id of dashboardSelectedFarmPresetByAccount.keys()) if (!ids.has(id)) dashboardSelectedFarmPresetByAccount.delete(id);
  for (const id of dashboardFarmCommandByAccount.keys()) if (!ids.has(id)) dashboardFarmCommandByAccount.delete(id);
  for (const id of dashboardFarmCommandInFlight) if (!ids.has(id)) dashboardFarmCommandInFlight.delete(id);
  for (const id of dashboardAutoDesiredByAccount.keys()) if (!ids.has(id)) dashboardAutoDesiredByAccount.delete(id);
  for (const id of dashboardAutoRequestByAccount.keys()) if (!ids.has(id)) dashboardAutoRequestByAccount.delete(id);
  for (const id of dashboardAutoInFlight) if (!ids.has(id)) dashboardAutoInFlight.delete(id);
  for (const id of dashboardAutoErrorByAccount.keys()) if (!ids.has(id)) dashboardAutoErrorByAccount.delete(id);
  if (!ids.has(activeAccountId)) activeAccountId = profiles[0]?.id || null;
  accountCount.textContent = `${profiles.length} บัญชี`;
  renderTabs();
  renderPanel();
  renderDashboard();
}

function selectAccount(accountId) {
  if (!profiles.some((profile) => profile.id === accountId)) return;
  activeAccountId = accountId;
  showingDashboard = false;
  api?.setDashboardMode(false, activeAccountId);
  void api?.activateAccount(accountId);
  showError(panelError, '');
  renderTabs();
  renderPanel();
  focusAccountGame(accountId);
}

function setAccountState(message) {
  if (!message?.accountId || !profiles.some((profile) => profile.id === message.accountId)) return;
  if (message.sequence < (stateByAccount.get(message.accountId)?.sequence || 0)) return;
  const labels = {
    loading: 'กำลังโหลด',
    'page-loaded': 'เอกสารโหลดแล้ว · สถานะเกมยังไม่ยืนยัน',
    auth: 'กำลัง login',
    error: `ผิดพลาด: ${message.error || 'ไม่ทราบสาเหตุ'}`,
    crashed: 'หน้าเกมหยุดทำงาน',
  };
  stateByAccount.set(message.accountId, {
    state: message.state,
    label: labels[message.state] || message.state,
    sequence: message.sequence,
  });
  renderTabs();
  if (message.accountId === activeAccountId) renderPanel();
}

function applyDiagnostics(diagnostics) {
  for (const state of diagnostics?.states || []) setAccountState(state);
  for (const readiness of diagnostics?.readiness || []) setAccountReadiness(readiness);
  for (const info of diagnostics?.infos || []) setAccountInfo(info);
  for (const overlay of diagnostics?.buffOverlays || []) setBuffOverlay(overlay);
  for (const snapshot of diagnostics?.dashboard || []) setDashboard(snapshot);
}

function setAccountReadiness(readiness) {
  if (!readiness?.accountId || !profiles.some((profile) => profile.id === readiness.accountId)) return;
  readinessByAccount.set(readiness.accountId, readiness);
  if (readiness.accountId === activeAccountId) renderPanel();
}

function setAccountEntryStatus(status) {
  if (!status?.accountId || !profiles.some((profile) => profile.id === status.accountId)) return;
  entryStatusByAccount.set(status.accountId, status);
  if (status.accountId === activeAccountId) renderPanel();
}

function setAccountInfo(info) {
  if (!info?.accountId || !profiles.some((profile) => profile.id === info.accountId)) return;
  infoByAccount.set(info.accountId, info);
  accountTabs.updateInfo(info.accountId, info);
}

function setBuffOverlay(state) {
  if (!state?.accountId || !profiles.some((profile) => profile.id === state.accountId)) return;
  buffOverlayByAccount.set(state.accountId, state);
  accountTabs.updateBuffOverlay(state.accountId, state);
}

async function addAccount() {
  showError(formError, '');
  addButton.disabled = true;
  try {
    const created = await api.addAccount();
    activeAccountId = created.id;
    renderAccounts(profiles.some((profile) => profile.id === created.id)
      ? profiles : [...profiles, created]);
  } catch (error) {
    showError(formError, error.message || 'เพิ่มบัญชีไม่สำเร็จ');
  } finally {
    addButton.disabled = false;
  }
}

async function reloadAccount() {
  showError(panelError, '');
  try {
    if (!await api.reloadAccount(activeAccountId)) showError(panelError, 'โหลดบัญชีใหม่ไม่สำเร็จ');
  } catch (error) {
    showError(panelError, error.message || 'โหลดบัญชีใหม่ไม่สำเร็จ');
  }
}

async function removeAccount(accountId) {
  showError(formError, '');
  try {
    if (await api.removeAccount(accountId)) {
      renderAccounts(profiles.filter((profile) => profile.id !== accountId));
    }
  } catch (error) {
    showError(formError, error.message || 'ลบบัญชีไม่สำเร็จ');
  }
}

if (!api) {
  addButton.disabled = true;
  showError(formError, 'เชื่อมต่อ Electron ไม่สำเร็จ กรุณาเปิดแอปด้วย pnpm dev หรือ pnpm start');
} else {
  addButton.addEventListener('click', addAccount);
  document.getElementById('reload-account').addEventListener('click', reloadAccount);
  api.on('accounts:list', renderAccounts);
  api.on('accounts:state', setAccountState);
  api.on('accounts:readiness', setAccountReadiness);
  api.on('accounts:entry-status', setAccountEntryStatus);
  api.on('accounts:info', setAccountInfo);
  api.on('accounts:buff-overlay', setBuffOverlay);
  api.on('accounts:dashboard', setDashboard);
  api.on('accounts:dashboard-maintenance', setDashboardMaintenance);
  api.on('accounts:layout-request', requestLayout);
  window.addEventListener('resize', requestLayout);
  new ResizeObserver(requestLayout).observe(viewport);
  api.listAccounts().then(renderAccounts).then(async () => {
    api.setDashboardMode(showingDashboard, activeAccountId);
    const [diagnostics, maintenance] = await Promise.all([api.getDiagnostics(), api.getDashboardMaintenance()]);
    return { diagnostics, maintenance };
  }).then(({ diagnostics, maintenance }) => {
    applyDiagnostics(diagnostics);
    for (const status of maintenance || []) setDashboardMaintenance(status);
  }).catch((error) => {
    showError(formError, error.message || 'โหลดบัญชีไม่สำเร็จ');
  });
}

document.getElementById('show-game').addEventListener('click', () => { showingDashboard = false; api?.setDashboardMode(false, activeAccountId); void api?.activateAccount(activeAccountId); renderPanel(); focusAccountGame(); });
document.getElementById('show-dashboard-nav').addEventListener('click', () => { showingDashboard = true; void api?.activateAccount(null); api?.setDashboardMode(true, activeAccountId); renderPanel(); renderDashboard(); });
window.setInterval(renderDashboard, 3000);

window.setInterval(() => accountTabs.tickBuffOverlays(Date.now()), 1000);
