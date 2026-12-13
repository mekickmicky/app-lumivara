export function buffOverlayPresentation(state, now = Date.now()) {
  if (state?.enabled !== true || state?.rotationEnabled !== true
    || state?.selectorVisible !== true || state?.gameReady === true
    || state?.phase !== 'WAIT_SELECTOR_COOLDOWN') return null;
  const nextAt = Number(state.nextActionAt);
  if (!Number.isFinite(nextAt) || nextAt <= now) return null;
  const totalSeconds = Math.ceil((nextAt - now) / 1000);
  const countdown = `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
  return {
    context: 'BUFF',
    digits: `CD ${countdown}`,
    accessibleLabel: `Buff rotation is waiting at the character selector; ${countdown} remaining`,
  };
}
