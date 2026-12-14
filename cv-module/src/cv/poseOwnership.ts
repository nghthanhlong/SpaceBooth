import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { FACE, HAND } from "./landmarks";
import { faceBox, handZone, inside } from "./activeZone";
import type { OwnershipConfig } from "./ownership";
import type { FrameSize, OwnershipChainDebug, TrackedFace, TrackedHand } from "./types";

export type BodyEdge = { source: number; target: number; cost: number };
const distance = (a: { x: number; y: number }, b: { x: number; y: number }, size: FrameSize) =>
  Math.hypot((a.x - b.x) * size.width, (a.y - b.y) * size.height);
const valid = (p: NormalizedLandmark | undefined, confidence: number): p is NormalizedLandmark =>
  Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.visibility >= confidence);

export function entryMargin(edge: BodyEdge, edges: BodyEdge[]) {
  const second = Math.min(...edges.filter(e => e !== edge &&
    (e.source === edge.source || e.target === edge.target)).map(e => e.cost));
  return edge.cost === 0 ? (second === 0 ? 0 : Infinity) : (second / edge.cost - 1) * 100;
}

/** Global anatomy reserves hands first. Only eligible faces participate in entry scoring. */
export function matchBodies(hands: TrackedHand[], faces: TrackedFace[], eligible: Set<number>,
  poses: NormalizedLandmark[][], size: FrameSize, cfg: OwnershipConfig,
  excluded?: { handId: number; faceId: number } | null,
  softLock?: { handId: number; faceId: number; contenders: Set<number> }) {
  const headEdges: BodyEdge[] = [], wristEdges: BodyEdge[] = [];
  const shoulders = new Map<number, number>();
  const alignment = new Map<BodyEdge, number>();
  const boxes = new Map(faces.map(face => [face.id, faceBox(face)]));
  poses.forEach((pose, index) => {
    if (valid(pose[0], cfg.minConfidence)) for (const face of faces) {
      const box = boxes.get(face.id);
      if (!box || box.xMax <= box.xMin) continue;
      const cost = distance(pose[0], box, size) / ((box.xMax - box.xMin) * size.width);
      if (cost <= cfg.faceRadius) headEdges.push({ source: index, target: face.id, cost });
    }
    if (!valid(pose[11], cfg.minConfidence) || !valid(pose[12], cfg.minConfidence)) return;
    const width = distance(pose[11], pose[12], size);
    if (width < 1) return;
    shoulders.set(index, width);
    for (const side of [0, 1]) {
      const wrist = pose[15 + side], shoulder = pose[11 + side], elbow = pose[13 + side];
      // Missing presence fails closed. Never substitute pose-level presence or visibility.
      if (!valid(wrist, cfg.wristConfidence) || wrist.visibility <= cfg.wristConfidence ||
          !Number.isFinite(wrist.presence) || wrist.presence! <= cfg.wristConfidence ||
          !inside(wrist, { xMin: 0, xMax: 1, yMin: 0, yMax: 1 })) continue;
      // A cropped/occluded elbow is optional; a confidently impossible arm is not.
      if (valid(elbow, cfg.minConfidence) &&
          (distance(shoulder, elbow, size) > width * cfg.maxArmSegment ||
           distance(elbow, wrist, size) > width * cfg.maxArmSegment)) continue;
      if (distance(shoulder, wrist, size) > width * cfg.maxArmSegment * 2) continue;
      for (const hand of hands) {
        const base = hand.landmarks[HAND.WRIST];
        if (!base || !Number.isFinite(base.x) || !Number.isFinite(base.y)) continue;
        const cost = distance(base, wrist, size) / width;
        if (cost >= cfg.wristRadius) continue;
        const edge = { source: hand.id, target: index * 2 + side, cost };
        wristEdges.push(edge);
        const palm = hand.landmarks[HAND.MIDDLE_MCP];
        if (valid(elbow, cfg.minConfidence) && palm) {
          const ax = (wrist.x - elbow.x) * size.width, ay = (wrist.y - elbow.y) * size.height;
          const bx = (palm.x - base.x) * size.width, by = (palm.y - base.y) * size.height;
          const a = Math.hypot(ax, ay), b = Math.hypot(bx, by);
          if (a > width * 0.18 && b > width * 0.07) alignment.set(edge, (ax * bx + ay * by) / (a * b));
        }
      }
    }
  });
  // Nearest one-to-one face/nose anchors. No outside face enters the entry margin.
  const globalHeads: BodyEdge[] = [];
  const ambiguousFaces = new Set<number>();
  for (const edge of headEdges.sort((a, b) => a.cost - b.cost)) {
    if (globalHeads.some(e => e.source === edge.source || e.target === edge.target)) continue;
    const contested = headEdges.some(other => other !== edge &&
      !globalHeads.some(accepted => accepted.source === other.source || accepted.target === other.target) &&
      (other.source === edge.source || other.target === edge.target) && other.cost <= edge.cost + 1e-6);
    if (contested) { ambiguousFaces.add(edge.target); continue; }
    globalHeads.push(edge);
  }
  const faceByPose = new Map(globalHeads.map(e => [e.source, e.target]));
  const directedWrists = wristEdges.filter(edge => !((alignment.get(edge) ?? 0) < -0.35 &&
    wristEdges.some(other => other.source === edge.source && (alignment.get(other) ?? 0) > 0.6 &&
      other.cost <= edge.cost / cfg.ambiguityRatio && faceByPose.has(Math.floor(other.target / 2)))));
  // Once entry dwell starts, newly arriving eligible faces cannot interrupt its
  // still-valid anatomical chain. Other hands and outside-body reservations remain intact.
  const lockHasWrist = softLock && directedWrists.some(e => e.source === softLock.handId &&
    faceByPose.get(Math.floor(e.target / 2)) === softLock.faceId);
  const plausible = directedWrists.filter(edge => {
    const faceId = faceByPose.get(Math.floor(edge.target / 2));
    return !lockHasWrist || edge.source !== softLock.handId || faceId === undefined ||
      !eligible.has(faceId) || softLock.contenders.has(faceId);
  });
  // Reserve even an unresolved tie: face-only fallback cannot steal a skeleton's hand.
  const reserved = new Set(plausible.map(edge => edge.source));
  const globalWrists: BodyEdge[] = [];
  for (const edge of [...plausible].sort((a, b) => a.cost - b.cost)) {
    if (globalWrists.some(e => e.source === edge.source || e.target === edge.target)) continue;
    const contested = plausible.some(other => other !== edge &&
      !globalWrists.some(accepted => accepted.source === other.source || accepted.target === other.target) &&
      (other.source === edge.source || other.target === edge.target) && other.cost <= edge.cost + 1e-6);
    if (!contested) globalWrists.push(edge);
  }
  const entry = (edge: BodyEdge) => eligible.has(faceByPose.get(Math.floor(edge.target / 2))!) &&
    edge.source !== excluded?.handId && faceByPose.get(Math.floor(edge.target / 2)) !== excluded?.faceId;
  const wrists = plausible.filter(entry);
  const heads = globalHeads.filter(e => eligible.has(e.target) && e.target !== excluded?.faceId);
  const requiredMargin = Math.max(cfg.entryMargin, 1 / cfg.ambiguityRatio - 1) * 100;
  const represented = new Set([...globalHeads.map(e => e.target), ...ambiguousFaces]);
  const incomplete = eligible.size > 1 && [...eligible].some(id => !represented.has(id));
  const acceptedWrists = globalWrists.filter(edge => {
    if (!entry(edge) || (eligible.size > 1 && entryMargin(edge, wrists) < requiredMargin)) return false;
    if (!incomplete) return true;
    const faceId = faceByPose.get(Math.floor(edge.target / 2))!;
    const face = faces.find(f => f.id === faceId)!;
    const hand = hands.find(h => h.id === edge.source)!;
    const box = boxes.get(faceId)!;
    const eyeWidth = distance(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER], size);
    return ![HAND.WRIST, HAND.INDEX_TIP].some(i => inside(hand.landmarks[i], box!) ||
      distance(hand.landmarks[i], face.landmarks[FACE.NOSE_TIP], size) < eyeWidth * 1.8);
  });
  const zone = handZone(cfg);
  const matches: { handId: number; faceId: number; shoulderWidthPx: number; eyeWidthPx: number; margin: number }[] = [];
  const chains: OwnershipChainDebug[] = [];
  for (const edge of globalWrists) {
    const poseIndex = Math.floor(edge.target / 2), side = edge.target % 2;
    const faceId = faceByPose.get(poseIndex);
    if (faceId === undefined) continue;
    const pose = poses[poseIndex];
    chains.push({ handId: edge.source, faceId, source: "pose", nose: pose[0], shoulder: pose[11 + side],
      ...(valid(pose[13 + side], cfg.minConfidence) && { elbow: pose[13 + side] }),
      wrist: pose[15 + side], wristVisibility: pose[15 + side].visibility, wristPresence: pose[15 + side].presence! });
  }
  for (const edge of acceptedWrists) {
    const poseIndex = Math.floor(edge.target / 2);
    const faceId = faceByPose.get(poseIndex)!;
    const hand = hands.find(h => h.id === edge.source)!, face = faces.find(f => f.id === faceId)!;
    if (zone && !inside(hand.landmarks[HAND.WRIST], zone)) continue;
    matches.push({ handId: hand.id, faceId, shoulderWidthPx: shoulders.get(poseIndex)!,
      eyeWidthPx: Math.max(1, distance(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER], size)),
      margin: eligible.size === 1 ? Infinity : entryMargin(edge, wrists) });
  }
  // Tier 2 applies only to a missing pose, not to a low-confidence/phantom wrist.
  const fallback: BodyEdge[] = [];
  for (const face of faces) {
    if (!eligible.has(face.id) || represented.has(face.id) || face.id === excluded?.faceId) continue;
    const box = boxes.get(face.id);
    if (!box) continue;
    const width = (box.xMax - box.xMin) * size.width;
    if (width < 1) continue;
    for (const hand of hands) {
      if (reserved.has(hand.id) || hand.id === excluded?.handId) continue;
      if (hand.id === softLock?.handId && !softLock.contenders.has(face.id)) continue;
      const wrist = hand.landmarks[HAND.WRIST];
      if (!wrist || (zone && !inside(wrist, zone))) continue;
      const dx = Math.abs(wrist.x - box.x) * size.width / width;
      const dy = (wrist.y - box.y) * size.height / width;
      if (dx <= cfg.fallbackHorizontal && dy >= -0.75 && dy <= cfg.fallbackVertical)
        fallback.push({ source: hand.id, target: face.id, cost: Math.hypot(dx, dy) });
    }
  }
  for (const edge of fallback) {
    if (entryMargin(edge, fallback) < requiredMargin) continue;
    const box = boxes.get(edge.target)!;
    const width = (box!.xMax - box!.xMin) * size.width;
    matches.push({ handId: edge.source, faceId: edge.target, shoulderWidthPx: width * 2,
      eyeWidthPx: width * 0.5, margin: entryMargin(edge, fallback) });
    chains.push({ handId: edge.source, faceId: edge.target, source: "fallback" });
  }
  return { wrists, heads, acceptedWrists, acceptedHeads: heads, matches, chains, fallback, faceByPose };
}
