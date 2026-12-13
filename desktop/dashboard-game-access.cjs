function createDashboardGameAccess({ waitForMaintenance, readState, unlock, restore, isWantedSave, onStatus = () => {}, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), now = Date.now, timeoutMs = 12_000 }) {
  const leases = new Map();
  const publish = (accountId, phase, error = '') => onStatus({ accountId, phase, error });

  const prepare = async (accountId) => {
    const maintenance = await waitForMaintenance(accountId);
    if (!maintenance?.success) throw new Error(maintenance?.reason || 'dashboard-maintenance-not-finished');
    let state = await readState(accountId);
    if (!state?.success) throw new Error(state?.reason || 'game-readiness-unavailable');
    if (state.state.screenSaver !== true && state.state.screenSaver !== false) throw new Error('save-mode-state-unavailable');
    if (state.state.screenSaver === true) {
      publish(accountId, 'unlocking');
      const response = await unlock(accountId);
      if (!response?.success) throw new Error(response?.reason || 'save-mode-unlock-failed');
      const deadline = now() + timeoutMs;
      let saverTurnedOff = false;
      while (now() < deadline) {
        state = await readState(accountId);
        if (state?.success && state.state?.screenSaver === false) {
          saverTurnedOff = true;
          if (state.gameReady === true && state.state?.sceneAvailable === true) {
            publish(accountId, 'ready');
            return;
          }
          publish(accountId, 'waiting-for-game-readiness');
        }
        await sleep(100);
      }
      throw new Error(saverTurnedOff ? 'game-readiness-unconfirmed' : 'save-mode-unlock-unconfirmed');
    }
    if (state.gameReady !== true || state.state?.sceneAvailable !== true) throw new Error('game-not-ready');
    publish(accountId, 'ready');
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
        record.restoring = (async () => {
          if (isWantedSave(accountId)) {
            try { await restore(accountId, true); }
            catch { /* The original readiness failure remains the actionable error. */ }
          }
        })();
        await record.restoring;
        if (leases.get(accountId) === record) leases.delete(accountId);
        publish(accountId, 'error', error.message || 'game-access-failed');
        throw error;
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
      publish(accountId, 'error', error.message || 'game-access-failed');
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
