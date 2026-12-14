function createDashboardMaintenanceController({
  getAccounts,
  isEligible,
  runAccount,
  onStatus = () => {},
  now = Date.now,
  retryMs = 60_000,
  intervalMs = 1_000,
  refreshMs = 2 * 60 * 60 * 1_000,
}) {
  const dueAt = new Map();
  const statuses = new Map();
  const requested = new Map();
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
    for (const account of accounts) {
      if (!dueAt.has(account.id)) dueAt.set(account.id, now());
      if (!statuses.has(account.id)) publish(account.id, 'queued', { nextAttemptAt: new Date(dueAt.get(account.id)).toISOString() });
    }
  };

  const pump = async () => {
    if (stopped || running || pumping) return;
    pumping = true;
    try {
    reconcile();
    const accounts = getAccounts();
    const candidates = [
      ...accounts.filter((account) => requested.has(account.id) && requested.get(account.id).notBefore <= now()),
      ...accounts.filter((account) => !requested.has(account.id) && (dueAt.get(account.id) ?? Infinity) <= now()),
    ];
    for (const account of candidates) {
      const reason = requested.get(account.id)?.reason || 'storage-refresh';
      let eligibility;
      try { eligibility = await isEligible(account, reason); } catch (error) { eligibility = { eligible: false, reason: error.message || 'preflight-failed' }; }
      if (stopped) return;
      if (!eligibility?.eligible) {
        const next = now() + retryMs;
        dueAt.set(account.id, next);
        if (reason === 'mode-sync') requested.set(account.id, { reason, notBefore: next });
        publish(account.id, eligibility?.reason === 'automation-active' ? 'deferred-automation' : 'deferred', {
          reason: eligibility?.reason || 'not-ready', nextAttemptAt: new Date(next).toISOString(),
        });
        continue;
      }
      const controller = new AbortController();
      const ticket = { accountId: account.id, controller, generation, reason };
      requested.delete(account.id);
      running = ticket;
      publish(account.id, 'running', { task: reason });
      try {
        const result = await runAccount(account, { signal: controller.signal, generation: ticket.generation, reason });
        if (stopped || running !== ticket || controller.signal.aborted) return;
        const completedAt = now();
        if (result?.success) {
          if (reason === 'storage-refresh') dueAt.set(account.id, completedAt + refreshMs);
          const next = dueAt.get(account.id) ?? completedAt + refreshMs;
          publish(account.id, 'complete', { task: reason, completedAt: new Date(completedAt).toISOString(), nextAttemptAt: new Date(next).toISOString(), storage: result.storage ?? null, saveMode: result.saveMode });
        } else {
          const next = completedAt + retryMs;
          dueAt.set(account.id, next);
          if (reason === 'mode-sync') requested.set(account.id, { reason, notBefore: next });
          publish(account.id, 'deferred', { reason: result?.reason || 'operation-failed', nextAttemptAt: new Date(next).toISOString() });
        }
      } catch (error) {
        if (!stopped && running === ticket && !controller.signal.aborted) {
          const next = now() + retryMs;
          dueAt.set(account.id, next);
          if (reason === 'mode-sync') requested.set(account.id, { reason, notBefore: next });
          publish(account.id, 'deferred', { reason: error.message || 'operation-failed', nextAttemptAt: new Date(next).toISOString() });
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

  // Pull the next storage refresh forward (e.g. right after entering the game) without replacing a pending mode-sync.
  function refreshNow(accountId) {
    if (!getAccounts().some((account) => account.id === accountId)) return false;
    dueAt.set(accountId, now());
    if (!stopped) void pump();
    return true;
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
    refreshNow,
    tick: () => pump(),
    snapshot: () => [...statuses.values()],
    isRunning: (accountId) => running?.accountId === accountId,
  };
}

function dashboardMaintenanceScript(reason, desiredSave, opToken) {
  return `(${async function runMaintenance(task, wanted, token) {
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
    let openedStorage = false;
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
      const text = document.getElementById('storage-count')?.textContent?.trim() || '';
      const match = text.match(/([\d,]+)\s*\/\s*([\d,]+)/);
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
      const desired = typeof window.__lumivaraMaintenanceDesiredSave === 'boolean'
        ? window.__lumivaraMaintenanceDesiredSave : (wanted ?? wasSaved ?? false);
      if (saver() !== desired && !await ensureSaver(desired, true)) cleanupError = 'save-mode-restore-not-confirmed';
      if (cleanupError) throw new Error(cleanupError);
    }
  }.toString()})(${JSON.stringify(reason)}, ${JSON.stringify(desiredSave)}, ${JSON.stringify(opToken)})`;
}

module.exports = { createDashboardMaintenanceController, dashboardMaintenanceScript };
