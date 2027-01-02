'use strict';

// Sells to the Silver shop, salvages and lists on the market the pieces the user confirmed on the "จัดของ" page.
// Runs inside the game page through the game's own windows; Save Mode must already be off.
// Every piece is found by its in-game id. Before each final button the script checks that exactly the confirmed pieces are
// selected and stops otherwise. Nothing is ever dropped or destroyed: "#bag-drop" and the red delete buttons are not used.

const { gameWindowFilters } = require('./game-window-filters.cjs');

const BATCH = 50;
const ACTIONS = ['shop', 'salvage', 'market'];
const GAME_ID = /^[\w-]{8,60}$/;

function normalizeJobs(raw) {
  const seen = new Set(); const jobs = {};
  for (const action of ACTIONS) {
    jobs[action] = [];
    for (const entry of Array.isArray(raw?.[action]) ? raw[action].slice(0, 300) : []) {
      const id = String(entry?.id || ''); const price = Math.round(Number(entry?.price));
      if (!GAME_ID.test(id) || seen.has(id)) return null; // a piece in two lists would be ambiguous
      if (action === 'market' && !(price >= 1 && price <= 100_000_000)) return null;
      seen.add(id);
      jobs[action].push({ id, name: String(entry.name || '').slice(0, 120), ...(action === 'market' ? { price } : {}) });
    }
  }
  return seen.size ? jobs : null;
}

const actionTimeoutMs = (jobs) => 60_000 + 25_000 * (Math.ceil(jobs.shop.length / BATCH) + Math.ceil(jobs.salvage.length / BATCH)) + 25_000 * jobs.market.length
  + 1_500 * (jobs.shop.length + jobs.salvage.length);

function bagActionScript(token, jobs) {
  return `(${async function runBagActions(opToken, work, batchSize, filters) {
    window.__lumivaraBagActionToken = opToken;
    const canceled = () => window.__lumivaraBagActionToken !== opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const byId = (id) => document.getElementById(id);
    const visible = (element) => Boolean(element) && !element.closest('[hidden]') && getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
    const number = (element) => Number((element?.textContent || '').replace(/\D/g, '')) || 0;
    const stop = (reason) => { throw new Error(reason); };
    const check = () => { if (canceled()) stop('cancelled'); if (visible(byId('battery-saver'))) stop('save-mode-on'); };
    const waitFor = async (ready, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) { check(); if (ready()) return true; await pause(80); }
      return Boolean(ready());
    };
    const opened = new Set();
    const openWindow = async (id, reason) => {
      if (visible(byId(id))) return;
      const button = document.querySelector(`button[data-toggle="${id}"]`);
      if (!button || button.disabled) stop(reason);
      button.click(); opened.add(id);
      if (!await waitFor(() => visible(byId(id)), 6000)) stop(reason);
      await pause(200);
    };
    const closeWindow = (id) => { if (visible(byId(id))) document.querySelector(`[data-close="${id}"]`)?.click(); };

    // --- the bag ---
    const bag = () => byId('inventory-window');
    const grid = () => bag()?.querySelector('.bag-grid');
    const slotOf = (id) => grid()?.querySelector(`.bag-slot[data-gear-id="${CSS.escape(id)}"]`);
    const picking = () => bag()?.dataset.pick === 'true';
    let bagCategory = ''; let savedFilters = null;
    const openBag = async () => {
      await openWindow('inventory-window', 'bag-not-opened');
      bagCategory ||= bag().dataset.category || 'all';
      if (bag().dataset.category !== 'equipment') { bag().querySelector('[data-category="equipment"]')?.click(); await pause(250); }
      if (!savedFilters) { savedFilters = filters.bag.clear(); await pause(150); } // the player's own filters would hide pieces
    };
    // Only the rows on screen exist in the page, so the bag is scrolled until the piece shows up.
    const findSlot = async (id) => {
      if (slotOf(id)) return slotOf(id);
      let scroller = null;
      for (let node = grid(); node && node !== document.body; node = node.parentElement) if (node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { scroller = node; break; }
      if (!scroller) return null;
      for (let top = 0; ; top += Math.max(60, scroller.clientHeight * 0.6)) {
        check();
        const end = scroller.scrollHeight - scroller.clientHeight;
        scroller.scrollTo({ top: Math.min(top, end), behavior: 'instant' }); scroller.dispatchEvent(new Event('scroll'));
        await waitFor(() => slotOf(id), 160);
        if (slotOf(id)) return slotOf(id);
        if (top >= end) return null;
      }
    };
    // Preset, worn and locked pieces are left alone even if they were confirmed: they may have changed since.
    const plain = (text) => String(text || '').replace(/[\u0000-\u001f\u200b-\u200f\u2060-\u2064\ufeff]/g, '').trim();
    const problemOf = (slot, entry) => (!slot ? 'ไม่พบในกระเป๋าแล้ว' : slot.dataset.kind !== 'equipment' ? 'อยู่ใน Preset' : slot.dataset.locked === 'true' ? 'ล็อกอยู่'
      : entry.name && plain(slot.dataset.name) !== entry.name ? 'ชื่อไม่ตรงกับที่ยืนยัน' : '');

    const skipped = []; const tried = []; const notes = [];
    const skip = (action, entry, reason) => skipped.push({ action, id: entry.id, reason });

    const salvage = async (entries) => {
      await openBag();
      if (picking()) { byId('bag-pick').click(); await pause(150); } // starts from an empty selection
      if (!byId('bag-pick') || !byId('bag-pick-salvage')) stop('salvage-not-available');
      byId('bag-pick').click();
      if (!await waitFor(picking, 2000)) stop('salvage-not-available');
      const picked = [];
      for (const entry of entries) {
        const slot = await findSlot(entry.id); const problem = problemOf(slot, entry);
        if (problem) { skip('salvage', entry, problem); continue; }
        slot.click();
        if (await waitFor(() => slotOf(entry.id)?.getAttribute('data-pick') === 'on', 1000)) picked.push(entry);
        else skip('salvage', entry, 'เลือกในเกมไม่ได้');
      }
      if (!picked.length) return;
      if (!await waitFor(() => number(byId('bag-pick-salvage-count')) === picked.length && number(byId('bag-pick-count')) === picked.length, 1500)) stop('salvage-count-mismatch');
      byId('bag-pick-salvage').click();
      const card = byId('bag-pick-confirm');
      if (!await waitFor(() => visible(card), 2000)) stop('salvage-confirm-missing');
      await pause(500); check();
      if (card.dataset.mode !== 'salvage' || number(byId('bag-pick-gear-count')) !== picked.length || !byId('bag-pick-stacks').hidden || !byId('bag-pick-skip').hidden) {
        byId('bag-pick-cancel').click(); stop('salvage-count-mismatch');
      }
      tried.push(...picked.map((entry) => ({ action: 'salvage', id: entry.id })));
      byId('bag-pick-yes').click();
      const last = picked.at(-1).id;
      await waitFor(() => !slotOf(last), 8000);
      await pause(600);
      if (picking()) byId('bag-pick').click();
    };

    const sellToShop = async (entries) => {
      const root = 'merchant-window';
      await openWindow(root, 'shop-not-available');
      document.querySelector('[data-merchant-tab="sell"]')?.click();
      const source = document.querySelector('#merchant-source [data-sell-source="bag"]');
      if (visible(source)) source.click();
      byId('merchant-filter-reset')?.click();
      if (!byId('merchant-clear').disabled) byId('merchant-clear').click();
      await pause(200);
      const inBasket = () => [...document.querySelectorAll('#merchant-basket-items .sale-row')].map((row) => row.dataset.basketId);
      if (inBasket().length) stop('shop-basket-not-empty');
      const picked = []; let bad = 0;
      for (const entry of entries) {
        check(); if (entry.strict && bad >= 2) { if (!byId('merchant-clear').disabled) byId('merchant-clear').click(); stop('two-problems'); }
        const key = `gear:${entry.id}`;
        const row = document.querySelector(`#merchant-items [data-sale-id="${CSS.escape(key)}"]`);
        if (!row) { skip('shop', entry, 'ร้านไม่รับ (ล็อก อยู่ใน Preset หรือไม่อยู่ในกระเป๋าแล้ว)'); bad += 1; continue; }
        row.click();
        if (await waitFor(() => inBasket().includes(key), 1000)) { picked.push(entry); bad = 0; } else { skip('shop', entry, 'เลือกในเกมไม่ได้'); bad += 1; }
      }
      if (entries[0]?.strict && bad >= 2) { if (!byId('merchant-clear').disabled) byId('merchant-clear').click(); stop('two-problems'); }
      if (!picked.length) return;
      const basket = inBasket();
      if (basket.length !== picked.length || picked.some((entry) => !basket.includes(`gear:${entry.id}`))) { byId('merchant-clear').click(); stop('shop-basket-mismatch'); }
      const button = byId('merchant-sell');
      if (!visible(byId(root)) || !visible(button) || button.disabled) { byId('merchant-clear').click(); stop('shop-not-available'); }
      tried.push(...picked.map((entry) => ({ action: 'shop', id: entry.id })));
      const total = byId('merchant-total')?.textContent?.trim() || '';
      byId('merchant-result').textContent = ''; // so an answer to an earlier sale is not taken for this one
      button.click();
      const answered = await waitFor(() => !inBasket().length || byId('merchant-result').textContent.trim(), 12000);
      if (!answered || inBasket().length) { if (!byId('merchant-clear').disabled) byId('merchant-clear').click(); stop('shop-sale-failed'); }
      if (total) notes.push(`ขายร้านได้ ${total}`);
      await pause(400);
    };

    // One piece at a time. The game's own "sell on the market" button of the piece opens the page with it selected.
    const listOnMarket = async (entry) => {
      closeWindow('market-window');
      await openBag();
      if (picking()) { byId('bag-pick').click(); await pause(150); }
      const slot = await findSlot(entry.id); const problem = problemOf(slot, entry);
      if (problem) { skip('market', entry, problem); return; }
      slot.click();
      if (!await waitFor(() => slotOf(entry.id)?.getAttribute('aria-pressed') === 'true', 2000)) { skip('market', entry, 'เลือกในเกมไม่ได้'); return; }
      const sell = document.querySelector('#gear-item-detail .item-market-sell');
      if (!await waitFor(() => visible(sell), 1500) || sell.getAttribute('aria-disabled') === 'true') { skip('market', entry, sell?.title || sell?.dataset.tip || 'ลงตลาดไม่ได้'); return; }
      sell.click();
      if (!await waitFor(() => visible(byId('market-window')) && visible(byId('market-sell-price')), 5000)) stop('market-not-available');
      opened.add('market-window');
      const input = byId('market-sell-price');
      input.value = String(entry.price); input.dispatchEvent(new Event('input', { bubbles: true }));
      await pause(150);
      const why = byId('market-sell-problem')?.textContent.trim();
      if (why || byId('market-sell-submit').disabled) stop(`ลงตลาดไม่ได้: ${why || 'ปุ่มตั้งขายกดไม่ได้'}`); // full, or not enough Silver: the next pieces would fail too
      if (Number(byId('market-sell-price').value) !== entry.price) stop('market-price-mismatch');
      byId('market-sell-submit').click();
      const card = byId('market-confirm');
      if (!await waitFor(() => visible(card), 2000)) stop('market-confirm-missing');
      if (number(byId('market-confirm-price')) !== entry.price) { byId('market-confirm-no').click(); stop('market-price-mismatch'); }
      // The confirm button ignores clicks for about half a second after it appears.
      await pause(700); check();
      tried.push({ action: 'market', id: entry.id });
      for (let i = 0; i < 6 && visible(card); i += 1) { byId('market-confirm-yes').click(); await pause(400); }
      if (visible(card)) { byId('market-confirm-no').click(); tried.pop(); stop('market-confirm-failed'); }
      if (!await waitFor(() => !slotOf(entry.id), 12000)) stop('market-no-answer');
      await pause(300);
    };

    let reason = '';
    // Each kind of work stops on its own problem; the others still run.
    const attempt = async (run) => { if (canceled()) return; try { await run(); } catch (cause) { const text = cause?.message || 'bag-action-failed'; if (text === 'cancelled' || text === 'save-mode-on') throw cause; notes.push(text); } };
    try {
      check();
      await attempt(async () => { for (let i = 0; i < work.shop.length; i += batchSize) await sellToShop(work.shop.slice(i, i + batchSize)); });
      closeWindow('merchant-window');
      await attempt(async () => { for (let i = 0; i < work.salvage.length; i += batchSize) await salvage(work.salvage.slice(i, i + batchSize)); });
      await attempt(async () => { for (const entry of work.market) await listOnMarket(entry); });
    } catch (cause) { reason = cause?.message || 'bag-action-failed'; } finally {
      const cancelCard = byId('bag-pick-cancel'); if (visible(cancelCard)) cancelCard.click();
      const cancelMarket = byId('market-confirm-no'); if (visible(cancelMarket)) cancelMarket.click();
      if (picking()) byId('bag-pick')?.click();
      if (savedFilters) filters.bag.restore(savedFilters);
      if (bagCategory && bag()?.dataset.category !== bagCategory) bag()?.querySelector(`[data-category="${CSS.escape(bagCategory)}"]`)?.click();
      for (const id of opened) closeWindow(id);
    }
    return { success: !reason, reason, tried, skipped, notes };
  }.toString()})(${JSON.stringify(token)}, ${JSON.stringify(jobs)}, ${BATCH}, (${gameWindowFilters.toString()})())`;
}

module.exports = { ACTIONS, normalizeJobs, actionTimeoutMs, bagActionScript };
