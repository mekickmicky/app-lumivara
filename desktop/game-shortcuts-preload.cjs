const { ipcRenderer } = require('electron');

let bindings = {};
let gamePage = false;
// The game's Save Mode slider bounces (and rejects swipes for ~2s) on any key event,
// so the ESC keydown we act on must not reach it, and neither may its keypress/keyup.
let escapeSwallowed = false;
const applyBindings = (value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    gamePage = value.__gamePage === true;
    bindings = Object.fromEntries(Object.entries(value).filter(([name]) => name !== '__gamePage'));
  }
};
ipcRenderer.on('accounts:farm-shortcut-bindings', (_event, value) => applyBindings(value));
// Pushes from the main process can be missed around page loads, which left the saved/default
// shortcuts (e.g. F = Auto) dead until the user re-saved them. Pull the current bindings too.
const requestBindings = () => { ipcRenderer.invoke('accounts:farm-shortcut-bindings:get').then(applyBindings).catch(() => {}); };
requestBindings();
window.addEventListener('DOMContentLoaded', requestBindings);
window.addEventListener('load', requestBindings);
window.addEventListener('focus', requestBindings);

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
// Non-modifier keys currently held, so chords of up to 3 keys (e.g. Q+W, Ctrl+Shift+F) match.
const heldKeys = new Set();
window.addEventListener('keyup', (event) => { heldKeys.delete(shortcutToken(event.code)); }, true);
window.addEventListener('blur', () => heldKeys.clear());

window.addEventListener('keydown', (event) => {
  if (!event.isTrusted || event.isComposing || event.key === 'Process' || event.keyCode === 229) return;
  const target = event.target;
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [target];
  const editable = path.some((node) => node && node.nodeType === 1 && (
    node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)
    || node.closest?.('input, textarea, select, [contenteditable="true"]')
  ));
  if (editable) return;
  if (gamePage && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.key === 'Escape') {
    const overlay = document.getElementById('battery-saver');
    let saverVisible = Boolean(overlay);
    for (let node = overlay; node && saverVisible && node.nodeType === 1; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (node.hidden || node.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden') saverVisible = false;
    }
    const rect = overlay?.getBoundingClientRect();
    saverVisible = saverVisible && Boolean(rect && rect.width > 0 && rect.height > 0);
    if (saverVisible) {
      event.preventDefault();
      event.stopImmediatePropagation();
      escapeSwallowed = true;
      if (!event.repeat) ipcRenderer.send('accounts:farm-shortcut:key', 'unlockSaveMode');
      return;
    }
  }
  const token = shortcutToken(event.code);
  if (!SHORTCUT_MODIFIERS.includes(token)) heldKeys.add(token);
  let action = '';
  if (!SHORTCUT_MODIFIERS.includes(token)) {
    const tokens = [...heldKeys];
    if (event.ctrlKey) tokens.push('Ctrl');
    if (event.altKey) tokens.push('Alt');
    if (event.shiftKey) tokens.push('Shift');
    if (event.metaKey) tokens.push('Meta');
    const binding = canonicalShortcut(tokens);
    action = Object.keys(bindings).find((name) => bindings[name] && bindings[name] === binding) || '';
  }
  if (!action) {
    if (!gamePage) requestBindings();
    return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.repeat) return;
  ipcRenderer.send('accounts:farm-shortcut:key', action);
}, true);

const swallowEscapeFollowUp = (event) => {
  if (!escapeSwallowed || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.type === 'keyup') escapeSwallowed = false;
};
window.addEventListener('keypress', swallowEscapeFollowUp, true);
window.addEventListener('keyup', swallowEscapeFollowUp, true);

// Short note on the game page after switching passives.
let passiveToast = null;
let passiveToastTimer = null;
ipcRenderer.on('accounts:passive-toast', (_event, value) => {
  if (!document.body || typeof value?.text !== 'string') return;
  if (!passiveToast) {
    passiveToast = document.createElement('div');
    Object.assign(passiveToast.style, {
      position: 'fixed', top: '34px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483647', maxWidth: '80vw',
      padding: '5px 12px', borderRadius: '10px', font: '600 13px system-ui, sans-serif', color: '#fff', pointerEvents: 'none', boxShadow: '0 1px 4px rgba(0,0,0,.4)',
    });
  }
  if (!passiveToast.isConnected) document.body.appendChild(passiveToast);
  passiveToast.style.background = value.error ? 'rgba(170, 40, 40, .92)' : 'rgba(58, 82, 160, .92)';
  passiveToast.textContent = value.text;
  passiveToast.style.display = 'block';
  clearTimeout(passiveToastTimer);
  passiveToastTimer = setTimeout(() => { passiveToast.style.display = 'none'; }, value.error ? 4000 : 2500);
});

// ---- Party Sync: while this account is the sync leader, forward its clicks (by position)
// and game key presses to the main process, which replays them on the party members.
let partySyncLeader = false;
let partySyncBadge = null;
const partySyncForwardedKeys = new Set();
let partySyncLastMoveAt = 0;
const renderPartySyncBadge = (state) => {
  if (!document.body) return;
  if (!partySyncBadge) {
    partySyncBadge = document.createElement('div');
    partySyncBadge.id = 'lumivara-party-sync-badge';
    Object.assign(partySyncBadge.style, {
      position: 'fixed', top: '6px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483647',
      padding: '3px 10px', borderRadius: '10px', font: '600 12px system-ui, sans-serif', color: '#fff',
      pointerEvents: 'none', boxShadow: '0 1px 4px rgba(0,0,0,.4)',
    });
    document.body.appendChild(partySyncBadge);
  }
  if (state?.leader) {
    partySyncBadge.style.background = 'rgba(22, 140, 70, .9)';
    partySyncBadge.textContent = `SYNC เปิด · ${state.count} ตัว${state.names?.length ? ` (${state.names.join(', ')})` : ''}`;
    partySyncBadge.style.display = 'block';
  } else if (state?.error) {
    partySyncBadge.style.background = 'rgba(170, 40, 40, .9)';
    partySyncBadge.textContent = `SYNC เปิดไม่ได้ · ${state.error}`;
    partySyncBadge.style.display = 'block';
    setTimeout(() => { if (!partySyncLeader && partySyncBadge) partySyncBadge.style.display = 'none'; }, 3000);
  } else {
    partySyncBadge.style.display = 'none';
  }
};
ipcRenderer.on('accounts:party-sync:state', (_event, state) => {
  partySyncLeader = state?.leader === true;
  if (!partySyncLeader) partySyncForwardedKeys.clear();
  renderPartySyncBadge(state);
});
const partySyncEditable = (event) => {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  return path.some((node) => node && node.nodeType === 1 && (
    node.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(node.tagName)
    || node.closest?.('input, textarea, select, [contenteditable="true"]')
  ));
};
const partySyncMods = (event) => ({ alt: event.altKey, ctrl: event.ctrlKey, meta: event.metaKey, shift: event.shiftKey });
const partySyncMouse = (type) => (event) => {
  if (!partySyncLeader || !event.isTrusted) return;
  // Clicking a text box (chat) on members would leave their chat focused, so never mirror it.
  if (type === 'down' && partySyncEditable(event)) return;
  if (type === 'move') {
    if (!event.buttons) return;
    const now = Date.now();
    if (now - partySyncLastMoveAt < 50) return;
    partySyncLastMoveAt = now;
  }
  ipcRenderer.send('accounts:party-sync:input', {
    kind: 'mouse', type, x: event.clientX, y: event.clientY, width: window.innerWidth, height: window.innerHeight,
    button: event.button, buttons: event.buttons, ...partySyncMods(event),
  });
};
window.addEventListener('mousedown', partySyncMouse('down'), true);
window.addEventListener('mouseup', partySyncMouse('up'), true);
window.addEventListener('mousemove', partySyncMouse('move'), true);
// Registered after the shortcut listener: shortcut keys stop propagation there and never get here.
window.addEventListener('keydown', (event) => {
  if (!partySyncLeader || !event.isTrusted || event.repeat || event.isComposing || event.key === 'Process') return;
  if (event.key === 'Escape' || event.ctrlKey || event.metaKey || partySyncEditable(event)) return;
  partySyncForwardedKeys.add(event.code);
  ipcRenderer.send('accounts:party-sync:input', {
    kind: 'key', type: 'down', key: event.key, code: event.code, keyCode: event.keyCode, location: event.location, ...partySyncMods(event),
  });
}, true);
window.addEventListener('keyup', (event) => {
  if (!partySyncLeader || !event.isTrusted || !partySyncForwardedKeys.has(event.code)) return;
  partySyncForwardedKeys.delete(event.code);
  ipcRenderer.send('accounts:party-sync:input', {
    kind: 'key', type: 'up', key: event.key, code: event.code, keyCode: event.keyCode, location: event.location, ...partySyncMods(event),
  });
}, true);
