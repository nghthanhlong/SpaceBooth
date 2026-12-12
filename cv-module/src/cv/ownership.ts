import { handZone, inside, zoneMembership } from "./activeZone";
import { entryMargin, matchBodies } from "./poseOwnership";
import { FACE, HAND } from "./landmarks";
import type {
  ControllerState,
  ControllerTarget,
  FrameSize,
  OwnershipCommitState,
  OwnershipMode,
  OwnershipDebug,
  OwnershipFaceDebug,
  OwnershipChainDebug,
  OwnershipTrackDebug,
  OwnershipTransition,
  TrackedFace,
  TrackedHand,
} from "./types";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

export interface ActiveZoneBox {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export const COMMIT_TRACKING = { enabled: true };
export const OWNERSHIP_RELEASE_FLASH_MS = 350;

export const OWNERSHIP_STABILITY = {
  enabled: false,
  holdMs: 320,
  cursorHoldMs: 150,
  palmGapMs: 250,
  maxUpperArm: 1.15,
  maxForearm: 1.15,
  maxPalmError: 0.42,
  maxArmShift: 0.65,
  elbowConfidence: 0.35,
};

export interface OwnershipConfig {
  minConfidence: number;
  wristRadius: number;
  faceRadius: number;
  ambiguityRatio: number;
  /** Entry phase: competitor cost must exceed winner cost by at least this fraction (e.g. 0.45 = 45%). */
  entryMargin: number;
  /** Entry phase: minimum consecutive consistent observations before committing. */
  observations: number;
  /** Entry phase: minimum elapsed ms of consistent observations before committing. */
  stableMs: number;
  /** Entry phase: max age (ms) between pose observations before candidate evidence expires. */
  maxAgeMs: number;
  /** Commit phase: max local wrist speed (shoulderWidths/sec) for continuity. */
  commitHandSpeed: number;
  /** Commit phase: minimum local wrist continuity radius (shoulderWidth units). */
  commitHandBaseRadius: number;
  /** Commit phase: max local face speed (eyeWidths/sec) for continuity. */
  commitFaceSpeed: number;
  /** Commit phase: minimum local face continuity radius (eyeWidth units). */
  commitFaceBaseRadius: number;
  /** Commit phase: grace window (ms) holding committed state through temporary occlusion/loss. */
  commitGraceMs: number;
  wristConfidence: number;
  maxArmSegment: number;
  zoneEnterCoverage: number;
  zoneExitCoverage: number;
  handZonePadding: number;
  fallbackHorizontal: number;
  fallbackVertical: number;
  postCommitCooldownMs: number;
  /** Face authorization zone. Hands use a separately expanded box. */
  activeZone: ActiveZoneBox | null;
}

export const DEFAULT_OWNERSHIP: OwnershipConfig = {
  minConfidence: 0.6,
  wristRadius: 0.5,
  wristConfidence: 0.65,
  maxArmSegment: 1.6,
  zoneEnterCoverage: 0.7,
  zoneExitCoverage: 0.4,
  handZonePadding: 0.25,
  fallbackHorizontal: 2.5,
  fallbackVertical: 3.5,
  postCommitCooldownMs: 4000,
  faceRadius: 1,
  ambiguityRatio: 0.7,
  entryMargin: 0.45,
  observations: 3,
  stableMs: 200,
  maxAgeMs: 350,
  commitHandSpeed: 5.5,
  commitHandBaseRadius: 0.35,
  commitFaceSpeed: 4.0,
  commitFaceBaseRadius: 0.85,
  commitGraceMs: 200,
  activeZone: null,
};

type Pair = { handId: number; faceId: number; count: number; since: number; seen: number };
type Arm = { side: number; elbowX: number; elbowY: number; wristX: number; wristY: number };
type Edge = { source: number; target: number; cost: number };
type ScaleSnapshot = { shoulderWidthPx: number; eyeWidthPx: number };

export type ReleaseReason = "continuity" | "active_zone" | "handoff";

interface CommittedPair {
  handId: number;
  faceId: number;
  committedAt: number;
  lastValidAt: number;
  lastCheckedAt: number;
  lastWrist: { x: number; y: number };
  lastFacePos: { x: number; y: number };
  shoulderWidthPx: number;
  eyeWidthPx: number;
  lostFrames: number;
  anchors: { wrist: { x: number; y: number }; face: { x: number; y: number } };
}

export interface OwnershipObservation {
  at: number;
  poses: NormalizedLandmark[][];
  wrists: Edge[];
  heads: Edge[];
  acceptedWrists: Edge[];
  acceptedHeads: Edge[];
  stablePairs: Pair[];
  commitState?: OwnershipCommitState;
  committedPair?: { handId: number; faceId: number; lostFrames: number } | null;
}

// Reject competing entry-phase assignments unless the winner clears the configured margin.
function unambiguousEntry(edges: Edge[], cfg: OwnershipConfig): Edge[] {
  const ratioFactor = cfg.ambiguityRatio > 0 ? 1 / cfg.ambiguityRatio : 1;
  const minFactor = Math.max(1 + cfg.entryMargin, ratioFactor);
  return edges.filter(e => !edges.some(other => other !== e &&
    (other.source === e.source || other.target === e.target) &&
    (e.cost === 0 ? other.cost === 0 : other.cost < e.cost * minFactor)));
}

function finitePoint(p: NormalizedLandmark | undefined): p is NormalizedLandmark {
  return Boolean(p && Number.isFinite(p.x) && Number.isFinite(p.y));
}

function distancePx(a: { x: number; y: number }, b: { x: number; y: number }, size: FrameSize): number {
  return Math.hypot((a.x - b.x) * size.width, (a.y - b.y) * size.height);
}

function crossesFace(hand: TrackedHand, face: TrackedFace): boolean {
  const left = face.landmarks[234], right = face.landmarks[454];
  const forehead = face.landmarks[FACE.FOREHEAD], chin = face.landmarks[152];
  const xMin = Math.min(left.x, right.x), xMax = Math.max(left.x, right.x);
  const yMin = Math.min(forehead.y, chin.y), yMax = Math.max(forehead.y, chin.y);
  return [HAND.WRIST, HAND.MIDDLE_MCP, HAND.INDEX_TIP].some(i => {
    const p = hand.landmarks[i];
    return p.x > xMin && p.x < xMax && p.y > yMin && p.y < yMax;
  });
}

/**
 * Commit-once-then-track ownership resolver:
 * 1. Entry phase (`unmatched` -> `pending`): strict geometric matching with margin + multi-observation stability.
 * 2. Commit phase (`committed`): locks `(handId, faceId)`, hard-excludes all other candidates,
 *    and tracks purely via local scale-normalized continuity + short grace window.
 * 3. Release (`released` -> `unmatched`): clears commit cleanly on grace expiry or active-zone exit.
 */
export class OwnershipResolver {
  readonly mode: OwnershipMode = "commit";
  protected readonly cfg: OwnershipConfig;
  protected pairs = new Map<number, Pair>();
  private pairHistory = new Map<number, Pair>();
  private scaleByPair = new Map<string, ScaleSnapshot>();
  protected lockedFace: number | null = null;
  protected lockedHand: number | null = null;
  protected observedAt: number | null = null;
  private lastSize: FrameSize = { width: 1280, height: 720 };

  private committed: CommittedPair | null = null;
  private released: { handId: number; faceId: number; at: number; reason: ReleaseReason } | null = null;
  protected palmEvidence: Pair | null = null;
  private lastCandidateHands = new Set<number>();

  private candidates = new Map<number, Omit<OwnershipTrackDebug, "state" | "lostFrames">>();
  private attempts = new Set<number>();
  private recentReleases = new Map<number, OwnershipTrackDebug>();
  private onTransition?: (event: OwnershipTransition) => void;

  private zoneFaces = new Map<number, OwnershipFaceDebug>();
  private chains: OwnershipChainDebug[] = [];
  private softLockedFace: number | null = null;
  private softLockContenders = new Set<number>();
  private stickerDwellFace: number | null = null;

  private armByHand = new Map<number, Arm>();
  protected disputed = new Set<number>();

  constructor(
    cfg: Partial<OwnershipConfig> = DEFAULT_OWNERSHIP,
    private onObservation?: (sample: OwnershipObservation | null) => void,
    protected stability = false,
  ) {
    this.cfg = { ...DEFAULT_OWNERSHIP, ...cfg };
  }

  private get legacyStability(): boolean {
    return this.mode === "legacy" && this.stability;
  }

  setTransitionListener(listener?: (event: OwnershipTransition) => void) {
    this.onTransition = listener;
  }

  diagnostics(hands: TrackedHand[], now: number): OwnershipDebug {
    for (const [id, release] of this.recentReleases) {
      if (now - release.releasedAt! > OWNERSHIP_RELEASE_FLASH_MS) this.recentReleases.delete(id);
    }
    const ids = new Set(hands.map(hand => hand.id));
    if (this.committed) ids.add(this.committed.handId);
    if (this.lockedHand !== null) ids.add(this.lockedHand);
    const tracks = [...ids].map(handId => {
      const candidate = this.candidates.get(handId);
      const fresh = this.observedAt !== null && now - this.observedAt <= this.cfg.maxAgeMs;
      const committed = this.committed?.handId === handId ? this.committed : null;
      let state = this.getPairState(handId);
      if (state === "released" && !this.recentReleases.has(handId)) state = "unmatched";
      if (state === "pending" && !fresh) state = "unmatched";
      const release = state === "released" ? this.recentReleases.get(handId) : null;
      return {
        handId, state,
        faceId: committed?.faceId ?? release?.faceId ?? (fresh ? candidate?.faceId ?? null : null),
        candidateFaceIds: committed ? [committed.faceId] : fresh ? candidate?.candidateFaceIds ?? [] : [],
        marginPercent: fresh ? candidate?.marginPercent ?? null : null,
        marginUnbounded: fresh ? candidate?.marginUnbounded ?? false : false,
        lostFrames: committed?.lostFrames ?? release?.lostFrames ?? 0,
        ...(committed && { anchors: { wrist: { ...committed.anchors.wrist }, face: { ...committed.anchors.face } } }),
      };
    });
    return { mode: this.mode, tracks, releases: [...this.recentReleases.values()], activeZone: this.cfg.activeZone,
      ...(this.mode === "commit" && { faces: [...this.zoneFaces.values()], chains: this.chains, handZone: handZone(this.cfg) }) };
  }

  get enrolledFaceId(): number | null {
    return this.committed?.faceId ?? this.lockedFace;
  }

  get commitState(): OwnershipCommitState {
    return this.getPairState(this.lockedHand ?? undefined);
  }

  get lastReleaseReason(): ReleaseReason | null {
    return this.released?.reason ?? null;
  }

  getPairState(handId?: number, faceId?: number): OwnershipCommitState {
    if (this.committed) {
      if (handId === undefined || (this.committed.handId === handId &&
          (faceId === undefined || this.committed.faceId === faceId))) {
        return "committed";
      }
    }
    if (this.released) {
      if (handId === undefined || (this.released.handId === handId &&
          (faceId === undefined || this.released.faceId === faceId))) {
        return "released";
      }
    }
    if (handId !== undefined) {
      const pair = this.pairs.get(handId);
      const hasCandidate = Boolean(
        (pair && (faceId === undefined || pair.faceId === faceId)) ||
        (faceId === undefined && (this.disputed.has(handId) || this.lastCandidateHands.has(handId))),
      );
      return hasCandidate ? "pending" : "unmatched";
    }
    return this.pairs.size > 0 || this.lastCandidateHands.size > 0 ? "pending" : "unmatched";
  }

  setObservationListener(listener?: (sample: OwnershipObservation | null) => void) {
    this.onObservation = listener;
  }

  reset() {
    this.softLockedFace = null;
    this.softLockContenders.clear();
    this.stickerDwellFace = null;
    this.chains = [];
    this.pairs.clear();
    this.candidates.clear();
    this.attempts.clear();
    this.recentReleases.clear();
    this.pairHistory.clear();
    this.scaleByPair.clear();
    this.armByHand.clear();
    this.disputed.clear();
    this.lastCandidateHands.clear();
    this.committed = null;
    this.released = null;
    this.palmEvidence = null;
    this.lockedFace = this.lockedHand = this.observedAt = null;
    this.onObservation?.(null);
  }

  beginAcquisition() {
    this.softLockedFace = null;
    this.softLockContenders.clear();
    this.committed = null;
    this.released = null;
    this.palmEvidence = null;
    this.lockedFace = this.lockedHand = null;
  }

  observe(hands: TrackedHand[], faces: TrackedFace[], poses: NormalizedLandmark[][],
    size: FrameSize, now: number) {
    if (this.observedAt === now) return;
    this.observedAt = now;
    this.lastSize = size;

    if (this.mode === "commit") {
      this.observeCommit(hands, faces, poses, size, now);
      return;
    }

    const visible = (p: NormalizedLandmark | undefined, minConf = this.cfg.minConfidence) =>
      finitePoint(p) && p.visibility >= minConf;
    const liveFaces = faces.filter(face => !face.stale);

    // Hard exclusion: committed hand and face are isolated from global re-matching.
    const excludedHandId = this.committed?.handId ?? null;
    const excludedFaceId = this.committed?.faceId ?? null;
    const entryHands = excludedHandId === null ? hands : hands.filter(h => h.id !== excludedHandId);
    const entryFaces = excludedFaceId === null ? liveFaces : liveFaces.filter(f => f.id !== excludedFaceId);
    const committedFace = excludedFaceId === null ? null : liveFaces.find(f => f.id === excludedFaceId) ?? null;

    const wrists: Edge[] = [];
    const heads: Edge[] = [];
    const arms = new Map<number, Arm>();
    const alignment = new Map<Edge, number>();
    const poseShoulderPx = new Map<number, number>();
    const faceEyePx = new Map<number, number>();
    const crowded = this.stability && liveFaces.length > 1;
    this.disputed.clear();
    this.lastCandidateHands.clear();

    for (const face of liveFaces) {
      if (finitePoint(face.landmarks[FACE.RIGHT_EYE_OUTER]) && finitePoint(face.landmarks[FACE.LEFT_EYE_OUTER])) {
        faceEyePx.set(face.id, distancePx(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER], size));
      }
    }

    poses.forEach((pose, index) => {
      if (!visible(pose[11]) || !visible(pose[12])) return;
      const shoulderWidth = distancePx(pose[11], pose[12], size);
      if (shoulderWidth < 1) return;
      poseShoulderPx.set(index, shoulderWidth);

      // Hard-exclude any skeleton anchored to the already-committed face.
      if (committedFace && [0, 2, 5].every(i => visible(pose[i]))) {
        const cEye = faceEyePx.get(committedFace.id) ?? 0;
        if (cEye >= 1) {
          const noseDist = distancePx(pose[0], committedFace.landmarks[FACE.NOSE_TIP], size) / cEye;
          if (noseDist <= this.cfg.faceRadius) {
            const closerToEntry = entryFaces.some(other => {
              const oEye = faceEyePx.get(other.id) ?? 0;
              return oEye >= 1 && distancePx(pose[0], other.landmarks[FACE.NOSE_TIP], size) / oEye < noseDist;
            });
            if (!closerToEntry) return;
          }
        }
      }

      for (const [side, wrist] of [15, 16].entries()) {
        if (!visible(pose[wrist])) continue;
        const target = index * 2 + side;
        if (crowded) {
          const shoulder = pose[11 + side], elbow = pose[13 + side];
          if (!visible(elbow, OWNERSHIP_STABILITY.elbowConfidence) ||
              distancePx(shoulder, elbow, size) > shoulderWidth * OWNERSHIP_STABILITY.maxUpperArm ||
              distancePx(elbow, pose[wrist], size) > shoulderWidth * OWNERSHIP_STABILITY.maxForearm) continue;
          const offsetX = (p: NormalizedLandmark) => (p.x - shoulder.x) * size.width / shoulderWidth;
          const offsetY = (p: NormalizedLandmark) => (p.y - shoulder.y) * size.height / shoulderWidth;
          arms.set(target, { side, elbowX: offsetX(elbow), elbowY: offsetY(elbow),
            wristX: offsetX(pose[wrist]), wristY: offsetY(pose[wrist]) });
        }
        for (const hand of entryHands) {
          let cost = distancePx(hand.landmarks[HAND.WRIST], pose[wrist], size) / shoulderWidth;
          if (cost > this.cfg.wristRadius) continue;
          if (crowded) {
            let sum = 0, count = 0;
            for (const [poseTip, handTip] of [[17, 20], [19, 8], [21, 4]]) {
              const tip = pose[poseTip + side];
              if (!visible(tip)) continue;
              sum += distancePx(tip, hand.landmarks[handTip], size) / shoulderWidth;
              count++;
            }
            if (count >= 2) {
              const palmError = sum / count;
              if (palmError > OWNERSHIP_STABILITY.maxPalmError) continue;
              cost = cost * 0.65 + palmError * 0.35;
            } else {
              cost += 0.06;
            }
            if (pose[13 + side].visibility < this.cfg.minConfidence) cost += 0.04;
          }
          this.lastCandidateHands.add(hand.id);
          const edge = { source: hand.id, target, cost };
          wrists.push(edge);
          if (crowded) {
            const elbow = pose[13 + side], palm = hand.landmarks[9], base = hand.landmarks[HAND.WRIST];
            const ax = (pose[wrist].x - elbow.x) * size.width, ay = (pose[wrist].y - elbow.y) * size.height;
            const bx = (palm.x - base.x) * size.width, by = (palm.y - base.y) * size.height;
            const armLength = Math.hypot(ax, ay), palmLength = Math.hypot(bx, by);
            if (armLength > shoulderWidth * 0.18 && palmLength > shoulderWidth * 0.07) {
              alignment.set(edge, (ax * bx + ay * by) / (armLength * palmLength));
            }
          }
        }
      }
      if (![0, 2, 5].every(i => visible(pose[i]))) return;
      for (const face of entryFaces) {
        const eyeWidth = faceEyePx.get(face.id) ?? 0;
        if (eyeWidth < 1) continue;
        const noseCost = distancePx(pose[0], face.landmarks[FACE.NOSE_TIP], size) / eyeWidth;
        const midpoint = (a: NormalizedLandmark, b: NormalizedLandmark): NormalizedLandmark =>
          ({ ...a, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        const eyeCost = distancePx(midpoint(pose[2], pose[5]),
          midpoint(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER]), size) / eyeWidth;
        if (noseCost <= this.cfg.faceRadius && eyeCost <= this.cfg.faceRadius) {
          heads.push({ source: index, target: face.id, cost: (noseCost + eyeCost) / 2 });
        }
      }
    });

    const acceptedHeads = unambiguousEntry(heads, this.cfg);
    const faceByPose = new Map(acceptedHeads.map(e => [e.source, e.target]));
    const plausibleWrists = crowded ? wrists.filter(edge => !(
      (alignment.get(edge) ?? 0) < -0.35 && wrists.some(other =>
        other.source === edge.source && (alignment.get(other) ?? 0) > 0.6 &&
        other.cost <= edge.cost / this.cfg.ambiguityRatio &&
        acceptedHeads.some(head => head.source === Math.floor(other.target / 2)))
    )) : wrists;
    const acceptedWrists = unambiguousEntry(plausibleWrists, this.cfg);

    // Report the limiting margin using the exact edges and cost convention that
    // gate entry: (competitor - winner) / winner. No competitor is unbounded.
    const margin = (edge: Edge, edges: Edge[]) => {
      const competitors = edges.filter(other => other !== edge &&
        (other.source === edge.source || other.target === edge.target));
      const second = Math.min(...competitors.map(other => other.cost));
      return edge.cost === 0 ? (second === 0 ? 0 : Infinity) : (second / edge.cost - 1) * 100;
    };
    this.candidates.clear();
    for (const hand of entryHands) {
      const ranked = plausibleWrists.filter(edge => edge.source === hand.id).sort((a, b) => a.cost - b.cost);
      const best = ranked[0];
      if (!best) { this.attempts.delete(hand.id); continue; }
      const head = heads.filter(edge => edge.source === Math.floor(best.target / 2)).sort((a, b) => a.cost - b.cost)[0];
      const value = head ? Math.min(margin(best, plausibleWrists), margin(head, heads)) : NaN;
      const candidate = {
        handId: hand.id, faceId: head?.target ?? null,
        candidateFaceIds: [...new Set(ranked.flatMap(wrist =>
          heads.filter(edge => edge.source === Math.floor(wrist.target / 2)).map(edge => edge.target)))],
        marginPercent: Number.isFinite(value) ? value : null,
        marginUnbounded: value === Infinity,
      };
      this.candidates.set(hand.id, candidate);
      if (!this.attempts.has(hand.id)) {
        this.attempts.add(hand.id);
      }
    }
    for (const id of this.attempts) {
      if (!entryHands.some(hand => hand.id === id)) this.attempts.delete(id);
    }

    const representedFaces = new Set(faceByPose.values());
    const incomplete = crowded && entryFaces.some(f => !representedFaces.has(f.id));
    const next = new Map<number, Pair>();
    const nextArms = new Map<number, Arm>();

    for (const edge of acceptedWrists) {
      const poseIdx = Math.floor(edge.target / 2);
      const faceId = faceByPose.get(poseIdx);
      if (faceId === undefined) continue;
      if (incomplete) {
        const face = faces.find(f => f.id === faceId)!;
        const hand = hands.find(h => h.id === edge.source)!;
        const eyeWidth = faceEyePx.get(face.id) ?? 0;
        if (crossesFace(hand, face) || [HAND.WRIST, HAND.INDEX_TIP].some(i =>
          distancePx(hand.landmarks[i], face.landmarks[FACE.NOSE_TIP], size) < eyeWidth * 1.8)) {
          this.disputed.add(edge.source);
          continue;
        }
      }

      const previous = this.pairs.get(edge.source) ??
        (this.legacyStability && !this.disputed.has(edge.source) ? this.pairHistory.get(edge.source) : undefined);
      const arm = arms.get(edge.target);
      const priorArm = this.legacyStability ? this.armByHand.get(edge.source) : undefined;
      if (arm) nextArms.set(edge.source, arm);
      const jump = Boolean(arm && priorArm && (arm.side !== priorArm.side ||
        Math.hypot(arm.elbowX - priorArm.elbowX, arm.elbowY - priorArm.elbowY) > OWNERSHIP_STABILITY.maxArmShift ||
        Math.hypot(arm.wristX - priorArm.wristX, arm.wristY - priorArm.wristY) > OWNERSHIP_STABILITY.maxArmShift));
      if (jump) {
        if (this.palmEvidence?.handId === edge.source) this.palmEvidence = null;
        this.pairHistory.delete(edge.source);
      }

      const continuous = !jump && previous?.faceId === faceId && now - previous.seen <= this.cfg.maxAgeMs;
      const updated: Pair = {
        handId: edge.source,
        faceId,
        seen: now,
        count: continuous ? previous.count + 1 : 1,
        since: continuous ? previous.since : now,
      };
      next.set(edge.source, updated);
      if (this.legacyStability) this.pairHistory.set(edge.source, updated);
      if (this.released?.handId === edge.source) this.released = null;

      const eyeWidthPx = faceEyePx.get(faceId) ?? 90;
      const shoulderWidthPx = poseShoulderPx.get(poseIdx) ?? eyeWidthPx * 2.5;
      this.scaleByPair.set(`${edge.source}:${faceId}`, { shoulderWidthPx, eyeWidthPx });
    }

    if (this.stability) {
      for (const edge of wrists) {
        if (!next.has(edge.source) && (!acceptedWrists.includes(edge) ||
            heads.some(h => h.source === Math.floor(edge.target / 2)))) {
          this.disputed.add(edge.source);
          this.pairHistory.delete(edge.source);
        }
      }
      for (const [handId, pair] of this.pairHistory) {
        if (now - pair.seen > this.cfg.maxAgeMs) this.pairHistory.delete(handId);
      }
      if (this.legacyStability) this.armByHand = nextArms;
    }

    this.pairs = next;
    if (!this.legacyStability && this.palmEvidence && !next.has(this.palmEvidence.handId)) this.palmEvidence = null;
    this.onObservation?.({
      at: now,
      poses,
      wrists,
      heads,
      acceptedWrists,
      acceptedHeads,
      stablePairs: [...next.values()].filter(p => p.count >= this.cfg.observations && now - p.since >= this.cfg.stableMs),
      commitState: this.commitState,
      committedPair: this.committed
        ? { handId: this.committed.handId, faceId: this.committed.faceId, lostFrames: this.committed.lostFrames }
        : null,
    });
  }

  /** Refresh authorization every camera frame, even when pose inference is skipped. */
  updateFaces(faces: TrackedFace[], now: number) {
    for (const id of this.zoneFaces.keys()) if (!faces.some(f => f.id === id)) this.zoneFaces.delete(id);
    for (const face of faces) {
      const previous = this.zoneFaces.get(face.id);
      const membership = face.stale ? { eligible: previous?.eligible ?? false, coverage: previous?.coverage ?? 0 } :
        zoneMembership(face, this.cfg, previous?.eligible);
      const cooldown = face.stickerCommittedAt != null && now - face.stickerCommittedAt < this.cfg.postCommitCooldownMs;
      this.zoneFaces.set(face.id, { faceId: face.id, ...membership,
        stickerLocked: Boolean(face.stickerIds?.length),
        status: !membership.eligible ? "OUT_ZONE" : cooldown ? "COOLDOWN" : "IN_ZONE" });
    }
    if (this.softLockedFace !== null && !this.zoneFaces.get(this.softLockedFace)?.eligible) this.softLockedFace = null;
  }

  setStickerDwellFace(faceId: number | null) {
    this.stickerDwellFace = faceId;
  }

  /** Controller acquisition uses these hands; group capture still sees all hands. */
  acquisitionHands(hands: TrackedHand[], faces: TrackedFace[], now: number): TrackedHand[] {
    if (this.mode !== "commit") return hands;
    const zone = handZone(this.cfg);
    const ownerId = (handId: number) => this.committed?.handId === handId ? this.committed.faceId : this.pairs.get(handId)?.faceId;
    const ranked = hands.filter(hand => {
      const faceId = ownerId(hand.id), pair = this.pairs.get(hand.id);
      const fresh = this.committed?.handId === hand.id || (pair && now - pair.seen <= this.cfg.maxAgeMs);
      return faceId !== undefined && fresh && this.zoneFaces.get(faceId)?.eligible &&
        (!zone || inside(hand.landmarks[HAND.WRIST], zone)) && faces.some(f => f.id === faceId && !f.stale);
    });
    const priority = (hand: TrackedHand) => {
      const faceId = ownerId(hand.id)!;
      const face = this.zoneFaces.get(faceId)!;
      if (faceId === this.softLockedFace) return -1;
      return face.status === "COOLDOWN" ? 2 : face.stickerLocked ? 1 : 0;
    };
    return ranked.sort((a, b) => priority(a) - priority(b));
  }

  private observeCommit(hands: TrackedHand[], faces: TrackedFace[], poses: NormalizedLandmark[][],
    size: FrameSize, now: number) {
    this.updateFaces(faces, now);
    const live = faces.filter(f => !f.stale);
    const eligible = new Set(live.filter(f => this.zoneFaces.get(f.id)?.eligible).map(f => f.id));
    const softLock = this.softLockedFace !== null && this.lockedHand !== null ?
      { handId: this.lockedHand, faceId: this.softLockedFace, contenders: this.softLockContenders } : undefined;
    const result = matchBodies(hands, live, eligible, poses, size, this.cfg, this.committed, softLock);
    this.disputed.clear();
    this.lastCandidateHands.clear();
    this.candidates.clear();
    const next = new Map<number, Pair>();
    for (const hand of hands) {
      if (hand.id === this.committed?.handId) continue;
      const match = result.matches.find(m => m.handId === hand.id);
      const edges = result.wrists.filter(e => e.source === hand.id);
      const fallback = result.fallback.filter(e => e.source === hand.id);
      const candidateFaceIds = [...new Set([...edges.map(e => result.faceByPose.get(Math.floor(e.target / 2))!),
        ...fallback.map(e => e.target)])];
      if (!match && !candidateFaceIds.length) continue;
      const best = [...edges].sort((a, b) => a.cost - b.cost)[0];
      const value = match?.margin ?? (best ? entryMargin(best, result.wrists) : null);
      const candidate = { handId: hand.id, faceId: match?.faceId ?? candidateFaceIds[0] ?? null,
        candidateFaceIds, marginPercent: value != null && Number.isFinite(value) ? value : null,
        marginUnbounded: value === Infinity };
      this.candidates.set(hand.id, candidate);
      this.lastCandidateHands.add(hand.id);
      if (!this.attempts.has(hand.id)) {
        this.attempts.add(hand.id);
        this.onTransition?.({ type: "entry_started", at: now, ...candidate, lostFrames: 0 });
      }
      if (!match) { this.disputed.add(hand.id); continue; }
      const previous = this.pairs.get(hand.id);
      const continuous = previous?.faceId === match.faceId && now - previous.seen <= this.cfg.maxAgeMs;
      next.set(hand.id, { handId: hand.id, faceId: match.faceId, seen: now,
        count: continuous ? previous.count + 1 : 1, since: continuous ? previous.since : now });
      this.scaleByPair.set(`${hand.id}:${match.faceId}`, match);
      if (this.released?.handId === hand.id) this.released = null;
    }
    for (const id of this.attempts) if (!this.lastCandidateHands.has(id)) this.attempts.delete(id);
    // A short missing observation pauses entry; it does not erase established evidence.
    for (const [id, pair] of this.pairs) if (!next.has(id) && !this.disputed.has(id) &&
      eligible.has(pair.faceId) && now - pair.seen <= this.cfg.maxAgeMs) next.set(id, pair);
    this.pairs = next;
    this.chains = result.chains;
    this.onObservation?.({ at: now, poses, wrists: result.wrists, heads: result.heads,
      acceptedWrists: result.acceptedWrists, acceptedHeads: result.acceptedHeads,
      stablePairs: [...next.values()].filter(p => p.count >= this.cfg.observations && now - p.since >= this.cfg.stableMs),
      commitState: this.commitState, committedPair: this.committed ?
        { handId: this.committed.handId, faceId: this.committed.faceId, lostFrames: this.committed.lostFrames } : null });
  }

  target(controller: ControllerState, hands: TrackedHand[], faces: TrackedFace[],
    now: number, available: boolean): ControllerTarget {
    if (!available) {
      return { status: "unavailable", commitState: "unmatched", handId: null, faceId: null, observedAt: null };
    }
    if (controller.kind === "idle" || (!this.stability && controller.kind === "arming")) {
      this.beginAcquisition();
      return { status: "pending", commitState: "unmatched", handId: null, faceId: null, observedAt: null };
    }

    this.updateFaces(faces, now);
    const handId = controller.handId;
    if (this.lockedHand !== handId) {
      this.beginAcquisition();
      this.lockedHand = handId;
    }

    // 1. COMMIT PHASE: local continuity + hard exclusion, no global re-matching.
    if (this.committed && this.committed.handId === handId) {
      return this.trackCommitted(controller, hands, faces, now);
    }

    // 2. ENTRY PHASE: strict margin + consecutive observation gate before committing.
    const pair = this.pairs.get(handId);
    const fresh = Boolean(pair && now - pair.seen <= this.cfg.maxAgeMs &&
      hands.some(h => h.id === handId) && this.zoneFaces.get(pair!.faceId)?.eligible &&
      faces.some(f => f.id === pair.faceId && !f.stale));

    if (this.stability) {
      const hand = hands.find(h => h.id === handId);
      const entryState: OwnershipCommitState = this.released?.handId === handId
        ? "released"
        : (this.disputed.has(handId) || this.lastCandidateHands.has(handId) || Boolean(pair))
          ? "pending"
          : "unmatched";
      const pending: ControllerTarget = {
        status: "pending",
        commitState: entryState,
        handId,
        faceId: null,
        observedAt: pair?.seen ?? null,
      };

      if (this.disputed.has(handId)) {
        this.palmEvidence = null;
        return { ...pending, status: "ambiguous", commitState: "pending", observedAt: this.observedAt };
      }

      if (!fresh || !pair) {
        this.palmEvidence = null;
        this.pairs.delete(handId);
        return pending;
      }

      if (hand?.gesture !== "Open_Palm" || hand.gestureScore < this.cfg.minConfidence) {
        this.palmEvidence = null;
        return { ...pending, commitState: "pending" };
      }

      if (this.softLockedFace !== pair.faceId) {
        this.softLockContenders = new Set([...this.zoneFaces.values()].filter(f => f.eligible).map(f => f.faceId));
        this.softLockedFace = pair.faceId;
      }
      // Count only observations made while this controller's palm is open.
      if (pair.seen === now) {
        const prior = this.palmEvidence;
        const same = prior?.faceId === pair.faceId && pair.seen - prior.seen <= this.cfg.maxAgeMs;
        if (!same) this.palmEvidence = { ...pair, since: now, count: 1 };
        else if (prior.seen !== now) this.palmEvidence = { ...prior, seen: now, count: prior.count + 1 };
      }

      const palm = this.palmEvidence;
      if (!palm || palm.count < this.cfg.observations || palm.seen - palm.since < this.cfg.stableMs) {
        return { ...pending, commitState: "pending" };
      }

      this.commitPair(handId, palm.faceId, hands, faces, now);
      if (controller.kind !== "locked") {
        return { status: "pending", commitState: "committed", handId, faceId: null, observedAt: now };
      }
      return { status: "confirmed", commitState: "committed", handId, faceId: palm.faceId, observedAt: now };
    }

    // Standard (non-open-palm) entry phase
    if (this.disputed.has(handId)) {
      return { status: "ambiguous", commitState: "pending", handId, faceId: null, observedAt: this.observedAt };
    }

    const confirmed = Boolean(pair && fresh && pair.count >= this.cfg.observations &&
      now - pair.since >= this.cfg.stableMs);
    if (confirmed && pair && controller.kind === "locked") {
      this.commitPair(handId, pair.faceId, hands, faces, now);
      return { status: "confirmed", commitState: "committed", handId, faceId: pair.faceId, observedAt: now };
    }

    const entryState: OwnershipCommitState = this.released?.handId === handId
      ? "released"
      : (pair || this.lastCandidateHands.has(handId))
        ? "pending"
        : "unmatched";
    return {
      status: "pending",
      commitState: entryState,
      handId,
      faceId: null,
      observedAt: pair?.seen ?? null,
    };
  }

  private commitPair(handId: number, faceId: number, hands: TrackedHand[], faces: TrackedFace[], now: number) {
    const hand = hands.find(h => h.id === handId);
    const face = faces.find(f => f.id === faceId);
    const scale = this.scaleByPair.get(`${handId}:${faceId}`);
    const eyeWidthPx = scale?.eyeWidthPx ??
      (face && finitePoint(face.landmarks[FACE.RIGHT_EYE_OUTER]) && finitePoint(face.landmarks[FACE.LEFT_EYE_OUTER])
        ? Math.max(1, distancePx(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER], this.lastSize))
        : 90);
    const shoulderWidthPx = scale?.shoulderWidthPx ?? Math.max(1, eyeWidthPx * 2.5);
    const wrist = hand?.landmarks[HAND.WRIST];
    const nose = face?.landmarks[FACE.NOSE_TIP];

    this.committed = {
      handId,
      faceId,
      committedAt: now,
      lastValidAt: now,
      lastCheckedAt: now,
      lastWrist: wrist ? { x: wrist.x, y: wrist.y } : { x: 0.5, y: 0.5 },
      lastFacePos: nose ? { x: nose.x, y: nose.y } : { x: 0.5, y: 0.25 },
      shoulderWidthPx,
      eyeWidthPx,
      lostFrames: 0,
      anchors: {
        wrist: wrist ? { x: wrist.x, y: wrist.y } : { x: 0.5, y: 0.5 },
        face: nose ? { x: nose.x, y: nose.y } : { x: 0.5, y: 0.25 },
      },
    };
    const candidate = this.candidates.get(handId);
    this.onTransition?.({
      type: "committed", at: now, handId, faceId, lostFrames: 0,
      marginPercent: candidate?.marginPercent ?? null, marginUnbounded: candidate?.marginUnbounded ?? false,
    });
    this.attempts.delete(handId);
    this.lockedFace = faceId;
    this.released = null;
    this.palmEvidence = null;
    this.pairs.delete(handId);
    this.pairHistory.delete(handId);
  }

  private trackCommitted(
    controller: ControllerState,
    hands: TrackedHand[],
    faces: TrackedFace[],
    now: number,
  ): ControllerTarget {
    const c = this.committed!;
    if (c.lastCheckedAt !== now) c.anchors = { wrist: { ...c.lastWrist }, face: { ...c.lastFacePos } };
    const hand = hands.find(h => h.id === c.handId);
    const face = faces.find(f => f.id === c.faceId);

    const zone = handZone(this.cfg);
    if ((face && !face.stale && !this.zoneFaces.get(face.id)?.eligible) ||
        (hand && zone && finitePoint(hand.landmarks[HAND.WRIST]) && !inside(hand.landmarks[HAND.WRIST], zone))) {
      this.releaseCommitted(now, "active_zone");
      return { status: "pending", commitState: "released", handId: c.handId, faceId: null, observedAt: null };
    }

    const newcomer = face?.stickerIds?.length && this.stickerDwellFace !== c.faceId && [...this.pairs.values()].some(pair => {
      const candidate = faces.find(f => f.id === pair.faceId);
      const zoneState = this.zoneFaces.get(pair.faceId);
      const candidateHand = hands.find(h => h.id === pair.handId);
      return pair.faceId !== c.faceId && candidate && !candidate.stale && !candidate.stickerIds?.length &&
        zoneState?.eligible && zoneState.coverage >= this.cfg.zoneEnterCoverage &&
        pair.count >= this.cfg.observations && now - pair.since >= this.cfg.stableMs && now - pair.seen <= this.cfg.maxAgeMs &&
        candidateHand?.gesture === "Open_Palm" && candidateHand.gestureScore >= this.cfg.minConfidence;
    });
    if (newcomer) {
      this.releaseCommitted(now, "handoff");
      return { status: "pending", commitState: "released", handId: c.handId, faceId: null, observedAt: null };
    }

    // A recovery after an already-observed loss cannot revive an expired track.
    if (c.lostFrames > 0 && now - c.lastValidAt > this.cfg.commitGraceMs) {
      if (c.lastCheckedAt !== now) c.lostFrames++;
      this.releaseCommitted(now, "continuity");
      return { status: "pending", commitState: "released", handId: c.handId, faceId: null, observedAt: null };
    }

    const dtMs = Math.max(0, now - c.lastValidAt);
    const dtSec = Math.max(dtMs, 16) / 1000;
    const maxHandPx = (this.cfg.commitHandBaseRadius + this.cfg.commitHandSpeed * dtSec) * c.shoulderWidthPx;
    const maxFacePx = (this.cfg.commitFaceBaseRadius + this.cfg.commitFaceSpeed * dtSec) * c.eyeWidthPx;

    const handOk = Boolean(
      hand &&
      finitePoint(hand.landmarks[HAND.WRIST]) &&
      Number.isFinite(hand.gestureScore) &&
      distancePx(hand.landmarks[HAND.WRIST], c.lastWrist, this.lastSize) <= maxHandPx,
    );

    const faceOk = Boolean(
      face &&
      !face.stale &&
      finitePoint(face.landmarks[FACE.NOSE_TIP]) &&
      finitePoint(face.landmarks[FACE.RIGHT_EYE_OUTER]) &&
      finitePoint(face.landmarks[FACE.LEFT_EYE_OUTER]) &&
      distancePx(face.landmarks[FACE.NOSE_TIP], c.lastFacePos, this.lastSize) <= maxFacePx,
    );

    if (handOk && faceOk && hand && face) {
      c.lastValidAt = now;
      c.lastCheckedAt = now;
      c.lostFrames = 0;
      c.lastWrist = { x: hand.landmarks[HAND.WRIST].x, y: hand.landmarks[HAND.WRIST].y };
      c.lastFacePos = { x: face.landmarks[FACE.NOSE_TIP].x, y: face.landmarks[FACE.NOSE_TIP].y };
      const currentEyePx = distancePx(face.landmarks[FACE.RIGHT_EYE_OUTER], face.landmarks[FACE.LEFT_EYE_OUTER], this.lastSize);
      if (currentEyePx >= 1) c.eyeWidthPx = c.eyeWidthPx * 0.8 + currentEyePx * 0.2;

      if (controller.kind !== "locked") {
        return { status: "pending", commitState: "committed", handId: c.handId, faceId: null, observedAt: now };
      }
      return { status: "confirmed", commitState: "committed", handId: c.handId, faceId: c.faceId, observedAt: now };
    }

    if (c.lastCheckedAt !== now) {
      c.lostFrames += 1;
      c.lastCheckedAt = now;
    }

    if (now - c.lastValidAt <= this.cfg.commitGraceMs) {
      return {
        status: "pending",
        commitState: "committed",
        handId: c.handId,
        faceId: controller.kind === "locked" ? c.faceId : null,
        observedAt: c.lastValidAt,
        continuityGraceUntil: c.lastValidAt + this.cfg.commitGraceMs,
      };
    }

    this.releaseCommitted(now, "continuity");
    return { status: "pending", commitState: "released", handId: c.handId, faceId: null, observedAt: null };
  }

  private releaseCommitted(now: number, reason: ReleaseReason) {
    if (!this.committed) return;
    const { handId, faceId, lostFrames, anchors } = this.committed;
    this.recentReleases.set(handId, {
      handId, faceId, state: "released", candidateFaceIds: [], marginPercent: null,
      marginUnbounded: false, lostFrames, releasedAt: now, reason, anchors,
    });
    this.onTransition?.({ type: "released", at: now, handId, faceId, lostFrames,
      marginPercent: null, marginUnbounded: false, reason });
    this.attempts.delete(handId);
    this.released = { handId, faceId, at: now, reason };
    this.committed = null;
    this.softLockedFace = null;
    this.lockedFace = null;
    this.palmEvidence = null;
    this.pairs.delete(handId);
    this.pairHistory.delete(handId);
    this.armByHand.delete(handId);
    this.disputed.delete(handId);
  }
}

/**
 * A/B baseline: recompute geometric evidence on every pose pass. This shares
 * entry geometry with the new resolver, but never creates a committed track,
 * hard-excludes a pair, or invokes local continuity.
 */
export class LegacyOwnershipResolver extends OwnershipResolver {
  override readonly mode: OwnershipMode = "legacy";
  private lastConfirmedAt: number | null = null;

  constructor(cfg: Partial<OwnershipConfig> = DEFAULT_OWNERSHIP,
    onObservation?: (sample: OwnershipObservation | null) => void, stability = false) {
    super({ ...cfg, wristRadius: 0.35, entryMargin: 0 }, onObservation, stability);
  }

  override beginAcquisition() {
    super.beginAcquisition();
    this.lastConfirmedAt = null;
  }

  override reset() {
    super.reset();
    this.lastConfirmedAt = null;
  }

  override target(controller: ControllerState, hands: TrackedHand[], faces: TrackedFace[],
    now: number, available: boolean): ControllerTarget {
    if (!available) return { status: "unavailable", handId: null, faceId: null, observedAt: null };
    if (controller.kind === "idle" || (!this.stability && controller.kind === "arming")) {
      this.beginAcquisition();
      return { status: "pending", handId: null, faceId: null, observedAt: null };
    }
    this.updateFaces(faces, now);
    const handId = controller.handId;
    if (this.lockedHand !== handId) { this.beginAcquisition(); this.lockedHand = handId; }
    const pair = this.pairs.get(handId);
    const hand = hands.find(item => item.id === handId);
    const fresh = Boolean(pair && now - pair.seen <= this.cfg.maxAgeMs &&
      hand && faces.some(face => face.id === pair.faceId && !face.stale));
    const pending: ControllerTarget = { status: "pending", handId, faceId: null, observedAt: pair?.seen ?? null };

    if (this.disputed.has(handId)) {
      this.palmEvidence = null;
      return { ...pending, status: "ambiguous" };
    }
    if (this.stability && this.lockedFace === null) {
      if (!fresh || !pair) {
        if (this.palmEvidence && now - this.palmEvidence.seen > OWNERSHIP_STABILITY.palmGapMs) this.palmEvidence = null;
        return pending;
      }
      if (hand?.gesture !== "Open_Palm" || hand.gestureScore < this.cfg.minConfidence) {
        this.palmEvidence = null;
        return pending;
      }
      if (pair.seen === now) {
        const prior = this.palmEvidence;
        const same = prior?.faceId === pair.faceId && now - prior.seen <= OWNERSHIP_STABILITY.palmGapMs;
        if (!same) this.palmEvidence = { ...pair, since: now, count: 1 };
        else if (prior.seen !== now) this.palmEvidence = { ...prior, seen: now, count: prior.count + 1 };
      }
      if (!this.palmEvidence || this.palmEvidence.count < this.cfg.observations ||
          this.palmEvidence.seen - this.palmEvidence.since < this.cfg.stableMs) return pending;
      this.lockedFace = this.palmEvidence.faceId;
    }
    const confirmed = Boolean(fresh && pair && pair.count >= this.cfg.observations && now - pair.since >= this.cfg.stableMs);
    if (confirmed && pair && this.lockedFace === null) this.lockedFace = pair.faceId;
    if (fresh && pair && this.lockedFace !== null && pair.faceId !== this.lockedFace) {
      return { ...pending, status: "ambiguous" };
    }
    if (controller.kind !== "locked") return pending;
    if (confirmed && pair) {
      this.lastConfirmedAt = pair.seen;
      return { status: "confirmed", handId, faceId: pair.faceId, observedAt: pair.seen };
    }
    if (this.stability && this.lockedFace !== null && this.lastConfirmedAt !== null &&
        now - this.lastConfirmedAt <= OWNERSHIP_STABILITY.holdMs) {
      return { status: "pending", handId, faceId: this.lockedFace, observedAt: this.lastConfirmedAt };
    }
    return pending;
  }
}
