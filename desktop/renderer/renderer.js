import './style.css';
import { setIcon } from './icons.js';
import { createAccountTabs, classIconFor } from './account-tabs.js';
import { dashboardWarning } from './dashboard-warning.mjs';
import { createInventoryView } from './inventory-view.js';
import { createEquipmentView } from './equipment-view.js';
import { createSellView } from './sell-view.js';
import { createTriageView } from './triage-view.js';
import { createSetBuilderView } from './set-builder-view.js';
import { createStatsView } from './stats-view.js';
import { createJunkView } from './junk-view.js';
import { createMarketLogView } from './market-log-view.js';
import { createOpenSet } from './open-set.js';
import { createSettingsView } from './settings-view.js';

const api = window.lumivaraApp;
const addButton = document.getElementById('add-account');
const formError = document.getElementById('account-form-error');
const tabs = document.getElementById('account-tabs');
const accountCount = document.getElementById('account-count');
const emptyState = document.getElementById('empty-state');
const panel = document.getElementById('account-panel');
const panelName = document.getElementById('active-account-name');
const gameStrip = document.getElementById('game-strip');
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
// Same value as ACCOUNT_FARM_POINT_ID in desktop/farm-presets-store.cjs.
const ACCOUNT_FARM_POINT_ID = '__account__';

// Fills a Dashboard / strip farm selector: the account's own saved point first, then the shared presets.
function fillFarmPointSelect(select, snapshot, profileId, keyPrefix) {
  const presets = snapshot.farmPresets || [];
  const point = snapshot.farmPoint;
  const placeholder = document.createElement('option'); placeholder.dataset.dashboardKey = `${keyPrefix}placeholder`; placeholder.value = '';
  placeholder.textContent = presets.length || point ? 'เลือกจุดฟาร์ม' : 'ยังไม่มีจุดฟาร์ม'; select.append(placeholder);
  if (point) {
    const option = document.createElement('option'); option.dataset.dashboardKey = `${keyPrefix}account`; option.value = ACCOUNT_FARM_POINT_ID;
    option.textContent = `จุดของบัญชี · ${point.mapName} (${point.x}, ${point.y})`; select.append(option);
  }
  for (const preset of presets) { const option = document.createElement('option'); option.dataset.dashboardKey = `${keyPrefix}${preset.id}`; option.value = preset.id; option.textContent = preset.name; select.append(option); }
  const remembered = dashboardSelectedFarmPresetByAccount.has(profileId) ? dashboardSelectedFarmPresetByAccount.get(profileId) : snapshot.dashboardFarmPresetId || '';
  if (remembered === ACCOUNT_FARM_POINT_ID ? Boolean(point) : presets.some((item) => item.id === remembered)) select.value = remembered;
  select.title = select.selectedOptions[0]?.textContent || 'จุดฟาร์มที่เลือก';
  return { presets, point };
}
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
const dashboardPkDesiredByAccount = new Map();
const dashboardPkInFlight = new Set();
const dashboardPkErrorByAccount = new Map();
const DAILY_TASKS = [['quest', 'Quest', 'scroll', 'รับรางวัล Quest อัตโนมัติ'], ['daily', 'Daily', 'gift', 'รับรางวัลล็อกอินรายวันอัตโนมัติ'], ['arena', 'Arena', 'swords', 'ลง Arena อัตโนมัติจนตั๋ววันนี้หมด']];
const dailyTaskInFlight = new Set(); // `${accountId}:${kind}`
const playerDisplayInFlight = new Set();
const playerDisplayErrors = new Map(); // accountId -> message
const mailClaimInFlight = new Set();
const mailClaimErrors = new Map(); // accountId -> message
const channelMoveInFlight = new Map(); // accountId -> 'previousChannel' | 'nextChannel'
const channelMoveErrors = new Map(); // accountId -> message
const dailyTaskErrors = new Map(); // `${accountId}:${kind}` -> message
function dailyTaskText(state) {
  if (!state) return '';
  const time = state.doneAt ? new Date(state.doneAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
  if (state.status === 'done') return `✓ ${state.note || 'ทำแล้ว'}${time ? ` ${time}` : ''}`;
  if (state.status === 'error') return `⚠ ${state.note || 'ทำไม่สำเร็จ'}`;
  if (state.status === 'off') return 'ปิด';
  return state.note || 'รอคิว';
}
const dashboardCardNodes = new Map();
const dashboardDetailsStateByAccount = new Map();
const memoryByAccount = new Map();
const memoryTrimByAccount = new Map();
let memoryTotalMb = null;
let memoryTrimInFlight = false;
let memoryAutoTimer = 0;
const MEMORY_AUTO_KEY = 'lumivara.memoryTrimAutoMinutes';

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
  // The packaged app's CSP blocks setAttribute('style'), so copy inline styles through CSSOM (dev server allows both).
  for (const [name, value] of nextAttrs) {
    if (existing.getAttribute(name) === value) continue;
    if (name === 'style') existing.style.cssText = next.style.cssText;
    else existing.setAttribute(name, value);
  }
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
const accountTabs = createAccountTabs(tabs, selectAccount, (accountId) => {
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

// Online = the character is in the game now. The account switch alone is not enough: after an app start it stays on for
// accounts whose game page has not been opened yet. In-game samples come every 3 s, so 30 s allows for a few missed ones.
const ONLINE_SAMPLE_MS = 30_000;
const isOnline = (profile) => {
  const data = dashboardByAccount.get(profile.id)?.data;
  return !profile.gameOff && Boolean(data?.characterName) && !data.characterSelectorVisible && Date.now() - Date.parse(data.sampledAt) <= ONLINE_SAMPLE_MS;
};
const onlineProfiles = () => profiles.filter(isOnline);

const inventoryDialog = document.getElementById('inventory-dialog');
const inventoryStatus = document.getElementById('inventory-status');
const inventoryView = createInventoryView({
  api, root: inventoryDialog, getProfiles: onlineProfiles,
  setStatus: (message) => { inventoryStatus.textContent = message; },
});

const equipmentDialog = document.getElementById('equipment-dialog');
const equipmentView = createEquipmentView({ api, root: equipmentDialog, getProfiles: () => profiles });
async function openEquipment(accountId) {
  equipmentDialog.showModal();
  api.setRendererOverlay(true);
  await equipmentView.open(accountId);
}
function wireEquipment() {
  document.getElementById('equipment-open-dashboard').addEventListener('click', () => { void openEquipment(activeAccountId); });
  document.getElementById('equipment-close').addEventListener('click', () => equipmentDialog.close());
  equipmentDialog.addEventListener('cancel', (event) => { if (equipmentView.closeDetail()) event.preventDefault(); });
  equipmentDialog.addEventListener('close', () => { equipmentView.stop(); api.setRendererOverlay(false); requestLayout(); focusAccountGame(); });
  equipmentDialog.addEventListener('click', (event) => {
    if (event.target !== equipmentDialog) return;
    const box = equipmentDialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) equipmentDialog.close();
  });
}

const sellDialog = document.getElementById('sell-dialog');
const sellStatus = document.getElementById('sell-status');
const sellView = createSellView({ api, root: sellDialog, getProfiles: onlineProfiles, setStatus: (message) => { sellStatus.textContent = message; } });
const statsDialog = document.getElementById('stats-dialog');
const statsStatus = document.getElementById('stats-status');
const statsView = createStatsView({ api, root: statsDialog, setStatus: (message) => { statsStatus.textContent = message; } });
const junkDialog = document.getElementById('junk-dialog');
const junkStatus = document.getElementById('junk-status');
const junkView = createJunkView({ api, root: junkDialog, setStatus: (message) => { junkStatus.textContent = message; } });
async function openJunk() { junkDialog.showModal(); api.setRendererOverlay(true); await junkView.refresh(); }
function closeJunk() { if (junkDialog.open) junkDialog.close(); api?.setRendererOverlay(false); requestLayout(); }
const marketLogDialog = document.getElementById('market-log-dialog');
const marketLogStatus = document.getElementById('market-log-status');
const marketLogView = createMarketLogView({ api, root: marketLogDialog, setStatus: (message) => { marketLogStatus.textContent = message; } });
async function openMarketLog() { marketLogDialog.showModal(); api.setRendererOverlay(true); await marketLogView.refresh(); }
function closeMarketLog() { if (marketLogDialog.open) marketLogDialog.close(); api?.setRendererOverlay(false); requestLayout(); }
let statsRefreshTimer = null;
async function openStats() {
  statsDialog.showModal();
  api.setRendererOverlay(true);
  await statsView.refresh();
  window.clearInterval(statsRefreshTimer);
  statsRefreshTimer = window.setInterval(() => { if (statsDialog.open) void statsView.refresh(); }, 60_000);
}
function closeStats() {
  window.clearInterval(statsRefreshTimer); statsRefreshTimer = null;
  if (statsDialog.open) statsDialog.close();
  api?.setRendererOverlay(false);
  requestLayout();
}
async function openSell() {
  sellDialog.showModal();
  api.setRendererOverlay(true);
  await sellView.refresh();
}
function closeSell() {
  sellDialog.close();
  api?.setRendererOverlay(false);
  requestLayout();
}
const triageDialog = document.getElementById('triage-dialog');
const triageStatus = document.getElementById('triage-status');
const triageView = createTriageView({ api, root: triageDialog, getProfiles: onlineProfiles, setStatus: (message) => { triageStatus.textContent = message; } });
async function openTriage() { triageDialog.showModal(); api.setRendererOverlay(true); await triageView.refresh(); }
function closeTriage() { if (triageDialog.open) triageDialog.close(); api?.setRendererOverlay(false); requestLayout(); }

const setBuilderDialog = document.getElementById('set-builder-dialog');
const setBuilderStatus = document.getElementById('set-builder-status');
const setBuilderView = createSetBuilderView({ api, root: setBuilderDialog, getProfiles: onlineProfiles, setStatus: (message) => { setBuilderStatus.textContent = message; } });
async function openSetBuilder() { setBuilderDialog.showModal(); api.setRendererOverlay(true); await setBuilderView.refresh(); }
function closeSetBuilder() { if (setBuilderDialog.open) setBuilderDialog.close(); api?.setRendererOverlay(false); requestLayout(); }

async function openInventory() {
  inventoryDialog.showModal();
  api.setRendererOverlay(true);
  await inventoryView.refresh();
}

function closeInventory() {
  inventoryDialog.close();
  api?.setRendererOverlay(false);
  requestLayout();
}

const farmShortcutsDialog = document.getElementById('farm-shortcuts-dialog');
const farmShortcutRows = [
  ['previousChannel', 'Channel ก่อนหน้า'], ['nextChannel', 'Channel ถัดไป'], ['toggleDash', 'เปิด/ปิด Dash'],
  ['openCharacter', 'เปลี่ยนตัวละคร'], ['toggleCanvas', 'เปิด/ปิด Canvas render'], ['commandPreset', 'เดินไป Preset ที่เลือก'],
  ['savePoint', 'บันทึกจุดฟาร์มปัจจุบัน'], ['toggleScreenSaver', 'กด Screen Saver'], ['toggleGameAuto', 'เปิด/ปิด Auto'],
  ['togglePartySync', 'เปิด/ปิด Sync ปาร์ตี้ (คลิก+คีย์ตามตัวนี้)'], ['passiveSet1', 'ใช้ Passive Set 1 ของ Preset ที่ใช้อยู่'],
  ['passiveSet2', 'ใช้ Passive Set 2 ของ Preset ที่ใช้อยู่'], ['passiveSet3', 'ใช้ Passive Set 3 ของ Preset ที่ใช้อยู่'],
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

// Keys are named by physical position (event.code), so shortcuts work in any keyboard
// language (Thai, English, ...). Keep in sync with game-shortcuts-preload.cjs / renderer.js.
const SHORTCUT_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const SHORTCUT_CODE_NAMES = {
  BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/',
  Backslash: '\\', Backquote: '`', Minus: '-', Equal: '=', ArrowUp: 'Up', ArrowDown: 'Down',
  ArrowLeft: 'Left', ArrowRight: 'Right', NumpadAdd: 'NumAdd', NumpadSubtract: 'NumSub',
  NumpadMultiply: 'NumMul', NumpadDivide: 'NumDiv', NumpadDecimal: 'NumDot', NumpadEnter: 'NumEnter',
};
const shortcutToken = (code) => {
  const value = String(code || '');
  if (/^Control(Left|Right)$/.test(value)) return 'Ctrl';
  if (/^Alt(Left|Right)$/.test(value)) return 'Alt';
  if (/^Shift(Left|Right)$/.test(value)) return 'Shift';
  if (/^(Meta|OS)(Left|Right)$/.test(value)) return 'Meta';
  if (/^Key[A-Z]$/.test(value)) return value.slice(3);
  if (/^Digit[0-9]$/.test(value)) return value.slice(5);
  if (/^Numpad[0-9]$/.test(value)) return 'Num' + value.slice(6);
  return SHORTCUT_CODE_NAMES[value] || value;
};
const canonicalShortcut = (tokens) => {
  const unique = [...new Set(tokens.filter(Boolean))];
  const mods = SHORTCUT_MODIFIERS.filter((name) => unique.includes(name));
  const keys = unique.filter((name) => !SHORTCUT_MODIFIERS.includes(name)).sort();
  return [...mods, ...keys].join('+');
};
let farmShortcutCaptureHeld = new Set();
let farmShortcutCaptureSeen = [];
const finishFarmShortcutCapture = () => {
  const action = farmShortcutCapture;
  const tokens = farmShortcutCaptureSeen;
  farmShortcutCapture = null; farmShortcutCaptureHeld = new Set(); farmShortcutCaptureSeen = [];
  if (!action) return;
  const binding = canonicalShortcut(tokens);
  const parts = binding ? binding.split('+') : [];
  if (!parts.some((name) => !SHORTCUT_MODIFIERS.includes(name))) {
    setFarmShortcutStatus('ต้องมีปุ่มอื่นนอกจาก Ctrl / Alt / Shift อย่างน้อย 1 ปุ่ม', true); renderFarmShortcuts(); return;
  }
  if (parts.length > 3) { setFarmShortcutStatus('กดพร้อมกันได้ไม่เกิน 3 ปุ่ม', true); renderFarmShortcuts(); return; }
  void saveFarmShortcutBindings({ ...farmShortcutBindings, [action]: binding });
};
document.addEventListener('keydown', (event) => {
  if (!farmShortcutCapture || !farmShortcutsDialog.open) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (event.repeat) return;
  if (event.code === 'Escape' && !farmShortcutCaptureSeen.length) {
    const action = farmShortcutCapture; farmShortcutCapture = null;
    void saveFarmShortcutBindings({ ...farmShortcutBindings, [action]: '' }); return;
  }
  if (event.code === 'Escape') return;
  const token = shortcutToken(event.code);
  farmShortcutCaptureHeld.add(token);
  if (!farmShortcutCaptureSeen.includes(token)) farmShortcutCaptureSeen.push(token);
  const preview = canonicalShortcut(farmShortcutCaptureSeen);
  const button = document.querySelector(`[data-shortcut-action="${farmShortcutCapture}"]`);
  if (button) button.textContent = preview + '…';
}, true);
document.addEventListener('keyup', (event) => {
  if (!farmShortcutCapture || !farmShortcutsDialog.open || !farmShortcutCaptureSeen.length) return;
  event.preventDefault(); event.stopImmediatePropagation();
  // Save once the first key of the combination is released.
  finishFarmShortcutCapture();
}, true);

let profiles = [];
let activeAccountId = null;
let layoutFrame = 0;
let layoutTimer = 0;
let showingDashboard = true;

function showError(element, message) {
  element.textContent = message || '';
  element.hidden = !message;
}

function requestLayout() {
  cancelAnimationFrame(layoutFrame);
  clearTimeout(layoutTimer);
  const layout = () => {
    if (!api) return;
    const activeProfile = profiles.find((profile) => profile.id === activeAccountId);
    if (!activeProfile || activeProfile.gameOff || panel.hidden) {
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
  };
  // A minimized or covered window gets no animation frames, and opening the ticked accounts goes on meanwhile.
  if (document.hidden) layoutTimer = setTimeout(layout, 0); else layoutFrame = requestAnimationFrame(layout);
}

function focusAccountGame(accountId = activeAccountId) {
  requestAnimationFrame(() => {
    if (!api || accountId !== activeAccountId || showingDashboard || panel.hidden) return;
    void api.focusAccount(accountId);
  });
}

// After any action on the account page (buttons, toggles, picking from a list), keyboard focus goes back to the game so its
// keys work right away (user 2026-12-22). Typing fields keep focus, and so does anything that opened a dialog.
const isTypingField = (node) => Boolean(node && (node.isContentEditable || node instanceof HTMLTextAreaElement
  || (node instanceof HTMLInputElement && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'image'].includes(node.type))));
function returnFocusToGameAfterAction(target) {
  if (!(target instanceof Element) || target.closest('dialog') || isTypingField(target)) return;
  // A short wait lets a dialog that the button opens (some load data first) show up before deciding.
  window.setTimeout(() => {
    if (isTypingField(document.activeElement) || document.querySelector('dialog[open]')) return;
    focusAccountGame();
  }, 150);
}
panel.addEventListener('click', (event) => {
  const control = event.target instanceof Element ? event.target.closest('button, [role="button"], a[href], input[type="checkbox"], input[type="radio"]') : null;
  if (control && panel.contains(control)) returnFocusToGameAfterAction(control);
});
panel.addEventListener('change', (event) => {
  if (event.target instanceof HTMLSelectElement || event.target?.type === 'checkbox' || event.target?.type === 'radio') returnFocusToGameAfterAction(event.target);
});

function accountState(accountId) {
  if (profiles.find((profile) => profile.id === accountId)?.gameOff) return { state: 'off', label: 'ปิดเกมอยู่' };
  return stateByAccount.get(accountId) || { state: 'loading', label: 'กำลังเริ่ม' };
}

// ---- Sidebar mode: บัญชี / ปาร์ตี้ sync ----
let sidebarMode = localStorage.getItem('lumivara.sidebarMode') === 'party' ? 'party' : 'accounts';
let partySyncState = { members: [], leaderId: '', active: false, activeLeaderId: null, activeMembers: [] };
let partySyncMessage = '';
const partySyncReasons = {
  'no-open-party-accounts': 'ไม่มีบัญชีใน list ที่เปิดแท็บเกมอยู่',
  'party-sync-busy': 'กำลังเปิด/ปิดอยู่',
  'no-party-sync-leader': 'ยังไม่ได้เลือกตัวบังคับหลัก',
  'toggled-off': 'ปิดแล้ว',
};
function partySyncName(id) {
  const profile = profiles.find((item) => item.id === id);
  return profile ? (profile.characterName || profile.name) : '';
}
function renderPartySyncBar() {
  const bar = document.getElementById('party-sync-bar');
  bar.hidden = sidebarMode !== 'party';
  document.getElementById('sidebar-mode-accounts').setAttribute('aria-selected', String(sidebarMode === 'accounts'));
  document.getElementById('sidebar-mode-party').setAttribute('aria-selected', String(sidebarMode === 'party'));
  const toggle = document.getElementById('party-sync-toggle');
  toggle.dataset.active = String(partySyncState.active);
  toggle.textContent = partySyncState.active ? 'หยุด Sync' : 'เริ่ม Sync';
  const select = document.getElementById('party-sync-add');
  const options = [new Option('+ เพิ่มบัญชี…', '')];
  for (const profile of profiles) {
    if (!partySyncState.members.includes(profile.id)) options.push(new Option(profile.characterName || profile.name, profile.id));
  }
  select.replaceChildren(...options);
  select.disabled = options.length <= 1;
  const lanternBox = document.getElementById('lantern-boons-enabled');
  lanternBox.checked = partySyncState.lanternEnabled === true;
  const lanternRows = Object.values(partySyncState.lantern || {});
  document.getElementById('lantern-boons-status').textContent = !partySyncState.lanternEnabled ? ''
    : lanternRows.length ? lanternRows.map((row) => `${row.name}: ${row.inLantern ? 'อยู่ในดัน' : 'นอกดัน'} · เลือก ${row.count}${row.lastChoice ? ` (ล่าสุด ${row.lastChoice})` : ''}`).join(' | ')
      : 'รอเปิดแท็บเกมของบัญชีใน list';
  const status = document.getElementById('party-sync-status');
  const leaderName = partySyncName(partySyncState.active ? partySyncState.activeLeaderId : partySyncState.leaderId);
  status.textContent = partySyncState.active
    ? `กำลัง Sync · ตัวหลัก ${leaderName || '-'} · ตาม ${partySyncState.activeMembers.length} ตัว`
    : partySyncMessage || (leaderName ? `ตัวหลัก ${leaderName} · กดคีย์ลัด (ค่าเริ่มต้น Ctrl+B) ในเกมหรือปุ่มด้านบน` : 'กด 👑 เพื่อเลือกตัวบังคับหลัก');
}
async function savePartySync(next) {
  if (!api?.savePartySync) return;
  const result = await api.savePartySync(next);
  if (result?.success) partySyncState = result;
  renderTabs();
}
function setPartySyncState(state) {
  if (state && Array.isArray(state.members)) partySyncState = state;
  renderTabs();
}

// Game on/off switch of an account row. On also selects the account: entering the game needs it on screen.
const gameSwitchInFlight = new Set();
async function setAccountGameOpen(accountId, open) {
  if (!api?.setAccountGameOpen || gameSwitchInFlight.has(accountId)) return;
  showError(formError, '');
  gameSwitchInFlight.add(accountId);
  renderTabs();
  let changed = false;
  try {
    const result = await api.setAccountGameOpen(accountId, open);
    changed = result?.success === true;
    if (!changed) showError(formError, result?.message || 'เปลี่ยนสถานะเกมไม่สำเร็จ');
  } catch (error) {
    showError(formError, error.message || 'เปลี่ยนสถานะเกมไม่สำเร็จ');
  } finally { gameSwitchInFlight.delete(accountId); }
  if (changed) renderAccounts(profiles.map((profile) => (profile.id === accountId ? { ...profile, gameOff: !open } : profile)));
  else renderTabs();
  if (changed && open) selectAccount(accountId);
  else focusAccountGame();
}

// Collapsed sidebar (user 2026-12-22): avatar + small name only. It always lists every account, but leaves sidebarMode
// (and the party view sent to main) alone, because leaving party mode turns Party Sync off.
let sidebarCollapsed = localStorage.getItem('lumivara.sidebarCollapsed') === '1';
const sidebarToggle = document.getElementById('toggle-sidebar');
function applySidebarCollapsed() {
  document.querySelector('.app-shell').dataset.sidebar = sidebarCollapsed ? 'collapsed' : 'expanded';
  sidebarToggle.setAttribute('aria-expanded', String(!sidebarCollapsed));
  sidebarToggle.title = sidebarCollapsed ? 'ขยายแถบบัญชี' : 'ย่อแถบบัญชี';
  sidebarToggle.setAttribute('aria-label', sidebarToggle.title);
}
applySidebarCollapsed();
sidebarToggle.addEventListener('click', () => {
  sidebarCollapsed = !sidebarCollapsed;
  localStorage.setItem('lumivara.sidebarCollapsed', sidebarCollapsed ? '1' : '0');
  applySidebarCollapsed();
  renderTabs();
  requestLayout();
  focusAccountGame();
});

function renderTabs() {
  const partyMode = sidebarMode === 'party' && !sidebarCollapsed;
  const list = partyMode
    ? partySyncState.members.map((id) => profiles.find((profile) => profile.id === id)).filter(Boolean)
    : profiles;
  accountTabs.render(list, activeAccountId, accountState, infoByAccount, buffOverlayByAccount, partyMode ? {
    mode: 'party',
    leaderId: partySyncState.leaderId,
    activeIds: new Set(partySyncState.active ? [partySyncState.activeLeaderId, ...partySyncState.activeMembers] : []),
    onSetLeader: (leaderId) => { void savePartySync({ members: partySyncState.members, leaderId }); },
    onRemoveFromParty: (accountId) => {
      void savePartySync({ members: partySyncState.members.filter((id) => id !== accountId),
        leaderId: partySyncState.leaderId === accountId ? '' : partySyncState.leaderId });
    },
  } : { onReorder: reorderAccounts, isTicked: (accountId) => openSet?.has(accountId) === true, gameSwitching: gameSwitchInFlight, onToggleGame: (accountId, open) => { void setAccountGameOpen(accountId, open); } });
  syncAccountTabAutoStates();
  renderPartySyncBar();
  api?.setPartySyncView?.(sidebarMode === 'party');
}
document.getElementById('sidebar-mode-accounts').addEventListener('click', () => {
  sidebarMode = 'accounts'; localStorage.setItem('lumivara.sidebarMode', sidebarMode); renderTabs();
});
document.getElementById('sidebar-mode-party').addEventListener('click', () => {
  sidebarMode = 'party'; localStorage.setItem('lumivara.sidebarMode', sidebarMode); renderTabs();
});
document.getElementById('party-sync-add').addEventListener('change', (event) => {
  const id = event.target.value;
  if (!id) return;
  void savePartySync({ members: [...partySyncState.members, id], leaderId: partySyncState.leaderId });
});
const dungeonTicketInput = document.getElementById('dungeon-ticket-amount');
dungeonTicketInput.value = localStorage.getItem('lumivara.dungeonTicketAmount') || '1';
dungeonTicketInput.addEventListener('change', () => localStorage.setItem('lumivara.dungeonTicketAmount', dungeonTicketInput.value));
async function runDungeonSetup(restore) {
  if (!api?.runDungeonSetup) return;
  const buttons = [document.getElementById('dungeon-prepare'), document.getElementById('dungeon-restore')];
  const status = document.getElementById('dungeon-setup-status');
  buttons.forEach((button) => { button.disabled = true; });
  status.textContent = restore ? 'กำลังคืนค่าทีละตัว…' : 'กำลังเตรียมเข้าดันทีละตัว…';
  try {
    const result = await api.runDungeonSetup(restore, Number(dungeonTicketInput.value));
    if (!Array.isArray(result?.results)) { status.textContent = result?.reason || 'ตั้งค่าไม่สำเร็จ'; return; }
    // Only failures are listed; a fully successful run leaves the status empty.
    status.replaceChildren(...result.results.filter((row) => !row.success).map((row) => {
      const line = document.createElement('div');
      line.className = 'fail';
      line.textContent = `✗ ${row.name}: ${row.message}`;
      return line;
    }));
  } catch (error) {
    status.textContent = error?.message || 'ตั้งค่าไม่สำเร็จ';
  } finally { buttons.forEach((button) => { button.disabled = false; }); }
}
document.getElementById('lantern-boons-enabled').addEventListener('change', (event) => {
  void savePartySync({ members: partySyncState.members, leaderId: partySyncState.leaderId, lanternEnabled: event.target.checked });
});
const packetCaptureButton = document.getElementById('packet-capture-toggle');
let packetCaptureActive = false;
packetCaptureButton.addEventListener('click', async () => {
  if (!api?.packetCapture) return;
  const status = document.getElementById('packet-capture-status');
  packetCaptureButton.disabled = true;
  try {
    const result = await api.packetCapture(packetCaptureActive ? 'stop' : 'start');
    if (!result?.success) { status.textContent = result?.reason || 'ไม่สำเร็จ'; if (packetCaptureActive && !result?.active) packetCaptureActive = false; return; }
    packetCaptureActive = result.active === true;
    status.textContent = packetCaptureActive
      ? `กำลังดัก ${result.name || ''} · ทำ action ที่ต้องการ แล้วกดหยุด`
      : `บันทึกแล้ว · ${result.totals.packets} packet · action ${result.totals.actionPackets} · ${result.file}`;
  } catch (error) { status.textContent = error?.message || 'ไม่สำเร็จ'; }
  finally {
    packetCaptureButton.disabled = false;
    packetCaptureButton.textContent = packetCaptureActive ? 'หยุดดัก + บันทึก' : 'เริ่มดัก packet';
    packetCaptureButton.dataset.active = String(packetCaptureActive);
  }
});
document.getElementById('dungeon-prepare').addEventListener('click', () => { void runDungeonSetup(false); });
document.getElementById('dungeon-restore').addEventListener('click', () => { void runDungeonSetup(true); });
document.getElementById('party-sync-toggle').addEventListener('click', async () => {
  if (!api?.togglePartySync) return;
  const toggle = document.getElementById('party-sync-toggle');
  toggle.disabled = true;
  try {
    const result = await api.togglePartySync();
    if (result && Array.isArray(result.members)) partySyncState = { ...partySyncState, members: result.members, leaderId: result.leaderId,
      active: result.active, activeLeaderId: result.activeLeaderId, activeMembers: result.activeMembers,
      lanternEnabled: result.lanternEnabled === true, lantern: result.lantern || {} };
    partySyncMessage = result?.success ? '' : `เปิดไม่ได้ · ${partySyncReasons[result?.reason] || result?.reason || 'ไม่ทราบสาเหตุ'}`;
  } finally { toggle.disabled = false; renderTabs(); }
});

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
  if (profile) panelName.textContent = profile.characterName || profile.name;
  document.getElementById('game-off-notice').hidden = profile?.gameOff !== true;
  document.getElementById('game-off-open').disabled = gameSwitchInFlight.has(profile?.id);
  document.getElementById('reload-account').disabled = profile?.gameOff === true;
  renderGameStrip();
  requestLayout();
}

function parseGameAmount(value) {
  const match = typeof value === 'string' ? value.replace(/,/g, '').match(/(-?\d+(?:\.\d+)?)\s*([kmb])?/i) : null;
  if (!match) return NaN;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[match[2]?.toLowerCase()] || 1;
  return Number(match[1]) * scale;
}

function memoryLabel(accountId) {
  const mb = memoryByAccount.get(accountId);
  const trim = memoryTrimByAccount.get(accountId);
  const parts = [];
  if (Number.isFinite(mb)) parts.push(`${mb.toLocaleString()} MB`);
  if (trim && Number.isFinite(trim.freedMb)) {
    const time = new Date(trim.completedAt).toLocaleTimeString();
    parts.push(trim.freedMb > 0 ? `ลดล่าสุด −${trim.freedMb.toLocaleString()} MB (${time})` : `ลดล่าสุด ${time}: ไม่ลดลง`);
  }
  return parts.join(' · ');
}

async function refreshMemoryUsage() {
  if (!api?.getMemoryUsage) return;
  try {
    const usage = await api.getMemoryUsage();
    if (!usage) return;
    memoryTotalMb = usage.totalMb;
    memoryByAccount.clear();
    for (const item of usage.accounts || []) if (Number.isFinite(item.mb)) memoryByAccount.set(item.accountId, item.mb);
  } catch { /* keep last sample */ }
}

async function trimMemory() {
  const button = document.getElementById('trim-memory-dashboard');
  if (!api?.trimMemory || memoryTrimInFlight) return;
  memoryTrimInFlight = true;
  if (button) { button.disabled = true; button.textContent = 'กำลังลด RAM…'; }
  try {
    const result = await api.trimMemory(null);
    if (result && !result.error) {
      for (const item of result.accounts || []) memoryTrimByAccount.set(item.accountId, item);
      const freed = (result.totalBeforeMb || 0) - (result.totalAfterMb || 0);
      if (button) button.title = `ลดล่าสุด ${new Date().toLocaleTimeString()}: ${result.totalBeforeMb} → ${result.totalAfterMb} MB (${freed >= 0 ? '−' : '+'}${Math.abs(freed)} MB)`;
    } else if (button) button.title = `ลด RAM ไม่สำเร็จ: ${result?.error || 'ไม่ทราบสาเหตุ'}`;
    await refreshMemoryUsage();
  } finally {
    memoryTrimInFlight = false;
    if (button) { button.disabled = false; button.textContent = 'ลด RAM'; }
    renderDashboard();
  }
}

function scheduleMemoryAuto(minutes) {
  if (memoryAutoTimer) window.clearInterval(memoryAutoTimer);
  memoryAutoTimer = 0;
  if (minutes > 0) memoryAutoTimer = window.setInterval(() => { void trimMemory(); }, minutes * 60_000);
}

const oldMeterReadable = (text) => typeof text === 'string' && /\d/.test(text);
// 1,530 -> 1.53k, 1,230,000 -> 1.23m (under 1,000 stays a plain number)
function formatSilverShort(value) {
  const n = Math.round(Number(value) || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}m`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}k`;
  return String(n);
}
// Junk loot value per minute per character (last 10 min, else the day's average) (from the junk tracker), shown on each dashboard card.
let junkRates = {};
let junkRatesBusy = false;
const junkRowFor = (profile) => junkRates[String(profile?.characterName || '').toLowerCase()];
function junkPerMinText(profile) {
  const row = junkRowFor(profile);
  if (!row || row.perMin === null || (row.perMin === 0 && row.unpriced)) return '—';
  return Math.round(row.perMin).toLocaleString('en-US');
}
function junkTotalText(profile) {
  const row = junkRowFor(profile);
  if (!row || !Number.isFinite(row.value) || (row.value === 0 && row.unpriced)) return '—';
  return formatSilverShort(row.value);
}
// Own kills per minute since the first kill after the last reset (socket "defeat" events credited to this character).
function killsPerMinText(profile) {
  const row = junkRowFor(profile);
  return Number.isFinite(row?.killsPerMin) ? row.killsPerMin.toLocaleString('en-US') : '—';
}
function aspdMetric(data) {
  const aspd = data?.statusDerived?.find((row) => row.key.toLowerCase() === 'aspd');
  const aspdText = aspd?.value == null ? '' : String(aspd.value).trim();
  const aspdNumber = aspdText ? Number(aspdText) : NaN;
  return { aspd, aspdWarning: !Number.isFinite(aspdNumber) ? '' : aspdNumber === 193 ? ' good' : ' danger' };
}
async function refreshJunkRates() {
  if (!api?.getJunkRates || junkRatesBusy || document.hidden) return;
  junkRatesBusy = true;
  try {
    const rates = await api.getJunkRates();
    if (rates) { junkRates = rates; renderDashboard(); }
  } catch { /* the card keeps showing its last value */ } finally { junkRatesBusy = false; }
}
window.setInterval(() => { void refreshJunkRates(); }, 1_000);

function renderDashboard() {
  openSet?.render();
  const now = Date.now();
  let silverTotal = 0, silverAccounts = 0, storage = 0, storageMax = 0, storageAccounts = 0, bag = 0, bagMax = 0, bagAccounts = 0, deaths = 0, deathAccounts = 0;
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
    const silverAmount = Number.isFinite(parseGameAmount(accountInfo.silverFull)) ? parseGameAmount(accountInfo.silverFull) : parseGameAmount(accountInfo.silver);
    if (Number.isFinite(silverAmount)) { silverTotal += silverAmount; silverAccounts++; }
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
    // The page-load state can lag behind (e.g. stuck at "กำลังโหลด") while the game already reports live data,
    // so a fresh in-game sample counts as connected and the label is hidden.
    const inGame = Boolean(data?.characterName);
    const state = inGame ? { state: 'connected', label: '' } : accountState(profile.id);
    const identity = document.createElement('div'); identity.className = 'dashboard-identity'; identity.dataset.dashboardKey = 'identity';
    const portrait = document.createElement('span'); portrait.className = 'dashboard-portrait';
    const avatar = document.createElement('img'); avatar.alt = ''; if (profile.avatar) avatar.src = profile.avatar; avatar.hidden = !profile.avatar;
    const classIcon = document.createElement('span'); classIcon.className = 'dashboard-class-icon'; classIcon.textContent = classIconFor(profile.className); classIcon.setAttribute('aria-hidden', 'true');
    const dot = document.createElement('span'); dot.className = `dashboard-state-dot ${state.state || 'loading'}`; dot.setAttribute('aria-hidden', 'true');
    portrait.append(avatar, classIcon, dot);
    portrait.setAttribute('role', 'button'); portrait.tabIndex = 0; portrait.dataset.dashboardKey = 'portrait';
    portrait.title = `เปิดเกมบัญชี ${profile.characterName || profile.name}`; portrait.setAttribute('aria-label', portrait.title);
    portrait.addEventListener('click', () => selectAccount(profile.id));
    portrait.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectAccount(profile.id); } });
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
    status.hidden = inGame;
    heading.append(title);
    // Farm time badge (junk session clock: starts at the first junk received, restarts with the farm meter reset), before the Premium badge.
    const junkRow = junkRates[String(profile.characterName || '').toLowerCase()];
    {
      const farmSec = Number.isFinite(junkRow?.elapsedSec) ? junkRow.elapsedSec : 0;
      const farmBadge = document.createElement('span'); farmBadge.dataset.dashboardKey = 'farm-time-badge'; farmBadge.className = 'dashboard-farm-badge';
      const two = (n) => String(n).padStart(2, '0');
      farmBadge.textContent = farmSec >= 3600
        ? `Farm ${Math.floor(farmSec / 3600)}:${two(Math.floor((farmSec % 3600) / 60))}:${two(farmSec % 60)}`
        : `Farm ${Math.floor(farmSec / 60)}:${two(farmSec % 60)}`;
      farmBadge.title = junkRow?.started ? 'เวลาฟาร์ม นับตั้งแต่ได้ขยะชิ้นแรก (นาที:วินาที)' : 'รอได้ขยะชิ้นแรกถึงจะเริ่มนับเวลา';
      heading.append(farmBadge);
    }
    const premiumHours = data?.premiumHours;
    if (Number.isFinite(premiumHours) || data?.premiumText) {
      const premium = document.createElement('span'); premium.dataset.dashboardKey = 'premium';
      const tone = !Number.isFinite(premiumHours) ? '' : premiumHours >= 240 ? ' good' : premiumHours >= 72 ? ' warning' : ' danger';
      premium.className = `dashboard-premium${tone}`;
      if (Number.isFinite(premiumHours)) {
        const days = Math.floor(premiumHours / 24), hours = Math.floor(premiumHours % 24);
        premium.textContent = `👑 ${[days ? `${days} วัน` : '', hours || !days ? `${hours} ชม.` : ''].filter(Boolean).join(' ')}`;
      } else premium.textContent = `👑 ${data.premiumText}`;
      premium.title = `Premium เหลือ ${data.premiumText || premium.textContent}`;
      heading.append(premium);
    }
    heading.append(status); card.append(heading);
    const metrics = document.createElement('div'); metrics.className = 'dashboard-metrics'; metrics.dataset.dashboardKey = 'metrics';
    const storageMaxValue = Number.isFinite(data?.storageMax) && data.storageMax > 0 ? data.storageMax : 600;
    const bagMaxValue = Number.isFinite(data?.bagMax) && data.bagMax > 0 ? data.bagMax : 300;
    const { aspd, aspdWarning } = aspdMetric(data);
    const silverRateNumber = parseGameAmount(data?.farmMeter?.silverRate);
    const killsRateNumber = parseGameAmount(data?.farmMeter?.killsRate);
    const values = [
      ['คลัง', `${Number.isFinite(data?.storage) ? data.storage.toLocaleString() : '—'} / ${storageMaxValue.toLocaleString()}`, dashboardWarning(Number.isFinite(data?.storage) && data.storageMax > 0 ? data.storage / data.storageMax * 100 : null)],
      ['น้ำหนัก', data && Number.isFinite(data.weight) ? `${data.weight}%` : 'ไม่ทราบ', dashboardWarning(data && Number.isFinite(data.weight) ? data.weight : null)],
      ['กระเป๋า', `${Number.isFinite(data?.bagCount) ? data.bagCount.toLocaleString() : '—'} / ${bagMaxValue.toLocaleString()}`, dashboardWarning(Number.isFinite(data?.bagCount) && data.bagMax > 0 ? data.bagCount / data.bagMax * 100 : null)],
      // The game's own meter wins whenever it can be read; the junk calculation only fills the slot when it cannot.
      oldMeterReadable(data?.farmMeter?.silverRate)
        ? ['Silver/นาที', data.farmMeter.silverRate, silverRateNumber >= 4900 ? ' good' : '']
        : ['ขยะ/นาที', junkPerMinText(profile), ''],
      oldMeterReadable(data?.farmMeter?.killsRate)
        ? ['กำจัด/นาที', data.farmMeter.killsRate, killsRateNumber >= 110 ? ' good' : '']
        : ['ขยะรวม', junkTotalText(profile), ''],
      ['ASPD', aspd?.value || '—', aspdWarning],
    ];
    for (const [metricIndex, [label, value, warningClass]] of values.entries()) { const item = document.createElement('div'); item.className = `dashboard-metric${warningClass}`; item.dataset.dashboardKey = `metric-${metricIndex}`; const small = document.createElement('span'); small.textContent = label; const strong = document.createElement('strong'); strong.textContent = value; item.title = `${label}: ${value}`; item.append(small, strong); metrics.append(item); }
    card.append(metrics);
    const farmMeter = data?.farmMeter;
    const farmMeterResetBusy = dashboardFarmMeterResetInFlight.has(profile.id);
    const farmMeterResetButton = document.createElement('button'); farmMeterResetButton.type = 'button'; farmMeterResetButton.className = 'dashboard-action'; farmMeterResetButton.dataset.dashboardKey = 'farm-meter-reset-button';
    if (farmMeterResetBusy) farmMeterResetButton.textContent = '…'; else setIcon(farmMeterResetButton, 'refresh');
    farmMeterResetButton.title = farmMeterResetBusy ? 'กำลังรีเซ็ตวัดการฟาร์ม…' : 'รีเซ็ตวัดการฟาร์ม';
    farmMeterResetButton.disabled = farmMeterResetBusy || dashboardFarmMeterResetAllInFlight || !api;
    farmMeterResetButton.setAttribute('aria-label', `รีเซ็ตวัดการฟาร์มของ ${profile.characterName || profile.name}`);
    farmMeterResetButton.addEventListener('click', () => { void resetDashboardFarmMeter(profile.id); });
    const farmMeterResetResult = dashboardFarmMeterResetStateByAccount.get(profile.id);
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
    farmSection.append(farmMetrics);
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
    statusSection.append(statusGrid);
    const locationText = (point) => {
      if (!point || typeof point.mapName !== 'string' || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return 'ไม่ทราบ';
      const channel = Number.isSafeInteger(point.channel) && point.channel > 0
        ? ` · ${point.channelType === 'pk' ? 'PK ' : ''}CH ${point.channel}` : ' · CH ไม่ทราบ';
      return `${point.mapName} (${point.x}, ${point.y})${channel}`;
    };
    const currentLocation = data?.location;
    const observedLife = data?.lifeState === 'dead' || data?.dead === true ? 'dead'
      : data?.lifeState === 'alive' || Number.isFinite(data?.hp) && data.hp > 0 ? 'alive' : 'unknown';
    const place = document.createElement('div'); place.className = 'dashboard-place'; place.dataset.dashboardKey = 'place';
    const placeRow = document.createElement('div'); placeRow.className = 'dashboard-place-row'; placeRow.dataset.dashboardKey = 'place-row';
    const location = document.createElement('span'); location.className = 'dashboard-location'; location.dataset.dashboardKey = 'current-location';
    location.textContent = locationText(currentLocation); location.title = `ตำแหน่งปัจจุบัน: ${location.textContent}`;
    const lifeStatus = document.createElement('span'); lifeStatus.className = `dashboard-life ${observedLife}`; lifeStatus.dataset.dashboardKey = 'life-status';
    lifeStatus.textContent = observedLife === 'dead' ? 'เสียชีวิต' : observedLife === 'alive' ? 'มีชีวิต' : 'ไม่ทราบ';
    lifeStatus.title = 'สถานะตัวละคร';
    placeRow.append(location, lifeStatus); place.append(placeRow);
    const autoControl = snapshot.gameAuto || { desired: false, actual: null, phase: 'WAITING_FOR_GAME', error: '' };
    const autoDesired = dashboardAutoDesiredByAccount.has(profile.id)
      ? dashboardAutoDesiredByAccount.get(profile.id) : autoControl.desired === true;
    const worldBossConfig = snapshot.worldBossConfig || { enabled: false };
    const worldBossOn = dashboardWorldBossDesiredByAccount.has(profile.id)
      ? dashboardWorldBossDesiredByAccount.get(profile.id) : worldBossConfig.enabled === true;
    const worldBossToggle = document.createElement('button'); worldBossToggle.type = 'button'; worldBossToggle.className = 'dashboard-action toggle'; worldBossToggle.dataset.dashboardKey = 'world-boss-toggle';
    setIcon(worldBossToggle, 'crown');
    worldBossToggle.setAttribute('aria-pressed', String(worldBossOn));
    worldBossToggle.disabled = dashboardWorldBossInFlight.has(profile.id) || !api;
    worldBossToggle.setAttribute('aria-label', `World Boss อัตโนมัติของ ${title.textContent}`);
    worldBossToggle.title = `World Boss อัตโนมัติ: ${worldBossOn ? 'เปิด' : 'ปิด'} (กดเพื่อ${worldBossOn ? 'ปิด' : 'เปิด'})`;
    worldBossToggle.addEventListener('click', (event) => { void setDashboardWorldBoss(profile.id, event.currentTarget.getAttribute('aria-pressed') !== 'true'); });
    const pkWatch = snapshot.pkWatch || { enabled: false, warning: '' };
    const pkOn = dashboardPkDesiredByAccount.has(profile.id) ? dashboardPkDesiredByAccount.get(profile.id) : pkWatch.enabled === true;
    const pkWarning = dashboardPkErrorByAccount.get(profile.id) || (pkOn && !dashboardPkDesiredByAccount.has(profile.id) ? pkWatch.warning || '' : '');
    const pkToggle = document.createElement('button'); pkToggle.type = 'button'; pkToggle.className = `dashboard-action toggle${pkWarning ? ' warning' : ''}`; pkToggle.dataset.dashboardKey = 'pk-toggle';
    setIcon(pkToggle, 'skull');
    pkToggle.setAttribute('aria-pressed', String(pkOn));
    pkToggle.disabled = dashboardPkInFlight.has(profile.id) || !api;
    pkToggle.setAttribute('aria-label', `สลับอาชีพ PK ของ ${title.textContent}`);
    pkToggle.title = `สลับอาชีพ PK: ${pkOn ? 'เปิด' : 'ปิด'} (กดเพื่อ${pkOn ? 'ปิด' : 'เปิด'})${pkWarning ? `\n⚠ ${pkWarning}` : ''}`;
    pkToggle.addEventListener('click', (event) => { void setDashboardPk(profile.id, event.currentTarget.getAttribute('aria-pressed') !== 'true'); });
    const observedAuto = autoControl.actual === true ? 'เปิด' : autoControl.actual === false ? 'ปิด' : 'ยังอ่านไม่ได้';
    const autoStatus = document.createElement('span');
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
            : `${autoControl.phase === 'SYNCED' ? 'ตรงกับสวิตช์' : autoControl.phase === 'HELD' ? 'พักระหว่างเดินกลับจุดฟาม' : 'กำลังปรับ'} · ต้องการ${autoDesired ? 'เปิด' : 'ปิด'} / ขณะนี้${observedAuto}`;
    if (autoError || autoControl.phase === 'ERROR' || accessState.phase === 'error') autoStatus.classList.add('error');
    const worldBossState = snapshot.worldBoss || {};
    const worldBossError = dashboardWorldBossErrorByAccount.get(profile.id);
    const worldBossPhases = { OFF: 'ปิด', CHECKING: 'กำลังตรวจสอบ', WAITING_FOR_EVENT: 'รอ World Boss', WAITING_FOR_QUOTA: 'รอโควตา',
      WAITING_FOR_EXIT_CONTROL: 'รอปุ่มออกจากห้องบอส', WAITING_FOR_EXIT: 'กำลังยืนยันการออกจากห้องบอส',
      WAITING_FOR_FARM_POINT: 'รอจุดฟาร์มที่พร้อม', PREPARING: 'กำลังเตรียม',
      CONFIGURING: 'กำลังตั้งค่าในห้องบอส', ENTERING: 'กำลังเข้า World Boss', FIGHTING: 'กำลังต่อสู้', QUALIFYING: 'กำลังยืนยันสิทธิ์รับรางวัล',
      REVIVING: 'กำลังฟื้น', EXITING: 'กำลังออกจากห้อง', RETURNING: 'กำลังกลับจุดฟาร์ม', COMPLETE: 'กลับจุดฟาร์มแล้ว', ERROR: 'เกิดข้อผิดพลาด',
      WAITING_FOR_NEXT_EVENT: 'ทำรอบนี้แล้ว รอรอบถัดไป', WAITING_FOR_BREACH: 'รอเข้าห้องบอส', WAITING_FOR_ROOM_READBACK: 'รอยืนยันว่าอยู่ในห้องบอส',
      STOPPED_WAITING_FOR_RETURN: 'หยุดแล้ว', STOPPING: 'กำลังหยุด', RECOVERING: 'กำลังลองใหม่' };
    const worldBossPhaseLabel = worldBossPhases[worldBossState.phase] || worldBossState.phase || (worldBossConfig.enabled ? 'กำลังตรวจสอบ' : 'ปิด');
    const worldBossPhase = worldBossState.error && worldBossState.phase !== 'OFF' ? `${worldBossPhaseLabel} (${worldBossState.error})` : worldBossPhaseLabel;
    const presetSelect = document.createElement('select'); presetSelect.dataset.dashboardKey = 'farm-preset-select'; presetSelect.setAttribute('aria-label', `เลือก Farm Point ของ ${title.textContent}`);
    const { presets, point: accountFarmPoint } = fillFarmPointSelect(presetSelect, snapshot, profile.id, 'preset-');
    const hasFarmChoices = presets.length > 0 || Boolean(accountFarmPoint);
    const farmButton = document.createElement('button'); farmButton.type = 'button'; farmButton.dataset.dashboardKey = 'farm-command-button';
    farmButton.className = 'dashboard-action';
    if (dashboardFarmCommandInFlight.has(profile.id)) farmButton.textContent = '…'; else setIcon(farmButton, 'arrow-right');
    farmButton.setAttribute('aria-label', dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังเริ่มเดินไปฟาร์ม' : 'เดินไปฟาร์ม');
    farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
    farmButton.title = dashboardFarmCommandInFlight.has(profile.id) ? 'กำลังเริ่มเดินไปฟาร์ม…' : presetSelect.value ? 'เดินไปฟาร์ม (Auto Farm ไปยังจุดฟาร์มที่เลือก)' : hasFarmChoices ? 'เดินไปฟาร์ม: เลือกจุดฟาร์มก่อน' : 'เดินไปฟาร์ม: ยังไม่มีจุดฟาร์ม';
    presetSelect.addEventListener('change', () => {
      dashboardSelectedFarmPresetByAccount.set(profile.id, presetSelect.value);
      dashboardFarmPresetSaveErrorByAccount.delete(profile.id);
      farmButton.disabled = !presetSelect.value || dashboardFarmCommandInFlight.has(profile.id) || !api;
      farmButton.title = presetSelect.value ? 'เดินไปฟาร์ม (Auto Farm ไปยังจุดฟาร์มที่เลือก)' : hasFarmChoices ? 'เดินไปฟาร์ม: เลือกจุดฟาร์มก่อน' : 'เดินไปฟาร์ม: ยังไม่มีจุดฟาร์ม';
      presetSelect.title = presetSelect.selectedOptions[0]?.textContent || 'จุดฟาร์มที่เลือก';
      void saveDashboardFarmPresetSelection(profile.id, presetSelect.value);
    });
    farmButton.addEventListener('click', () => { void commandDashboardFarm(profile.id, presetSelect.value); });
    place.append(presetSelect);
    const liveFarm = snapshot.autoFarm || {};
    const commandStatus = dashboardFarmCommandByAccount.get(profile.id);
    const farmPhases = {
      STARTING: 'กำลังเริ่มกลับจุดฟาร์ม', RETURNING_TO_MAP: 'กำลังกลับไปยังแผนที่ฟาร์ม',
      WAITING_FOR_MAP: 'รอแผนที่ฟาร์มพร้อม', TOWN_TRIP_REQUESTED: 'กำลังเดินทางไปแผนที่ฟาร์ม',
      RETURNING_TO_POINT: 'กำลังกลับไปยังจุดฟาร์ม', MOVING_TO_POINT: 'กำลังเดินไปยังจุดฟาร์ม',
      DEATH_DETECTED: 'ตรวจพบการเสียชีวิต', RETURNING_TO_TOWN: 'กำลังกลับเมืองเพื่อเกิดใหม่',
      WAITING_FOR_TOWN_REVIVE: 'รอคำสั่งเกิดใหม่ที่เมือง', WAITING_DEAD: 'ตายอยู่ รอครบ 30 วินาทีก่อนกลับเมือง', RECOVERING: 'ขั้นตอนไม่สำเร็จ รอ 20 วินาทีแล้วเริ่มใหม่', CHANGING_CHANNEL: 'Channel ซ้ำกับ account อื่น กำลังย้าย', WAITING_FOR_REVIVE_READBACK: 'รอยืนยันว่าฟื้นแล้ว',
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
    const farmCommandText = [presetSaveError ? `บันทึก Farm Point ที่เลือกไม่สำเร็จ: ${presetSaveError}` : '', farmCommandMessage].filter(Boolean).join(' · ');
    const farmCommandError = Boolean(presetSaveError || commandStatus?.error || liveFarm.phase === 'ERROR');
    const maintenance = dashboardMaintenanceByAccount.get(profile.id) || snapshot.maintenance;
    const maintenanceLabel = maintenance?.status === 'running'
      ? (maintenance.task === 'storage-refresh' ? 'กำลังเปิดคลังเพื่ออ่านข้อมูล' : 'กำลังปรับ Save Mode')
      : maintenance?.status === 'complete' && maintenance.task === 'storage-refresh'
        ? `อ่านคลังแล้ว ${maintenance.completedAt ? new Date(maintenance.completedAt).toLocaleTimeString() : ''}`
        : maintenance?.status === 'complete' && maintenance.task === 'mode-sync'
          ? (maintenance.saveMode ? 'Save Mode เปิดอยู่' : 'บัญชีที่เลือกปลด Save Mode แล้ว')
        : maintenance?.loginCheck ? `รออ่านคลังหลัง login · ลองใหม่ทุก 5 วินาที${maintenance.status === 'deferred-automation' ? ' (รอ Automation)' : ''}`
        : maintenance?.status === 'deferred-automation' ? 'รอ Automation ทำงานเสร็จ แล้วลองใหม่'
          : maintenance?.status === 'deferred' ? `รอลองใหม่: ${maintenance.reason || 'บัญชียังไม่พร้อม'}`
            : maintenance?.status === 'canceling' ? 'กำลังหยุดงานและคืนสถานะบัญชี' : '';
    const sampleText = maintenanceLabel || (snapshot.error ? `อ่านข้อมูลไม่สำเร็จ: ${snapshot.error}`
      : data ? `อัปเดต ${new Date(data.sampledAt).toLocaleTimeString()}` : 'กำลังรอข้อมูลจากหน้าเกม');
    const actions = document.createElement('div'); actions.className = 'dashboard-actions'; actions.dataset.dashboardKey = 'actions';
    actions.append(farmMeterResetButton, worldBossToggle, pkToggle, farmButton);
    // Activity list: one row per automated action (Auto, World Boss, farm, ...). Add future actions (e.g. selling) as more rows.
    const activity = document.createElement('div'); activity.className = 'dashboard-activity'; activity.dataset.dashboardKey = 'activity';
    const worldBossActive = Boolean(worldBossState.phase) && !['OFF', 'ERROR'].includes(worldBossState.phase);
    const activityRows = [
      ['activity-auto', 'Auto', autoStatus.textContent, autoStatus.classList.contains('error') ? 'error' : autoControl.actual === true ? 'active' : ''],
      ['activity-world-boss', 'World Boss', worldBossError || worldBossPhase, worldBossError || worldBossState.phase === 'ERROR' ? 'error' : worldBossActive ? 'active' : ''],
      ['activity-pk', 'PK', pkWarning ? `⚠ ${pkWarning}` : pkOn ? 'เปิดสลับอาชีพ' : '', pkWarning ? 'error' : pkOn ? 'active' : ''],
      ...DAILY_TASKS.map(([kind, label]) => {
        const state = snapshot.dailyTasks?.[kind];
        return [`activity-daily-${kind}`, label, state?.enabled ? dailyTaskText(state) : '', state?.status === 'error' ? 'error' : state?.status === 'running' ? 'active' : ''];
      }),
      ['activity-farm', 'ฟาร์ม', farmCommandText, farmCommandError ? 'error' : liveFarm.enabled ? 'active' : ''],
      ['activity-farm-meter', 'วัดฟาร์ม', farmMeterResetResult?.message || '', farmMeterResetResult?.error === true ? 'error' : ''],
      ['activity-deaths', 'บันทึกตาย', (death.log || []).slice(0, 3).join(' · '), ''],
      ['activity-ram', 'RAM', memoryLabel(profile.id), ''],
      ['activity-sample', 'ข้อมูล', sampleText, snapshot.error ? 'error' : ''],
    ];
    for (const [key, label, text, tone] of activityRows) {
      if (!text) continue;
      const row = document.createElement('div'); row.className = `dashboard-activity-row${tone ? ` ${tone}` : ''}`; row.dataset.dashboardKey = key;
      const rowLabel = document.createElement('span'); rowLabel.textContent = label;
      const rowValue = document.createElement('strong'); rowValue.textContent = text; rowValue.title = text;
      row.append(rowLabel, rowValue); activity.append(row);
    }
    card.append(actions, place, activity, farmSection, statusSection);
    const existingCard = dashboardCardNodes.get(profile.id);
    if (existingCard) syncDashboardNode(existingCard, card);
    else {
      dashboardCardNodes.set(profile.id, card);
      dashboardAccounts.append(card);
    }
  }
  // Keep dashboard cards in the same (drag-sorted) order as the sidebar.
  const orderedCards = profiles.map((profile) => dashboardCardNodes.get(profile.id)).filter(Boolean);
  const currentCards = [...dashboardAccounts.children].filter((node) => orderedCards.includes(node));
  if (orderedCards.some((card, index) => currentCards[index] !== card)) for (const card of orderedCards) dashboardAccounts.append(card);
  syncAccountTabAutoStates();
  const silverBox = document.createElement('div'); silverBox.className = 'dashboard-silver-total';
  const silverLabel = document.createElement('span'); silverLabel.textContent = `Silver รวม${silverAccounts < profiles.length ? ` (${silverAccounts}/${profiles.length} ตัว)` : ''}`;
  const silverValue = document.createElement('strong'); silverValue.textContent = silverAccounts ? Math.round(silverTotal).toLocaleString() : '—';
  silverBox.append(silverLabel, silverValue);
  const totalsText = document.createElement('span'); totalsText.className = 'dashboard-totals-text';
  totalsText.textContent = `บัญชี ${profiles.length} · คลัง ${storageAccounts ? `${storage.toLocaleString()} / ${storageMax.toLocaleString()} (${storageAccounts}/${profiles.length} อ่านได้)` : `— / ${storageMax.toLocaleString()}`} · กระเป๋า ${bagAccounts ? `${bag.toLocaleString()} / ${bagMax.toLocaleString()} ช่อง (${bagAccounts}/${profiles.length} อ่านได้)` : `— / ${bagMax.toLocaleString()} ช่อง`} · ตาย ${deathAccounts ? `${deaths} ครั้ง (${deathAccounts} บัญชี)` : 'ไม่ทราบ'}${Number.isFinite(memoryTotalMb) ? ` · RAM ทั้งแอป ${memoryTotalMb.toLocaleString()} MB` : ''}`;
  dashboardTotals.replaceChildren(silverBox, totalsText);
  renderGameStrip();
}

// Top strip of the game page (selected account): junk/min, junk total, ASPD, kills/min, farm preset, and the same
// icon actions as its Dashboard card (reset farm meter, World Boss, PK, go to farm). Shares the Dashboard's state maps,
// so a change made here shows on the card and back. Nodes are synced in place (an open preset list is not rebuilt), and the
// listeners read activeAccountId when used, because the same nodes are kept when another account is selected.
function renderGameStrip() {
  if (!gameStrip) return;
  const profile = profiles.find((item) => item.id === activeAccountId);
  if (!profile) { gameStrip.replaceChildren(); return; }
  const snapshot = dashboardByAccount.get(profile.id) || {};
  const data = snapshot.data && Date.now() - Date.parse(snapshot.data.sampledAt) <= 15_000 ? snapshot.data : null;
  const name = profile.characterName || profile.name;
  const next = document.createElement('section');
  const metrics = document.createElement('div'); metrics.className = 'game-strip-metrics'; metrics.dataset.dashboardKey = 'strip-metrics';
  const { aspd, aspdWarning } = aspdMetric(data);
  const values = [
    ['strip-junk-rate', 'ขยะ/นาที', junkPerMinText(profile), '', 'มูลค่าขยะต่อนาที นับตั้งแต่ได้ขยะชิ้นแรกหลังรีเซ็ต'],
    ['strip-junk-total', 'ขยะรวม', junkTotalText(profile), '', 'มูลค่าขยะรวมตั้งแต่รีเซ็ต'],
    ['strip-aspd', 'ASPD', aspd?.value || '—', aspdWarning, 'ASPD (เขียว = 193)'],
    ['strip-kills-rate', 'ฆ่า/นาที', killsPerMinText(profile), '', `มอนที่ตัวนี้ฆ่าต่อนาที นับตั้งแต่ตัวแรกหลังรีเซ็ต · รวม ${(junkRowFor(profile)?.kills || 0).toLocaleString('en-US')} ตัว`],
    // Same numbers as the Dashboard card (storage is read every 2 h and at login, so it can be older than the bag).
    ['strip-storage', 'คลัง', `${Number.isFinite(data?.storage) ? data.storage.toLocaleString() : '—'} / ${(Number.isFinite(data?.storageMax) && data.storageMax > 0 ? data.storageMax : 600).toLocaleString()}`,
      dashboardWarning(Number.isFinite(data?.storage) && data?.storageMax > 0 ? data.storage / data.storageMax * 100 : null), 'จำนวนของในคลัง'],
    ['strip-bag', 'กระเป๋า', `${Number.isFinite(data?.bagCount) ? data.bagCount.toLocaleString() : '—'} / ${(Number.isFinite(data?.bagMax) && data.bagMax > 0 ? data.bagMax : 300).toLocaleString()}`,
      dashboardWarning(Number.isFinite(data?.bagCount) && data?.bagMax > 0 ? data.bagCount / data.bagMax * 100 : null), 'จำนวนของในกระเป๋า'],
  ];
  for (const [key, label, value, tone, hint] of values) {
    const item = document.createElement('div'); item.className = `dashboard-metric${tone}`; item.dataset.dashboardKey = key; item.title = `${hint}: ${value}`;
    const small = document.createElement('span'); small.textContent = label;
    const strong = document.createElement('strong'); strong.textContent = value;
    item.append(small, strong); metrics.append(item);
  }
  const presetSelect = document.createElement('select'); presetSelect.className = 'game-strip-preset'; presetSelect.dataset.dashboardKey = 'strip-preset';
  presetSelect.setAttribute('aria-label', `เลือก Farm Point ของ ${name}`);
  const { presets, point: accountFarmPoint } = fillFarmPointSelect(presetSelect, snapshot, profile.id, 'strip-preset-');
  const hasFarmChoices = presets.length > 0 || Boolean(accountFarmPoint);
  const actions = document.createElement('div'); actions.className = 'dashboard-actions game-strip-actions'; actions.dataset.dashboardKey = 'strip-actions';
  const resetBusy = dashboardFarmMeterResetInFlight.has(profile.id);
  const resetButton = document.createElement('button'); resetButton.type = 'button'; resetButton.className = 'dashboard-action'; resetButton.dataset.dashboardKey = 'strip-reset';
  if (resetBusy) resetButton.textContent = '…'; else setIcon(resetButton, 'refresh');
  resetButton.title = resetBusy ? 'กำลังรีเซ็ตวัดการฟาร์ม…' : 'รีเซ็ตวัดการฟาร์ม (ขยะ + ฆ่า/นาที)';
  resetButton.setAttribute('aria-label', `รีเซ็ตวัดการฟาร์มของ ${name}`);
  resetButton.disabled = resetBusy || dashboardFarmMeterResetAllInFlight || !api;
  const worldBossOn = dashboardWorldBossDesiredByAccount.has(profile.id) ? dashboardWorldBossDesiredByAccount.get(profile.id) : snapshot.worldBossConfig?.enabled === true;
  const bossToggle = document.createElement('button'); bossToggle.type = 'button'; bossToggle.className = 'dashboard-action toggle'; bossToggle.dataset.dashboardKey = 'strip-world-boss';
  setIcon(bossToggle, 'crown'); bossToggle.setAttribute('aria-pressed', String(worldBossOn));
  bossToggle.disabled = dashboardWorldBossInFlight.has(profile.id) || !api;
  bossToggle.setAttribute('aria-label', `World Boss อัตโนมัติของ ${name}`);
  bossToggle.title = `World Boss อัตโนมัติ: ${worldBossOn ? 'เปิด' : 'ปิด'} (กดเพื่อ${worldBossOn ? 'ปิด' : 'เปิด'})${dashboardWorldBossErrorByAccount.get(profile.id) ? `\n⚠ ${dashboardWorldBossErrorByAccount.get(profile.id)}` : ''}`;
  const pkOn = dashboardPkDesiredByAccount.has(profile.id) ? dashboardPkDesiredByAccount.get(profile.id) : snapshot.pkWatch?.enabled === true;
  const pkWarning = dashboardPkErrorByAccount.get(profile.id) || (pkOn && !dashboardPkDesiredByAccount.has(profile.id) ? snapshot.pkWatch?.warning || '' : '');
  const pkToggle = document.createElement('button'); pkToggle.type = 'button'; pkToggle.className = `dashboard-action toggle${pkWarning ? ' warning' : ''}`; pkToggle.dataset.dashboardKey = 'strip-pk';
  setIcon(pkToggle, 'skull'); pkToggle.setAttribute('aria-pressed', String(pkOn));
  pkToggle.disabled = dashboardPkInFlight.has(profile.id) || !api;
  pkToggle.setAttribute('aria-label', `สลับอาชีพ PK ของ ${name}`);
  pkToggle.title = `สลับอาชีพ PK: ${pkOn ? 'เปิด' : 'ปิด'} (กดเพื่อ${pkOn ? 'ปิด' : 'เปิด'})${pkWarning ? `\n⚠ ${pkWarning}` : ''}`;
  const farmBusy = dashboardFarmCommandInFlight.has(profile.id);
  const farmButton = document.createElement('button'); farmButton.type = 'button'; farmButton.className = 'dashboard-action'; farmButton.dataset.dashboardKey = 'strip-farm';
  if (farmBusy) farmButton.textContent = '…'; else setIcon(farmButton, 'arrow-right');
  farmButton.setAttribute('aria-label', farmBusy ? 'กำลังเริ่มกลับจุดฟาร์ม' : 'กลับจุดฟาร์ม');
  farmButton.disabled = !presetSelect.value || farmBusy || !api;
  const farmStatus = dashboardFarmCommandByAccount.get(profile.id);
  farmButton.title = farmBusy ? 'กำลังเริ่มกลับจุดฟาร์ม…' : presetSelect.value ? `กลับจุดฟาร์มที่เลือก${farmStatus?.error ? `\n⚠ ${farmStatus.error}` : ''}` : hasFarmChoices ? 'กลับจุดฟาร์ม: เลือกจุดฟาร์มก่อน' : 'กลับจุดฟาร์ม: ยังไม่มีจุดฟาร์ม';
  const dailyToggles = DAILY_TASKS.map(([kind, label, icon, hint]) => {
    const key = `${profile.id}:${kind}`;
    const state = snapshot.dailyTasks?.[kind];
    const on = state?.enabled === true;
    const problem = dailyTaskErrors.get(key) || '';
    const toggle = document.createElement('button'); toggle.type = 'button'; toggle.dataset.dashboardKey = `strip-daily-${kind}`;
    toggle.className = `dashboard-action toggle${problem || (on && state.status === 'error') ? ' warning' : ''}`;
    setIcon(toggle, icon); toggle.setAttribute('aria-pressed', String(on));
    toggle.disabled = dailyTaskInFlight.has(key) || !api;
    toggle.setAttribute('aria-label', `${label} อัตโนมัติของ ${name}`);
    toggle.title = `${hint}: ${on ? 'เปิด' : 'ปิด'} (กดเพื่อ${on ? 'ปิด' : 'เปิด'})${on ? `\n${dailyTaskText(state)}` : ''}${problem ? `\n⚠ ${problem}` : ''}`;
    return toggle;
  });
  // Other players: on = the game's cheap look (no names, no skill effects), off = hidden. State is read from the game itself.
  const playerDisplay = snapshot.data?.playerDisplay || '';
  const playersOn = playerDisplay === 'minimal' || playerDisplay === 'all';
  const playersProblem = playerDisplayErrors.get(profile.id) || '';
  const playersToggle = document.createElement('button'); playersToggle.type = 'button'; playersToggle.dataset.dashboardKey = 'strip-players';
  playersToggle.className = `dashboard-action toggle${playersProblem ? ' warning' : ''}`;
  setIcon(playersToggle, 'users'); playersToggle.setAttribute('aria-pressed', String(playersOn));
  playersToggle.disabled = !playerDisplay || playerDisplayInFlight.has(profile.id) || !api;
  playersToggle.setAttribute('aria-label', `แสดงผู้เล่นคนอื่นแบบประหยัดของ ${name}`);
  playersToggle.title = `แสดงผู้เล่นคนอื่นแบบประหยัด (ไม่มีชื่อและเอฟเฟกต์): ${!playerDisplay ? 'รอหน้าเกม' : playerDisplay === 'all' ? 'แสดงเต็ม (ตั้งไว้ในเกม · กดเพื่อซ่อน)' : playersOn ? 'เปิด (กดเพื่อซ่อน)' : 'ปิด (กดเพื่อแสดง)'}${playersProblem ? `\n⚠ ${playersProblem}` : ''}`;
  const equipmentButton = document.createElement('button'); equipmentButton.type = 'button'; equipmentButton.className = 'dashboard-action'; equipmentButton.dataset.dashboardKey = 'strip-equipment';
  setIcon(equipmentButton, 'shirt'); equipmentButton.title = 'ดูของสวมใส่ (อ่านจากหน้าอุปกรณ์ในเกม)';
  equipmentButton.setAttribute('aria-label', `ดูของสวมใส่ของ ${name}`); equipmentButton.disabled = !api;
  // One press = claim everything in the game's mailbox once (not a toggle).
  const mailBusy = mailClaimInFlight.has(profile.id);
  const mailProblem = mailClaimErrors.get(profile.id) || '';
  const mailButton = document.createElement('button'); mailButton.type = 'button'; mailButton.dataset.dashboardKey = 'strip-mail';
  mailButton.className = `dashboard-action${mailProblem ? ' warning' : ''}`;
  if (mailBusy) mailButton.textContent = '…'; else setIcon(mailButton, 'mail');
  mailButton.title = mailBusy ? 'กำลังรับของจากจดหมาย…' : `รับของทั้งหมดจากจดหมาย${mailProblem ? `\n⚠ ${mailProblem}` : ''}`;
  mailButton.setAttribute('aria-label', `รับของทั้งหมดจากจดหมายของ ${name}`); mailButton.disabled = mailBusy || !api;
  // Previous / next channel: the same command as the shortcut keys. The number is the channel read from the game.
  const channelNow = data?.location?.channel || null;
  const channelBusy = channelMoveInFlight.get(profile.id) || '';
  const channelProblem = channelMoveErrors.get(profile.id) || '';
  const channelGroup = document.createElement('div'); channelGroup.dataset.dashboardKey = 'strip-channel';
  channelGroup.className = `game-strip-channel${channelProblem ? ' warning' : ''}`;
  const channelText = document.createElement('span'); channelText.className = 'game-strip-channel-now'; channelText.dataset.dashboardKey = 'strip-channel-now';
  channelText.textContent = channelNow ? `${data.location.channelType === 'pk' ? 'PK' : 'CH'} ${channelNow}` : 'CH —';
  channelText.title = `Channel ที่อยู่ตอนนี้${channelProblem ? `\n⚠ ${channelProblem}` : ''}`;
  const channelButton = (action, icon, label) => {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'dashboard-action'; button.dataset.dashboardKey = `strip-${action}`;
    if (channelBusy === action) button.textContent = '…'; else setIcon(button, icon);
    button.title = channelBusy ? 'กำลังเปลี่ยน Channel…' : `${label}${channelProblem ? `\n⚠ ${channelProblem}` : ''}`;
    button.setAttribute('aria-label', `${label}ของ ${name}`); button.disabled = Boolean(channelBusy) || !api;
    return button;
  };
  channelGroup.append(channelButton('previousChannel', 'chevron-left', 'Channel ก่อนหน้า'), channelText,
    channelButton('nextChannel', 'chevron-right', 'Channel ถัดไป'));
  actions.append(channelGroup, resetButton, equipmentButton, mailButton, playersToggle, bossToggle, pkToggle, ...dailyToggles, farmButton);
  next.append(metrics, presetSelect, actions);
  if (!gameStrip.dataset.wired) {
    // Wired once: the synced nodes keep these listeners for every account.
    gameStrip.dataset.wired = 'true';
    gameStrip.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-dashboard-key]');
      const accountId = activeAccountId;
      if (!button || button.disabled || !accountId) return;
      const key = button.dataset.dashboardKey;
      if (key === 'strip-reset') void resetDashboardFarmMeter(accountId);
      else if (key === 'strip-equipment') void openEquipment(accountId);
      else if (key === 'strip-mail') void claimMail(accountId);
      else if (key === 'strip-previousChannel' || key === 'strip-nextChannel') void moveChannel(accountId, key.slice('strip-'.length));
      else if (key === 'strip-world-boss') void setDashboardWorldBoss(accountId, button.getAttribute('aria-pressed') !== 'true');
      else if (key === 'strip-pk') void setDashboardPk(accountId, button.getAttribute('aria-pressed') !== 'true');
      else if (key === 'strip-players') void setPlayerDisplay(accountId, button.getAttribute('aria-pressed') !== 'true');
      else if (key.startsWith('strip-daily-')) void setDailyTask(accountId, key.slice('strip-daily-'.length), button.getAttribute('aria-pressed') !== 'true');
      else if (key === 'strip-farm') { const select = gameStrip.querySelector('select.game-strip-preset'); if (select?.value) void commandDashboardFarm(accountId, select.value); }
    });
    gameStrip.addEventListener('change', (event) => {
      const select = event.target.closest('select.game-strip-preset');
      const accountId = activeAccountId;
      if (!select || !accountId) return;
      dashboardSelectedFarmPresetByAccount.set(accountId, select.value);
      dashboardFarmPresetSaveErrorByAccount.delete(accountId);
      void saveDashboardFarmPresetSelection(accountId, select.value);
      renderDashboard();
    });
  }
  syncDashboardChildren(gameStrip, next);
}

function setDashboard(snapshot) {
  if (!snapshot?.accountId || !profiles.some((profile) => profile.id === snapshot.accountId)) return;
  const previous = dashboardByAccount.get(snapshot.accountId) || {};
  // The saved selection changed on the app side (e.g. the account's own farm point was just saved): follow it.
  if (typeof snapshot.dashboardFarmPresetId === 'string' && typeof previous.dashboardFarmPresetId === 'string'
    && snapshot.dashboardFarmPresetId !== previous.dashboardFarmPresetId) dashboardSelectedFarmPresetByAccount.delete(snapshot.accountId);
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

async function claimMail(accountId) {
  if (!accountId || !api?.claimMail || mailClaimInFlight.has(accountId)) return;
  mailClaimErrors.delete(accountId);
  mailClaimInFlight.add(accountId);
  renderDashboard();
  try {
    const result = await api.claimMail(accountId);
    if (!result?.success) throw new Error(result?.message || 'รับของไม่สำเร็จ');
  } catch (error) {
    mailClaimErrors.set(accountId, error.message || 'รับของไม่สำเร็จ');
  } finally {
    mailClaimInFlight.delete(accountId);
    renderDashboard();
  }
}

const channelMoveErrorLabels = {
  'adjacent-channel-unavailable': 'ไม่มี Channel ให้ไปต่อทางนี้แล้ว',
  'current-channel-unavailable': 'อ่าน Channel ปัจจุบันจากเกมไม่ได้',
  'channel-selector-unavailable': 'ไม่พบปุ่มเลือก Channel ในเกม',
  'channel-list-unavailable': 'เปิดรายการ Channel ในเกมไม่ได้',
  'channel-changed-before-selection': 'Channel เปลี่ยนไปก่อนแล้ว กดใหม่อีกครั้ง',
  'channel-packet-readback-mismatch': 'เกมพาไป Channel อื่นที่ไม่ใช่ช่องที่ขอ',
  'channel-readback-failed': 'กดแล้ว แต่ Channel ยังไม่เปลี่ยน',
  'farm-shortcut-in-progress': 'กำลังทำคำสั่งก่อนหน้าอยู่',
  'farm-shortcut-account-not-visible': 'ต้องเปิดหน้าเกมของบัญชีนี้อยู่',
};
async function moveChannel(accountId, action) {
  if (!accountId || !api?.runFarmShortcut || channelMoveInFlight.has(accountId)) return;
  channelMoveErrors.delete(accountId);
  channelMoveInFlight.set(accountId, action);
  renderDashboard();
  try {
    const result = await api.runFarmShortcut(accountId, action);
    if (!result?.success) throw new Error(channelMoveErrorLabels[result?.reason] || dashboardFarmErrorLabels[result?.reason] || `เปลี่ยน Channel ไม่สำเร็จ (${result?.reason || 'ไม่ทราบสาเหตุ'})`);
    // Show the new number right away instead of waiting for the next reading.
    const current = dashboardByAccount.get(accountId);
    if (current?.data?.location && Number.isSafeInteger(result.channel)) {
      dashboardByAccount.set(accountId, { ...current, data: { ...current.data,
        location: { ...current.data.location, channel: result.channel, channelType: result.channelType === 'pk' ? 'pk' : 'normal' } } });
    }
  } catch (error) {
    channelMoveErrors.set(accountId, error.message || 'เปลี่ยน Channel ไม่สำเร็จ');
  } finally {
    channelMoveInFlight.delete(accountId);
    renderDashboard();
  }
}

async function setPlayerDisplay(accountId, shown) {
  if (!accountId || !api?.setPlayerDisplay || playerDisplayInFlight.has(accountId)) return;
  playerDisplayErrors.delete(accountId);
  playerDisplayInFlight.add(accountId);
  renderDashboard();
  try {
    const result = await api.setPlayerDisplay(accountId, shown === true);
    if (!result?.success) throw new Error(result?.reason || 'ตั้งค่าไม่สำเร็จ');
  } catch (error) {
    playerDisplayErrors.set(accountId, error.message || 'ตั้งค่าไม่สำเร็จ');
  } finally {
    playerDisplayInFlight.delete(accountId);
    renderDashboard();
  }
}

async function setDailyTask(accountId, kind, enabled) {
  const key = `${accountId}:${kind}`;
  if (!accountId || !api?.setDailyTask || dailyTaskInFlight.has(key)) return;
  dailyTaskErrors.delete(key);
  dailyTaskInFlight.add(key);
  renderDashboard();
  try {
    const result = await api.setDailyTask(accountId, kind, enabled === true);
    if (!result?.success) throw new Error(`บันทึกการตั้งค่าไม่สำเร็จ (${result?.reason || 'unknown'})`);
    setDashboard({ accountId, dailyTasks: result.dailyTasks });
  } catch (error) {
    dailyTaskErrors.set(key, error.message || 'บันทึกการตั้งค่าไม่สำเร็จ');
  } finally {
    dailyTaskInFlight.delete(key);
    renderDashboard();
  }
}

async function setDashboardPk(accountId, enabled) {
  if (!accountId || !api?.setPkEnabled) return;
  dashboardPkDesiredByAccount.set(accountId, enabled === true);
  dashboardPkErrorByAccount.delete(accountId);
  dashboardPkInFlight.add(accountId);
  renderDashboard();
  try {
    const result = await api.setPkEnabled(accountId, enabled === true);
    if (!result?.success) throw new Error(result?.reason === 'buff-controller-active' ? 'หยุดระบบบัพก่อนเปิด PK' : `ตั้งค่า PK ไม่สำเร็จ (${result?.reason || 'unknown'})`);
    const current = dashboardByAccount.get(accountId) || { accountId };
    setDashboard({ ...current, pkWatch: result.pkWatch });
  } catch (error) {
    dashboardPkErrorByAccount.set(accountId, error.message || 'ตั้งค่า PK ไม่สำเร็จ');
  } finally {
    dashboardPkInFlight.delete(accountId);
    dashboardPkDesiredByAccount.delete(accountId);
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
  'account-farm-point-missing': 'บัญชีนี้ยังไม่ได้บันทึกจุดฟาร์ม',
  'world-boss-holding-auto': 'World Boss กำลังคุม Auto อยู่ (เข้าบอส/กำลังกลับจุดเดิม) รอให้กลับเสร็จก่อน',
  'in-dungeon': 'อยู่ในดันเจี้ยน ไม่เดินไปจุดฟาม',
  'party-sync-active': 'อยู่ใน Party Sync ไม่เข้า World Boss',
  'party-sync-member-follows-leader': 'บัญชีนี้อยู่ใน Party Sync ใช้ Auto ตามหัวปาร์ตี้ ให้กด Auto ที่หัวปาร์ตี้แทน',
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

const ACCOUNT_ORDER_KEY = 'lumivara.accountOrder';
function readAccountOrder() {
  try { const ids = JSON.parse(localStorage.getItem(ACCOUNT_ORDER_KEY) || '[]'); return Array.isArray(ids) ? ids : []; } catch { return []; }
}
// Sort by the order saved from dragging; accounts not in it keep their place at the end.
function applyAccountOrder(list) {
  const rank = new Map(readAccountOrder().map((id, index) => [id, index]));
  return list.map((profile, index) => ({ profile, index }))
    .sort((a, b) => (rank.get(a.profile.id) ?? rank.size + a.index) - (rank.get(b.profile.id) ?? rank.size + b.index))
    .map((item) => item.profile);
}
function reorderAccounts(ids) {
  localStorage.setItem(ACCOUNT_ORDER_KEY, JSON.stringify(ids));
  renderAccounts(profiles);
}
function renderAccounts(nextProfiles) {
  profiles = applyAccountOrder(Array.isArray(nextProfiles) ? nextProfiles : []);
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
  for (const map of [dashboardPkDesiredByAccount, dashboardPkErrorByAccount]) for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
  for (const id of dashboardPkInFlight) if (!ids.has(id)) dashboardPkInFlight.delete(id);
  for (const id of playerDisplayErrors.keys()) if (!ids.has(id)) playerDisplayErrors.delete(id);
  for (const id of mailClaimErrors.keys()) if (!ids.has(id)) mailClaimErrors.delete(id);
  for (const id of channelMoveErrors.keys()) if (!ids.has(id)) channelMoveErrors.delete(id);
  for (const key of dailyTaskErrors.keys()) if (!ids.has(key.slice(0, key.lastIndexOf(':')))) dailyTaskErrors.delete(key);
  if (!ids.has(activeAccountId)) activeAccountId = profiles[0]?.id || null;
  accountCount.textContent = `${profiles.length} บัญชี`;
  renderTabs();
  renderPanel();
  renderDashboard();
}

function selectAccount(accountId, restoring = false) {
  if (!profiles.some((profile) => profile.id === accountId)) return;
  if (restoring !== true) { resetRestoreRun += 1; openSet?.userMoved(false); }
  activeAccountId = accountId;
  showingDashboard = false;
  api?.setDashboardMode(false, activeAccountId);
  void api?.activateAccount(accountId);
  showError(panelError, '');
  renderTabs();
  renderPanel();
  if (restoring !== true || !document.querySelector('dialog[open]')) focusAccountGame(accountId); // not while the user types in a dialog
}

// After the reset button: open the accounts that were open before, one at a time (entering the game needs the
// account on screen), then go back to the page the user was on. Any click on a tab or Dashboard ends it.
const ENTRY_DONE_PHASES = new Set(['entered', 'already-in-game', 'manual-choice-needed', 'error', 'cancelled']);
let resetRestoreRun = 0;
async function restoreAccountsAfterReset() {
  const restore = await api.takeResetRestore?.();
  const accountIds = (restore?.accountIds || []).filter((id) => profiles.some((profile) => profile.id === id));
  if (!accountIds.length) return;
  const run = ++resetRestoreRun;
  for (const accountId of accountIds) {
    if (run !== resetRestoreRun) return;
    if (!profiles.some((profile) => profile.id === accountId && !profile.gameOff)) continue; // removed or switched off meanwhile
    selectAccount(accountId, true);
    const deadline = Date.now() + 150_000;
    while (run === resetRestoreRun && Date.now() < deadline && !ENTRY_DONE_PHASES.has(entryStatusByAccount.get(accountId)?.phase)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  if (run === resetRestoreRun && restore.dashboard) showDashboard();
}

async function resetApp() {
  const button = document.getElementById('reset-app');
  showError(formError, '');
  button.disabled = true;
  try {
    const result = await api.resetApp();
    if (result?.success) return; // this page reloads by itself, the window stays open
    showError(formError, result?.message || 'รีเซ็ตแอปไม่สำเร็จ');
  } catch (error) {
    showError(formError, error.message || 'รีเซ็ตแอปไม่สำเร็จ');
  }
  button.disabled = false;
}

function setAccountState(message) {
  if (!message?.accountId || !profiles.some((profile) => profile.id === message.accountId)) return;
  if (message.sequence < (stateByAccount.get(message.accountId)?.sequence || 0)) return;
  const labels = {
    loading: 'กำลังโหลด',
    offline: 'ออฟไลน์ · กดแท็บเพื่อเข้าเกม',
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

const openSet = api?.getOpenSet ? createOpenSet({
  api, tabs, isOnline, getProfiles: () => profiles,
  getEntryStatus: (accountId) => entryStatusByAccount.get(accountId),
  getDashboard: (accountId) => dashboardByAccount.get(accountId),
  selectAccount: (accountId) => { resetRestoreRun += 1; selectAccount(accountId, true); },
  showDashboard, isDashboardShown: () => showingDashboard, removeAccount,
  moveAccount: (accountId, by) => {
    const ids = profiles.map((profile) => profile.id);
    const at = ids.indexOf(accountId);
    ids.splice(at + by, 0, ...ids.splice(at, 1));
    reorderAccounts(ids);
  },
  setOverlay: (open) => { api.setRendererOverlay(open); if (!open) requestLayout(); },
  onTicksChanged: renderTabs,
}) : null;

if (!api) {
  addButton.disabled = true;
  showError(formError, 'เชื่อมต่อ Electron ไม่สำเร็จ กรุณาเปิดแอปด้วย pnpm dev หรือ pnpm start');
} else {
  addButton.addEventListener('click', addAccount);
  document.getElementById('reload-account').addEventListener('click', reloadAccount);
  document.getElementById('game-off-open').addEventListener('click', () => { void setAccountGameOpen(activeAccountId, true); });
  document.getElementById('dashboard-farm-meter-reset-all').addEventListener('click', () => { void resetAllDashboardFarmMeters(); });
  document.getElementById('pk-list-open').addEventListener('click', () => api.openPkList());
  document.getElementById('pk-list-open-dashboard').addEventListener('click', () => api.openPkList());
  const updateButton = document.getElementById('check-update-dashboard');
  api.getAppVersion().then((version) => { updateButton.title = `ตรวจสอบอัปเดต (ปัจจุบัน ${version})`; updateButton.textContent = `อัปเดต v${version}`; }).catch(() => {});
  updateButton.addEventListener('click', async () => {
    updateButton.disabled = true;
    try { await api.checkForUpdate(); } finally { updateButton.disabled = false; }
  });
  document.getElementById('trim-memory-dashboard').addEventListener('click', () => { void trimMemory(); });
  const memoryAutoSelect = document.getElementById('trim-memory-auto');
  const savedMemoryAuto = String(Number(localStorage.getItem(MEMORY_AUTO_KEY)) || 0);
  if ([...memoryAutoSelect.options].some((option) => option.value === savedMemoryAuto)) memoryAutoSelect.value = savedMemoryAuto;
  scheduleMemoryAuto(Number(memoryAutoSelect.value));
  memoryAutoSelect.addEventListener('change', () => {
    localStorage.setItem(MEMORY_AUTO_KEY, memoryAutoSelect.value);
    scheduleMemoryAuto(Number(memoryAutoSelect.value));
  });
  void refreshMemoryUsage();
  window.setInterval(() => { void refreshMemoryUsage(); }, 5000);
  wireEquipment();
  document.getElementById('inventory-open').addEventListener('click', () => { void openInventory(); });
  document.getElementById('inventory-open-dashboard').addEventListener('click', () => { void openInventory(); });
  document.getElementById('inventory-close').addEventListener('click', closeInventory);
  document.getElementById('sell-open').addEventListener('click', () => { closeInventory(); void openSell(); });
  document.getElementById('sell-close').addEventListener('click', closeSell);
  document.getElementById('triage-open').addEventListener('click', () => { closeInventory(); void openTriage(); });
  document.getElementById('triage-close').addEventListener('click', closeTriage);
  document.getElementById('set-builder-open').addEventListener('click', () => { closeInventory(); void openSetBuilder(); });
  document.getElementById('set-builder-close').addEventListener('click', closeSetBuilder);
  setBuilderDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  document.getElementById('triage-refresh').addEventListener('click', () => { void triageView.refresh(); });
  triageDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  document.getElementById('stats-open-dashboard').addEventListener('click', () => { void openStats(); });
  document.getElementById('stats-close').addEventListener('click', closeStats);
  document.getElementById('junk-open-dashboard').addEventListener('click', () => { void openJunk(); });
  document.getElementById('junk-close').addEventListener('click', closeJunk);
  for (const id of ['market-log-open', 'market-log-open-dashboard']) document.getElementById(id).addEventListener('click', () => { void openMarketLog(); });
  document.getElementById('market-log-close').addEventListener('click', closeMarketLog);
  document.getElementById('market-log-refresh').addEventListener('click', () => { void marketLogView.refresh(); });
  marketLogDialog.addEventListener('cancel', () => { api?.setRendererOverlay(false); requestLayout(); });
  junkDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  document.getElementById('stats-refresh').addEventListener('click', () => { void statsView.refresh(); });
  statsDialog.addEventListener('cancel', () => { window.clearInterval(statsRefreshTimer); statsRefreshTimer = null; api.setRendererOverlay(false); requestLayout(); });
  sellDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  document.getElementById('inventory-sync').addEventListener('click', () => { void inventoryView.sync(); });
  inventoryDialog.addEventListener('cancel', () => { api.setRendererOverlay(false); requestLayout(); });
  inventoryDialog.addEventListener('click', (event) => {
    // Close only on a real backdrop click: event.target is the dialog for its own padding too (e.g. around the status line).
    if (event.target !== inventoryDialog) return;
    const box = inventoryDialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) closeInventory();
  });
  document.getElementById('telegram-settings-open').addEventListener('click', openTelegramSettings);
  document.getElementById('telegram-settings-open-dashboard').addEventListener('click', openTelegramSettings);
  document.getElementById('farm-shortcuts-open').addEventListener('click', openFarmShortcuts);
  document.getElementById('farm-shortcuts-open-dashboard').addEventListener('click', openFarmShortcuts);
  createSettingsView({ api, openButtons: [document.getElementById('settings-open-dashboard'), document.getElementById('settings-open')], dialog: document.getElementById('cloud-dialog'),
    setOverlay: (open) => { api.setRendererOverlay(open); if (!open) requestLayout(); } });
  api.on('sync:ticks', () => { void openSet?.load(); });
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
  api.on('accounts:party-sync', setPartySyncState);
  void api.getPartySync?.().then((state) => { if (state?.success) setPartySyncState(state); });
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
  // A page reload drops any open dialog, but the main process still has the overlay flag set and keeps the game pages
  // hidden. Clear the viewport first so no game page shows over the Dashboard.
  api.setViewport(null);
  api.setRendererOverlay(false);
  api.listAccounts().then(renderAccounts).then(async () => {
    api.setDashboardMode(showingDashboard, activeAccountId);
    const [diagnostics, maintenance] = await Promise.all([api.getDiagnostics(), api.getDashboardMaintenance()]);
    return { diagnostics, maintenance };
  }).then(({ diagnostics, maintenance }) => {
    applyDiagnostics(diagnostics);
    for (const status of maintenance || []) setDashboardMaintenance(status);
    void openSet?.load();
    void restoreAccountsAfterReset().catch((error) => showError(formError, error.message || 'เปิดบัญชีกลับหลังรีเซ็ตไม่สำเร็จ'));
  }).catch((error) => {
    showError(formError, error.message || 'โหลดบัญชีไม่สำเร็จ');
  });
}

function showDashboard() { showingDashboard = true; void api?.activateAccount(null); api?.setDashboardMode(true, activeAccountId); renderPanel(); renderDashboard(); }
document.getElementById('show-dashboard-nav').addEventListener('click', () => { resetRestoreRun += 1; openSet?.userMoved(true); showDashboard(); });
document.getElementById('reset-app').addEventListener('click', () => { if (api?.resetApp) void resetApp(); });
window.setInterval(renderDashboard, 3000);

window.setInterval(() => accountTabs.tickBuffOverlays(Date.now()), 1000);
