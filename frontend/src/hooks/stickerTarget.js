export function ownershipCommitState(data) {
  return data?.controllerTarget?.commitState ?? data?.ownershipState ?? null;
}

export function confirmedStickerFace(data, now) {
  const target = data?.controllerTarget;
  if (data?.controller?.kind !== "locked" || target?.status !== "confirmed" ||
      target.handId !== data.controller.handId || !Number.isFinite(target.observedAt) ||
      now - target.observedAt > 350 || now < target.observedAt) return null;
  if (data.ownershipMode !== "legacy" && target.commitState !== "committed") return null;
  return data.faces.find(face => face.id === target.faceId && !face.stale)?.id ?? null;
}

function sameCommittedPair(dwell, data) {
  const target = data?.controllerTarget;
  return Boolean(dwell?.kind && data?.controller?.kind === "locked" &&
    data.controller.handId === dwell.handId && target?.handId === dwell.handId &&
    target.faceId === dwell.faceId && target.commitState === "committed");
}

// Ownership alone controls this pause: a lost cursor or moving hand cannot
// change the target while its committed track is inside the continuity grace.
export function stickerHold(dwell, data, now) {
  const target = data?.controllerTarget;
  if (!sameCommittedPair(dwell, data) || target.status !== "pending" ||
      !Number.isFinite(target.observedAt) || now < target.observedAt ||
      !Number.isFinite(target.continuityGraceUntil) ||
      now > target.continuityGraceUntil) return false;
  if (dwell.pausedAt == null) {
    dwell.onTransition?.({ type: "dwell_pause", at: now, handId: dwell.handId, faceId: dwell.faceId,
      reason: "continuity", lostFrames: data.ownershipDebug?.tracks.find(track => track.handId === dwell.handId)?.lostFrames ?? null });
  }
  dwell.pauseReason = "continuity";
  dwell.pausedAt ??= dwell.lastActiveAt ?? now;
  dwell.holdUntil = target.continuityGraceUntil;
  return true;
}

// Called for every CV frame so even a release/recommit between UI paints
// discards the old dwell. A successful recovery removes the paused interval.
export function syncStickerDwell(dwell, data, now) {
  if (!sameCommittedPair(dwell, data)) return false;
  if (data.controllerTarget.status === "pending") return stickerHold(dwell, data, now);
  if (confirmedStickerFace(data, now) !== dwell.faceId) return false;
  resumeStickerDwell(dwell, now, data.controllerTarget.observedAt);
  return true;
}

// A/B baseline only: the previous geometric target's short hold window.
export function legacyStickerHold(dwell, button, data, now, holdMs) {
  const target = data?.controllerTarget;
  if (data?.ownershipMode !== "legacy" || !dwell?.kind || dwell.button !== button ||
      data.controller?.kind !== "locked" || data.controller.handId !== dwell.handId ||
      target?.handId !== dwell.handId || target.status !== "pending" || target.faceId !== dwell.faceId ||
      !Number.isFinite(target.observedAt) || now < target.observedAt || now - target.observedAt > holdMs) return false;
  dwell.pausedAt ??= now;
  dwell.holdUntil = target.observedAt + holdMs;
  return true;
}

// Preserve dwell without advancing elapsed time during a brief cursor-hold gap.
export function cursorHold(dwell, button, handId, lastSeenAt, now, holdMs, legacy = false) {
  if (!dwell || (dwell.kind && !legacy) || dwell.button !== button || dwell.handId !== handId ||
      !Number.isFinite(lastSeenAt) || now < lastSeenAt || now - lastSeenAt > holdMs) return false;
  dwell.pausedAt ??= now;
  const cursorHoldUntil = lastSeenAt + holdMs;
  dwell.holdUntil = dwell.holdUntil == null ? cursorHoldUntil : Math.min(dwell.holdUntil, cursorHoldUntil);
  return true;
}

export function resumeStickerDwell(dwell, now, recoveredAt = now) {
  if (dwell.pausedAt == null) return;
  // Inference may finish after the deadline even though recovery was observed in time.
  dwell.startTime = recoveredAt > dwell.holdUntil ? now : dwell.startTime + now - dwell.pausedAt;
  dwell.lastActiveAt = now;
  if (dwell.pauseReason === "continuity" && recoveredAt <= dwell.holdUntil) {
    dwell.onTransition?.({ type: "dwell_resume", at: now, handId: dwell.handId, faceId: dwell.faceId, reason: "continuity", lostFrames: 0 });
  }
  delete dwell.pauseReason;
  delete dwell.pausedAt;
  delete dwell.holdUntil;
}

export function faceBounds(face) {
  const xs = face.landmarks.map(p => p.x);
  const ys = face.landmarks.map(p => p.y);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export function faceAtPoint(faces, point) {
  const candidates = faces.filter(face => {
    if (face.stale) return false;
    const box = faceBounds(face);
    return point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;
  });
  return candidates.length === 1 ? candidates[0].id : null;
}
