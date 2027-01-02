// "ส่งของ" on the คลัง page: pick pieces in the grid, pick who gets them, confirm once. Then one sending character after the other, one mail
// (up to ten pieces) at a time. It stops at the first mail whose outcome is not clear.
import { MAX_PIECES, blockedText, chosen, createMailer, feeOf, groupPieces, mailsOf, nextStep } from './mail-run.mjs';

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const button = (className, text, onClick) => { const node = el('button', className, text); node.type = 'button'; node.addEventListener('click', onClick); return node; };
const fmt = (value) => Number(value).toLocaleString('en-US');
const same = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();

// Sends everything in `groups`. hooks: profileOf(name), stopping(), changed(). Returns true when every piece was sent.
export async function sendAll(groups, target, mailer, hooks) {
  let halted = false;
  for (const group of groups) {
    if (halted || hooks.stopping()) { group.note ||= 'ยังไม่ได้ส่ง'; continue; }
    const fail = (text) => { const sent = group.entries.filter((entry) => entry.sent).length; group.note = `⚠ ${text}${sent ? ` · ส่งไปแล้ว ${sent} ชิ้น` : ''}`; };
    const step = (text) => { group.note = text; hooks.changed(); };
    try {
      const profile = hooks.profileOf(group.character);
      if (!profile) { fail('ไม่ได้เปิดเกมตัวนี้ จึงข้าม'); continue; }
      step('กำลังอ่านกระเป๋า…');
      let problem = await mailer.readBag(profile, group);
      if (!problem && nextStep(group) === 'storage') {
        if (hooks.stopping()) { fail('หยุดตามที่กด'); continue; }
        step('กำลังอ่านคลัง…'); problem = await mailer.readStorage(profile, group);
      }
      if (problem) { fail(problem); continue; }
      // All or nothing per character: nobody pays for a mail without the piece they wanted.
      const lost = group.entries.filter((entry) => entry.on && !entry.sent && (entry.blocked || !entry.id));
      if (lost.length) { fail(`ไม่ได้ส่ง เพราะ ${lost.slice(0, 3).map((entry) => `${entry.item.name} ${entry.blocked || 'หาในเกมไม่พบ'}`).join(', ')}${lost.length > 3 ? ` และอีก ${lost.length - 3} ชิ้น` : ''} ให้กดซิงก์ข้อมูล หรือเอาชิ้นนั้นออก`); continue; }
      const mails = mailsOf(group); let done = 0; let notes = '';
      for (let number = 1; number <= mails; number += 1) {
        if (hooks.stopping()) break;
        const list = chosen(group).slice(0, MAX_PIECES);
        step(`กำลังส่งฉบับที่ ${number}/${mails} (${list.length} ชิ้น)…`);
        const result = await mailer.mail(profile, group, list, target, true);
        notes = result.notes;
        if (!result.ok) { fail(`${result.message}${result.notes}`); halted = result.halt; break; }
        done += list.length;
      }
      if (group.note.startsWith('⚠')) continue;
      group.note = chosen(group).length ? `หยุดตามที่กด · ส่งแล้ว ${done} ชิ้น` : `✓ ส่งแล้ว ${done} ชิ้น${notes}`;
    } catch (error) { console.error('inventory send: failed', error); fail(error.message || String(error)); halted = true; } finally { hooks.changed(); }
  }
  return groups.every((group) => !chosen(group).length);
}

// view: redraw() draws the grid again, reload() loads the saved items again, details(item, onClose) builds the page's own item card,
// statText(key, value) writes one stat.
export function createInventorySend({ api, root, buildItems, getProfiles, getAllProfiles, view }) {
  const main = root.querySelector('.inv-main'); const bar = el('aside', 'inv-send'); bar.setAttribute('aria-label', 'ส่งของ'); bar.hidden = true; main.prepend(bar);
  const mailer = createMailer({ api, buildItems });
  const picks = new Map(); // item key -> item
  let active = false; let busy = false; let stopping = false; let target = ''; let only = false; let groups = null; let blocked = false; // groups: a run or its result
  const open = button('icon-action text-action', 'ส่งของ', () => { if (active) return; active = true; groups = null; main.classList.add('sending'); render(); view.redraw(); });
  open.id = 'inventory-send'; open.title = 'เลือกของในหน้านี้ แล้วส่งทางจดหมายในเกมให้ตัวเดียว';
  root.querySelector('#inventory-sync').before(open);

  // The item card next to the mouse: a tap picks the piece here, so the card has to come without one.
  const card = el('aside', 'inv-detail inv-send-card'); card.hidden = true; root.append(card);
  const itemOf = new WeakMap(); let last = ''; // tile or row -> its item; last: key of the piece picked last
  const hideCard = () => { card.hidden = true; };
  function showCard(node) {
    const item = itemOf.get(node); const reason = why(item); const nodes = view.details(item, () => {});
    nodes[0].querySelector('button')?.remove(); if (reason) nodes.splice(2, 0, el('div', 'inv-send-why', reason));
    card.replaceChildren(...nodes); card.hidden = false;
    const at = node.getBoundingClientRect(); const size = card.getBoundingClientRect(); const room = 8;
    const right = at.right + room + size.width <= innerWidth; const beside = right || at.left - room - size.width >= 0;
    // A row of the list is as wide as the page: its card goes under it, at the right edge.
    card.style.left = `${right ? at.right + room : beside ? at.left - room - size.width : innerWidth - size.width - 24}px`;
    card.style.top = `${Math.max(room, Math.min(beside ? at.top : at.bottom + room, innerHeight - size.height - room))}px`;
  }
  const hovered = (event) => { const node = active && event.target instanceof Element ? event.target.closest('.inv-tile, .inv-send-piece') : null; return node && itemOf.has(node) ? node : null; };
  main.addEventListener('pointerover', (event) => { const node = hovered(event); if (node) showCard(node); else hideCard(); });
  main.addEventListener('pointerleave', hideCard); main.addEventListener('focusout', hideCard); main.addEventListener('scroll', hideCard, true);
  main.addEventListener('focusin', (event) => { const node = hovered(event); if (node && node.matches(':focus-visible')) showCard(node); });

  const why = (item) => blockedText(item) || (target && same(item.character, target) ? `อยู่กับ ${target} แล้ว` : '');
  function leave() { if (busy) return; active = false; only = false; groups = null; picks.clear(); hideCard(); main.classList.remove('sending'); render(); view.redraw(); }
  function paint(tile, item) {
    const on = picks.has(item.key); const reason = why(item); itemOf.set(tile, item);
    tile.classList.toggle('picked', on); tile.classList.toggle('unpickable', Boolean(reason)); tile.setAttribute('aria-pressed', String(on));
    if (tile.title) { tile.setAttribute('aria-label', tile.title); tile.removeAttribute('title'); } // the card says it all
  }
  function pieceRow(entry) {
    const { item } = entry; const row = el('div', `inv-send-piece${item.key === last ? ' last' : ''}`); itemOf.set(row, item);
    row.append(el('span', '', `${entry.sent ? '✓ ' : ''}${item.refine ? `+${item.refine} ` : ''}${item.name}`)); const stats = el('span', 'inv-send-stats');
    for (const [key, value] of Object.entries(item.stats)) stats.append(el('span', item.topKeys.has(key) ? 'top' : '', view.statText(key, value)));
    if (item.cards.length) stats.append(el('span', '', `การ์ด ${item.cards.length}`));
    row.append(stats);
    if (!groups) { const drop = button('inv-send-drop', '×', () => { picks.delete(item.key); hideCard(); render(); view.redraw(); }); drop.setAttribute('aria-label', `เอา ${item.name} ออก`); row.append(drop); }
    return row;
  }
  async function run() {
    groups = groupPieces([...picks.values()], target).groups; busy = true; stopping = false; render();
    try { await sendAll(groups, target, mailer, { profileOf: (name) => getProfiles().find((profile) => same(profile.characterName, name)), stopping: () => stopping, changed: render }); }
    finally {
      busy = false;
      // What was sent is no longer picked, so a second confirm can only send the rest.
      for (const group of groups) for (const entry of group.entries) if (entry.sent || group.uncertain) picks.delete(entry.item.key);
      render();
      try { await view.reload(); } catch (error) { console.warn('inventory send: loading the items again failed', error); }
    }
  }
  function render() {
    bar.hidden = !active; open.disabled = active || blocked; root.querySelector('#inventory-sync').disabled = busy || blocked;
    if (!active) { bar.replaceChildren(); return; }
    const list = [...picks.values()]; const plan = groupPieces(list, target).groups;
    const head = el('div', 'inv-send-head'); const label = el('label', '', 'ส่งให้ '); const select = el('select'); select.disabled = busy;
    const names = [...new Set(getAllProfiles().map((profile) => profile.characterName).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    select.append(new Option('— เลือกชื่อตัวละคร —', ''), ...names.map((name) => new Option(name, name))); select.value = target;
    select.addEventListener('change', () => { target = select.value; for (const [key, item] of picks) if (target && same(item.character, target)) picks.delete(key); groups = null; render(); view.redraw(); });
    label.append(select); head.append(label);
    const total = plan.reduce((sum, group) => sum + feeOf(group), 0); const mails = plan.reduce((sum, group) => sum + mailsOf(group), 0);
    head.append(el('strong', '', list.length ? `เลือก ${list.length} ชิ้น · ${mails} ฉบับ · รวม ${fmt(total)} Silver` : groups ? '' : 'กดที่ของในตารางเพื่อเลือก'));
    if (list.length && !busy) { const chip = button('inv-chip', 'ดูเฉพาะที่เลือก', () => { only = !only; render(); view.redraw(); }); chip.setAttribute('aria-pressed', String(only)); head.append(chip); }
    const buttons = el('div', 'inv-send-buttons');
    if (busy) { const halt = button('icon-action text-action', stopping ? 'จะหยุดหลังฉบับนี้' : 'หยุดหลังฉบับนี้', () => { stopping = true; render(); }); halt.disabled = stopping; buttons.append(halt); }
    else {
      const go = button('icon-action text-action primary', 'ยืนยันส่ง', () => { void run(); }); go.disabled = !target || !list.length || blocked;
      go.title = !target ? 'เลือกชื่อก่อน' : !list.length ? 'เลือกของก่อน' : ''; buttons.append(go, button('icon-action text-action', groups ? 'ปิด' : 'ยกเลิก', leave));
    }
    const nodes = [head];
    const shown = groups || plan; const scrolled = bar.querySelector('.inv-send-list')?.scrollTop || 0;
    // Always there and always the same height, so the grid does not move under the mouse while picking.
    const rows = el('ul', 'inv-send-list');
    if (!shown.length) rows.append(el('li', '', 'ชี้ที่ของเพื่อดู stat กดเพื่อเลือก ของที่เลือกจะมาอยู่ตรงนี้พร้อม stat'));
    {
      for (const group of shown) {
        const entries = group.entries; const row = el('li', group.note.startsWith('⚠') ? 'bad' : group.note.startsWith('✓') ? 'good' : ''); const stored = entries.filter((entry) => entry.item.source === 'storage').length;
        row.append(el('b', '', group.character), ` ${entries.length} ชิ้น${stored ? ` (ในคลัง ${stored})` : ''}${groups ? '' : ` · ${fmt(feeOf(group))} Silver`}`);
        if (group.note) row.append(el('p', '', group.note));
        row.append(...entries.map(pieceRow));
        rows.append(row);
      }
      nodes.push(rows);
    }
    if (!groups) nodes.push(el('small', '', 'ยืนยันแล้วแอปจะส่งทีละตัวจนครบ ส่งแล้วยกเลิกไม่ได้ · ฉบับละไม่เกิน 10 ชิ้น ค่าส่งฉบับละ 10,000 Silver · ตัวที่มีของในคลังเสียค่าเปิดคลัง 500'));
    nodes.push(buttons); bar.replaceChildren(...nodes);
    rows.scrollTop = scrolled;
    const newest = rows.querySelector('.last'); // the piece just picked is always in sight
    const now = busy ? [...rows.children].filter((row) => row.querySelector('p')).pop() : null; if (now) rows.scrollTop += now.getBoundingClientRect().top - rows.getBoundingClientRect().top;
    if (newest && !groups) { const a = newest.getBoundingClientRect(); const b = rows.getBoundingClientRect(); if (a.bottom > b.bottom) rows.scrollTop += a.bottom - b.bottom; else if (a.top < b.top) rows.scrollTop -= b.top - a.top; }
  }
  return {
    get active() { return active; }, get busy() { return busy; },
    // true = show only the picked pieces, whatever the filters say
    get only() { return active && only && picks.size > 0; },
    has: (item) => picks.has(item.key),
    paint(tile, item) { if (active) paint(tile, item); },
    toggle(item, tile) {
      if (busy || (why(item) && !picks.has(item.key))) return;
      if (picks.has(item.key)) { picks.delete(item.key); last = ''; } else { picks.set(item.key, item); last = item.key; }
      groups = null; paint(tile, item); render();
    },
    // The page has loaded its items again: a piece that has gone or changed hands is no longer picked.
    loaded(items) { if (busy) return; const now = new Map(items.map((item) => [item.key, item])); for (const key of [...picks.keys()]) { const item = now.get(key); if (item && !why(item)) picks.set(key, item); else picks.delete(key); } if (active) render(); },
    block(on) { blocked = on; render(); },
    leave,
  };
}
