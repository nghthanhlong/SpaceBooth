const HOVER_DAMPING = 0.65;

// Only pass a previous position while hovering a selectable control.
export function viewportPointer(point, width, height, previousHoverPoint = null) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) ||
      !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const clamp = value => Math.max(0, Math.min(1, value));
  const x = clamp(point.x) * (width - 1);
  const y = clamp(point.y) * (height - 1);
  if (!previousHoverPoint) return { x, y };
  return {
    x: previousHoverPoint.x + (x - previousHoverPoint.x) * HOVER_DAMPING,
    y: previousHoverPoint.y + (y - previousHoverPoint.y) * HOVER_DAMPING,
  };
}
