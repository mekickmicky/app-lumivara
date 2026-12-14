import './style.css';
import { createAccountTabs, classIconFor } from './account-tabs.js';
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
const dashboardFarmPresetSaveRequestByAccount = new Map();
const dashboardFarmPresetSaveErrorByAccount = new Map();
const dashboardFarmCommandByAccount = new Map();
const dashboardFarmCommandInFlight = new Set();
const dashboardFarmMeterResetStateByAccount = new Map();
const dashboardFarmMeterResetInFlight = new Set();
let dashboardFarmMeterResetAllInFlight = false;
const dashboardAutoDesiredByAccount = new Map();
const dashboardAutoRequestByAccount = new Map();
const dashboardAutoInFlight = new Set();
const dashboardAutoErrorByAccount = new Map();
const dashboardWorldBossDesiredByAccount = new Map();
const dashboardWorldBossRequestByAccount = new Map();
const dashboardWorldBossInFlight = new Set();
const dashboardWorldBossErrorByAccount = new Map();
const dashboardCardNodes = new Map();
const dashboardDetailsStateByAccount = new Map();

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
const accountTabs = createAccountTabs(tabs, selectAccount, removeAccount, (accountId) => {
  const snapshot = dashboardByAccount.get(accountId) || {};
  const desired = dashboardAutoDesiredByAccount.has(accountId)
    ? dashboardAutoDesiredByAccount.get(accountId) : snapshot.gameAuto?.desired === true;
  void setDashboardGameAuto(accountId, !desired);
});
const telegramDialog = document.getElementById('telegram-settings-dialog');
const telegramStatus = document.getElementById('telegram-settings-status');

function setTelegramStatus(message, error = false) {
  telegramStatus.textContent = message || '';
  telegramStatus.classList.toggle('error', error);
}

async function openTelegramSettings() {
  setTelegramStatus('');
  try {
    const settings = await api.getTelegramSettings();
    document.getElementById('telegram-bot-token').value = '';
    document.getElementById('telegram-bot-token').placeholder = settings?.botTokenSet ? 'ตั้งค่าแล้ว · เว้นว่างเพื่อใช้ Token เดิม' : 'วาง Bot Token';
    document.getElementById('telegram-chat-id').value = settings?.chatId || '';
    document.getElementById('telegram-inventory-full').checked = settings?.inventoryFull === true;
    document.getElementById('telegram-character-death').checked = settings?.characterDeath === true;
    telegramDialog.showModal();
    api.setRendererOverlay(true);
  } catch {
    setTelegramStatus('โหลดการตั้งค่าไม่สำเร็จ', true);
  }
}

function closeTelegramSettings() {
  telegramDialog.close();
  api?.setRendererOverlay(false);
  requestLayout();
}

const farmShortcutsDialog = document.getElementById('farm-shortcuts-dialog');
const farmShortcutRows = [
  ['previousChannel', 'Channel ก่อนหน้า'], ['nextChannel', 'Channel ถัดไป'], ['toggleDash', 'เปิด/ปิด Dash'],
  ['openCharacter', 'เปลี่ยนตัวละคร'], ['toggleCanvas', 'เปิด/ปิด Canvas render'], ['commandPreset', 'เดินไป Preset ที่เลือก'],
  ['savePoint', 'บันทึกจุดฟาร์มปัจจุบัน'], ['toggleScreenSaver', 'กด Screen Saver'], ['toggleGameAuto', 'เปิด/ปิด Auto'],
];
let farmShortcutBindings = {};
let farmShortcutCapture = null;

function setFarmShortcutStatus(message, error = false) {
  const status = document.getElementById('farm-shortcut-message');
  status.textContent = message || '';
  status.classList.toggle('error', error);
}

function renderFarmShortcuts() {
  const list = document.getElementById('farm-shortcut-list');
  list.replaceChildren();
  for (const [action, label] of farmShortcutRows) {
    const row = document.createElement('div'); row.className = 'farm-shortcut-row';
    const name = document.createElement('span'); name.textContent = label;
    const bind = document.createElement('button'); bind.type = 'button'; bind.className = 'icon-action text-action farm-shortcut-bind';
    bind.dataset.shortcutAction = action;
    bind.textContent = farmShortcutCapture === action ? 'กดปุ่ม…' : farmShortcutBindings[action] || 'ปิด';
    bind.setAttribute('aria-label', `${label}: ${farmShortcutBindings[action] || 'ปิด'}`);
    bind.addEventListener('click', () => {
      farmShortcutCapture = action; setFarmShortcutStatus(''); renderFarmShortcuts();
      list.querySelector(`[data-shortcut-action="${action}"]`)?.focus();
    });
    row.append(name, bind); list.append(row);
  }
}

async function saveFarmShortcutBindings(next) {
  const result = await api.saveFarmShortcuts(next);
  if (result?.success) {
    farmShortcutBindings = result.bindings || next;
    setFarmShortcutStatus('บันทึกคีย์ลัดแล้ว');
  } else {
    const message = result?.reason === 'duplicate-farm-shortcut-binding' ? 'คีย์ลัดนี้ถูกใช้งานแล้ว'
      : `บันทึกคีย์ลัดไม่สำเร็จ: ${result?.reason || 'unknown-error'}`;
    setFarmShortcutStatus(message, true);
  }
  renderFarmShortcuts();
}

async function openFarmShortcuts() {
  setFarmShortcutStatus('');
  try {
    const result = await api.getFarmShortcuts();
    if (!result?.success) throw new Error(result?.reason || 'shortcut-settings-unavailable');
    farmShortcutBindings = result.bindings || {};
    farmShortcutCapture = null;
    renderFarmShortcuts();
    farmShortcutsDialog.showModal();
    api.setRendererOverlay(true);
  } catch (error) { setFarmShortcutStatus(error.message || 'โหลดคีย์ลัดไม่สำเร็จ', true); }
}

function closeFarmShortcuts() {
  farmShortcutsDialog.close();
  farmShortcutCapture = null;
  api?.setRendererOverlay(false);
  requestLayout();
}

document.addEventListener('keydown', (event) => {
  if (!farmShortcutCapture || !farmShortcutsDialog.open) return;
  event.preventDefault(); event.stopImmediatePropagation();
  const action = farmShortcutCapture; farmShortcutCapture = null;
  const next = { ...farmShortcutBindings };
  if (event.key === 'Escape') { next[action] = ''; void saveFarmShortcutBindings(next); return; }
  const key = event.code === 'BracketLeft' ? '[' : event.code === 'BracketRight' ? ']' : /^Key[A-Z]$/.test(event.code || '') ? event.code.slice(3) : '';
  const isPlainAutoKey = action === 'toggleGameAuto' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && /^[A-Z]$/.test(key);
  const isCtrlKey = event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && /^[A-Z\[\]]$/.test(key);
  if (!isPlainAutoKey && !isCtrlKey) {
    setFarmShortcutStatus(action === 'toggleGameAuto' ? 'Auto ใช้ตัวอักษรเดี่ยว หรือ Ctrl พร้อมตัวอักษร / [ / ]' : 'ใช้ Ctrl พร้อมตัวอักษร หรือ [ / ]', true);
    renderFarmShortcuts(); return;
  }
  next[action] = isPlainAutoKey ? key : `Ctrl+${key}`;
  void saveFarmShortcutBindings(next);
}, true);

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
  syncAccountTabAutoStates();
}

function syncAccountTabAutoStates() {
  for (const profile of profiles) {
    const snapshot = dashboardByAccount.get(profile.id) || {};
    accountTabs.updateGameAuto(profile.id, {
      desired: dashboardAutoDesiredByAccount.has(profile.id)
        ? dashboardAutoDesiredByAccount.get(profile.id) : snapshot.gameAuto?.desired === true,
      pending: dashboardAutoInFlight.has(profile.id),
      error: dashboardAutoErrorByAccount.get(profile.id) || '',
    });
  }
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
  const resetAllButton = document.getElementById('dashboard-farm-meter-reset-all');
  if (resetAllButton) {
    resetAllButton.disabled = !api || !profiles.length || dashboardFarmMeterResetAllInFlight || dashboardFarmMeterResetInFlight.size > 0;
    resetAllButton.textContent = dashboardFarmMeterResetAllInFlight ? 'กำลังรีเซ็ตทั้งหมด…' : 'รีเซ็ตวัดการฟาร์มทั้งหมด';
  }
  for (const [accountId, card] of dashboardCardNodes) {
    if (accountIds.has(accountId)) continue;
    card.remove();
    dashboardCardNodes.delete(accountId);
  }
  for (const profile of profiles) {
    const snapshot = dashboardByAccount.get(profile.id) || {};
    const accountInfo = infoByAccount.get(profile.id) || {};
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
    const state = accountState(profile.id);
    const identity = document.createElement('div'); identity.className = 'dashboard-identity'; identity.dataset.dashboardKey = 'identity';
    const portrait = document.createElement('span'); portrait.className = 'dashboard-portrait';
    const avatar = document.createElement('img'); avatar.alt = ''; if (profile.avatar) avatar.src = profile.avatar; avatar.hidden = !profile.avatar;
    const classIcon = document.createElement('span'); classIcon.className = 'dashboard-class-icon'; classIcon.textContent = classIconFor(profile.className); classIcon.setAttribute('aria-hidden', 'true');
    const dot = document.createElement('span'); dot.className = `dashboard-state-dot ${state.state || 'loading'}`; dot.setAttribute('aria-hidden', 'true');
    portrait.append(avatar, classIcon, dot);
    const vitalMeters = document.createElement('div'); vitalMeters.className = 'dashboard-vitals';
    for (const [field, label, percent] of [['hp', 'HP', accountInfo.hpPercent], ['sp', 'SP', accountInfo.spPercent]]) {
      const meter = document.createElement('div'); meter.className = `dashboard-vital ${field}`; meter.dataset.dashboardKey = `vital-${field}`;
      meter.setAttribute('role', 'progressbar'); meter.setAttribute('aria-label', label); meter.setAttribute('aria-valuemin', '0'); meter.setAttribute('aria-valuemax', '100');
      const meterLabel = document.createElement('span'); meterLabel.textContent = label;
      const meterTrack = document.createElement('span'); meterTrack.className = 'dashboard-vital-track'; meterTrack.setAttribute('aria-hidden', 'true');
      const meterFill = document.createElement('span'); meterFill.className = 'dashboard-vital-fill';
      const fill = percent;
      meterFill.style.width = `${Number.isFinite(fill) ? Math.max(0, Math.min(100, fill)) : 0}%`;
      if (Number.isFinite(percent)) {
        meter.setAttribute('aria-valuenow', String(Math.round(percent)));
        const display = field === 'hp' ? accountInfo.hpDisplay : accountInfo.spDisplay;
        meter.setAttribute('aria-valuetext', display || `${Math.round(percent)}%`);
      } else { meter.removeAttribute('aria-valuenow'); meter.removeAttribute('aria-valuetext'); }
      const value = document.createElement('span'); value.className = 'dashboard-vital-value'; value.textContent = field === 'hp' ? (accountInfo.hpDisplay || '') : (accountInfo.spDisplay || '');
      value.title = value.textContent;
      meterTrack.append(meterFill, value);
      if (field === 'hp' && Number.isFinite(percent) && accountInfo.hpShieldPercent > 0) {
        const shield = document.createElement('span'); shield.className = 'dashboard-vital-shield';
        const hpPercent = Math.max(0, Math.min(100, accountInfo.hpPercent));
        shield.style.right = `${100 - hpPercent}%`;
        shield.style.width = `${Math.max(0, Math.min(hpPercent, accountInfo.hpShieldPercent))}%`;
        meterTrack.append(shield);
      }
      meter.append(meterLabel, meterTrack);
      vitalMeters.append(meter);
    }
    const balance = document.createElement('p'); balance.className = 'dashboard-balance'; balance.dataset.dashboardKey = 'balance';
    balance.textContent = `Silver ${accountInfo.silver || '—'}`; balance.title = accountInfo.silverFull || '';
    identity.append(portrait, vitalMeters, balance); card.append(identity);
    const heading = document.createElement('div'); heading.className = 'dashboard-card-heading'; heading.dataset.dashboardKey = 'heading';
    const title = document.createElement('button'); title.type = 'button'; title.className = 'dashboard-account-link';
    title.dataset.dashboardKey = 'account-link';
    title.textContent = profile.characterName || profile.name;
    title.setAttribute('aria-label', `เปิดเกมบัญชี ${title.textContent}`);
    title.addEventListener('click', () => selectAccount(profile.id));
    const status = document.createElement('span'); status.className = `dashboard-state ${state.state || 'loading'}`; status.dataset.dashboardKey = 'account-state'; status.textContent = state.label || 'กำลังเริ่ม';
    heading.append(title, status); card.append(heading);
    const metrics = document.createElement('div'); metrics.className = 'dashboard-metrics'; metrics.dataset.dashboardKey = 'metrics';
    const storageMaxValue = Number.isFinite(data?.storageMax) && data.storageMax > 0 ? data.storageMax : 600;
    const bagMaxValue = Number.isFinite(data?.bagMax) && data.bagMax > 0 ? data.bagMax : 300;
    const aspd = data?.statusDerived?.find((row) => row.key.toLowerCase() === 'aspd');
    const aspdText = aspd?.value == null ? '' : String(aspd.value).trim();
    const aspdNumber = aspdText ? Number(aspdText) : NaN;
    const aspdWarning = Number.isFinite(aspdNumber) && aspdNumber !== 193 ? ' danger' : '';
    const values = [
      ['คลัง', `${Number.isFinite(data?.storage) ? data.storage.toLocaleString() : '—'} / ${storageMaxValue.toLocaleString()}`, dashboardWarning(Number.isFinite(data?.storage) && data.storageMax > 0 ? data.storage / data.storageMax * 100 : null)],
      ['น้ำหนัก', data && Number.isFinite(data.weight) ? `${data.weight}%` : 'ไม่ทราบ', dashboardWarning(data && Number.isFinite(data.weight) ? data.weight : null)],
      ['กระเป๋า', `${Number.isFinite(data?.bagCount) ? data.bagCount.toLocaleString() : '—'} / ${bagMaxValue.toLocaleString()} ช่อง`, dashboardWarning(Number.isFinite(data?.bagCount) && data.bagMax > 0 ? data.bagCount / data.bagMax * 100 : null)],
      ['Silver/นาที', data?.farmMeter?.silverRate || '—', ''],
      ['กำจัด/นาที', data?.farmMeter?.killsRate || '—', ''],
      ['ASPD', aspd?.value || '—', aspdWarning],
    ];
    for (const [metricIndex, [label, value, warningClass]] of values.entries()) { const item = document.createElement('div'); item.className = `dashboard-metric${warningClass}`; item.dataset.dashboardKey = `metric-${metricIndex}`; const small = document.createElement('span'); small.textContent = label; const strong = document.createElement('strong'); strong.textContent = value; item.append(small, strong); metrics.append(item); }
    card.append(metrics);
    const farmMeter = data?.farmMeter;
    const farmMeterControls = document.createElement('div'); farmMeterControls.className = 'dashboard-farm-meter-controls'; farmMeterControls.dataset.dashboardKey = 'farm-meter-controls';
    const farmMeterResetButton = document.createElement('button'); farmMeterResetButton.type = 'button'; farmMeterResetButton.className = 'text-action'; farmMeterResetButton.dataset.dashboardKey = 'farm-meter-reset-button';
    farmMeterResetButton.textContent = dashboardFarmMeterResetInFlight.has(profile.id) ? 'กำลังรีเซ็ต…' : 'รีเซ็ตวัดการฟาร์ม';
    farmMeterResetButton.disabled = dashboardFarmMeterResetInFlight.has(profile.id) || dashboardFarmMeterResetAllInFlight || !api;
    farmMeterResetButton.setAttribute('aria-label', `รีเซ็ตวัดการฟาร์มของ ${profile.characterName || profile.name}`);
    farmMeterResetButton.addEventListener('click', () => { void resetDashboardFarmMeter(profile.id); });
    const farmMeterResetStatus = document.createElement('span'); farmMeterResetStatus.className = 'dashboard-farm-meter-reset-status'; farmMeterResetStatus.dataset.dashboardKey = 'farm-meter-reset-status';
    const farmMeterResetResult = dashboardFarmMeterResetStateByAccount.get(profile.id);
    farmMeterResetStatus.textContent = farmMeterResetResult?.message || '';
    farmMeterResetStatus.classList.toggle('error', farmMeterResetResult?.error === true);
    farmMeterControls.append(farmMeterResetButton, farmMeterResetStatus); card.append(farmMeterControls);
    const detailState = dashboardDetailsStateByAccount.get(profile.id) || {};
    const farmSection = document.createElement('details'); farmSection.className = 'dashboard-farm-meter'; farmSection.dataset.dashboardKey = 'farm-meter';
    farmSection.open = detailState.farm === true;
    farmSection.addEventListener('toggle', () => {
      if (!farmSection.isConnected) return;
      const current = dashboardDetailsStateByAccount.get(profile.id) || {};
      dashboardDetailsStateByAccount.set(profile.id, { ...current, farm: farmSection.open });
    });
    const farmHeading = document.createElement('summary'); farmHeading.className = 'dashboard-farm-meter-heading'; farmHeading.dataset.dashboardKey = 'farm-meter-heading';
    const farmTitle = document.createElement('strong'); farmTitle.textContent = 'วัดการฟาร์ม';
    const farmState = document.createElement('span'); farmState.textContent = farmMeter ? (farmMeter.running ? 'กำลังฟาร์ม' : 'หยุด') : 'ไม่มีข้อมูล';
    farmState.className = `dashboard-farm-meter-state${farmMeter?.running ? ' running' : ''}`; farmState.dataset.dashboardKey = 'farm-meter-state';
    farmHeading.append(farmTitle, farmState); farmSection.append(farmHeading);
    const farmMetrics = document.createElement('div'); farmMetrics.className = 'dashboard-farm-meter-grid'; farmMetrics.dataset.dashboardKey = 'farm-meter-grid';
    const farmRows = [
      ['farm-time', 'เวลาฟาร์ม', farmMeter?.time], ['farm-silver-total', 'Silver รวม', farmMeter?.silverTotal],
      ['farm-silver-rate', 'Silver/นาที', farmMeter?.silverRate],
      ['farm-exp-total', farmMeter?.expLabel || 'Job EXP', farmMeter?.expTotal],
      ['farm-exp-rate', `${farmMeter?.expLabel || 'EXP'}/นาที`, farmMeter?.expRate],
      ['farm-dps-total', 'ความเสียหายรวม', farmMeter?.dpsTotal], ['farm-dps-rate', 'ดาเมจ/วินาที', farmMeter?.dpsRate],
      ['farm-kills-total', 'กำจัดทั้งหมด', farmMeter?.killsTotal], ['farm-kills-rate', 'กำจัด/นาที', farmMeter?.killsRate],
      ['farm-job', 'Job EXP/นาที', farmMeter?.job], ['farm-eta', 'ถึงเลเวลถัดไป', farmMeter?.eta],
      ['farm-recent', 'DPS 10 วินาที', farmMeter?.recent], ['farm-best', 'โจมตีสูงสุด', farmMeter?.best],
      ['farm-crit', 'คริติคอล', farmMeter?.crit],
    ];
    if (farmMeter?.expShare) farmRows.splice(4, 0, ['farm-exp-share', 'สัดส่วน EXP', farmMeter.expShare]);
    for (const [key, label, value] of farmRows) {
      const item = document.createElement('div'); item.className = 'dashboard-farm-meter-item'; item.dataset.dashboardKey = key;
      const itemLabel = document.createElement('span'); itemLabel.textContent = label;
      const itemValue = document.createElement('strong'); itemValue.textContent = typeof value === 'string' && value ? value : '—';
      item.append(itemLabel, itemValue); farmMetrics.append(item);
    }
    farmSection.append(farmMetrics); card.append(farmSection);
    const statusSection = document.createElement('details'); statusSection.className = 'dashboard-status-details'; statusSection.dataset.dashboardKey = 'status-details';
    statusSection.open = detailState.stats === true;
    statusSection.addEventListener('toggle', () => {
      if (!statusSection.isConnected) return;
      const current = dashboardDetailsStateByAccount.get(profile.id) || {};
      dashboardDetailsStateByAccount.set(profile.id, { ...current, stats: statusSection.open });
    });
    const statusHeading = document.createElement('summary'); statusHeading.textContent = 'ค่าสถานะปัจจุบัน'; statusHeading.dataset.dashboardKey = 'status-details-heading'; statusSection.append(statusHeading);
    const statusGrid = document.createElement('div'); statusGrid.className = 'dashboard-status-grid'; statusGrid.dataset.dashboardKey = 'status-derived-grid';
    for (const [index, stat] of (data?.statusDerived || []).entries()) {
      const row = document.createElement('div'); row.className = 'dashboard-status-stat'; row.dataset.dashboardKey = `status-stat-${index}`;
      const label = document.createElement('span'); label.textContent = stat.label || stat.key || 'สถานะ';
      const value = document.createElement('strong'); value.textContent = stat.value || '—';
      if (stat.tip) value.title = stat.tip;
      row.append(label, value); statusGrid.append(row);
    }
    if (!statusGrid.childElementCount) { const empty = document.createElement('p'); empty.className = 'dashboard-status-empty'; empty.textContent = 'ไม่มีข้อมูลค่าสถานะ'; statusGrid.append(empty); }
    statusSection.append(statusGrid); card.append(statusSection);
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
    const observedLife = data?.lifeState === 'dead' || data?.dead === true ? 'dead'
      : data?.lifeState === 'alive' || Number.isFinite(data?.hp) && data.hp > 0 ? 'alive' : 'unknown';
    const lifeStatus = document.createElement('p'); lifeStatus.className = 'dashboard-location'; lifeStatus.dataset.dashboardKey = 'life-status';
    lifeStatus.textContent = `สถานะตัวละคร: ${observedLife === 'dead' ? 'เสียชีวิต' : observedLife === 'alive' ? 'ยังมีชีวิต' : 'ไม่ทราบ'}`;
    card.append(lifeStatus);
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
    const autoDesired = dashboardAutoDesiredByAccount.has(profile.id)
      ? dashboardAutoDesiredByAccount.get(profile.id) : autoControl.desired === true;
    const worldBossLabel = document.createElement('label'); worldBossLabel.className = 'dashboard-auto-toggle'; worldBossLabel.dataset.dashboardKey = 'world-boss-label';
    const worldBossToggle = document.createElement('input'); worldBossToggle.type = 'checkbox'; worldBossToggle.dataset.dashboardKey = 'world-boss-toggle';
    const worldBossConfig = snapshot.worldBossConfig || { enabled: false };
    worldBossToggle.checked = dashboardWorldBossDesiredByAccount.has(profile.id)
      ? dashboardWorldBossDesiredByAccount.get(profile.id) : worldBossConfig.enabled === true;
    worldBossToggle.disabled = dashboardWorldBossInFlight.has(profile.id) || !api;
    worldBossToggle.setAttribute('aria-label', `เปิด World Boss อัตโนมัติของ ${title.textContent}`);
    worldBossToggle.title = 'เปิดหรือปิด World Boss อัตโนมัติสำหรับบัญชีนี้';
    worldBossToggle.addEventListener('change', (event) => { void setDashboardWorldBoss(profile.id, event.currentTarget.checked); });
    const worldBossText = document.createElement('span'); worldBossText.dataset.dashboardKey = 'world-boss-text'; worldBossText.textContent = 'World Boss';
    worldBossLabel.append(worldBossToggle, worldBossText); autoRow.append(worldBossLabel);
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
      'save-mode-unlock-not-stable': 'Save Mode ยังไม่ปิดค้าง จึงยกเลิกคำสั่ง',
      'save-mode-reentered': 'Save Mode กลับมาเปิดระหว่างตรวจสอบ จึงยกเลิกคำสั่ง',
      'game-readiness-unconfirmed': 'ปลด Save Mode แล้ว แต่หน้าเกมยังไม่พร้อม',
      'dashboard-maintenance-cleanup-timeout': 'รอการดูแลบัญชีเดิมนานเกินไป',
      'save-mode-restore-not-confirmed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
      'save-mode-restore-failed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
    };
    const accessEvidence = accessState.evidence;
    const summarizeAccessEvidence = (evidence) => evidence ? `saver ${evidence.screenSaver === true ? 'เปิด' : evidence.screenSaver === false ? 'ปิด' : 'ไม่ทราบ'}, selector ${evidence.selectorVisible ? 'เปิด' : 'ปิด'}, HUD/พิกัด ${evidence.locationReady ? 'พร้อม' : 'ไม่พร้อม'}, Auto ${evidence.autoControlVisible ? 'เห็น' : 'ไม่เห็น'}, scene ${evidence.liveSceneAvailable ? 'พบ' : 'ไม่พบ'}, socket ${evidence.socketReadyState === 1 ? 'เปิด' : 'ยังไม่ยืนยัน'}` : 'ไม่มีข้อมูล';
    const accessEvidenceText = accessEvidence ? accessEvidence.before
      ? `ก่อนปลด: ${summarizeAccessEvidence(accessEvidence.before)} · ล่าสุด: ${summarizeAccessEvidence(accessEvidence.latest || accessEvidence)}`
      : `อ่านล่าสุด: ${summarizeAccessEvidence(accessEvidence)}` : '';
    const accessRestoreText = accessEvidence?.saverRestoredAfterFailure ? 'คืน Save Mode หลังคำสั่งไม่ผ่าน' : accessEvidence?.saverRestoreFailed ? 'คืน Save Mode ไม่สำเร็จ' : '';
    autoStatus.textContent = accessState.phase === 'error' ? `เข้าเกมเพื่อสั่งงานไม่สำเร็จ: ${accessErrors[accessState.error] || accessState.error || 'ไม่ทราบสาเหตุ'}${accessRestoreText ? ` · ${accessRestoreText}` : ''}${accessEvidenceText ? ` · ${accessEvidenceText}` : ''}`
      : accessState.phase === 'unlocking' ? 'กำลังปลด Save Mode เพื่อสั่งงาน…'
        : accessState.phase === 'preparing' ? 'กำลังรอหยุดงานดูแลบัญชีก่อน…'
          : accessState.phase === 'restoring-save-mode' ? 'กำลังคืน Save Mode…'
            : dashboardAutoInFlight.has(profile.id) ? 'กำลังบันทึก…'
      : autoError ? autoError
        : autoControl.phase === 'ERROR' ? `ตรวจ Auto ไม่สำเร็จ: ${autoControl.error || 'ไม่ทราบสาเหตุ'}`
          : autoControl.phase === 'WAITING_FOR_GAME' ? `รอเกมพร้อม · ต้องการ${autoDesired ? 'เปิด' : 'ปิด'} / ขณะนี้${observedAuto}`
            : `${autoControl.phase === 'SYNCED' ? 'ตรงกับสวิตช์' : 'กำลังปรับ'} · ต้องการ${autoDesired ? 'เปิด' : 'ปิด'} / ขณะนี้${observedAuto}`;
    if (autoError || autoControl.phase === 'ERROR' || accessState.phase === 'error') autoStatus.classList.add('error');
    autoRow.append(autoStatus); card.append(autoRow);
    const worldBossState = snapshot.worldBoss || {};
    const worldBossStatus = document.createElement('p'); worldBossStatus.className = 'dashboard-world-boss-status'; worldBossStatus.dataset.dashboardKey = 'world-boss-status';
    const worldBossError = dashboardWorldBossErrorByAccount.get(profile.id);
    const worldBossPhases = { OFF: 'ปิด', CHECKING: 'กำลังตรวจสอบ', WAITING_FOR_EVENT: 'รอ World Boss', WAITING_FOR_QUOTA: 'รอโควตา',
      WAITING_FOR_EXIT_CONTROL: 'รอปุ่มออกจากห้องบอส', WAITING_FOR_EXIT: 'กำลังยืนยันการออกจากห้องบอส',
      WAITING_FOR_FARM_POINT: 'รอจุดฟาร์มที่พร้อม', PREPARING: 'กำลังเตรียม',
      CONFIGURING: 'กำลังตั้งค่าก่อนเข้า', ENTERING: 'กำลังเข้า World Boss', FIGHTING: 'กำลังต่อสู้', QUALIFYING: 'กำลังยืนยันสิทธิ์รับรางวัล',
      REVIVING: 'กำลังฟื้น', EXITING: 'กำลังออกจากห้อง', RETURNING: 'กำลังกลับจุดฟาร์ม', COMPLETE: 'กลับจุดฟาร์มแล้ว', ERROR: 'เกิดข้อผิดพลาด' };
    const worldBossPhase = worldBossPhases[worldBossState.phase] || worldBossState.phase || (worldBossConfig.enabled ? 'กำลังตรวจสอบ' : 'ปิด');
    worldBossStatus.textContent = worldBossError || `World Boss: ${worldBossPhase}`;
    if (worldBossError || worldBossState.phase === 'ERROR') worldBossStatus.classList.add('error');
    card.append(worldBossStatus);
    const presets = snapshot.farmPresets || [];
    const farmControls = document.createElement('div'); farmControls.className = 'dashboard-farm-controls'; farmControls.dataset.dashboardKey = 'farm-controls';
    const presetSelect = document.createElement('select'); presetSelect.dataset.dashboardKey = 'farm-preset-select'; presetSelect.setAttribute('aria-label', `เลือก Farm Point ของ ${title.textContent}`);
    const placeholder = document.createElement('option'); placeholder.dataset.dashboardKey = 'preset-placeholder'; placeholder.value = ''; placeholder.textContent = presets.length ? 'เลือก Farm Point' : 'ไม่มี Farm Point preset'; presetSelect.append(placeholder);
    for (const preset of presets) { const option = document.createElement('option'); option.dataset.dashboardKey = `preset-${preset.id}`; option.value = preset.id; option.textContent = preset.name; presetSelect.append(option); }
    const rememberedPreset = dashboardSelectedFarmPresetByAccount.has(profile.id)
      ? dashboardSelectedFarmPresetByAccount.get(profile.id) : snapshot.dashboardFarmPresetId || '';
    if (rememberedPreset && presets.some((item) => item.id === rememberedPreset)) presetSelect.value = rememberedPreset;
    const farmButton = document.createElement('button'); farmButton.type = 'button'; farmButton.dataset.dashboardKey = 'farm-command-button';
    farmButton.className = 'text-action';
    farmButton.textContent = dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังเดิน…' : 'เดินไปฟาร์ม';
    farmButton.setAttribute('aria-label', dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังเริ่มเดินไปฟาร์ม' : 'สั่งเดินไปฟาร์ม');
    farmButton.title = farmButton.getAttribute('aria-label');
    farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
    farmButton.title = presetSelect.value ? 'เริ่ม Auto Farm กลับไปยัง Preset นี้' : presets.length ? 'เลือก Farm Point preset ก่อน' : 'ยังไม่มี Farm Point preset';
    presetSelect.addEventListener('change', () => {
      dashboardSelectedFarmPresetByAccount.set(profile.id, presetSelect.value);
      dashboardFarmPresetSaveErrorByAccount.delete(profile.id);
      farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
      farmButton.title = presetSelect.value ? 'เริ่ม Auto Farm กลับไปยัง Preset นี้' : presets.length ? 'เลือก Farm Point preset ก่อน' : 'ยังไม่มี Farm Point preset';
      void saveDashboardFarmPresetSelection(profile.id, presetSelect.value);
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
      DEATH_DETECTED: 'ตรวจพบการเสียชีวิต', RETURNING_TO_TOWN: 'กำลังกลับเมืองเพื่อเกิดใหม่',
      WAITING_FOR_TOWN_REVIVE: 'รอคำสั่งเกิดใหม่ที่เมือง', WAITING_FOR_REVIVE_READBACK: 'รอยืนยันว่าฟื้นแล้ว',
      WAITING_FOR_TOWN_MAP: 'รออ่านตำแหน่งหลังกลับเมือง', WAITING_FOR_LIFE_STATE: 'รอสถานะตัวละครจากเกม',
      WAITING_FOR_GAME_RETURN: 'รอเกมเดินทางกลับจุดฟาร์ม',
      VERIFYING_ARRIVAL: 'กำลังตรวจสอบตำแหน่ง', AT_FARM: 'ถึงจุดฟาร์มแล้ว · Auto Farm ทำงานอยู่',
      AT_FARM_CHANNEL_MISMATCH: 'ถึงจุดฟาร์มแล้ว แต่ Channel ไม่ตรง', WAITING_FOR_LOCATION: 'รออ่านตำแหน่งจากเกม',
      ERROR: `กลับจุดฟาร์มไม่สำเร็จ: ${liveFarm.error || 'unknown'}`,
    };
    const farmCommandMessage = dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังตรวจสอบและเริ่มคำสั่ง…'
      : commandStatus?.error ? commandStatus.error
        : liveFarm.phase === 'ERROR' ? `กลับจุดฟาร์มไม่สำเร็จ: ${dashboardFarmErrorLabels[liveFarm.error] || liveFarm.error || 'ไม่ทราบสาเหตุ'}`
          : liveFarm.enabled ? (farmPhases[liveFarm.phase] || 'Auto Farm กำลังทำงาน')
            : commandStatus?.message || '';
    const presetSaveError = dashboardFarmPresetSaveErrorByAccount.get(profile.id);
    farmCommandStatus.textContent = [presetSaveError ? `บันทึก Farm Point ที่เลือกไม่สำเร็จ: ${presetSaveError}` : '', farmCommandMessage].filter(Boolean).join(' · ');
    farmCommandStatus.hidden = !farmCommandStatus.textContent;
    if (presetSaveError || commandStatus?.error || liveFarm.phase === 'ERROR') farmCommandStatus.classList.add('error');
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
  syncAccountTabAutoStates();
  dashboardTotals.textContent = `บัญชี ${profiles.length} · คลัง ${storageAccounts ? `${storage.toLocaleString()} / ${storageMax.toLocaleString()} (${storageAccounts}/${profiles.length} อ่านได้)` : `— / ${storageMax.toLocaleString()}`} · กระเป๋า ${bagAccounts ? `${bag.toLocaleString()} / ${bagMax.toLocaleString()} ช่อง (${bagAccounts}/${profiles.length} อ่านได้)` : `— / ${bagMax.toLocaleString()} ช่อง`} · ตาย ${deathAccounts ? `${deaths} ครั้ง (${deathAccounts} บัญชี)` : 'ไม่ทราบ'}`;
}

function setDashboard(snapshot) {
  if (!snapshot?.accountId || !profiles.some((profile) => profile.id === snapshot.accountId)) return;
  const previous = dashboardByAccount.get(snapshot.accountId) || {};
  dashboardByAccount.set(snapshot.accountId, { ...previous, ...snapshot,
    autoFarm: snapshot.autoFarm ?? previous.autoFarm,
    gameAuto: snapshot.gameAuto ? { ...(previous.gameAuto || {}), ...snapshot.gameAuto } : previous.gameAuto,
    worldBossConfig: snapshot.worldBossConfig ?? previous.worldBossConfig,
    worldBoss: snapshot.worldBoss ? { ...(previous.worldBoss || {}), ...snapshot.worldBoss } : previous.worldBoss });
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

async function setDashboardWorldBoss(accountId, enabled) {
  if (!accountId || !api) return;
  const requestVersion = (dashboardWorldBossRequestByAccount.get(accountId) || 0) + 1;
  dashboardWorldBossRequestByAccount.set(accountId, requestVersion);
  dashboardWorldBossDesiredByAccount.set(accountId, enabled === true);
  dashboardWorldBossErrorByAccount.delete(accountId);
  dashboardWorldBossInFlight.add(accountId);
  renderDashboard();
  try {
    const result = await api.setWorldBoss(accountId, enabled === true);
    if (dashboardWorldBossRequestByAccount.get(accountId) !== requestVersion) return;
    if (!result?.success) throw new Error(result?.message || (result?.reason === 'world-boss-preference-save-failed'
      ? 'บันทึกการตั้งค่า World Boss ไม่สำเร็จ' : `ตั้งค่า World Boss ไม่สำเร็จ (${result?.reason || 'unknown'})`));
    const current = dashboardByAccount.get(accountId) || { accountId };
    setDashboard({ ...current, worldBossConfig: result.worldBossConfig, worldBoss: result.worldBoss });
  } catch (error) {
    if (dashboardWorldBossRequestByAccount.get(accountId) === requestVersion) {
      dashboardWorldBossDesiredByAccount.delete(accountId);
      dashboardWorldBossErrorByAccount.set(accountId, error.message || 'ตั้งค่า World Boss ไม่สำเร็จ');
    }
  } finally {
    if (dashboardWorldBossRequestByAccount.get(accountId) === requestVersion) {
      dashboardWorldBossInFlight.delete(accountId);
      dashboardWorldBossDesiredByAccount.delete(accountId);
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
  'save-mode-unlock-not-stable': 'Save Mode ยังไม่ปิดค้าง จึงยกเลิกคำสั่ง',
  'save-mode-reentered': 'Save Mode กลับมาเปิดระหว่างตรวจสอบ จึงยกเลิกคำสั่ง',
  'game-readiness-unconfirmed': 'ปลด Save Mode แล้ว แต่หน้าเกมยังไม่พร้อม',
  'dashboard-maintenance-cleanup-timeout': 'รอการดูแลบัญชีเดิมนานเกินไป',
  'save-mode-restore-not-confirmed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
  'save-mode-restore-failed': 'คืนสถานะ Save Mode ไม่สำเร็จ',
  'dashboard-maintenance-active': 'บัญชีนี้กำลังปรับ Save Mode หรืออ่านคลัง',
  'buff-controller-active': 'กรุณาหยุดระบบบัพของบัญชีนี้ก่อน',
  'auto-farm-stopping': 'กำลังหยุด Auto Farm กรุณาลองอีกครั้ง',
  'dashboard-command-in-progress': 'กำลังเริ่มคำสั่งของบัญชีนี้อยู่',
  'farm-point-not-saved': 'ไม่พบจุดฟาร์มใน Preset นี้',
  'town-revive-unavailable': 'ไม่มีคำสั่งที่ยืนยันได้ว่าจะเกิดใหม่ที่เมือง',
  'town-revive-control-unavailable': 'ไม่พบปุ่มกลับเมืองที่ใช้งานได้',
  'town-revive-readback-timeout': 'ยังยืนยันการกลับเมืองและฟื้นคืนชีพไม่ได้ จึงหยุดการเดินทาง',
  'character-life-state-unavailable': 'อ่านสถานะการมีชีวิตของตัวละครไม่ได้ จึงหยุดการเดินทาง',
  'game-page-unavailable': 'หน้าเกมของบัญชีนี้ยังไม่พร้อม',
  'bridge-unavailable': 'Game Bridge ของบัญชีนี้ยังไม่พร้อม',
};

const dashboardFarmMeterResetErrorLabels = {
  'unauthorized-dashboard-command': 'คำสั่งมาจากหน้าต่างที่ไม่อนุญาต',
  'account-unavailable': 'ไม่พบบัญชีนี้',
  'game-page-not-ready': 'หน้าเกมยังไม่พร้อม',
  'farm-meter-unavailable': 'ไม่พบมิเตอร์ที่รีเซ็ตได้',
  'farm-meter-reset-unavailable': 'ไม่พบปุ่มรีเซ็ตมิเตอร์ในหน้าเกม',
  'farm-meter-reset-readback-failed': 'รีเซ็ตแล้วแต่ยืนยันค่าเวลาไม่ได้',
  'farm-meter-reset-in-progress': 'กำลังรีเซ็ตมิเตอร์นี้อยู่',
};

async function saveDashboardFarmPresetSelection(accountId, presetId) {
  const requestVersion = (dashboardFarmPresetSaveRequestByAccount.get(accountId) || 0) + 1;
  dashboardFarmPresetSaveRequestByAccount.set(accountId, requestVersion);
  try {
    const result = await api.saveDashboardFarmPreset(accountId, presetId);
    if (dashboardFarmPresetSaveRequestByAccount.get(accountId) !== requestVersion) return;
    if (!result?.success) throw new Error(result?.message || dashboardFarmErrorLabels[result?.reason] || 'บันทึกการเลือกไม่สำเร็จ');
    dashboardFarmPresetSaveErrorByAccount.delete(accountId);
  } catch (error) {
    if (dashboardFarmPresetSaveRequestByAccount.get(accountId) !== requestVersion) return;
    dashboardFarmPresetSaveErrorByAccount.set(accountId, error.message || 'บันทึกการเลือกไม่สำเร็จ');
  }
  renderDashboard();
}

async function commandDashboardFarm(accountId, presetId, source = '') {
  if (!accountId || !presetId || dashboardFarmCommandInFlight.has(accountId)) return;
  dashboardFarmCommandInFlight.add(accountId);
  dashboardFarmCommandByAccount.set(accountId, { message: '' });
  renderDashboard();
  try {
    const result = await api.commandDashboardFarm(accountId, presetId, source);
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

async function performDashboardFarmMeterReset(accountId) {
  try {
    const result = await api.resetDashboardFarmMeter(accountId);
    if (!result?.success) throw new Error(dashboardFarmMeterResetErrorLabels[result?.reason] || `รีเซ็ตไม่สำเร็จ (${result?.reason || 'unknown'})`);
    dashboardFarmMeterResetStateByAccount.set(accountId, { message: 'รีเซ็ตแล้ว' });
  } catch (error) {
    dashboardFarmMeterResetStateByAccount.set(accountId, { message: error.message || 'รีเซ็ตมิเตอร์ไม่สำเร็จ', error: true });
  } finally {
    dashboardFarmMeterResetInFlight.delete(accountId);
    renderDashboard();
  }
}

function resetDashboardFarmMeter(accountId) {
  if (!accountId || dashboardFarmMeterResetInFlight.has(accountId) || dashboardFarmMeterResetAllInFlight || !api) return;
  dashboardFarmMeterResetInFlight.add(accountId);
  dashboardFarmMeterResetStateByAccount.set(accountId, { message: '' });
  renderDashboard();
  void performDashboardFarmMeterReset(accountId);
}

async function resetAllDashboardFarmMeters() {
  if (!api || dashboardFarmMeterResetAllInFlight || !profiles.length || dashboardFarmMeterResetInFlight.size) return;
  const accountIds = profiles.map((profile) => profile.id);
  dashboardFarmMeterResetAllInFlight = true;
  for (const accountId of accountIds) {
    dashboardFarmMeterResetInFlight.add(accountId);
    dashboardFarmMeterResetStateByAccount.set(accountId, { message: '' });
  }
  renderDashboard();
  await Promise.all(accountIds.map((accountId) => performDashboardFarmMeterReset(accountId)));
  dashboardFarmMeterResetAllInFlight = false;
  renderDashboard();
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
  for (const id of dashboardDetailsStateByAccount.keys()) if (!ids.has(id)) dashboardDetailsStateByAccount.delete(id);
  for (const id of dashboardMaintenanceByAccount.keys()) if (!ids.has(id)) dashboardMaintenanceByAccount.delete(id);
  for (const id of dashboardSelectedFarmPresetByAccount.keys()) if (!ids.has(id)) dashboardSelectedFarmPresetByAccount.delete(id);
  for (const id of dashboardFarmPresetSaveRequestByAccount.keys()) if (!ids.has(id)) dashboardFarmPresetSaveRequestByAccount.delete(id);
  for (const id of dashboardFarmPresetSaveErrorByAccount.keys()) if (!ids.has(id)) dashboardFarmPresetSaveErrorByAccount.delete(id);
  for (const id of dashboardFarmCommandByAccount.keys()) if (!ids.has(id)) dashboardFarmCommandByAccount.delete(id);
  for (const id of dashboardFarmCommandInFlight) if (!ids.has(id)) dashboardFarmCommandInFlight.delete(id);
  for (const id of dashboardFarmMeterResetStateByAccount.keys()) if (!ids.has(id)) dashboardFarmMeterResetStateByAccount.delete(id);
  for (const id of dashboardFarmMeterResetInFlight) if (!ids.has(id)) dashboardFarmMeterResetInFlight.delete(id);
  for (const id of dashboardAutoDesiredByAccount.keys()) if (!ids.has(id)) dashboardAutoDesiredByAccount.delete(id);
  for (const id of dashboardAutoRequestByAccount.keys()) if (!ids.has(id)) dashboardAutoRequestByAccount.delete(id);
  for (const id of dashboardAutoInFlight) if (!ids.has(id)) dashboardAutoInFlight.delete(id);
  for (const id of dashboardAutoErrorByAccount.keys()) if (!ids.has(id)) dashboardAutoErrorByAccount.delete(id);
  for (const id of dashboardWorldBossDesiredByAccount.keys()) if (!ids.has(id)) dashboardWorldBossDesiredByAccount.delete(id);
  for (const id of dashboardWorldBossRequestByAccount.keys()) if (!ids.has(id)) dashboardWorldBossRequestByAccount.delete(id);
  for (const id of dashboardWorldBossInFlight) if (!ids.has(id)) dashboardWorldBossInFlight.delete(id);
  for (const id of dashboardWorldBossErrorByAccount.keys()) if (!ids.has(id)) dashboardWorldBossErrorByAccount.delete(id);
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
  renderDashboard();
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
  document.getElementById('dashboard-farm-meter-reset-all').addEventListener('click', () => { void resetAllDashboardFarmMeters(); });
  document.getElementById('pk-list-open').addEventListener('click', () => api.openPkList());
  document.getElementById('pk-list-open-dashboard').addEventListener('click', () => api.openPkList());
  const updateButton = document.getElementById('check-update-dashboard');
  api.getAppVersion().then((version) => { updateButton.title = `ตรวจสอบอัปเดต (ปัจจุบัน ${version})`; updateButton.textContent = `อัปเดต v${version}`; }).catch(() => {});
  updateButton.addEventListener('click', async () => {
    updateButton.disabled = true;
    try { await api.checkForUpdate(); } finally { updateButton.disabled = false; }
  });
  document.getElementById('telegram-settings-open').addEventListener('click', openTelegramSettings);
  document.getElementById('telegram-settings-open-dashboard').addEventListener('click', openTelegramSettings);
  document.getElementById('farm-shortcuts-open').addEventListener('click', openFarmShortcuts);
  document.getElementById('farm-shortcuts-open-dashboard').addEventListener('click', openFarmShortcuts);
  document.getElementById('farm-shortcuts-close').addEventListener('click', closeFarmShortcuts);
  farmShortcutsDialog.addEventListener('cancel', () => { farmShortcutCapture = null; api.setRendererOverlay(false); requestLayout(); });
  farmShortcutsDialog.addEventListener('click', (event) => { if (event.target === farmShortcutsDialog) closeFarmShortcuts(); });
  document.getElementById('telegram-settings-close').addEventListener('click', closeTelegramSettings);
  telegramDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  telegramDialog.addEventListener('click', (event) => { if (event.target === telegramDialog) closeTelegramSettings(); });
  document.getElementById('telegram-settings-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const token = document.getElementById('telegram-bot-token').value.trim();
    const result = await api.saveTelegramSettings({
      ...(token ? { botToken: token } : {}), chatId: document.getElementById('telegram-chat-id').value,
      inventoryFull: document.getElementById('telegram-inventory-full').checked,
      characterDeath: document.getElementById('telegram-character-death').checked,
    });
    setTelegramStatus(result?.success ? 'บันทึกการตั้งค่าแล้ว' : result?.message || 'บันทึกไม่สำเร็จ', !result?.success);
    if (result?.success) { document.getElementById('telegram-bot-token').value = ''; }
  });
  document.getElementById('telegram-test').addEventListener('click', async () => {
    const token = document.getElementById('telegram-bot-token').value.trim();
    const saved = await api.saveTelegramSettings({
      ...(token ? { botToken: token } : {}), chatId: document.getElementById('telegram-chat-id').value,
      inventoryFull: document.getElementById('telegram-inventory-full').checked,
      characterDeath: document.getElementById('telegram-character-death').checked,
    });
    if (!saved?.success) { setTelegramStatus(saved?.message || 'บันทึกไม่สำเร็จ', true); return; }
    document.getElementById('telegram-bot-token').value = '';
    const result = await api.testTelegram();
    setTelegramStatus(result?.message || 'ส่งข้อความไม่สำเร็จ', !result?.success);
  });
  api.on('accounts:list', renderAccounts);
  api.on('accounts:state', setAccountState);
  api.on('accounts:readiness', setAccountReadiness);
  api.on('accounts:entry-status', setAccountEntryStatus);
  api.on('accounts:info', setAccountInfo);
  api.on('accounts:buff-overlay', setBuffOverlay);
  api.on('accounts:dashboard', setDashboard);
  api.on('accounts:dashboard-maintenance', setDashboardMaintenance);
  api.on('accounts:layout-request', requestLayout);
  api.on('accounts:farm-shortcut', async ({ accountId, action, presetId } = {}) => {
    if (!accountId || accountId !== activeAccountId || !['previousChannel', 'nextChannel', 'toggleDash', 'openCharacter', 'toggleCanvas', 'commandPreset', 'savePoint', 'toggleScreenSaver'].includes(action)) return;
    if (action === 'commandPreset') {
      if (!presetId) return;
      await commandDashboardFarm(accountId, presetId, 'farm-shortcut');
      return;
    }
    const result = await api.runFarmShortcut(accountId, action);
    if (!result?.success) {
      const snapshot = dashboardByAccount.get(accountId) || {};
      dashboardFarmCommandByAccount.set(accountId, { error: `คีย์ลัด Farm ไม่สำเร็จ: ${result?.reason || 'ไม่ทราบสาเหตุ'}` });
      if (showingDashboard) renderDashboard();
      else if (snapshot.accountId) renderDashboard();
    }
  });
  api.on('telegram:status', (payload) => setTelegramStatus(payload?.message || '', true));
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

document.getElementById('show-dashboard-nav').addEventListener('click', () => { showingDashboard = true; void api?.activateAccount(null); api?.setDashboardMode(true, activeAccountId); renderPanel(); renderDashboard(); });
window.setInterval(renderDashboard, 3000);

window.setInterval(() => accountTabs.tickBuffOverlays(Date.now()), 1000);
