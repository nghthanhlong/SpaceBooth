import { clamp, dist, distPx, midpoint, toPx } from "./geometry";
import type { OwnershipObservation } from "./ownership";
import type { FrameSize, Point } from "./types";

export const CURSOR = {
  TRACKPAD_WIDTH_RATIO: 0.85,
  TRACKPAD_HEIGHT_RATIO: 0.65,
  PAD_OFFSET_X: 0.30,
  PAD_OFFSET_Y: 0.10,
  SHOULDER_FALLBACK_Y: 0.65,
  ALPHA_STILL: 0.18,
  ALPHA_FAST: 0.72,
  STILL_SPEED: 0.30, // normalized viewport units per second
  FAST_SPEED: 2.0,
  VELOCITY_THRESHOLD: 0.45, // CSS pixels per millisecond
  SETTLE_MS: 60,
  DWELL_MS: 425,
  POST_SELECT_COOLDOWN_MS: 800,
} as const;

type Pad = { faceId: number; left: Point; right: Point; isRightHand: boolean };

// Pose may stop running after commitment. Keep only the accepted hand's
// shoulders and anatomical wrist side, independent of the raw selfie label.
export class VirtualTrackpad {
  private pads = new Map<number, Pad>();

  observe(sample: OwnershipObservation | null) {
    if (!sample) {
      this.pads.clear();
      return;
    }
    for (const [handId, pad] of this.pads) {
      if (sample.committedPair?.handId !== handId || sample.committedPair.faceId !== pad.faceId)
        this.pads.delete(handId);
    }
    for (const wrist of sample.acceptedWrists) {
      const index = Math.floor(wrist.target / 2);
      const head = sample.acceptedHeads.find(edge => edge.source === index);
      const pose = sample.poses[index];
      if (!head || !pose?.[11] || !pose[12]) continue;
      this.pads.set(wrist.source, {
        faceId: head.target, left: pose[11], right: pose[12], isRightHand: wrist.target % 2 === 1,
      });
    }
  }

  map(tip: Point, size: FrameSize, handId: number, faceId: number | null, nose?: Point): Point | null {
    const pad = this.pads.get(handId);
    if (!pad || pad.faceId !== faceId) return null;
    // Use one physical scale on both axes, including on widescreen cameras.
    const shoulderWidth = distPx(pad.left, pad.right, size);
    if (!Number.isFinite(shoulderWidth) || shoulderWidth < 1) return null;
    const shoulderMid = toPx(midpoint(pad.left, pad.right), size);
    const padCenterX = shoulderMid.x + (pad.isRightHand ? 1 : -1) * CURSOR.PAD_OFFSET_X * shoulderWidth;
    const padCenterY = nose && Number.isFinite(nose.y)
      ? nose.y * size.height + CURSOR.PAD_OFFSET_Y * shoulderWidth
      : shoulderMid.y - CURSOR.SHOULDER_FALLBACK_Y * shoulderWidth;
    const point = toPx(tip, size);
    return {
      x: clamp(0.5 + (point.x - padCenterX) / (CURSOR.TRACKPAD_WIDTH_RATIO * shoulderWidth), 0, 1),
      y: clamp(0.5 + (point.y - padCenterY) / (CURSOR.TRACKPAD_HEIGHT_RATIO * shoulderWidth), 0, 1),
    };
  }
}

export class AdaptiveCursorFilter {
  private previous: Point | null = null;
  private lastAt = 0;

  reset() {
    this.previous = null;
  }

  filter(point: Point, at: number): Point {
    const previous = this.previous;
    const dt = Math.max(1, at - this.lastAt);
    this.lastAt = at;
    if (!previous) return this.previous = point;
    // Include remaining distance to catch up promptly at the end of a swipe.
    const speed = dist(point, previous) * 1000 / dt;
    const gain = clamp((speed - CURSOR.STILL_SPEED) / (CURSOR.FAST_SPEED - CURSOR.STILL_SPEED), 0, 1);
    const alpha = CURSOR.ALPHA_STILL + gain * (CURSOR.ALPHA_FAST - CURSOR.ALPHA_STILL);
    this.previous = {
      x: previous.x + alpha * (point.x - previous.x),
      y: previous.y + alpha * (point.y - previous.y),
    };
    return this.previous;
  }
}
