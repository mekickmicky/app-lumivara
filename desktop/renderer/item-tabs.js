// The item window: คลัง, จัดของ / ขายของ and จัดเซต as tabs. Each page keeps its own dialog and only one is shown at a time, so a page that is
// not shown stays as it was and its work goes on. The tab bar moves to the page that is shown.
const RETRY_MS = 1000;

// pages: [{ id, label, dialog, view }]. view.refresh({ stay: true }) loads the page's data and keeps what the user has chosen; false = it failed.
// view.state?.() is 'busy' while a job runs and 'asking' while a confirm box is open. view.closeInner?.() closes an open inner box and tells if there was one.
export function createItemTabs({ pages, getOnline, setOverlay }) {
  let current = pages[0]; let open = false; let version = 0; let timer = 0;
  const loaded = new Map(); // page id -> what its data was made from; missing = to be loaded
  const scrolls = new Map(); // element -> scrollTop; a hidden page has none
  const bar = document.createElement('div'); bar.className = 'item-tabs'; bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', 'หน้าของในคลัง');
  const buttons = new Map(pages.map((page) => {
    const button = document.createElement('button'); button.type = 'button'; button.id = `item-tab-${page.id}`; button.textContent = page.label; button.setAttribute('role', 'tab'); button.setAttribute('aria-controls', page.dialog.id);
    button.addEventListener('click', () => show(page)); bar.append(button); return [page, button];
  }));
  bar.addEventListener('keydown', (event) => {
    const at = pages.indexOf(current); const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: pages.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault(); show(pages[(to + pages.length) % pages.length]);
  });

  const source = () => `${version}|${getOnline().map((profile) => profile.characterName).sort().join('|')}`;
  // In the middle of something: new data must not be drawn over it. On a switch only a running job counts.
  const occupied = (page, switching) => {
    const state = page.view.state?.() || '';
    return state === 'busy' || (!switching && (state === 'asking' || (page.dialog.contains(document.activeElement) && document.activeElement.matches('select, textarea, input:not([type="checkbox"])'))));
  };
  async function load(page, { stay, switching = false }) {
    window.clearTimeout(timer);
    if (loaded.get(page.id) === source()) return;
    if (occupied(page, switching)) { timer = window.setTimeout(() => { if (open && current === page) void load(page, { stay }); }, RETRY_MS); return; }
    const made = source(); loaded.set(page.id, made);
    let done = false;
    try { done = await page.view.refresh({ stay }) !== false; } catch (error) { console.warn(`item window: loading ${page.id} failed`, error); }
    if (!done && loaded.get(page.id) === made) loaded.delete(page.id); // tried again when the page is opened next
  }

  function show(page) {
    const last = current; const switching = open && last !== page;
    if (open && !switching) return;
    if (switching) for (const node of last.dialog.querySelectorAll('*')) if (node.scrollTop) scrolls.set(node, node.scrollTop); else scrolls.delete(node);
    const opening = !open; current = page; open = true;
    for (const [entry, button] of buttons) { const on = entry === page; button.setAttribute('aria-selected', String(on)); button.tabIndex = on ? 0 : -1; }
    page.dialog.querySelector('header').prepend(bar);
    page.dialog.showModal(); if (switching) last.dialog.close(); // the new one first, so nothing shows through in between
    buttons.get(page).focus({ preventScroll: true });
    for (const [node, top] of scrolls) if (page.dialog.contains(node)) node.scrollTop = top;
    if (opening) { setOverlay(true); loaded.clear(); } // opened anew: every page loads again when it is shown
    void load(page, { stay: !opening && loadedOnce.has(page.id), switching: true }); loadedOnce.add(page.id);
  }
  const loadedOnce = new Set(); // pages shown since the window was opened

  // Esc, X and a click outside all end here, once.
  function closed(page) {
    if (!open || page !== current || page.dialog.open) return;
    open = false; window.clearTimeout(timer); loadedOnce.clear(); scrolls.clear(); setOverlay(false);
  }
  for (const page of pages) {
    const { dialog } = page; let pressedOutside = false;
    const outside = (event) => { const box = dialog.getBoundingClientRect(); return event.target === dialog && (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom); };
    dialog.classList.add('item-window'); dialog.addEventListener('close', () => closed(page));
    dialog.addEventListener('pointerdown', (event) => { pressedOutside = outside(event); });
    dialog.addEventListener('click', (event) => { if (pressedOutside && outside(event)) dialog.close(); });
  }

  // On the document: a page that draws itself anew drops the focus, and then the key does not pass through its dialog.
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && open && current.view.closeInner?.()) event.preventDefault(); });

  return {
    open: (id = current.id) => show(pages.find((page) => page.id === id)),
    close: () => current.dialog.close(),
    // The saved items changed. except = the page that already shows the change.
    changed(except = '') {
      const fresh = loaded.get(except) === source(); version += 1; if (fresh) loaded.set(except, source());
      if (open && current.id !== except) { window.clearTimeout(timer); timer = window.setTimeout(() => { if (open) void load(current, { stay: true }); }, 300); } // several in a row count as one
    },
  };
}
