// The ticked accounts ("ชุดเริ่มฟาร์ม"): the right-click / long-press menu of an account row, the Dashboard button with its
// tick list, and opening the ticked accounts one after another.
import { setIcon } from './icons.js';

const ENTERED = new Set(['entered', 'already-in-game']);
const ENDED = new Set([...ENTERED, 'character-picked', 'manual-choice-needed', 'error', 'cancelled']);
const ENTRY_LIMIT_MS = 150_000;
const LOADING_LIMIT_MS = 90_000; // from picking the last character until every one is in the game
const FIRST_SETTINGS_MS = 5000;
const LATE_ENTRY_MS = 30_000; // seen: the entry stops with an error after 2 s and the character is in the game 4 s later
const LONG_PRESS_MS = 550;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createOpenSet({ api, tabs, getProfiles, isOnline, getEntryStatus, getDashboard, selectAccount, showDashboard, isDashboardShown,
  removeAccount, moveAccount, setOverlay, onTicksChanged }) {
  const mainButton = document.getElementById('open-set-run');
  const listButton = document.getElementById('open-set-list-toggle');
  const list = document.getElementById('open-set-list');
  const bar = document.getElementById('open-set-bar');
  const barText = document.getElementById('open-set-bar-text');
  const barSkip = document.getElementById('open-set-bar-skip');
  const barClose = document.getElementById('open-set-bar-close');
  const menu = document.getElementById('account-menu');
  const nameOf = (profile) => profile?.characterName || profile?.name || '';
  const find = (id) => getProfiles().find((profile) => profile.id === id);

  // ---- ticks
  let ticked = new Set();
  const tickedProfiles = () => getProfiles().filter((profile) => ticked.has(profile.id));
  async function saveTicks(next) {
    const before = ticked;
    ticked = next;
    onTicksChanged();
    render();
    let result;
    try { result = await api.saveOpenSet([...next]); } catch (error) { result = { success: false, message: error.message }; }
    if (result?.success) return;
    if (ticked === next) ticked = before;
    onTicksChanged();
    say(result?.message || 'บันทึกรายการที่ติ๊กไม่สำเร็จ', true);
  }
  function setTicked(ids, on) {
    const next = new Set(ticked);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    void saveTicks(next);
  }

  // ---- opening one after another
  let run = 0; // changes when a run starts or stops, so an old one ends at its next step
  let progress = null; // { total, number, name, step: 'open' | 'memory' | 'busy' | 'loading' }
  let message = null; // { text, error }
  let skipMemoryWait = false;
  function say(text, error = false) { message = text ? { text, error } : null; render(); }

  async function until(done, limitMs, current) {
    const deadline = Date.now() + limitMs;
    let toldAt = Date.now();
    while (current() && Date.now() < deadline) {
      if (done()) return true;
      if (progress.step !== 'memory' && Date.now() - toldAt >= 4000) { toldAt = Date.now(); api.setOpenSetOpening(true); }
      await wait(250);
    }
    return false;
  }
  // While this says "opening", the automatic RAM return does not start. Between two looks at the memory it may, as that frees some.
  async function waitForTurn(current) {
    skipMemoryWait = false;
    while (current()) {
      api.setOpenSetOpening(true);
      const gate = await api.getOpenSetGate().catch(() => '');
      if (!current() || !gate || (gate === 'tight' && skipMemoryWait)) return;
      progress.step = gate === 'busy' ? 'busy' : 'memory';
      if (gate === 'tight') api.setOpenSetOpening(false);
      render();
      await until(() => gate === 'tight' && skipMemoryWait, gate === 'busy' ? 1000 : 5000, current);
    }
  }
  async function openOne(id, current) {
    const profile = find(id);
    progress.step = 'open';
    render();
    const prepared = await api.prepareOpenSetAccount(id);
    progress.farmPoint = prepared?.farmPoint === true;
    const done = prepared?.firstTime ? (phase) => phase !== 'character-picked' && ENDED.has(phase) : (phase) => ENDED.has(phase);
    if (profile.gameOff) {
      const switched = await api.setAccountGameOpen(id, true);
      if (!switched?.success) return switched?.message || 'เปิดเกมไม่สำเร็จ';
    }
    if (!current()) return '';
    const startedAt = Date.now();
    selectAccount(id);
    const status = () => { const last = getEntryStatus(id); return last && Date.parse(last.updatedAt) >= startedAt && done(last.phase) ? last : null; };
    const ended = await until(status, ENTRY_LIMIT_MS, current);
    if (!current()) return '';
    if (status()?.phase === 'character-picked') { showDashboard(); return ''; } // it loads by itself; start() looks at the end whether it got in
    let entered = ENTERED.has(status()?.phase);
    if (entered && prepared?.firstTime) await until(() => false, FIRST_SETTINGS_MS, current);
    if (!current()) return '';
    const problem = ended ? status().message || 'เข้าเกมไม่สำเร็จ' : 'เข้าเกมไม่ทันเวลา';
    if (!entered && status()?.phase !== 'manual-choice-needed' && status()?.reason !== 'authentication-required') {
      entered = await until(() => {
        const data = getDashboard(id)?.data;
        return Boolean(data?.characterName) && !data.characterSelectorVisible && Date.parse(data.sampledAt) >= startedAt;
      }, LATE_ENTRY_MS, current);
      if (!current()) return '';
      await api.prepareOpenSetAccount(id); // in the game without a finished entry: this sends it to its farm point
      if (!current()) return '';
    }
    // Off the screen: storage, the walk to the farm point and Save Mode go on by themselves while the next one opens.
    showDashboard();
    return entered ? '' : problem;
  }
  async function start() {
    const queue = tickedProfiles().filter((profile) => !isOnline(profile)).map((profile) => profile.id);
    if (!queue.length) { say(ticked.size ? 'ตัวที่ติ๊กไว้เปิดอยู่ครบแล้ว' : 'ยังไม่ได้ติ๊กตัวไหน กดลูกศรข้างปุ่มเพื่อเลือก'); return; }
    const mine = ++run;
    const current = () => run === mine;
    const failed = [];
    const noPoint = [];
    const opened = []; // { id, name, at }
    message = null;
    progress = { total: queue.length, number: 0, name: '', step: 'open' };
    for (const id of queue) {
      progress.number += 1;
      progress.name = nameOf(find(id));
      await waitForTurn(current);
      if (!current()) return;
      const profile = find(id);
      if (!profile || !ticked.has(id) || isOnline(profile)) continue; // removed, unticked or opened by hand meanwhile
      const at = Date.now();
      let problem;
      try { problem = await openOne(id, current); } catch (error) { problem = error.message || 'เปิดเกมไม่สำเร็จ'; }
      if (!current()) return;
      if (problem) failed.push(`${nameOf(profile)}: ${problem}`);
      else { opened.push({ id, name: nameOf(profile), at }); if (!progress.farmPoint) noPoint.push(nameOf(profile)); }
    }
    progress.step = 'loading';
    const loading = () => opened.filter(({ id, at }) => {
      const data = getDashboard(id)?.data;
      return !(data?.characterName && !data.characterSelectorVisible && Date.parse(data.sampledAt) >= at);
    });
    await until(() => { progress.number = opened.length - loading().length; progress.total = opened.length; render(); return !loading().length; }, LOADING_LIMIT_MS, current);
    if (!current()) return;
    const late = loading();
    for (const { name } of late) failed.push(`${name}: ยังโหลดเข้าเกมไม่เสร็จ`);
    run += 1;
    progress = null;
    api.setOpenSetOpening(false);
    say([`เปิดแล้ว ${opened.length - late.length} ตัว`, ...(noPoint.length ? [`ยังไม่ได้ตั้งจุดฟาร์ม แค่เข้าเกมไว้: ${noPoint.join(', ')}`] : []), ...(failed.length ? [`ไม่สำเร็จ ${failed.length} ตัว`, ...failed] : [])].join('\n'), failed.length > 0);
  }
  function stop(reason) {
    if (!progress) return;
    const { number, total } = progress;
    run += 1;
    progress = null;
    api.setOpenSetOpening(false);
    say(`${reason} ที่ ${number}/${total} · กดปุ่มเริ่มฟาร์มเพื่อทำต่อ`);
  }
  // The user went to another page. Entering needs the account on screen, so leaving it there ends the run; the Dashboard is
  // where the run waits between accounts, so going there is fine at any other time.
  function userMoved(toDashboard) {
    if (progress && progress.step !== 'loading' && !(toDashboard && progress.step !== 'open')) stop('หยุดเปิดตัวที่เหลือเพราะสลับหน้า');
  }

  // ---- what the user sees
  function render() {
    const total = tickedProfiles().length;
    const waiting = tickedProfiles().filter((profile) => !isOnline(profile)).length;
    const idle = waiting ? `▶ เริ่มฟาร์ม (${waiting} ตัว)` : total ? `✓ เปิดครบแล้ว (${total} ตัว)` : '▶ เริ่มฟาร์ม';
    const steps = { open: 'กำลังเปิด', memory: 'แรมตึง รอก่อนเปิด', busy: 'รอระบบคืนแรมทำเสร็จก่อนเปิด' };
    const text = progress?.step === 'loading' ? `รอโหลดเข้าเกม ${progress.number}/${progress.total}` : progress ? `${steps[progress.step]} ${progress.number}/${progress.total} · ${progress.name}` : '';
    mainButton.textContent = progress ? `■ ${text}` : idle;
    mainButton.title = progress ? 'กดเพื่อหยุด' : `ติ๊กไว้ ${total} ตัว ยังไม่ได้เปิด ${waiting} ตัว · เปิดทีละตัว แล้วเดินไปจุดฟาร์มของตัวนั้นและเปิด Auto`;
    mainButton.dataset.running = String(Boolean(progress));
    bar.hidden = !progress && !message;
    bar.dataset.error = String(!progress && message?.error === true);
    const barLine = progress ? text : message?.text || '';
    if (barText.textContent !== barLine) barText.textContent = barLine;
    bar.title = barLine;
    barSkip.hidden = progress?.step !== 'memory';
    barClose.title = progress ? 'หยุดเปิดตัวที่เหลือ' : 'ปิดข้อความ';
    barClose.setAttribute('aria-label', barClose.title);
    if (!list.hidden) renderList();
  }
  function renderList() {
    const rows = document.getElementById('open-set-rows');
    const profiles = getProfiles();
    // Rows are kept while the accounts stay the same, so a refresh does not take the focus or a click away.
    if ([...rows.children].map((row) => row.dataset.id).join() !== profiles.map((profile) => profile.id).join()) {
      rows.replaceChildren(...profiles.map((profile) => {
        const row = document.createElement('label'); row.dataset.id = profile.id;
        const box = document.createElement('input'); box.type = 'checkbox';
        box.addEventListener('change', () => setTicked([profile.id], box.checked));
        row.append(box, document.createElement('span'), document.createElement('small'));
        return row;
      }));
    }
    profiles.forEach((profile, index) => {
      const [box, name, state] = rows.children[index].children;
      box.checked = ticked.has(profile.id);
      name.textContent = nameOf(profile);
      state.textContent = isOnline(profile) ? 'เปิดอยู่' : '';
    });
  }
  function toggleList(open) {
    list.hidden = !open;
    listButton.setAttribute('aria-expanded', String(open));
    if (open) renderList();
  }

  // ---- menu of an account row
  let menuOverlay = false;
  function closeMenu() {
    if (menu.hidden) return;
    menu.hidden = true;
    if (menuOverlay) { menuOverlay = false; setOverlay(false); }
  }
  function openMenu(id, x, y) {
    const profile = find(id);
    if (!profile) return;
    closeMenu();
    const item = (label, icon, action, className = '') => {
      const button = document.createElement('button');
      button.type = 'button'; button.className = className; button.setAttribute('role', 'menuitem');
      const mark = setIcon(document.createElement('span'), icon);
      const text = document.createElement('span'); text.textContent = label;
      button.append(mark, text);
      button.addEventListener('click', () => { closeMenu(); action(); });
      return button;
    };
    const title = document.createElement('p'); title.textContent = nameOf(profile);
    const tick = item('รวมในชุดเริ่มฟาร์ม', ticked.has(id) ? 'check' : '', () => setTicked([id], !ticked.has(id)));
    tick.setAttribute('role', 'menuitemcheckbox');
    tick.setAttribute('aria-checked', String(ticked.has(id)));
    const ids = getProfiles().map((entry) => entry.id);
    const at = ids.indexOf(id);
    // A long press is taken by this menu, so on a touch screen it also does what dragging a row does with a mouse.
    const moves = matchMedia('(pointer: coarse)').matches ? [
      ...(at > 0 ? [item('เลื่อนขึ้น', '', () => moveAccount(id, -1))] : []),
      ...(at < ids.length - 1 ? [item('เลื่อนลง', '', () => moveAccount(id, 1))] : []),
    ] : [];
    menu.replaceChildren(title, tick, ...moves, item('ลบบัญชี', 'trash', () => { void removeAccount(id); }, 'danger'));
    menu.hidden = false;
    const sidebar = tabs.closest('.account-sidebar').getBoundingClientRect();
    const { width, height } = menu.getBoundingClientRect();
    const left = Math.max(4, Math.min(x, sidebar.right - width - 4));
    menu.style.left = `${left}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
    // A game page always lies over this page. The menu stays inside the sidebar; when that is collapsed the game is hidden meanwhile.
    if (!isDashboardShown() && left + width > sidebar.right) { menuOverlay = true; setOverlay(true); }
    tick.focus({ preventScroll: true });
  }
  const rowId = (event) => (event.target instanceof Element ? event.target.closest('.account-row')?.dataset.accountId : '');
  tabs.addEventListener('contextmenu', (event) => {
    const id = rowId(event);
    if (!id) return;
    event.preventDefault();
    clearTimeout(pressTimer);
    if (menu.hidden || !pressed) openMenu(id, event.clientX, event.clientY);
  });
  // Rows are rebuilt on every state change, so the press is followed on the list and the window, not on a row.
  let pressTimer = 0;
  let press = null;
  let pressed = false; // the finger that opened the menu is still down: its release must not select the account
  tabs.addEventListener('pointerdown', (event) => {
    clearTimeout(pressTimer);
    pressed = false;
    const id = rowId(event);
    if (event.pointerType !== 'touch' || !id) return;
    press = { x: event.clientX, y: event.clientY };
    pressTimer = setTimeout(() => { pressed = true; openMenu(id, press.x, press.y); }, LONG_PRESS_MS);
  });
  window.addEventListener('pointermove', (event) => {
    if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) clearTimeout(pressTimer);
  });
  for (const name of ['pointerup', 'pointercancel']) window.addEventListener(name, () => { clearTimeout(pressTimer); press = null; });
  tabs.addEventListener('click', (event) => {
    if (!pressed) return;
    pressed = false;
    event.preventDefault();
    event.stopPropagation();
  }, true);

  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target)) closeMenu();
    if (!list.hidden && !document.getElementById('open-set').contains(event.target)) toggleList(false);
  }, true);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    closeMenu();
    toggleList(false);
  });
  window.addEventListener('blur', closeMenu); // a click on the game page does not reach this page
  tabs.addEventListener('wheel', closeMenu, { passive: true });
  mainButton.addEventListener('click', () => { if (progress) stop('หยุดเปิดตัวที่เหลือแล้ว'); else void start(); });
  listButton.addEventListener('click', () => toggleList(list.hidden));
  document.getElementById('open-set-all').addEventListener('click', () => setTicked(getProfiles().map((profile) => profile.id), true));
  document.getElementById('open-set-none').addEventListener('click', () => setTicked([...ticked], false));
  barSkip.addEventListener('click', () => { skipMemoryWait = true; });
  barClose.addEventListener('click', () => { if (progress) stop('หยุดเปิดตัวที่เหลือแล้ว'); else say(''); });

  async function load() {
    try { ticked = new Set(await api.getOpenSet() || []); }
    catch (error) { for (const button of [mainButton, listButton]) button.disabled = true; say(`อ่านรายการที่ติ๊กไว้ไม่สำเร็จ: ${error.message}`, true); return; }
    onTicksChanged();
    render();
  }
  return { load, render, userMoved, has: (id) => ticked.has(id) };
}
