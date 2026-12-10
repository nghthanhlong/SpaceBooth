import { DistanceEstimator, landmarkBox } from "./DistanceEstimator.js";

export const ROI_CONFIG = { enabled: true, padding: 0.35, upscale: 1.75, fullFrameEvery: 10 };

// Each model has its own canvas, detection cadence and per-track distance history.
export class ROIProcessor {
  constructor(calibration, windowSize, config = ROI_CONFIG) {
    this.calibration = calibration;
    this.windowSize = windowSize;
    this.config = config;
    this.history = new Map();
    this.reset();
  }

  reset() {
    this.history.clear();
    this.region = null;
    this.passes = 0;
  }

  // Tracker outputs are mirrored. Convert their union back to camera coordinates.
  observe(tracks) {
    const fresh = new Set();
    let left = 1, right = 0, top = 1, bottom = 0;
    let hasFar = false;
    let valid = true;
    for (const track of tracks) {
      if (track.stale) continue;
      const box = landmarkBox(track.landmarks);
      let estimator = this.history.get(track.id);
      if (!estimator) {
        estimator = new DistanceEstimator(this.calibration, this.windowSize);
        this.history.set(track.id, estimator);
      }
      fresh.add(track.id);
      track.relativeDistance = estimator.update(box);
      if (!box) {
        valid = false;
        continue;
      }
      if (track.relativeDistance === "FAR") hasFar = true;
      track.boxWidthRatio = box.right - box.left;
      left = Math.min(left, 1 - box.right);
      right = Math.max(right, 1 - box.left);
      top = Math.min(top, box.top);
      bottom = Math.max(bottom, box.bottom);
    }
    for (const id of this.history.keys()) if (!fresh.has(id)) this.history.delete(id);
    this.region = valid && hasFar && fresh.size === tracks.length ? { left, right, top, bottom } : null;
  }

  prepare(video) {
    const region = this.region;
    const w = video.videoWidth, h = video.videoHeight;
    const scan = this.passes++ % this.config.fullFrameEvery === 0;
    if (!this.config.enabled || scan || !region || !w || !h) return null;
    const dx = (region.right - region.left) * this.config.padding;
    const dy = (region.bottom - region.top) * this.config.padding;
    const x = Math.max(0, Math.floor((region.left - dx) * w));
    const y = Math.max(0, Math.floor((region.top - dy) * h));
    const width = Math.min(w, Math.ceil((region.right + dx) * w)) - x;
    const height = Math.min(h, Math.ceil((region.bottom + dy) * h)) - y;
    // Never upload more pixels than a full camera frame.
    const scale = Math.min(this.config.upscale, Math.sqrt(w * h / (width * height)));
    if (scale <= 1 || typeof document === "undefined") return null;
    this.canvas ??= document.createElement("canvas");
    const outWidth = Math.max(1, Math.floor(width * scale));
    const outHeight = Math.max(1, Math.floor(height * scale));
    if (this.canvas.width !== outWidth) this.canvas.width = outWidth;
    if (this.canvas.height !== outHeight) this.canvas.height = outHeight;
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) return null;
    ctx.drawImage(video, x, y, width, height, 0, 0, outWidth, outHeight);
    return { image: this.canvas, x: x / w, y: y / h, width: width / w, height: height / h };
  }
}
