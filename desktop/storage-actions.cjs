'use strict';

const { gameWindowFilters } = require('./game-window-filters.cjs');
const { readBagSpace } = require('./bag-space.cjs');

// The storage half of the "จัดของ" page. Runs inside the game page through the game's own storage window; Save Mode must be off.
// One visit = open the storage window once, do everything asked, put the player's filters back, close it. 500 Silver pay for five minutes, in which
// the window can be opened again and again (user, 2027-01-02).
//   read      list every piece of gear in storage with its in-game id
//   deposit   put these pieces back from the bag; with `counted` only while the storage shows a free place
//   depositAll  press the game's own "store all equipment" button once. It leaves Preset pieces and takes locked ones (user, 2027-01-02).
//             pressed: the button was pressed; moved: how many more places of the storage are in use afterwards
//   expect    ids that were just stored: storage is read a second time when one of them is not seen
//   salvage   salvage these pieces straight from storage, one at a time
//   withdraw  take these pieces into the bag until it is nearly full
//   putBack   (test) return what this visit has just taken out
//   keepOpen  leave the window open when Save Mode comes back, so that a second script can go on with
//   reuse     the window that is still open; it never opens (and pays for) another one
//   endAt     no piece is started after this moment (Date.now()), so that the paid five minutes are enough; out.late says that some were left
// fee: 'none', 'paid', or 'maybe' when the button was pressed and the window was not seen. Only a pressed button, not what the game took:
// charged: true when the character's Silver fell by the price, false when it did not, null when the game did not show it. openedAt: when it was pressed.
// Pieces are found by in-game id and must still look exactly as they did when the user confirmed them (label).
// While the storage window is open a click on ANY bag slot deposits it, so only the ids in `deposit` are ever clicked there.

const GAME_ID = /^[\w-]{8,60}$/;
const ACTIONS = ['shop', 'salvage', 'market'];
const MAX_PIECES = 300;
const LIMITS = { weight: 0.85, freeSlots: 3 }; // the character cannot attack from 90% weight

function normalizeStorageJobs(raw) {
  const seen = new Set(); const jobs = {};
  for (const action of ACTIONS) {
    jobs[action] = [];
    for (const entry of Array.isArray(raw?.[action]) ? raw[action] : []) {
      const id = String(entry?.id || ''); const label = String(entry?.label || '').slice(0, 600); const price = Math.round(Number(entry?.price));
      if (!GAME_ID.test(id) || seen.has(id) || !label) return null;
      if (action === 'market' && !(price >= 1 && price <= 100_000_000)) return null;
      seen.add(id);
      jobs[action].push({ id, label, ...(action === 'market' ? { price } : {}) });
    }
  }
  return seen.size && seen.size <= MAX_PIECES ? jobs : null;
}

const visitTimeoutMs = (work) => 90_000 + 9_000 * ['deposit', 'salvage', 'withdraw'].reduce((sum, key) => sum + (work[key]?.length || 0) * (key === 'withdraw' && work.putBack ? 2 : 1), 0);

function storageVisitScript(token, work) {
  return `(${async function runStorageVisit(opToken, work, limits, filters, readBagSpace) {
    window.__lumivaraStorageToken = opToken;
    const silver = () => window[Symbol.for('lumivara.controller.silver')]?.live ?? null; let least = null;
    const watch = () => { const now = silver(); if (now !== null && (least === null || now < least)) least = now; };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)).then(watch);
    const byId = (id) => document.getElementById(id);
    const visible = (element) => Boolean(element) && !element.closest('[hidden]') && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
    const stop = (reason) => { throw new Error(reason); };
    const storage = () => byId('storage-window');
    const list = () => byId('storage-items');
    const check = () => {
      if (window.__lumivaraStorageToken !== opToken) stop('cancelled');
      if (visible(byId('battery-saver'))) stop('save-mode-on');
    };
    const checkOpen = () => { check(); if (!visible(storage())) stop('storage-closed'); if (storage().classList.contains('far')) stop('storage-far'); };
    const waitFor = async (ready, ms, guard = checkOpen) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) { guard(); if (ready()) return true; await pause(60); }
      return Boolean(ready());
    };
    const plain = (text) => String(text || '').replace(/[\u0000-\u001f\u200b-\u200f\u2060-\u2064\ufeff]/g, '').replace(/\s+/g, ' ').trim();

    // --- pieces in storage ---
    const gearSlots = () => [...list().querySelectorAll('.st-slot:not(.empty)[data-item-detail^="storevault:"]')];
    const idOf = (slot) => slot.dataset.itemDetail.slice('storevault:'.length);
    const slotOf = (id) => gearSlots().find((slot) => idOf(slot) === id);
    const describe = (slot) => {
      const extras = [...slot.querySelectorAll('.st-stats .row-extra')].map((node) => plain(node.textContent));
      const stats = [...slot.querySelectorAll('.st-stats .row-stat:not(.gear-set-name):not(.row-extra)')].map((node) => plain(node.textContent));
      const refine = Number(/\d+/.exec(slot.querySelector('.st-refine')?.textContent || '')?.[0]) || 0;
      const name = plain(slot.getAttribute('aria-label'));
      const setName = plain(slot.querySelector('.st-stats .gear-set-name')?.textContent);
      return { id: idOf(slot), name, refine, stats, extras, setName, locked: slot.dataset.locked === 'true', label: [`+${refine}`, name, setName, ...stats, ...extras].join(' · ') };
    };
    // Only the rows near the view exist in the page. The blank blocks above and below show whether the view itself is drawn.
    const drawn = () => {
      const pads = [...list().querySelectorAll('i.st-pad')]; const top = list().scrollTop; const bottom = top + list().clientHeight;
      const box = list().getBoundingClientRect();
      return pads.every((pad) => { const rect = pad.getBoundingClientRect(); const from = rect.top - box.top + top; const to = from + rect.height; return rect.height < 1 || to <= top + 1 || from >= bottom - 1; });
    };
    const scan = async (visit, from = 0) => {
      let complete = true;
      for (let top = from; ; top += Math.max(40, list().clientHeight * 0.6)) {
        checkOpen();
        const end = Math.max(0, list().scrollHeight - list().clientHeight);
        list().scrollTo({ top: Math.min(top, end), behavior: 'instant' }); list().dispatchEvent(new Event('scroll'));
        await pause(60);
        if (!await waitFor(drawn, 1500)) complete = false;
        if (visit()) return true;
        if (top >= end) return complete;
      }
    };
    // Pieces are asked for in the order of the list, so the search goes on from the view and starts again at the top only when that finds nothing.
    const findInStorage = async (id) => {
      const from = Math.max(0, list().scrollTop - list().clientHeight * 0.5);
      if (!slotOf(id)) await scan(() => Boolean(slotOf(id)), from);
      if (!slotOf(id) && from > 0) await scan(() => Boolean(slotOf(id)));
      return slotOf(id);
    };
    const problemOf = (slot, entry) => (!slot ? 'ไม่พบในคลังแล้ว' : slot.dataset.locked === 'true' ? 'ล็อกอยู่' : describe(slot).label !== entry.label ? 'ของไม่เหมือนตอนที่ยืนยัน' : '');

    // --- the bag beside it ---
    const grid = () => byId('inventory-window')?.querySelector('.bag-grid');
    const bagSlot = (id) => grid()?.querySelector(`.bag-slot[data-gear-id="${CSS.escape(id)}"]`);
    const findInBag = async (id) => {
      if (bagSlot(id)) return bagSlot(id);
      let scroller = null;
      for (let node = grid(); node && node !== document.body; node = node.parentElement) if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
      if (!scroller) return null;
      for (let top = 0; ; top += Math.max(60, scroller.clientHeight * 0.6)) {
        checkOpen();
        const end = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTo({ top: Math.min(top, end), behavior: 'instant' }); scroller.dispatchEvent(new Event('scroll'));
        await waitFor(() => bagSlot(id), 200);
        if (bagSlot(id)) return bagSlot(id);
        if (top >= end) return null;
      }
    };
    const space = () => {
      const now = readBagSpace(); return now.success ? now : null;
    };

    const out = { pieces: [], complete: false, deposited: [], salvaged: [], withdrawn: [], unsure: [], skipped: [], notes: [], full: false, space: null, fee: 'none', late: false, charged: null, openedAt: 0, places: null, pressed: false, moved: 0 }; let bad = 0; // pieces in a row that were not as confirmed
    const skip = (action, entry, reason) => out.skipped.push({ action, id: entry.id, reason });

    // How full the storage is, as the game shows it.
    const places = () => { const match = /([\d,]+)\s*\/\s*([\d,]+)/.exec(byId('storage-count')?.textContent || ''); if (!match) return null; const [used, max] = match.slice(1).map((text) => Number(text.replace(/,/g, ''))); return max > 0 ? { used, max } : null; };
    const late = () => { if (!work.endAt || Date.now() < work.endAt) return false; out.late = true; return true; };
    const deposit = async (entries) => {
      if (work.counted && entries.length && !await waitFor(places, 6000)) { out.notes.push('storage-count-unknown'); return; }
      for (const entry of entries) {
        checkOpen(); if (late()) return;
        const room = places(); if (work.counted && !(room && room.used < room.max)) { out.notes.push(room ? 'storage-full' : 'storage-count-unknown'); return; }
        const slot = await findInBag(entry.id);
        if (!slot) continue; // no longer in the bag, so nothing to put back
        if (slot.dataset.kind !== 'equipment') { skip('deposit', entry, 'อยู่ใน Preset'); continue; }
        if (work.counted && slot.dataset.locked === 'true') { skip('deposit', entry, 'ล็อกอยู่'); continue; }
        checkOpen(); // with the storage window closed the same click would do something else
        slot.click();
        if (await waitFor(() => !bagSlot(entry.id), 6000)) out.deposited.push(entry.id);
        else { out.notes.push(plain(byId('storage-result')?.textContent) || 'deposit-no-answer'); return; }
        await pause(250);
      }
    };
    const depositAll = async () => {
      const button = storage().querySelector('button[data-deposit-all="gear"]');
      if (!button || !visible(button) || button.disabled) stop('deposit-button-missing');
      if (!await waitFor(places, 6000)) stop('storage-count-unknown');
      const from = places(); if (from.used >= from.max) stop('storage-full');
      const asking = () => [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open]')].filter(visible); const known = new Set(asking());
      checkOpen(); button.click(); out.pressed = true;
      // Done when the count has stood still for a moment. A question of the game is never answered here.
      let used = from.used; let since = Date.now(); const deadline = Date.now() + 25000;
      while (Date.now() < deadline) {
        checkOpen(); if (asking().some((node) => !known.has(node))) stop('store-asks');
        const next = places()?.used ?? used; if (next !== used) { used = next; since = Date.now(); }
        if (Date.now() - since > (used > from.used ? 1500 : 8000)) break;
        await pause(150);
      }
      out.moved = used - from.used; if (out.moved <= 0) out.notes.push(plain(byId('storage-result')?.textContent) || 'deposit-no-answer');
    };
    const withdraw = async (entries) => {
      // The character goes on farming, so the numbers on the bag button move by themselves and can be late. What was taken out here is counted too, and the
      // higher number is believed.
      const first = space(); let taken = 0; let load = 0;
      for (const entry of entries) {
        checkOpen(); if (late()) return;
        const before = space();
        if (!before || !first) stop('bag-space-unknown');
        before.used = Math.max(before.used, first.used + taken); if (!before.percent && !first.percent) before.weight = Math.max(before.weight, first.weight + load);
        const slot = await findInStorage(entry.id); const problem = problemOf(slot, entry);
        if (problem) { skip('withdraw', entry, problem); bad += 1; if (entry.strict && bad >= 2) { out.notes.push('two-problems'); return; } continue; }
        bad = 0;
        const heavy = Number(/น้ำหนัก\s*([\d.]+)/.exec(plain(slot.dataset.tip).replace(/,/g, ''))?.[1]) || 0;
        if (before.weight + (before.percent ? 0 : heavy) > before.maxWeight * limits.weight || before.slots - before.used <= limits.freeSlots) { out.full = true; return; }
        if (slot.disabled) stop('storage-far');
        checkOpen();
        out.unsure.push(entry.id); // until the game answers
        const stored = places()?.used; slot.click();
        // Out of the list, and seen in the bag or missed by the storage's own count. The bag's count alone proves nothing while drops come in and potions go.
        if (!await waitFor(() => !slotOf(entry.id) && (Boolean(bagSlot(entry.id)) || places()?.used < stored || space()?.used > before.used), 7000)) { out.notes.push(plain(byId('storage-result')?.textContent) || 'withdraw-no-answer'); return; }
        out.unsure.pop(); out.withdrawn.push(entry.id); taken += 1; load += heavy;
        await pause(250);
      }
    };

    // The piece's own detail card, opened from storage. Nothing in the game's salvage window is used, so its filter preset stays as it is.
    const card = () => byId('gear-item-detail');
    const part = (name) => card()?.querySelector(`.${name}`);
    const closeCard = async () => {
      if (!visible(card())) return;
      if (visible(part('item-dismantle-row'))) part('item-dismantle-cancel')?.click();
      const close = part('item-detail-close');
      if (close) close.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await pause(120);
    };
    const cardText = () => plain(`${part('item-detail-name')?.textContent} ${part('item-detail-type')?.textContent} ${part('item-traits')?.textContent}`);
    const salvage = async (entries) => {
      for (const entry of entries) {
        checkOpen();
        const slot = await findInStorage(entry.id); const problem = problemOf(slot, entry);
        if (problem) { skip('salvage', entry, problem); continue; }
        const { name, stats } = describe(slot);
        slot.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
        if (!await waitFor(() => visible(card()), 1500)) { skip('salvage', entry, 'เปิดรายละเอียดของชิ้นนี้ไม่ได้'); continue; }
        const text = cardText();
        // The card must show every one of this piece's numbers; its full name is compared on the confirm row below.
        const numbers = stats.map((stat) => /[\d.]+/.exec(stat.replace(/,/g, ''))?.[0]).filter(Boolean); const shown = new Set(text.replace(/,/g, '').match(/[\d.]+/g) || []);
        if (numbers.some((value) => !shown.has(value))) { await closeCard(); skip('salvage', entry, 'รายละเอียดในเกมไม่ตรงกับชิ้นที่ยืนยัน'); continue; }
        const button = part('item-dismantle');
        if (!visible(button) || button.disabled) { await closeCard(); skip('salvage', entry, 'เกมไม่ให้ย่อยชิ้นนี้'); continue; }
        if (!visible(part('item-dismantle-row'))) button.click();
        if (!await waitFor(() => visible(part('item-dismantle-row')), 1500)) { await closeCard(); stop('salvage-confirm-missing'); }
        await pause(500); // the game ignores the confirm button for its first 350 ms
        checkOpen();
        if (cardText() !== text || !visible(part('item-dismantle-row')) || plain(part('item-dismantle-name')?.textContent) !== name || problemOf(slotOf(entry.id), entry)) { await closeCard(); stop('salvage-changed'); }
        part('item-dismantle-confirm').click();
        if (!await waitFor(() => !slotOf(entry.id), 8000)) { await closeCard(); stop('salvage-no-answer'); }
        out.salvaged.push(entry.id);
        await closeCard(); await pause(300);
      }
    };

    let before = null; let reason = ''; let opened = false; let saved = null; let savedBag = null; let bagCategory = '';
    // Each part stops on its own problem; the others still run.
    const attempt = async (run) => { try { await run(); } catch (cause) { const text = cause?.message || 'storage-failed'; if (!/^(salvage-|bag-space|deposit-button|storage-count|storage-full)/.test(text)) throw cause; out.notes.push(text); } };
    try {
      check();
      if (work.reuse) { checkOpen(); opened = true; }
      else if (!visible(storage())) {
        const premium = byId('menu-premium-button');
        if (premium && premium.getAttribute('aria-expanded') !== 'true') { premium.click(); await pause(300); }
        const button = document.querySelector('button[data-toggle="storage-window"]');
        if (!button || button.disabled) stop('storage-not-opened');
        check(); // nothing is paid when Save Mode is back
        before = silver(); watch(); button.click(); opened = true; out.fee = 'maybe'; out.openedAt = Date.now();
        if (!await waitFor(() => visible(storage()), 10000, check)) stop('storage-not-opened');
        out.fee = 'paid';
        await pause(500);
      }
      checkOpen();
      const cleared = await filters.storage.clear(); saved = cleared.saved;
      if (!cleared.clear) stop('storage-filter-stuck');
      if (!await waitFor(() => list().querySelector('.st-slot'), 5000)) stop('storage-empty');
      const bagWindow = byId('inventory-window');
      if ((work.deposit.length || work.putBack) && !visible(bagWindow)) stop('bag-not-opened');
      if (visible(bagWindow)) {
        bagCategory = bagWindow.dataset.category || 'all';
        if (bagCategory !== 'equipment') { bagWindow.querySelector('button[data-category="equipment"]')?.click(); await pause(200); }
        savedBag = filters.bag.clear(); await pause(150);
      }
      await deposit(work.deposit);
      if (work.depositAll) await attempt(depositAll);
      await attempt(() => salvage(work.salvage));
      await attempt(() => withdraw(work.withdraw));
      if (work.putBack) await deposit(out.withdrawn.map((id) => ({ id })));
      if (work.read) {
        const found = new Map();
        const look = () => scan(() => { for (const slot of gearSlots()) if (!found.has(idOf(slot))) found.set(idOf(slot), describe(slot)); return false; });
        out.complete = await look(); if (work.expect.some((id) => !found.has(id))) { await pause(1500); out.complete = await look() && out.complete; }
        out.pieces = [...found.values()];
      }
    } catch (cause) { reason = cause?.message || 'storage-failed'; } finally {
      try {
        if (savedBag) filters.bag.restore(savedBag);
        if (bagCategory && bagCategory !== 'equipment') byId('inventory-window')?.querySelector(`button[data-category="${CSS.escape(bagCategory)}"]`)?.click();
        if (saved) { list().scrollTo({ top: 0, behavior: 'instant' }); await filters.storage.restore(saved); }
      } catch (cause) { out.notes.push('filter-restore-failed'); }
      if (opened && visible(storage()) && !(work.keepOpen && reason === 'save-mode-on')) document.querySelector('[data-close="storage-window"]')?.click();
    }
    out.space = space(); out.places = places(); watch();
    if (out.openedAt && before !== null) { if (before - least < 400) await pause(Math.max(0, out.openedAt + 3000 - Date.now())); out.charged = before - least >= 400; }
    return { success: !reason, reason, ...out };
  }.toString()})(${JSON.stringify(token)}, ${JSON.stringify({ read: false, putBack: false, depositAll: false, expect: [], deposit: [], salvage: [], withdraw: [], ...work })}, ${JSON.stringify(LIMITS)}, (${gameWindowFilters.toString()})(), ${readBagSpace.toString()})`;
}

module.exports = { ACTIONS, normalizeStorageJobs, visitTimeoutMs, storageVisitScript };
