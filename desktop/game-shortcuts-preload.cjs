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
