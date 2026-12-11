import { landmarkBox } from "./DistanceEstimator.js";
import { INPUT_QUALITY } from "./inputQualityConfig.js";

export class ROIProcessor {
  constructor(config = INPUT_QUALITY) {
    this.config = config;
    this.region = null;
    this.frames = 0;
  }

  observe(faces, hands) {
    const boxes = faces.filter(face => !face.stale).map(face => landmarkBox(face.landmarks)).filter(Boolean);
    this.region = null;
    if (!boxes.length) return;
    // Include one face-height below the chin for shoulders and all visible hands,
    // then pad the union on each side. Convert selfie x back to sensor x once.
    const regions = boxes.map(box => ({ ...box, bottom: box.bottom + box.bottom - box.top }));
    for (const hand of hands) {
      const box = landmarkBox(hand.landmarks);
      if (box) regions.push(box);
    }
    const left = 1 - Math.max(...regions.map(b => b.right));
    const right = 1 - Math.min(...regions.map(b => b.left));
    const top = Math.min(...regions.map(b => b.top));
    const bottom = Math.max(...regions.map(b => b.bottom));
    const dx = (right - left) * this.config.padding;
    const dy = (bottom - top) * this.config.padding;
    this.region = { left: Math.max(0, left - dx), right: Math.min(1, right + dx),
      top: Math.max(0, top - dy), bottom: Math.min(1, bottom + dy) };
  }

  prepare(video) {
    const scan = this.frames++ % this.config.fullFrameEvery === 0;
    if (scan || !this.region) return null;
    const { videoWidth: w, videoHeight: h } = video;
    const x = Math.floor(this.region.left * w), y = Math.floor(this.region.top * h);
    const width = Math.ceil(this.region.right * w) - x, height = Math.ceil(this.region.bottom * h) - y;
    if (!width || !height || (width === w && height === h)) return null;
    this.canvas ??= document.createElement("canvas");
    if (this.canvas.width !== width) this.canvas.width = width;
    if (this.canvas.height !== height) this.canvas.height = height;
    const ctx = this.canvas.getContext("2d", { alpha: false });
    if (!ctx) return null;
    ctx.drawImage(video, x, y, width, height, 0, 0, width, height);
    return { image: this.canvas, x: x / w, y: y / h, width: width / w, height: height / h };
  }
}
