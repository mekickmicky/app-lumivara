export function formatBuffCountdown(nextRunAt, now = Date.now()) {
  const remaining = Number(nextRunAt) - now;
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  const totalSeconds = Math.ceil(remaining / 1000);
  return `${String(Math.floor(totalSeconds / 60)).padStart(2, '0')}:${String(totalSeconds % 60).padStart(2, '0')}`;
}

export function buffCountdownLabel(buff, now = Date.now()) {
  const countdown = formatBuffCountdown(buff?.nextRunAt, now);
  if (!countdown || buff?.status !== 'ON') return null;
  const prefix = buff.phase === 'WAIT_SELECTOR_COOLDOWN'
    ? 'เลือกตัวละครใน'
    : buff.phase === 'WAIT_POST_LOGIN_IMMUNITY'
      ? 'เริ่มรอบบัพใน'
      : 'รอบถัดไปใน';
  return `${prefix} ${countdown}`;
}
