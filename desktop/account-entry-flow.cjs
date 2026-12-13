const TRANSIENT_ENTRY_REASONS = new Set(['account-page-not-ready', 'page-loading', 'bridge-unavailable', 'page-changed-during-command', 'bridge-response-mismatch']);

async function runAccountEntryFlow({
  readState,
  clickStart,
  selectCharacter,
  canSelectCharacter = () => true,
  lastManualCharacterIndex = null,
  isCurrent = () => true,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  timeoutMs = 30_000,
  loginTimeoutMs = 30_000,
  pollMs = 200,
}) {
  const deadline = now() + timeoutMs;
  let startClicked = false;
  let slotSelected = false;
  while (isCurrent() && now() < deadline) {
    let response;
    try { response = await readState(); } catch { response = { success: false, reason: 'bridge-unavailable' }; }
    if (!isCurrent()) return { success: false, reason: 'cancelled' };
    if (!response?.success) {
      const reason = response?.reason || 'account-page-not-ready';
      if (reason === 'authentication-required') return { success: false, reason };
      if (!TRANSIENT_ENTRY_REASONS.has(reason)) return { success: false, reason };
      await sleep(pollMs);
      continue;
    }
    const state = response.state || {};
    if (state.gameReady === true) return { success: true, reason: slotSelected ? 'character-entry-confirmed' : 'already-in-game', state };
    if (state.selectorVisible === true) {
      if (lastManualCharacterIndex === null || lastManualCharacterIndex === undefined) {
        return { success: true, reason: 'selector-awaiting-manual-choice', state };
      }
      if (!Number.isSafeInteger(lastManualCharacterIndex) || lastManualCharacterIndex < 0
        || lastManualCharacterIndex >= Number(state.characterSlots || 0)) {
        return { success: false, reason: 'saved-character-slot-unavailable', state };
      }
      if (slotSelected) {
        await sleep(pollMs);
        continue;
      }
      if (!canSelectCharacter()) return { success: false, reason: 'character-entry-controller-active', state };
      slotSelected = true;
      const selected = await selectCharacter(lastManualCharacterIndex, loginTimeoutMs);
      if (!isCurrent()) return { success: false, reason: 'cancelled' };
      if (!selected?.success) return { success: false, reason: selected?.reason || 'character-login-state-unconfirmed', state: selected?.state || state };
      return { success: true, reason: 'character-entry-confirmed', state: selected.state || state };
    }
    if (state.startVisible === true && !startClicked) {
      if (Number(state.startButtonCount) > 1) return { success: false, reason: 'start-button-ambiguous', state };
      startClicked = true;
      const clicked = await clickStart();
      if (!isCurrent()) return { success: false, reason: 'cancelled' };
      if (!clicked?.success) {
        if (clicked?.reason === 'start-button-unavailable') { startClicked = false; await sleep(pollMs); continue; }
        if (clicked?.reason === 'bridge-unavailable' || clicked?.reason === 'page-changed-during-command') continue;
        if (clicked?.reason === 'bridge-response-mismatch') continue;
        return { success: false, reason: clicked?.reason || 'start-button-unavailable', state };
      }
      continue;
    }
    await sleep(pollMs);
  }
  return { success: false, reason: isCurrent() ? 'entry-readiness-timeout' : 'cancelled' };
}

async function persistConfirmedManualCharacterIndex(profile, probe, save) {
  const candidate = probe?.manualCharacterIndex;
  if (probe?.characterAvailable !== true || probe?.socketOpen !== true || probe?.gameReady !== true
    || probe?.selectorVisible === true || !Number.isSafeInteger(candidate) || candidate < 0 || candidate >= 50) return null;
  const changed = profile.lastManualCharacterIndex !== candidate;
  if (changed) {
    const previous = profile.lastManualCharacterIndex;
    profile.lastManualCharacterIndex = candidate;
    try { await save(); } catch (error) { profile.lastManualCharacterIndex = previous; throw error; }
  }
  return { changed, index: candidate };
}

module.exports = { runAccountEntryFlow, persistConfirmedManualCharacterIndex };
