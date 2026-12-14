import { INPUT_QUALITY, OWNERSHIP_STABILITY, COMMIT_TRACKING, OwnershipMetrics } from "spacebooth-cv";

const params = new URLSearchParams(window.location.search);
export const qualityEnabled = params.has("quality") ? params.get("quality") === "true" : INPUT_QUALITY.enabled;
export const stableOwnership = params.has("ownership") ? params.get("ownership") === "true" : OWNERSHIP_STABILITY.enabled;
export const commitTracking = params.has("commitTracking") ? params.get("commitTracking") === "true" : COMMIT_TRACKING.enabled;
export const legacyOwnershipStability = !commitTracking && stableOwnership;
export const qualityMetricsEnabled = params.get("metrics") === "true";
export const ownershipMetrics = qualityMetricsEnabled
  ? new OwnershipMetrics(commitTracking ? "commit" : "legacy", legacyOwnershipStability)
  : null;

export const CAMERA_CONSTRAINTS = {
  audio: false,
  video: {
    width: { ideal: 1280 },
    height: { ideal: 720 },
    ...(qualityEnabled && { width: { ideal: 1280, max: 1280 }, height: { ideal: 720, max: 720 },
      frameRate: { ideal: 60 } }),
    facingMode: "user",
  },
};