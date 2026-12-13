export function dashboardWarning(value, redAt = 80) {
  if (!Number.isFinite(value)) return '';
  if (value >= redAt) return ' danger';
  if (value >= 60) return ' warning';
  return '';
}
