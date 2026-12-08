// Camera landmarks remain normalized; only the UI cursor maps to the full viewport.
export function viewportPointer(point, width, height) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const clamp = value => Math.max(0, Math.min(1, value));
  return {x:clamp(point.x) * (width - 1), y:clamp(point.y) * (height - 1)};
}
