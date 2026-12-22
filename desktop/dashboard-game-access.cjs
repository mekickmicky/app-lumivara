function createDashboardGameAccess({ waitForMaintenance: rawWaitForMaintenance, readState: rawReadState, unlock: rawUnlock, restore: rawRestore, isWantedSave, onStatus = () => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, timeoutMs = 12_000, maxUnlockAttempts = 4, retryUnlockAfterMs = 2_300, stepTimeoutMs = { maintenance: 20_000, readState: 10_000, unlock: 15_000, restore: 20_000 } }) {
  const leases = new Map();
  // Bug 2026-12-22 (pages stuck after the World Boss): a page call that never answered (swipe on a hidden
  // view, a Save Mode restore script on a busy page) left record.preparing/restoring pending forever. Every
  // later acquire for that account then waited forever (tab unlock stuck) and isActive() stayed true, so the
  // account never went back into Save Mode either. Every page step now gives up after a time limit.
  const limited = (name, fn) => (...args) => {
    const ms = Number(stepTimeoutMs?.[name]);
    if (!(ms > 0)) return fn(...args);
    let timer = null;
    return Promise.race([
      Promise.resolve().then(() => fn(...args)),
      new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`game-access-${name}-timeout`)), ms); }),
    ]).finally(() => clearTimeout(timer));
  };
  const waitForMaintenance = limited('maintenance', rawWaitForMaintenance);
  const readState = limited('readState', rawReadState);
  const unlock = limited('unlock', rawUnlock);
  const restore = limited('restore', rawRestore);
  const publish = (accountId, phase, error = '', evidence = null) => onStatus({ accountId, phase, error, evidence });

  const prepare = async (accountId) => {
    const maintenance = await waitForMaintenance(accountId);
    if (!maintenance?.success) throw new Error(maintenance?.reason || 'dashboard-maintenance-not-finished');
    let state = await readState(accountId);
    if (!state?.success) throw new Error(state?.reason || 'game-readiness-unavailable');
    if (state.state.screenSaver !== true && state.state.screenSaver !== false) throw new Error('save-mode-state-unavailable');
    const initialEvidence = state.state?.diagnostics || null;
    if (state.state.screenSaver === true) {
      publish(accountId, 'unlocking');
      // A swipe can stop short (slider still bouncing from a key event, view resized mid-drag,
      // another drag racing it). Re-swipe while Save Mode stays on instead of failing the tab.
      let unlockAttempts = 1;
      let response = await unlock(accountId, { attempt: unlockAttempts });
      if (!response?.success) throw new Error(response?.reason || 'save-mode-unlock-failed');
      let lastUnlockAt = now();
      const deadline = now() + timeoutMs;
      let saverTurnedOff = false;
      let saverOffWasStable = false;
      let consecutiveSaverOffReads = 0;
      let consecutiveReadyReads = 0;
      let lastEvidence = null;
      let lastStateReadSucceeded = true;
      let latestSaverOff = null;
      while (now() < deadline) {
        state = await readState(accountId);
        lastStateReadSucceeded = state?.success === true;
        latestSaverOff = lastStateReadSucceeded && state.state?.screenSaver === false;
        if (state?.state?.diagnostics) lastEvidence = { ...state.state.diagnostics, before: initialEvidence, latest: state.state.diagnostics };
        if (state?.success && state.state?.screenSaver === false) {
          saverTurnedOff = true;
          consecutiveSaverOffReads += 1;
          if (consecutiveSaverOffReads >= 2) saverOffWasStable = true;
          consecutiveReadyReads = state.gameReady === true ? consecutiveReadyReads + 1 : 0;
          if (consecutiveReadyReads >= 2) {
            publish(accountId, 'ready');
            return;
          }
          publish(accountId, 'waiting-for-game-readiness', '', lastEvidence);
        } else {
          consecutiveReadyReads = 0; consecutiveSaverOffReads = 0;
          if (state?.success && state.state?.screenSaver === true && !saverTurnedOff
            && unlockAttempts < maxUnlockAttempts && now() - lastUnlockAt >= retryUnlockAfterMs) {
            unlockAttempts += 1;
            publish(accountId, 'unlocking', '', { unlockAttempt: unlockAttempts });
            response = await unlock(accountId, { attempt: unlockAttempts });
            lastUnlockAt = now();
            if (!response?.success && unlockAttempts >= maxUnlockAttempts) throw new Error(response?.reason || 'save-mode-unlock-failed');
          }
        }
        await sleep(100);
      }
      const failure = new Error(!lastStateReadSucceeded ? 'game-readiness-unconfirmed'
        : latestSaverOff ? saverOffWasStable ? 'game-readiness-unconfirmed' : 'save-mode-unlock-not-stable'
          : saverTurnedOff ? 'save-mode-reentered' : 'save-mode-unlock-unconfirmed');
      failure.accessEvidence = lastEvidence || initialEvidence;
      throw failure;
    }
    if (state.gameReady !== true) {
      const failure = new Error('game-not-ready');
      failure.accessEvidence = { ...(state.state?.diagnostics || {}), before: initialEvidence, latest: state.state?.diagnostics || null };
      throw failure;
    }
    publish(accountId, 'ready', '', state.state?.diagnostics || null);
  };

  const waitForPreparation = async (record) => {
    const preparation = record.preparing;
    if (preparation) await preparation;
    if (record.preparing === preparation) record.preparing = null;
  };

  const acquire = async (accountId, owner) => {
    if (typeof accountId !== 'string' || !accountId || owner === undefined || owner === null) return { success: false, reason: 'invalid-game-access-lease' };
    let record = leases.get(accountId);
    if (record?.restoring) {
      await record.restoring;
      return acquire(accountId, owner);
    }
    const token = String(owner);
    if (record?.owners.has(token)) {
      try { await waitForPreparation(record); }
      catch (error) { return { success: false, reason: error.message || 'game-access-failed' }; }
      return { success: true, release: () => release(accountId, token) };
    }
    if (!record) {
      record = { owners: new Set(), preparing: null, restoring: null };
      leases.set(accountId, record);
      record.owners.add(token);
      publish(accountId, 'preparing');
        record.preparing = prepare(accountId).catch(async (error) => {
        record.owners.clear();
        let evidence = error.accessEvidence || null;
        record.restoring = (async () => {
          if (isWantedSave(accountId)) {
            try {
              const result = await restore(accountId, true);
              if (result?.success) evidence = { ...(evidence || {}), saverRestoredAfterFailure: true };
              else evidence = { ...(evidence || {}), saverRestoreFailed: result?.reason || 'save-mode-restore-failed' };
            }
            catch (restoreError) { evidence = { ...(evidence || {}), saverRestoreFailed: restoreError.message || 'save-mode-restore-failed' }; }
          }
        })();
        await record.restoring;
        if (leases.get(accountId) === record) leases.delete(accountId);
        publish(accountId, 'error', error.message || 'game-access-failed', evidence);
        const failure = new Error(error.message || 'game-access-failed');
        failure.accessEvidence = evidence;
        throw failure;
      });
    } else {
      record.owners.add(token);
      if (!record.preparing) {
        record.preparing = prepare(accountId).finally(() => { record.preparing = null; });
      }
    }
    try {
      await waitForPreparation(record);
      return { success: true, release: () => release(accountId, token) };
    } catch (error) {
      record.owners.delete(token);
      if (!record.owners.size && !record.restoring && leases.get(accountId) === record) leases.delete(accountId);
      publish(accountId, 'error', error.message || 'game-access-failed', error.accessEvidence || null);
      return { success: false, reason: error.message || 'game-access-failed' };
    }
  };

  const release = async (accountId, token) => {
    const record = leases.get(accountId);
    if (!record || !record.owners.delete(token)) return { success: true, reason: 'game-access-lease-released' };
    if (record.owners.size) return { success: true, reason: 'game-access-lease-retained' };
    record.restoring = (async () => {
      const wanted = isWantedSave(accountId) === true;
      publish(accountId, wanted ? 'restoring-save-mode' : 'released');
      if (wanted) {
        try {
          const result = await restore(accountId, true);
          if (!result?.success) throw new Error(result?.reason || 'save-mode-restore-failed');
          publish(accountId, 'restored');
          return { success: true, reason: 'save-mode-restored' };
        } catch (error) {
          publish(accountId, 'error', error.message || 'save-mode-restore-failed');
          return { success: false, reason: error.message || 'save-mode-restore-failed' };
        }
      }
      publish(accountId, 'released');
      return { success: true, reason: 'game-access-released' };
    })();
    const result = await record.restoring;
    if (leases.get(accountId) === record) leases.delete(accountId);
    return result;
  };

  return {
    acquire,
    release,
    isActive: (accountId) => Boolean(leases.get(accountId) && (leases.get(accountId).owners.size || leases.get(accountId).restoring)),
    snapshot: (accountId) => { const record = leases.get(accountId); return record ? { accountId, phase: record.restoring ? 'restoring' : record.preparing ? 'preparing' : 'active', owners: record.owners.size } : null; },
  };
}

module.exports = { createDashboardGameAccess };
