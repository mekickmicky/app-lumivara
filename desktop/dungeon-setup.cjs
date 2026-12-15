'use strict';

// Dungeon (Forgotten Depths) setup, ported from my-game-helper runDungeonSetup():
//   prepare: Bot "attack all" on, withdraw N Dungeon Tickets from storage, Bot attack range limit off.
//   restore: "attack all" off, range limit on.
// Runs inside the game page. Save Mode must already be unlocked (the caller holds game access).

const DUNGEON_TICKET_ITEM_ID = 'depths_map';

function dungeonSetupScript(restore, amount) {
  return `(${async function runDungeonSetup(isRestore, ticketAmount, ticketItemId) {
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const hidden = (element) => {
      if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return true;
      const style = getComputedStyle(element);
      return style.display === 'none' || style.visibility === 'hidden';
    };
    const waitFor = async (check, timeoutMs, message) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const value = check();
        if (value) return value;
        await pause(100);
      }
      throw new Error(message);
    };
    const setCheckbox = (input, checked) => {
      if (!input || input.disabled) throw new Error('ไม่พบตัวเลือกที่ใช้งานได้ในหน้าตั้งค่าบอท');
      if (input.checked !== checked) input.click();
      if (input.checked !== checked) throw new Error('เปลี่ยนตัวเลือกในหน้าตั้งค่าบอทไม่ได้');
    };
    const setField = (field, value) => {
      if (field.value === value) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
      if (setter) setter.call(field, value); else field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const slotCount = (slot) => {
      const text = slot.querySelector('b, .bag-count, .bag-qty, .bag-amount')?.textContent || slot.getAttribute('data-count')
        || slot.getAttribute('data-quantity') || slot.getAttribute('aria-label') || slot.textContent || '';
      const match = String(text).match(/\b\d[\d,]*\b/);
      return Number((match ? match[0] : '0').replace(/,/g, '')) || 0;
    };
    const storageWindow = () => document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');

    const withdrawTickets = async (wanted) => {
      let opened = false;
      if (hidden(storageWindow())) {
        const premium = document.getElementById('menu-premium-button');
        if (premium && premium.getAttribute('aria-expanded') !== 'true') { premium.click(); await pause(300); }
        const openButton = document.querySelector('button[data-toggle="storage-window"]');
        if (!openButton) throw new Error('ไม่พบปุ่มเปิดคลัง');
        openButton.click();
        opened = true;
        await waitFor(() => !hidden(storageWindow()), 10000, 'เปิดคลังไม่สำเร็จ');
      }
      const storage = storageWindow();
      const search = storage.querySelector('#storage-search');
      const previousSearch = search ? search.value : '';
      try {
        const tab = [...storage.querySelectorAll('button[data-tab="usable"]')].find((button) => !hidden(button));
        if (!tab) throw new Error('ไม่พบแท็บไอเท็มใช้งานในคลัง');
        if (tab.getAttribute('aria-pressed') !== 'true') {
          tab.click();
          await waitFor(() => tab.getAttribute('aria-pressed') === 'true', 3000, 'เปลี่ยนแท็บคลังไม่สำเร็จ');
        }
        if (!search) throw new Error('ไม่พบช่องค้นหาในคลัง');
        setField(search, 'Dungeon Ticket');
        const findSlot = () => [...document.querySelectorAll('#storage-items .st-slot:not(.empty)')]
          .find((slot) => slot.getAttribute('data-item-detail') === 'storestack:' + ticketItemId);
        const slot = await waitFor(findSlot, 5000, 'ไม่พบ Dungeon Ticket ในคลัง');
        if (slot.disabled) throw new Error('ตอนนี้ดึง Dungeon Ticket จากคลังไม่ได้');
        slot.click();
        await waitFor(() => document.getElementById('withdraw-amount') && !hidden(document.getElementById('withdraw-detail')), 5000, 'ไม่พบหน้าต่างจำนวนที่จะนำออก');
        const input = document.getElementById('withdraw-amount');
        const maximum = Number(input.max);
        if (Number.isFinite(maximum) && maximum > 0 && wanted > maximum) throw new Error('ใบดันในคลังมีแค่ ' + maximum + ' ใบ');
        setField(input, String(wanted));
        const confirm = document.getElementById('withdraw-confirm');
        if (!confirm || confirm.disabled) throw new Error('ไม่พบปุ่มนำออกที่ใช้งานได้');
        confirm.click();
        await pause(500);
        if (Number.isFinite(maximum) && maximum > 0) {
          await waitFor(() => {
            const remainingSlot = findSlot();
            const remaining = remainingSlot ? (slotCount(remainingSlot) || 1) : 0;
            return remaining === maximum - wanted;
          }, 5000, 'กดดึงใบดันแล้วแต่ยอดในคลังยังไม่ยืนยัน กรุณาตรวจจำนวนใบก่อนลองอีกครั้ง');
        }
        return wanted;
      } finally {
        if (search) setField(search, previousSearch);
        if (opened && !hidden(storageWindow())) storageWindow().querySelector('[data-close="storage-window"]')?.click();
      }
    };

    let attackAllChanged = false;
    let tickets = 0;
    try {
      const name = document.getElementById('mm-player-name')?.textContent?.trim();
      if (!name || name === '-') throw new Error('ยังไม่ได้เข้าตัวละคร');
      await waitFor(() => document.querySelectorAll('#bot-attack-all[type="checkbox"], #bot-range-enabled[type="checkbox"]').length === 2,
        5000, 'ไม่พบตัวเลือกตีทุกอย่าง/จำกัดระยะในหน้าตั้งค่าบอท');
      setCheckbox(document.getElementById('bot-attack-all'), !isRestore);
      attackAllChanged = true;
      if (!isRestore) tickets = await withdrawTickets(ticketAmount);
      setCheckbox(document.getElementById('bot-range-enabled'), isRestore);
      return { success: true, message: isRestore ? 'คืนค่าแล้ว · ปิดตีทุกอย่าง · เปิดจำกัดระยะตี'
        : 'พร้อมแล้ว · เปิดตีทุกอย่าง · ดึงใบดัน ' + tickets + ' ใบ · ปิดจำกัดระยะตี' };
    } catch (error) {
      return { success: false, message: ['ตั้งค่าไม่ครบ',
        attackAllChanged ? (isRestore ? 'ปิดตีทุกอย่างแล้ว' : 'เปิดตีทุกอย่างแล้ว') : '',
        tickets ? 'ดึงใบดันแล้ว ' + tickets + ' ใบ' : '',
        error && error.message ? error.message : String(error)].filter(Boolean).join(' · ') };
    }
  }})(${restore === true}, ${Number(amount) || 0}, ${JSON.stringify(DUNGEON_TICKET_ITEM_ID)})`;
}

function normalizeTicketAmount(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= 1 && amount <= 999 ? amount : null;
}

module.exports = { dungeonSetupScript, normalizeTicketAmount };
