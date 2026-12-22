function createDashboardMaintenanceController({
  getAccounts,
  isEligible,
  runAccount,
  onStatus = () => {},
  now = Date.now,
  retryMs = 60_000,
  loginRetryMs = 5_000,
  intervalMs = 1_000,
  refreshMs = 2 * 60 * 60 * 1_000,
}) {
  const dueAt = new Map();
  const statuses = new Map();
  const requested = new Map();
  // Accounts that just entered the game and have no storage reading yet: retried every loginRetryMs until one succeeds,
  // then back to the normal refreshMs schedule.
  const loginPending = new Set();
  let timer = null;
  let stopped = true;
  let running = null;
  let pumping = false;
  let generation = 0;

  const publish = (accountId, status, details = {}) => {
    const value = { accountId, status, ...details, updatedAt: new Date(now()).toISOString() };
    statuses.set(accountId, value);
    onStatus(value);
  };

  const reconcile = () => {
    const accounts = getAccounts();
    const ids = new Set(accounts.map((account) => account.id));
    for (const id of dueAt.keys()) if (!ids.has(id)) dueAt.delete(id);
    for (const id of statuses.keys()) if (!ids.has(id)) statuses.delete(id);
    if (running && !ids.has(running.accountId)) running.controller.abort();
    for (const id of requested.keys()) if (!ids.has(id)) requested.delete(id);
    for (const id of loginPending) if (!ids.has(id)) loginPending.delete(id);
    for (const account of accounts) {
      if (!dueAt.has(account.id)) dueAt.set(account.id, now());
      if (!statuses.has(account.id)) publish(account.id, 'queued', { nextAttemptAt: new Date(dueAt.get(account.id)).toISOString() });
    }
  };

  // Schedules the next try after a deferred or failed task.
  const defer = (accountId, reason, details, status = 'deferred') => {
    const loginCheck = loginPending.has(accountId) && reason === 'storage-refresh';
    const next = now() + (loginCheck ? loginRetryMs : retryMs);
    // A Save Mode task that has to wait must not push the login storage read back.
    if (reason === 'storage-refresh' || !loginPending.has(accountId)) dueAt.set(accountId, next);
    if (reason === 'mode-sync') requested.set(accountId, { reason, notBefore: next });
    publish(accountId, status, { ...details, loginCheck, nextAttemptAt: new Date(next).toISOString() });
  };

  const pump = async () => {
    if (stopped || running || pumping) return;
    pumping = true;
    try {
    reconcile();
    const accounts = getAccounts();
    const candidates = [
      ...accounts.filter((account) => requested.has(account.id) && requested.get(account.id).notBefore <= now())
        .map((account) => ({ account, reason: requested.get(account.id).reason })),
      // Longest waiting first, so one account that keeps failing cannot hold back the others.
      ...accounts.filter((account) => loginPending.has(account.id) && (dueAt.get(account.id) ?? Infinity) <= now())
        .sort((a, b) => dueAt.get(a.id) - dueAt.get(b.id)).map((account) => ({ account, reason: 'storage-refresh' })),
      ...accounts.filter((account) => !requested.has(account.id) && !loginPending.has(account.id) && (dueAt.get(account.id) ?? Infinity) <= now())
        .map((account) => ({ account, reason: 'storage-refresh' })),
    ];
    for (const { account, reason } of candidates) {
      let eligibility;
      try { eligibility = await isEligible(account, reason, { login: loginPending.has(account.id) }); } catch (error) { eligibility = { eligible: false, reason: error.message || 'preflight-failed' }; }
      if (stopped) return;
      if (!eligibility?.eligible) {
        defer(account.id, reason, { reason: eligibility?.reason || 'not-ready' },
          eligibility?.reason === 'automation-active' ? 'deferred-automation' : 'deferred');
        continue;
      }
      const controller = new AbortController();
      const ticket = { accountId: account.id, controller, generation, reason };
      if (requested.get(account.id)?.reason === reason) requested.delete(account.id);
      running = ticket;
      publish(account.id, 'running', { task: reason });
      try {
        const result = await runAccount(account, { signal: controller.signal, generation: ticket.generation, reason, login: loginPending.has(account.id) });
        if (stopped || running !== ticket || controller.signal.aborted) return;
        const completedAt = now();
        if (result?.success) {
          if (reason === 'storage-refresh') {
            loginPending.delete(account.id);
            dueAt.set(account.id, completedAt + refreshMs);
            // The count was read but the page was not put back as wanted: retry only Save Mode, not the storage window.
            if (result.cleanupError && !requested.has(account.id)) requested.set(account.id, { reason: 'mode-sync', notBefore: completedAt + loginRetryMs });
          }
          const next = dueAt.get(account.id) ?? completedAt + refreshMs;
          publish(account.id, 'complete', { task: reason, completedAt: new Date(completedAt).toISOString(), nextAttemptAt: new Date(next).toISOString(), storage: result.storage ?? null, saveMode: result.saveMode });
        } else if (result?.reason === 'storage-count-unavailable') {
          // Storage did open, and opening it can cost silver: wait for the normal schedule instead of opening it again and again.
          loginPending.delete(account.id);
          dueAt.set(account.id, completedAt + refreshMs);
          publish(account.id, 'deferred', { reason: result.reason, nextAttemptAt: new Date(completedAt + refreshMs).toISOString() });
        } else {
          defer(account.id, reason, { reason: result?.reason || 'operation-failed' });
        }
      } catch (error) {
        if (!stopped && running === ticket && !controller.signal.aborted) {
          defer(account.id, reason, { reason: error.message || 'operation-failed' });
        }
      } finally {
        if (running === ticket) running = null;
      }
      return;
    }
    } finally {
      pumping = false;
    }
  };

  function start() {
    if (!stopped) return;
    stopped = false;
    generation += 1;
    reconcile();
    void pump();
    timer = setInterval(() => void pump(), intervalMs);
  }

  function stop() {
    if (stopped) return;
    stopped = true;
    generation += 1;
    if (timer) clearInterval(timer);
    timer = null;
    running?.controller.abort();
    if (running) publish(running.accountId, 'canceling');
  }

  function invalidate(accountId) {
    if (running?.accountId !== accountId) return false;
    running.controller.abort();
    publish(accountId, 'canceling', { reason: 'account-selected' });
    return true;
  }

  // Right after entering the game: read storage now and keep retrying every loginRetryMs until a reading comes back.
  // Does not replace a pending mode-sync.
  function refreshAtLogin(accountId) {
    if (!getAccounts().some((account) => account.id === accountId)) return false;
    loginPending.add(accountId);
    dueAt.set(accountId, now());
    if (!stopped) void pump();
    return true;
  }

  // The count is already known (the player opened storage, or a read finished after it was cancelled): no need to open it again.
  function markStorageRead(accountId) {
    if (!loginPending.delete(accountId)) return;
    dueAt.set(accountId, now() + refreshMs);
    publish(accountId, 'complete', { task: 'storage-refresh', completedAt: new Date(now()).toISOString(), nextAttemptAt: new Date(dueAt.get(accountId)).toISOString() });
  }

  function request(accountId, reason = 'mode-sync') {
    if (!getAccounts().some((account) => account.id === accountId)) return false;
    requested.set(accountId, { reason, notBefore: now() });
    if (running?.accountId === accountId) running.controller.abort();
    if (!stopped) void pump();
    return true;
  }

  return {
    start,
    stop,
    reconcile,
    invalidate,
    request,
    refreshAtLogin,
    markStorageRead,
    isLoginPending: (accountId) => loginPending.has(accountId),
    tick: () => pump(),
    snapshot: () => [...statuses.values()],
    isRunning: (accountId) => running?.accountId === accountId,
  };
}

// alreadyOpened: the app opened storage itself (V key) just before this script, so the script closes it.
function dashboardMaintenanceScript(reason, desiredSave, opToken, alreadyOpened = false) {
  return `(${async function runMaintenance(task, wanted, token, alreadyOpen) {
    const visible = (element) => {
      if (!element || element.hidden || element.hasAttribute('hidden') || element.getAttribute('aria-hidden') === 'true') return false;
      const style = getComputedStyle(element);
      return style.display !== 'none' && style.visibility !== 'hidden';
    };
    const saver = () => visible(document.getElementById('battery-saver'));
    const storageWindow = () => document.getElementById('storage-window') || document.querySelector('[data-window="storage-window"]');
    const isStorageOpen = () => visible(storageWindow());
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const canceled = () => window.__lumivaraMaintenanceToken !== token;
    if (typeof wanted === 'boolean') window.__lumivaraMaintenanceDesiredSave = wanted;
    window.__lumivaraMaintenanceToken = token;
    let openedStorage = alreadyOpen;
    let openedMenu = null;
    let data = null;
    let wasSaved = false;
    let cleanupError = '';
    const ensureSaver = async (target, cleanup = false) => {
      if (saver() === target) return true;
      if (!target) {
        const slider = document.querySelector('.bs-unlock');
        if (!slider) return false;
        const knob = slider.querySelector('.bs-unlock-knob') || slider;
        const box = slider.getBoundingClientRect(), knobBox = knob.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return false;
        const y = box.top + box.height / 2;
        const startX = Math.max(box.left, knobBox.left + knobBox.width / 2);
        const endX = box.right - Math.max(knobBox.width / 2, 1);
        const dispatch = (type, x) => {
          const options = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0,
            buttons: type.endsWith('up') ? 0 : 1, pointerId: 1, pointerType: 'mouse' };
          if (type.startsWith('pointer') && typeof PointerEvent === 'function') knob.dispatchEvent(new PointerEvent(type, options));
          else knob.dispatchEvent(new MouseEvent(type, options));
        };
        dispatch('pointerdown', startX); dispatch('mousedown', startX);
        try {
          await pause(150);
          for (let step = 1; step <= 8; step += 1) {
            if (!cleanup && canceled()) return false;
            const x = startX + (endX - startX) * step / 8;
            dispatch('pointermove', x); dispatch('mousemove', x); await pause(50);
          }
          if (!cleanup && canceled()) return false;
          await pause(200);
          dispatch('pointerup', endX); dispatch('mouseup', endX);
        } finally {
          if (!cleanup && canceled()) { dispatch('pointerup', endX); dispatch('mouseup', endX); }
        }
      } else {
        const button = document.getElementById('hud-battery-saver');
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
        const options = { bubbles: true, cancelable: true, view: window };
        if (typeof PointerEvent === 'function') button.dispatchEvent(new PointerEvent('pointerdown', options));
        button.dispatchEvent(new MouseEvent('mousedown', options));
        if (typeof PointerEvent === 'function') button.dispatchEvent(new PointerEvent('pointerup', options));
        button.dispatchEvent(new MouseEvent('mouseup', options));
        button.dispatchEvent(new MouseEvent('click', options));
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && (cleanup || !canceled())) {
        if (saver() === target) return true;
        await pause(100);
      }
      return false;
    };
    try {
      if (task === 'mode-sync') {
        const target = typeof wanted === 'boolean' ? wanted : Boolean(window.__lumivaraMaintenanceDesiredSave);
        const success = await ensureSaver(target);
        return { success, saveMode: target, reason: success ? 'save-mode-confirmed' : 'save-mode-control-unavailable' };
      }
      if (canceled()) return { success: false, reason: 'cancelled' };
      wasSaved = saver();
      if (wasSaved && !await ensureSaver(false)) throw new Error('unlock-not-confirmed');
      if (canceled()) return { success: false, reason: 'cancelled' };
      if (!isStorageOpen()) {
        const premium = document.getElementById('menu-premium-button');
        if (premium && premium.getAttribute('aria-expanded') !== 'true') {
          premium.click();
          openedMenu = premium;
          await pause(250);
        }
        if (canceled()) return { success: false, reason: 'cancelled' };
        const button = document.querySelector('button[data-toggle="storage-window"]');
        if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') throw new Error('storage-open-control-unavailable');
        button.click();
        openedStorage = true;
        const deadline = Date.now() + 10000;
        while (Date.now() < deadline && !canceled() && !isStorageOpen()) await pause(100);
        if (canceled()) return { success: false, reason: 'cancelled' };
        if (!isStorageOpen()) throw new Error('storage-window-not-confirmed');
      }
      const readCount = () => (document.getElementById('storage-count')?.textContent?.trim() || '').match(/([\d,]+)\s*\/\s*([\d,]+)/);
      let match = readCount();
      // Just after login the window can open before its count is filled in.
      const countDeadline = Date.now() + 6000;
      while (!match && Date.now() < countDeadline && !canceled()) { await pause(100); match = readCount(); }
      if (!match) throw new Error('storage-count-unavailable');
      data = { storage: Number(match[1].replace(/,/g, '')), storageMax: Number(match[2].replace(/,/g, '')),
        characterName: document.getElementById('mm-player-name')?.textContent?.trim() || '' };
      return { success: true, ...data };
    } catch (cause) {
      return { success: false, reason: cause?.message || 'storage-read-failed' };
    } finally {
      if (openedStorage && isStorageOpen()) {
        const close = document.querySelector('button[data-close="storage-window"]');
        if (close) close.click();
        else cleanupError = 'storage-close-control-unavailable';
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && isStorageOpen()) await pause(100);
        if (isStorageOpen()) cleanupError = 'storage-close-not-confirmed';
      }
      // Close the menu this read opened, so a visible account's screen is left as it was.
      if (openedMenu && openedMenu.getAttribute('aria-expanded') === 'true') openedMenu.click();
      const desired = typeof window.__lumivaraMaintenanceDesiredSave === 'boolean'
        ? window.__lumivaraMaintenanceDesiredSave : (wanted ?? wasSaved ?? false);
      if (saver() !== desired && !await ensureSaver(desired, true)) cleanupError = 'save-mode-restore-not-confirmed';
      if (cleanupError && data) return { success: true, ...data, cleanupError };
      if (cleanupError) throw new Error(cleanupError);
    }
  }.toString()})(${JSON.stringify(reason)}, ${JSON.stringify(desiredSave)}, ${JSON.stringify(opToken)}, ${JSON.stringify(alreadyOpened === true)})`;
}

module.exports = { createDashboardMaintenanceController, dashboardMaintenanceScript };
