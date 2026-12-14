const { ipcRenderer } = require('electron');

let bindings = {};
let gamePage = false;
ipcRenderer.on('accounts:farm-shortcut-bindings', (_event, value) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    gamePage = value.__gamePage === true;
    bindings = Object.fromEntries(Object.entries(value).filter(([name]) => name !== '__gamePage'));
  }
});

const shortcutKey = (event) => event.code === 'BracketLeft' ? '['
  : event.code === 'BracketRight' ? ']'
    : /^Key[A-Z]$/.test(event.code || '') ? event.code.slice(3) : String(event.key || '').toUpperCase();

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
      if (!event.repeat) ipcRenderer.send('accounts:farm-shortcut:key', 'unlockSaveMode');
      return;
    }
  }
  let action = '';
  if (event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
    const binding = `Ctrl+${shortcutKey(event)}`;
    action = Object.keys(bindings).find((name) => bindings[name] === binding) || '';
  } else if (!event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey
    && /^Key[A-Z]$/.test(event.code || '') && bindings.toggleGameAuto === event.code.slice(3)) action = 'toggleGameAuto';
  if (!action) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.repeat) return;
  ipcRenderer.send('accounts:farm-shortcut:key', action);
}, true);
