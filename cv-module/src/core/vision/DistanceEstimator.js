import { INPUT_QUALITY } from "./inputQualityConfig.js";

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
  constructor({ nearLimit, edgeLimit }, windowSize = INPUT_QUALITY.windowSize) {
    if (!(edgeLimit > 0 && nearLimit > edgeLimit && nearLimit <= 1) ||
        !Number.isInteger(windowSize) || windowSize < 1) throw new RangeError("Invalid distance calibration");
    this.nearLimit = nearLimit;
    this.edgeLimit = edgeLimit;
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
    if (mean < this.edgeLimit - 1e-9) return "EDGE";
    if (mean > this.nearLimit + 1e-9) return "NEAR";
    return "OPTIMAL";
  }
}

// Each identity has its own window. Only feed actual detection passes.
export class TrackDistances {
  constructor(calibration) {
    this.calibration = calibration;
    this.estimators = new Map();
  }

  measure(tracks) {
    const distances = new Map();
    for (const track of tracks) {
      if (track.stale) continue;
      const estimator = this.estimators.get(track.id) ?? new DistanceEstimator(this.calibration);
      this.estimators.set(track.id, estimator);
      const distance = estimator.update(landmarkBox(track.landmarks));
      if (distance) distances.set(track.id, distance);
    }
    for (const id of this.estimators.keys()) if (!distances.has(id)) this.estimators.delete(id);
    return distances;
  }
}
