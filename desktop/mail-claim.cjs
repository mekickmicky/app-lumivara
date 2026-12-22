'use strict';

// Claims everything in the game's mailbox once: open it with its key (L), wait for "รับของทั้งหมด"
// (#mail-claim-all) to become clickable, click it once, wait for the game to answer, then close the window
// with the same key (user 2026-12-22: L again closes it).
// Runs inside the game page; Save Mode must already be off. No other mail button is ever clicked.

function mailClaimScript(token) {
  return `(${async function claimAllMail(opToken) {
    window.__lumivaraMailClaimToken = opToken;
    const canceled = () => window.__lumivaraMailClaimToken !== opToken;
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const visible = (element) => {
      if (!element || element.closest('[hidden], [aria-hidden="true"]')) return false;
      return typeof element.checkVisibility === 'function' ? element.checkVisibility({ visibilityProperty: true })
        : getComputedStyle(element).display !== 'none' && getComputedStyle(element).visibility !== 'hidden';
    };
    const claimButton = () => document.getElementById('mail-claim-all');
    const enabled = () => { const button = claimButton(); return visible(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true'; };
    let appeared = null; // the window that showed up after pressing the key, in case its id is not mail-window
    const openWindows = () => [...document.querySelectorAll('[id$="-window"]')].filter(visible);
    const panel = () => document.getElementById('mail-window') || claimButton()?.closest('[id$="-window"]') || appeared;
    const isOpen = () => visible(panel()) || visible(claimButton());
    const waitFor = async (check, ms) => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline && !canceled()) {
        if (check()) return true;
        await pause(100);
      }
      return !canceled() && Boolean(check());
    };
    const saveModeOn = () => visible(document.getElementById('battery-saver'));
    // The player may have moved the window to another key in the game's settings.
    const windowKey = () => {
      try {
        const saved = JSON.parse(localStorage.getItem('pixelrpg.keybinds.v1') || 'null')?.key?.['panel:mail-window'];
        return typeof saved === 'string' ? saved : 'KeyL';
      } catch { return 'KeyL'; }
    };
    // One event on document only: the key toggles the window, a second one would undo the first.
    const pressKey = async () => {
      const code = windowKey();
      if (!code) return false;
      const options = { code, key: code.replace(/^Key/, '').toLowerCase(), bubbles: true, cancelable: true };
      document.dispatchEvent(new KeyboardEvent('keydown', options));
      await pause(60);
      document.dispatchEvent(new KeyboardEvent('keyup', options));
      return true;
    };
    const claim = async () => {
      if (saveModeOn()) return { success: false, reason: 'save-mode-on' };
      if (!isOpen()) {
        const before = openWindows();
        const pressed = await pressKey();
        const opened = () => {
          if (!isOpen()) appeared = openWindows().find((item) => !before.includes(item)) || null;
          return isOpen();
        };
        if (!await waitFor(opened, pressed ? 3000 : 0) && !canceled()) document.querySelector('button[data-toggle="mail-window"]')?.click();
        if (!await waitFor(opened, 3000)) return { success: false, reason: canceled() ? 'cancelled' : 'mail-window-not-opened' };
      }
      // The button stays unclickable while the mail list loads, and also when there is nothing to claim.
      if (!await waitFor(enabled, 8000)) return canceled() ? { success: false, reason: 'cancelled' } : { success: true, claimed: false };
      await pause(300);
      if (canceled()) return { success: false, reason: 'cancelled' };
      if (saveModeOn()) return { success: false, reason: 'save-mode-on' };
      if (!enabled()) return { success: true, claimed: false };
      claimButton().click();
      // Claimed = the button can no longer be clicked and stays that way.
      const deadline = Date.now() + 12000;
      let offSince = 0;
      while (Date.now() < deadline) {
        await pause(100);
        if (canceled()) return { success: false, reason: 'cancelled' };
        if (enabled()) offSince = 0;
        else if (!offSince) offSince = Date.now();
        else if (Date.now() - offSince >= 1500) return { success: true, claimed: true };
      }
      return { success: false, reason: 'mail-claim-not-confirmed' };
    };
    const close = async () => {
      if (!isOpen()) return true;
      const waitClosed = async () => {
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline && isOpen()) await pause(100);
        return !isOpen();
      };
      if (await pressKey() && await waitClosed()) return true;
      // The key did nothing: use the window's own close button.
      const root = panel();
      const button = root && [...root.querySelectorAll('[data-close]')].find(visible);
      if (button) { button.click(); return waitClosed(); }
      return !isOpen();
    };
    let result;
    try { result = await claim(); }
    catch (error) { result = { success: false, reason: error?.message || String(error) }; }
    let closed = false;
    try { closed = await close(); } catch { /* reported below */ }
    return { ...result, closed };
  }.toString()})(${JSON.stringify(token)})`;
}

module.exports = { mailClaimScript };
