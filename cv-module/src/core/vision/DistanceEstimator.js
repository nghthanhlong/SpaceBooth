// Provisional median box widths / frame width. Replace each pair with medians
// from fresh detections at 0.8 m and 1.2 m using the booth camera and framing.
export const DISTANCE_CONFIG = {
  hand: { optimalWidth: 0.12, farWidth: 0.08 },
  face: { optimalWidth: 0.18, farWidth: 0.12 },
  windowSize: 4,
};

export function landmarkBox(landmarks) {
  let left = 1, top = 1, right = 0, bottom = 0;
  for (const { x, y } of landmarks) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  left = Math.max(0, left);
  right = Math.min(1, right);
  top = Math.max(0, top);
  bottom = Math.min(1, bottom);
  return right > left && bottom > top ? { left, right, top, bottom } : null;
}

export class DistanceEstimator {
  constructor({ optimalWidth, farWidth }, windowSize = DISTANCE_CONFIG.windowSize) {
    if (!(farWidth > 0 && optimalWidth > farWidth && optimalWidth <= 1) ||
        !Number.isInteger(windowSize) || windowSize < 1) throw new RangeError("Invalid distance calibration");
    const halfGap = (optimalWidth - farWidth) / 2;
    this.farThreshold = optimalWidth - halfGap;
    this.nearThreshold = optimalWidth + halfGap;
    this.windowSize = windowSize;
    this.widths = [];
  }

  /** Box edges in normalized full-frame coordinates. */
  update(box) {
    const width = box && box.right - box.left;
    if (!(width > 0 && width <= 1)) {
      this.widths.length = 0;
      return undefined;
    }
    this.widths.push(width);
    if (this.widths.length > this.windowSize) this.widths.shift();
    const mean = this.widths.reduce((sum, value) => sum + value, 0) / this.widths.length;
    if (mean <= this.farThreshold) return "FAR";
    if (mean >= this.nearThreshold) return "NEAR";
    return "OPTIMAL";
  }
}
