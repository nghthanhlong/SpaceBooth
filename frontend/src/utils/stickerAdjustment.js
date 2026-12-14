const clampPercent = value => Math.max(0, Math.min(100, Math.round(Number(value))));
export function adjustmentFromPercent(kind, percent) {
  const n = percent === '' || !Number.isFinite(Number(percent)) ? 50 : clampPercent(percent);
  if (kind === 'scale') return n <= 50 ? .3 + n * .7 / 50 : 1 + (n - 50) / 50;
  return (n - 50) * (kind === 'angle' ? 1.8 : .016);
}
export function adjustmentToPercent(kind, value) {
  if (!Number.isFinite(value)) return 50;
  if (kind === 'scale') return clampPercent(value <= 1 ? (value - .3) * 50 / .7 : 50 + (value - 1) * 50);
  return clampPercent(50 + value / (kind === 'angle' ? 1.8 : .016));
}
