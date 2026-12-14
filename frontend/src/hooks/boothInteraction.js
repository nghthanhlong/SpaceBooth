import { CURSOR } from "spacebooth-cv";
import { confirmedStickerFace, faceBounds } from "./stickerTarget";

export const INTERACTION = {
  velocityThreshold: CURSOR.VELOCITY_THRESHOLD,
  settleDelay: CURSOR.SETTLE_MS,
  dwellMs: CURSOR.DWELL_MS,
  postSelectCooldown: CURSOR.POST_SELECT_COOLDOWN_MS,
  statusDebounce: 350,
};

// Called once per camera sample. Browser repaints cannot fake a stationary hand.
export function samplePointer(previous, { point, button, handId, faceId, at, cooldownUntil = 0 }) {
  if (!point) return null;
  const entering = !previous || previous.handId !== handId || previous.faceId !== faceId ||
    at - previous.at > 350;
  const blockedUntilExit = entering ? !!button?.dataset.stickerKind :
    previous.blockedUntilExit && previous.button === button;
  const speed = entering ? 0 : Math.hypot(point.x - previous.point.x, point.y - previous.point.y) /
    Math.max(1, at - previous.at);
  const stable = button && !blockedUntilExit && at >= cooldownUntil && speed < INTERACTION.velocityThreshold;
  const since = !stable ? null : entering || previous.button !== button ? at : previous.since ?? at;
  return { point, button, handId, faceId, at, since, speed, blockedUntilExit,
    ready: since != null && at - since >= INTERACTION.settleDelay };
}

// After a tracking gap the face can recover one frame before pointing does.
// Keep an existing ring paused only within its original hold deadline.
export function waitingForPointing(dwell, frame, now) {
  return Boolean(dwell?.kind && dwell.pausedAt != null && now <= dwell.holdUntil &&
    !frame?.pointing && frame?.controller?.handId === dwell.handId &&
    confirmedStickerFace(frame, now) === dwell.faceId);
}

export function faceConflict(frame) {
  const zones = frame.ownershipDebug?.faces ?? [];
  const contenders = frame.faces.filter(face => !face.stale && !face.stickerIds?.length &&
    zones.some(zone => zone.faceId === face.id && zone.eligible && !zone.stickerLocked));
  if (contenders.length < 2 || frame.controllerTarget?.commitState === "committed") return false;
  const competing = frame.ownershipDebug.tracks?.some(track => track.state === "pending" && track.disputed &&
    contenders.filter(face => track.candidateFaceIds.includes(face.id)).length >= 2);
  if (competing) return true;
  // A tied nose can be rejected before a wrist candidate exists.
  const boxes = contenders.map(faceBounds);
  return boxes.some((a, i) => boxes.slice(i + 1).some(b =>
    a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top));
}

export function lossStatus(previous, kind, now) {
  if (!kind) return null;
  const since = previous?.kind === kind ? previous.since : now;
  return { kind, since, visible: now - since >= INTERACTION.statusDebounce };
}
