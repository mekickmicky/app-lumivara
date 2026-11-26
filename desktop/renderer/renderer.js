import './style.css';
import { createAccountTabs } from './account-tabs.js';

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
const stateByAccount = new Map();
const infoByAccount = new Map();
const accountTabs = createAccountTabs(tabs, selectAccount, removeAccount);

let profiles = [];
let activeAccountId = null;
let layoutFrame = 0;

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

function accountState(accountId) {
  return stateByAccount.get(accountId) || { state: 'loading', label: 'กำลังเริ่ม' };
}

function renderTabs() {
  accountTabs.render(profiles, activeAccountId, accountState, infoByAccount);
}

function renderPanel() {
  const profile = profiles.find((item) => item.id === activeAccountId);
  emptyState.hidden = Boolean(profile);
  panel.hidden = !profile;
  if (profile) {
    const state = accountState(profile.id);
    panelName.textContent = profile.characterName || profile.name;
    panelState.textContent = state.label;
    panelState.dataset.state = state.state;
  }
  requestLayout();
}

function renderAccounts(nextProfiles) {
  profiles = Array.isArray(nextProfiles) ? nextProfiles : [];
  const ids = new Set(profiles.map((profile) => profile.id));
  for (const id of stateByAccount.keys()) if (!ids.has(id)) stateByAccount.delete(id);
  for (const id of infoByAccount.keys()) if (!ids.has(id)) infoByAccount.delete(id);
  if (!ids.has(activeAccountId)) activeAccountId = profiles[0]?.id || null;
  accountCount.textContent = `${profiles.length} บัญชี`;
  renderTabs();
  renderPanel();
}

function selectAccount(accountId) {
  if (!profiles.some((profile) => profile.id === accountId)) return;
  activeAccountId = accountId;
  showError(panelError, '');
  renderTabs();
  renderPanel();
}

function setAccountState(message) {
  if (!message?.accountId || !profiles.some((profile) => profile.id === message.accountId)) return;
  if (message.sequence < (stateByAccount.get(message.accountId)?.sequence || 0)) return;
  const labels = {
    loading: 'กำลังโหลด',
    connected: 'หน้าเกมพร้อม',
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
  for (const info of diagnostics?.infos || []) setAccountInfo(info);
}

function setAccountInfo(info) {
  if (!info?.accountId || !profiles.some((profile) => profile.id === info.accountId)) return;
  infoByAccount.set(info.accountId, info);
  accountTabs.updateInfo(info.accountId, info);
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
  api.on('accounts:info', setAccountInfo);
  api.on('accounts:layout-request', requestLayout);
  window.addEventListener('resize', requestLayout);
  new ResizeObserver(requestLayout).observe(viewport);
  api.listAccounts().then(renderAccounts).then(() => api.getDiagnostics())
    .then(applyDiagnostics).catch((error) => {
    showError(formError, error.message || 'โหลดบัญชีไม่สำเร็จ');
  });
}
