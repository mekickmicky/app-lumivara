'use strict';

const { gameWindowFilters } = require('./game-window-filters.cjs');

// Fills one mail in the game's own mailbox window and, when asked, sends it. Runs inside the game page; Save Mode must be off.
// The game takes attachments only by dragging from the bag. A piece counts as attached only when a mail slot carries its in-game id.
// The send button is pressed a second time (the game's own confirmation) only when the first press changed it or its message, nothing there
// reads like a refusal, and name, pieces and fee are still exactly as confirmed. Silver is never attached.

const GAME_ID = /^[\w-]{8,60}$/;
const MAX_PIECES = 10; const FEE = 10_000;

function normalizeMail(raw) {
  const to = String(raw?.to || '').trim(); const seen = new Set(); const job = { to, send: raw?.send === true, bag: [], storage: [] };
  if (!to || to.length > 24) return null;
  for (const place of ['bag', 'storage']) for (const entry of Array.isArray(raw?.[place]) ? raw[place] : []) {
    const id = String(entry?.id || ''); const label = String(entry?.label || '').slice(0, 600);
    if (!GAME_ID.test(id) || seen.has(id) || (place === 'storage' && !label)) return null;
    seen.add(id); job[place].push({ id, label, serial: String(entry?.serial || '').slice(0, 200) });
  }
  return seen.size && seen.size <= MAX_PIECES ? job : null;
}
const mailTimeoutMs = (count) => 45_000 + 12_000 * count;

const MAIL_REASONS = {
  cancelled: 'ใช้เวลานานเกินไป จึงหยุด', 'save-mode-on': 'เกมกลับเข้า Save Mode จึงหยุด', 'mail-window-not-opened': 'เปิดหน้าจดหมายในเกมไม่ได้', 'mail-compose-not-opened': 'เปิดหน้าเขียนจดหมายไม่ได้',
  'mail-closed': 'หน้าจดหมายถูกปิดระหว่างทำ จึงหยุด', 'bag-not-opened': 'เปิดกระเป๋าในเกมไม่ได้', 'mail-slots-busy': 'เอาของเดิมออกจากช่องจดหมายไม่ได้', 'mail-silver-filled': 'ช่อง Silver ในจดหมายมีตัวเลขค้างอยู่ จึงหยุด',
  'mail-name-failed': 'ใส่ชื่อผู้รับไม่ได้', 'mail-piece-missing': 'หาของในกระเป๋าไม่เจอตอนจะใส่จดหมาย', 'mail-attach-failed': 'ลากของลงช่องจดหมายไม่ติด', 'mail-slots-mismatch': 'ของในช่องจดหมายไม่ตรงกับที่ยืนยัน จึงไม่ส่ง',
  'mail-fee-changed': 'ค่าส่งไม่ใช่ 10,000 Silver จึงไม่ส่ง', 'mail-send-disabled': 'ปุ่มส่งในเกมกดไม่ได้ (Premium หรือ Silver ไม่พอ)', 'mail-not-armed': 'กดส่งครั้งแรกแล้วปุ่มไม่เปลี่ยน จึงไม่กดครั้งที่สอง', 'mail-no-answer': 'กดส่งแล้วเกมไม่ตอบ',
};

function mailSendScript(token, work) {
  return `(${async function runMailSend(opToken, work, filters) {
    window.__lumivaraMailSendToken = opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const byId = (id) => document.getElementById(id);
    const visible = (element) => Boolean(element) && !element.closest('[hidden]') && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
    const plain = (text) => String(text || '').replace(/[\u200b-\u200f\u2060-\u2064\ufeff]/g, '').replace(/\s+/g, ' ').trim();
    const stop = (reason) => { throw new Error(reason); };
    const check = () => { if (window.__lumivaraMailSendToken !== opToken) stop('cancelled'); if (visible(byId('battery-saver'))) stop('save-mode-on'); };
    const waitFor = async (ready, ms) => { const deadline = Date.now() + ms; while (Date.now() < deadline) { check(); if (ready()) return true; await pause(60); } return Boolean(ready()); };
    const mail = () => byId('mail-window'); const compose = () => byId('mail-compose');
    const composing = () => visible(mail()) && visible(compose());
    const checkOpen = () => { check(); if (!composing()) stop('mail-closed'); };
    const report = { tried: [], bagSlot: '', slots: '', armed: '', answer: '' };
    const out = { success: false, reason: '', pressed: false, fee: 0, attached: 0, report };
    const opened = new Set();
    const openWindow = async (id, reason) => {
      if (visible(byId(id))) return;
      const find = () => document.querySelector(`button[data-toggle="${id}"]`);
      const premium = byId('menu-premium-button');
      if (!find() && premium && premium.getAttribute('aria-expanded') !== 'true') { premium.click(); await pause(250); }
      const button = find();
      if (button && !button.disabled) button.click();
      else if (id === 'mail-window') {
        // The mailbox has a key as well; the player may have moved it.
        let code = 'KeyL';
        try { const saved = JSON.parse(localStorage.getItem('pixelrpg.keybinds.v1') || 'null')?.key?.['panel:mail-window']; if (typeof saved === 'string') code = saved; } catch { /* the usual key */ }
        const options = { code, key: code.replace(/^Key/, '').toLowerCase(), bubbles: true, cancelable: true };
        document.dispatchEvent(new KeyboardEvent('keydown', options)); await pause(60); document.dispatchEvent(new KeyboardEvent('keyup', options));
      } else stop(reason);
      opened.add(id);
      if (!await waitFor(() => visible(byId(id)), 6000)) stop(reason);
      await pause(200);
    };
    const setValue = (input, value) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const filled = () => [...byId('mc-slots').querySelectorAll('.mc-slot:not(.empty)')];
    const clearSlots = async () => {
      for (let i = 0; i < 12 && filled().length; i += 1) { const before = filled().length; filled()[0].click(); if (!await waitFor(() => filled().length < before, 1500)) break; await pause(80); }
      return !filled().length;
    };

    // --- the bag ---
    const bag = () => byId('inventory-window'); const grid = () => bag()?.querySelector('.bag-grid');
    const bagSlot = (id) => grid()?.querySelector(`.bag-slot[data-gear-id="${CSS.escape(id)}"]`);
    const findInBag = async (id) => {
      let scroller = null;
      for (let node = grid(); node && node !== document.body; node = node.parentElement) if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
      if (!bagSlot(id) && scroller) for (let top = 0; ; top += Math.max(60, scroller.clientHeight * 0.6)) {
        checkOpen();
        const end = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTo({ top: Math.min(top, end), behavior: 'instant' }); scroller.dispatchEvent(new Event('scroll'));
        await waitFor(() => bagSlot(id), 200);
        if (bagSlot(id) || top >= end) break;
      }
      bagSlot(id)?.scrollIntoView({ block: 'center', behavior: 'instant' }); await pause(80);
      return bagSlot(id);
    };
    const holds = (slot, id) => String(slot.dataset.itemDetail || '').split(':').includes(id) || slot.dataset.gearId === id;
    const isAttached = (id) => filled().some((slot) => holds(slot, id));
    const centre = (element) => { const box = element.getBoundingClientRect(); return { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }; };
    const hitAt = (element) => { const { clientX, clientY } = centre(element); return document.elementFromPoint(clientX, clientY); };
    const onTop = (element) => { const hit = hitAt(element); return Boolean(hit) && element.contains(hit); };
    // Pressing in a game window brings it to the front, so the bag covers the mail slots from the second piece on. Our own style rule keeps the
    // window that is needed right now in front (and inside the screen) without touching what the game has set; it is removed at the end.
    const style = document.createElement('style');
    const front = (id, element) => {
      style.textContent = ''; if (!style.isConnected) document.head.append(style);
      const at = centre(element); const inside = (value, size) => (value < 30 ? 30 - value : value > size - 30 ? size - 30 - value : 0);
      const x = inside(at.clientX, innerWidth); const y = inside(at.clientY, innerHeight);
      style.textContent = `#${id}{z-index:2147483000!important;${x || y ? `translate:${Math.round(x)}px ${Math.round(y)}px!important;` : ''}}`;
      return onTop(element);
    };
    const name = (element) => (element ? `${element.tagName}#${element.id}.${String(element.getAttribute('class') || '')} in ${element.closest('[id$="-window"]')?.id || '-'}` : 'nothing');
    const drag = async (from, to) => {
      // Released anywhere else this could mean "throw away", so each end must really be on top at the moment it is used.
      const point = (element, id) => { if (front(id, element)) return centre(element); report.tried.push(`${id} covered by ${name(hitAt(element))} at ${JSON.stringify(centre(element))} of ${innerWidth}x${innerHeight}`); return null; };
      if (!point(to, 'mail-window')) return;
      const start = point(from, 'inventory-window');
      if (!start) return;
      const fire = (target, kind, at, buttons) => {
        const common = { bubbles: true, cancelable: true, composed: true, view: window, buttons, ...at };
        target.dispatchEvent(new PointerEvent(`pointer${kind}`, { ...common, button: kind === 'move' ? -1 : 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
        target.dispatchEvent(new MouseEvent(`mouse${kind}`, { ...common, button: 0 }));
      };
      fire(from, 'down', start, 1); await pause(60);
      const end = point(to, 'mail-window');
      if (!end) { fire(from, 'move', start, 1); fire(from, 'up', start, 0); return; } // back where it was taken
      for (let i = 1; i <= 8; i += 1) {
        const at = { clientX: start.clientX + (end.clientX - start.clientX) * i / 8, clientY: start.clientY + (end.clientY - start.clientY) * i / 8 };
        fire(i === 8 ? to : document.elementFromPoint(at.clientX, at.clientY) || document.body, 'move', at, 1); await pause(25);
      }
      if (onTop(to)) { fire(to, 'up', end, 0); return; }
      report.tried.push(`slot covered before the drop by ${name(hitAt(to))}`);
      fire(from, 'move', start, 1); if (front('inventory-window', from)) fire(from, 'up', start, 0); else document.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 1 }));
    };
    const attach = async (id) => {
      for (let turn = 1; turn <= 3; turn += 1) {
        checkOpen();
        const from = await findInBag(id);
        if (!from || from.dataset.kind !== 'equipment' || from.dataset.locked === 'true') stop('mail-piece-missing');
        const to = byId('mc-slots').querySelector('.mc-slot.empty');
        if (!to) stop('mail-slots-mismatch');
        report.bagSlot ||= from.outerHTML.slice(0, 3000); report.tried.push(`${out.attached + 1}/${turn}`);
        const before = filled().length;
        await drag(from, to);
        if (await waitFor(() => isAttached(id) || filled().length > before, 2000)) {
          if (!isAttached(id) || filled().length !== before + 1) stop('mail-slots-mismatch');
          return;
        }
        if (visible(byId('mc-qty-cancel'))) { byId('mc-qty-cancel').click(); stop('mail-slots-mismatch'); }
        await pause(300);
      }
      stop('mail-attach-failed');
    };
    const exact = () => filled().length === work.pieces.length && work.pieces.every((piece) => isAttached(piece.id)) && byId('mc-name').value === work.to;
    const fees = () => [...byId('mc-sum').querySelectorAll('b')].map((node) => Number(node.textContent.replace(/\D/g, '')));
    const noSilver = () => !Number(byId('mc-silver').value.replace(/\D/g, ''));

    let savedBag = null; let category = '';
    try {
      check();
      await openWindow('inventory-window', 'bag-not-opened');
      category = bag().dataset.category || 'all';
      if (category !== 'equipment') { bag().querySelector('[data-category="equipment"]')?.click(); await pause(250); }
      savedBag = filters.bag.clear(); await pause(150);
      await openWindow('mail-window', 'mail-window-not-opened');
      if (!composing()) { byId('mail-compose-toggle')?.click(); if (!await waitFor(composing, 4000)) stop('mail-compose-not-opened'); await pause(200); }
      if (!await clearSlots()) stop('mail-slots-busy');
      if (!noSilver()) stop('mail-silver-filled');
      for (const piece of work.pieces) { await attach(piece.id); out.attached += 1; await pause(120); }
      const field = byId('mc-name'); field.focus(); setValue(field, work.to); await pause(250); field.blur(); await pause(250);
      if (field.value !== work.to) stop('mail-name-failed');
      checkOpen();
      report.slots = byId('mc-slots').innerHTML.slice(0, 6000);
      if (!exact()) stop('mail-slots-mismatch');
      out.fee = fees().at(-1) || 0;
      if (!noSilver() || !fees().length || fees().some((fee) => fee !== work.fee)) stop('mail-fee-changed');
      if (work.send) {
        const button = byId('mc-send'); const look = () => `${button.outerHTML} | ${byId('mc-msg').outerHTML}`; const message = () => plain(byId('mc-msg').textContent);
        if (!visible(button) || button.disabled) { report.answer = message(); stop('mail-send-disabled'); }
        const before = look();
        button.click();
        await pause(300);
        const armed = await waitFor(() => look() !== before && !button.disabled, 1500);
        report.armed = look();
        // Anything the game says that isn't an invitation to press again is a refusal, such as an unknown name.
        const said = message();
        if (said && !/อีกครั้ง|ยืนยัน/.test(said)) { report.answer = said; stop(`เกมแจ้งว่า: ${said}`); }
        if (!armed) stop('mail-not-armed');
        checkOpen();
        if (!exact() || !noSilver() || fees().some((fee) => fee !== work.fee)) stop('mail-slots-mismatch');
        out.pressed = true;
        button.click();
        const sent = await waitFor(() => !composing() || !filled().length, 10000);
        report.answer = message();
        if (!sent) stop(report.answer && report.answer !== said ? `เกมแจ้งว่า: ${report.answer}` : 'mail-no-answer');
      }
      out.success = true;
    } catch (cause) { out.reason = cause?.message || 'mail-failed'; } finally {
      style.remove();
      try {
        // Nothing of ours is left lying in an unsent mail.
        if (composing() && window.__lumivaraMailSendToken === opToken) { await clearSlots(); if (byId('mc-name').value === work.to) setValue(byId('mc-name'), ''); }
      } catch { /* the page went away or Save Mode is back; the bag is read again afterwards */ }
      if (savedBag) filters.bag.restore(savedBag);
      if (category && category !== 'equipment') bag()?.querySelector(`[data-category="${CSS.escape(category)}"]`)?.click();
      for (const id of opened) if (visible(byId(id))) document.querySelector(`[data-close="${id}"]`)?.click();
    }
    return out;
  }.toString()})(${JSON.stringify(token)}, ${JSON.stringify({ ...work, fee: FEE })}, (${gameWindowFilters.toString()})())`;
}

module.exports = { MAIL_REASONS, normalizeMail, mailTimeoutMs, mailSendScript };
