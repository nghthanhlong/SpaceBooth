import {
  FaceLandmarker,
  FilesetResolver,
  GestureRecognizer,
  PoseLandmarker,
  type NormalizedLandmark,
} from "@mediapipe/tasks-vision";
import {
  ControllerLock,
  DEFAULT_CONTROLLER,
  type ControllerConfig,
  type AcquireControllerOptions,
} from "./controller";
import { INPUT_QUALITY } from "../core/vision/inputQualityConfig.js";
import { TrackDistances } from "../core/vision/DistanceEstimator.js";
import { ROIProcessor } from "../core/vision/ROIProcessor.js";
import type { RelativeDistance } from "./types";
import { Emitter } from "./emitter";
import { mapFromBox, midpoint, type Box } from "./geometry";
import { FACE, HAND } from "./landmarks";
import { OneEuroFilter2D } from "./oneEuro";
import { AdaptiveCursorFilter, VirtualTrackpad } from "./virtualCursor";
import { DEFAULT_PINCH, PinchDetector, type PinchConfig } from "./pinch";
import { DEFAULT_POINT, PointDetector, type PointConfig } from "./point";
import { IdTracker } from "./tracker";
import { OwnershipResolver, LegacyOwnershipResolver, COMMIT_TRACKING, OWNERSHIP_STABILITY, DEFAULT_OWNERSHIP, type OwnershipConfig, type OwnershipObservation } from "./ownership";
import type { CvEventMap, FrameSize, GestureName, Point, TrackedFace, TrackedHand } from "./types";

export interface EngineConfig {
  /** Independent architecture flag. Legacy buffers are disabled when true. */
  commitTracking: boolean;
  stableOwnership?: boolean;
  inputQuality: boolean;
  numHands: number;
  numFaces: number;
  /** Run face landmarks every N frames (faces move slower than hands). */
  faceEveryNFrames: number;
  /** Retain the same face ID and its stickers through temporary occlusion. */
  faceTrackHoldMs: number;
  delegate: "GPU" | "CPU";
  wasmPath: string;
  gestureModel: string;
  faceModel: string;
  poseModel: string;
  numPoses: number;
  poseIntervalMs: number;
  ownership: OwnershipConfig;
  /** Part of the camera frame that maps to the whole stage. Smaller box = less arm movement. */
  interactionBox: Box;
  cursorFilter: { minCutoff: number; beta: number };
  pinch: PinchConfig;
  point: PointConfig;
  controller: ControllerConfig;
}

export const DEFAULT_ENGINE: EngineConfig = {
  commitTracking: COMMIT_TRACKING.enabled,
  inputQuality: INPUT_QUALITY.enabled,
  numHands: 4,
  numFaces: 6,
  faceEveryNFrames: 2,
  faceTrackHoldMs: 2500,
  delegate: "GPU",
  wasmPath: "/mediapipe/wasm",
  gestureModel: "/mediapipe/models/gesture_recognizer.task",
  faceModel: "/mediapipe/models/face_landmarker.task",
  poseModel: "/mediapipe/models/pose_landmarker_lite.task",
  numPoses: 4,
  poseIntervalMs: 100,
  ownership: DEFAULT_OWNERSHIP,
  interactionBox: { x0: 0.15, y0: 0.1, x1: 0.85, y1: 0.8 },
  cursorFilter: { minCutoff: 1.0, beta: 5.0 },
  pinch: DEFAULT_PINCH,
  point: DEFAULT_POINT,
  controller: { ...DEFAULT_CONTROLLER, dwellMs: 750 },
};

/** Common interface of the real engine and the mouse mock, so the UI can swap them. */
export interface CvSource {
  on: Emitter<CvEventMap>["on"];
  start(): Promise<void>;
  stop(): void;
}

type RawHand = Omit<TrackedHand, "id">;

const mirror = (landmarks: NormalizedLandmark[]) => landmarks.map((p) => ({ ...p, x: 1 - p.x }));

/**
 * The SpaceBooth CV pipeline:
 * webcam frame -> GestureRecognizer (+ FaceLandmarker every N frames)
 * -> id tracking -> controller lock -> cursor (One-Euro) + pinch -> events.
 */
export class CvEngine extends Emitter<CvEventMap> implements CvSource {
  readonly cfg: EngineConfig;
  private gesture: GestureRecognizer | null = null;
  private face: FaceLandmarker | null = null;
  private pose: PoseLandmarker | null = null;
  private ownership: OwnershipResolver;
  private lastPoseAt = -Infinity;
  private lastFaceAt = -Infinity;
  private lastHandAt = -Infinity;
  private filterHandId: number | null = null;
  private lastAimAt = -Infinity;

  private handTracker = new IdTracker<RawHand>(0.15, 2500);
  // maxMissedMs must be >= lostTimeoutMs (2000ms) in DEFAULT_TRACKING_CONFIG so that
  // the face track stays alive long enough for useStickers to recover the same ID.
  // With faceEveryNFrames=2 there
  // is an extra ~33ms polling lag per frame, so 2500ms gives comfortable headroom.
  private faceTracker: IdTracker<NormalizedLandmark[]>;
  private faceTrackingActive = false;
  private debugPose = false;
  private faceStickers = new Map<number, { stickerIds: string[]; stickerCommittedAt: number }>();
  private controller: ControllerLock;
  private pinch: PinchDetector;
  private point: PointDetector;
  private cursorFilter: OneEuroFilter2D;
  private trackpad = new VirtualTrackpad();
  private pointingFilter = new AdaptiveCursorFilter();

  private roi?: ROIProcessor;
  private faceDistance = new TrackDistances(INPUT_QUALITY.face);
  private handDistance = new TrackDistances(INPUT_QUALITY.hand);
  private faceBands = new Map<number, RelativeDistance>();

  private running = false;
  private frameCount = 0;
  private lastTimestamp = 0;
  private lastFrameAt = 0;
  private fps = 0;
  private faces: TrackedFace[] = [];
  private lastControllerId: number | null = null;
  private lastCursor: Point | null = null;

  constructor(
    private video: HTMLVideoElement,
    cfg: Partial<EngineConfig> = {},
  ) {
    super();
    this.cfg = { ...DEFAULT_ENGINE, ...cfg };
    if (this.cfg.commitTracking) {
      this.cfg.numFaces = Math.max(6, this.cfg.numFaces);
      this.cfg.numPoses = Math.max(4, this.cfg.numPoses);
      this.cfg.numHands = Math.max(2, this.cfg.numHands);
    }
    this.cfg.stableOwnership = !this.cfg.commitTracking && Boolean(this.cfg.stableOwnership);
    if (this.cfg.commitTracking || this.cfg.stableOwnership) {
      this.handTracker = new IdTracker<RawHand>(0.15, this.cfg.controller.lostTimeoutMs,
        { predictionMs: 100, deferAmbiguous: true, recoveryDistance: 0.26 });
    }
    this.faceTracker = new IdTracker<NormalizedLandmark[]>(0.11, this.cfg.faceTrackHoldMs, { predictionMs: 100, deferAmbiguous: true });
    if (this.cfg.inputQuality) this.roi = new ROIProcessor();
    this.controller = new ControllerLock(this.cfg.controller);
    this.ownership = this.cfg.commitTracking
      ? new OwnershipResolver(this.cfg.ownership, undefined, true)
      : new LegacyOwnershipResolver(this.cfg.ownership, undefined, this.cfg.stableOwnership);
    this.ownership.setTransitionListener(event => this.emit("ownershipTransition", event));
    this.setObservationListener();
    this.pinch = new PinchDetector(this.cfg.pinch);
    this.point = new PointDetector(this.cfg.point);
    this.cursorFilter = new OneEuroFilter2D(this.cfg.cursorFilter.minCutoff, this.cfg.cursorFilter.beta);
  }

  /** Loads the models (first call only) and starts processing frames. The video must already be playing. */
  async start(): Promise<void> {
    if (!this.gesture || !this.face) {
      const vision = await FilesetResolver.forVisionTasks(this.cfg.wasmPath);
      const relaxedThresholds = Boolean(this.cfg.inputQuality || this.cfg.commitTracking || this.cfg.stableOwnership);
      [this.gesture, this.face] = await Promise.all([
        GestureRecognizer.createFromOptions(vision, {
          baseOptions: { modelAssetPath: this.cfg.gestureModel, delegate: this.cfg.delegate },
          runningMode: "VIDEO",
          numHands: this.cfg.numHands,
          ...(relaxedThresholds && {
            minHandDetectionConfidence: 0.35,
            minHandPresenceConfidence: 0.35,
            minTrackingConfidence: 0.35,
          }),
        }),
        FaceLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: this.cfg.faceModel, delegate: this.cfg.delegate },
          runningMode: "VIDEO",
          numFaces: this.cfg.numFaces,
          ...(relaxedThresholds && {
            minFaceDetectionConfidence: INPUT_QUALITY.faceDetectionConfidence,
            minFacePresenceConfidence: 0.4,
            minTrackingConfidence: INPUT_QUALITY.trackingConfidence,
          }),
        }),
      ]);
      // Pose failure must not take down camera, gestures or photo capture.
      try {
        this.pose = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath: this.cfg.poseModel, delegate: this.cfg.delegate },
          runningMode: "VIDEO", numPoses: this.cfg.numPoses,
          outputSegmentationMasks: false,
          ...(relaxedThresholds && {
            minPoseDetectionConfidence: 0.4,
            minPosePresenceConfidence: 0.4,
            minTrackingConfidence: 0.4,
          }),
        });
      } catch (error) {
        console.warn("Sticker ownership unavailable: could not load pose model", error);
      }
    }
    this.running = true;
    this.scheduleNextFrame();
  }

  stop(): void {
    this.running = false;
    this.releaseControl();
  }

  setObservationListener(listener?: (sample: OwnershipObservation | null) => void) {
    this.debugPose = Boolean(listener);
    this.ownership.setObservationListener(sample => {
      this.trackpad.observe(sample);
      listener?.(sample);
    });
  }

  /** Gives up control on purpose (e.g. after the photo is taken). */
  releaseControl(): void {
    this.filterHandId = null;
    this.ownership.reset();
    for (const e of this.controller.release()) this.emit(e.type, e.payload as never);
  }

  /** Configures lock acquisition options (e.g. bypass hold-time for warm re-entry). */
  acquireLock(options?: AcquireControllerOptions): void {
    this.controller.acquireLock(options);
  }

  setStickerDwellFace(faceId: number | null): void {
    this.ownership.setStickerDwellFace(faceId);
  }

  /** Mirror the renderer's per-face placements; leaving the zone never clears these. */
  setFaceStickers(placements: { faceId: number; id: string }[], now = performance.now()): void {
    const grouped = new Map<number, string[]>();
    for (const item of placements) grouped.set(item.faceId, [...(grouped.get(item.faceId) ?? []), item.id]);
    for (const id of this.faceStickers.keys()) if (!grouped.has(id)) this.faceStickers.delete(id);
    for (const [id, ids] of grouped) {
      const stickerIds = ids.sort(), previous = this.faceStickers.get(id);
      if (!previous || previous.stickerIds.join("|") !== stickerIds.join("|"))
        this.faceStickers.set(id, { stickerIds, stickerCommittedAt: now });
    }
  }

  /** Prioritize fresh face anchors while stickers are on screen. */
  setFaceTrackingActive(active: boolean): void {
    this.faceTrackingActive = active;
  }

  /** Sets controller lock mode to 'cold' (default hold time) or 'warm' (fast re-entry). */
  setControllerMode(mode: "cold" | "warm", options?: AcquireControllerOptions): void {
    const requiredHoldMs =
      mode === "warm"
        ? (options?.requiredHoldMs ?? this.cfg.controller.reacquireDwellMs)
        : (options?.requiredHoldMs ?? this.cfg.controller.dwellMs);
    this.controller.acquireLock({ requiredHoldMs });
  }

  private scheduleNextFrame() {
    if (!this.running) return;
    // requestVideoFrameCallback fires once per NEW camera frame, so we never process the same frame twice.
    if ("requestVideoFrameCallback" in this.video) {
      this.video.requestVideoFrameCallback(() => this.onFrame());
    } else {
      requestAnimationFrame(() => this.onFrame());
    }
  }

  private onFrame() {
    if (!this.running) return;
    if (this.video.readyState >= 2) this.processFrame();
    this.scheduleNextFrame();
  }

  private processFrame() {
    const gesture = this.gesture!;
    const face = this.face!;
    const t0 = performance.now();
    // MediaPipe requires strictly increasing timestamps.
    const now = Math.max(t0, this.lastTimestamp + 1);
    this.lastTimestamp = now;
    const size: FrameSize = { width: this.video.videoWidth, height: this.video.videoHeight };

    // 1. Hands + gestures
    // Keep a fixed camera coordinate system for temporal VIDEO tracking during interaction.
    // After a short detection gap the ROI must not shrink away from the returning hand.
    const interactionFull = (this.cfg.commitTracking || this.cfg.stableOwnership) && (this.controller.publicState.kind !== "idle" ||
      now - this.lastHandAt <= this.cfg.controller.armingGraceMs);
    const crop = interactionFull ? null : this.roi?.prepare(this.video);
    const image = crop?.image ?? this.video;
    const toSelfie = (points: NormalizedLandmark[]) => crop ? points.map(p => ({
      ...p, x: 1 - (crop.x + p.x * crop.width), y: crop.y + p.y * crop.height,
      z: p.z * crop.width,
    })) : mirror(points);
    const g = gesture.recognizeForVideo((this.cfg.commitTracking || this.cfg.stableOwnership) ? this.video : image, now);
    if (g.landmarks.length) this.lastHandAt = now;
    const t1 = performance.now();
    const rawHands: RawHand[] = g.landmarks.map((lm, i) => ({
      landmarks: (this.cfg.commitTracking || this.cfg.stableOwnership) ? mirror(lm) : toSelfie(lm),
      gesture: (g.gestures[i]?.[0]?.categoryName ?? "None") as GestureName,
      gestureScore: g.gestures[i]?.[0]?.score ?? 0,
      handedness: g.handedness[i]?.[0]?.categoryName ?? "",
    }));
    const hands: TrackedHand[] = this.handTracker
      .update(rawHands, (h) => h.landmarks[HAND.WRIST], now)
      .map((t) => ({ id: t.id, ...t.item }));

    // 2. Faces (every N frames, the last result is reused in between)
    // Skip PoseLandmarker when the only visible hand is already committed (no global re-matching needed),
    // or when no hands are detected.
    const activeControllerHandId = this.controller.publicState.kind === "idle" ? null : this.controller.publicState.handId;
    const onlyCommittedHandVisible =
      this.ownership.commitState === "committed" &&
      activeControllerHandId !== null &&
      hands.every(h => h.id === activeControllerHandId);
    const poseUpdated = this.pose !== null && hands.length > 0 && (!onlyCommittedHandVisible || this.debugPose) &&
      now - this.lastPoseAt >= this.cfg.poseIntervalMs;
    const faceRecent = now - this.lastFaceAt < 45 && this.faces.some(f => !f.stale);
    const fullScanDue = this.cfg.inputQuality && !crop && (!interactionFull ||
      this.frameCount % INPUT_QUALITY.fullFrameEvery === 0 || !this.faces.some(f => !f.stale));
    const faceUpdated = fullScanDue ||
      (this.faceTrackingActive && (!poseUpdated || !faceRecent)) ||
      (poseUpdated && !faceRecent) ||
      (this.frameCount % this.cfg.faceEveryNFrames === 0 && (!poseUpdated || !faceRecent));
    if (faceUpdated) {
      this.lastFaceAt = now;
      // Face/sticker tracking always covers the full camera, independently of hand ROI.
      const f = face.detectForVideo(this.video, now);
      this.faceTracker.update(f.faceLandmarks.map(mirror), (lm) => lm[FACE.NOSE_TIP], now);
      // Keep faces missed recently (e.g. hidden by the hand placing a hat) at their last
      // position, so stickers stay on and can still be dropped onto them.
      this.faces = this.faceTracker
        .alive()
        .map((t) => ({ id: t.id, landmarks: t.item, stale: t.lastSeen !== now, lastSeen: t.lastSeen }));
    }
    this.faces = this.faces.map(face => ({ ...face, stickerIds: this.faceStickers.get(face.id)?.stickerIds ?? [],
      stickerCommittedAt: this.faceStickers.get(face.id)?.stickerCommittedAt }));
    if (this.cfg.commitTracking) this.ownership.updateFaces(this.faces, now);
    if (this.roi) {
      if (faceUpdated) this.faceBands = this.faceDistance.measure(this.faces);
      this.roi.observe(this.faces, hands);
    }
    const t2 = performance.now();

    if (hands.length === 0) this.ownership.observe([], this.faces, [], size, now);

    if (poseUpdated) {
      this.lastPoseAt = now;
      try {
        const poses = this.pose!.detectForVideo(this.video, now);
        this.ownership.observe(hands, this.faces, poses.landmarks.map(mirror), size, now);
      } catch (error) {
        console.warn("Sticker ownership unavailable: pose inference failed", error);
        this.pose?.close();
        this.pose = null;
        this.ownership.reset();
      }
    }
    const t3 = performance.now();

    // 3. Who is in control?
    const acquisitionHands = this.cfg.commitTracking && this.pose ? this.ownership.acquisitionHands(hands, this.faces, now) : hands;
    const { controller, events } = this.controller.update(hands, now, undefined, acquisitionHands);
    if (this.cfg.commitTracking || this.cfg.stableOwnership) {
      // Activation continues the same open-palm session that started while arming.
      if (events.some(e => e.type === "release")) this.ownership.reset();
    } else if (events.some(e => e.type === "activate" || e.type === "release")) {
      this.ownership.beginAcquisition();
    }
    for (const e of events) this.emit(e.type, e.payload as never);

    const controllerId = controller?.id ?? null;
    if (controllerId !== this.lastControllerId) {
      if (this.pinch.isPinching && this.lastCursor) this.emit("pinchEnd", this.lastCursor);
      if (this.point.isPointing && this.lastCursor) this.emit("pointEnd", this.lastCursor);
      this.pinch.reset();
      this.point.reset();
      if (!this.cfg.stableOwnership) this.cursorFilter.reset();
      this.lastCursor = null;
      this.lastControllerId = controllerId;
    }

    // 4. Cursor, pointing and pinch for the controller only
    let cursor: Point | null = null;
    if (controller) {
      if (this.cfg.stableOwnership && (this.filterHandId !== controller.id ||
          now - this.lastAimAt > OWNERSHIP_STABILITY.cursorHoldMs)) this.cursorFilter.reset();
      this.filterHandId = controller.id;
      this.lastAimAt = now;
      const lm = controller.landmarks;
      const pt = this.point.update(lm, size, controller.gesture, controller.gestureScore);

      if (pt.pointing) {
        // Start exactly at the fingertip so entry blocking tests the actual first hit.
        if (pt.changed) this.pointingFilter.reset();
        const faceId = this.ownership.enrolledFaceId;
        const nose = this.faces.find(face => face.id === faceId && !face.stale)?.landmarks[FACE.NOSE_TIP];
        const tip = lm[HAND.INDEX_TIP];
        const raw = this.trackpad.map(tip, size, controller.id, faceId, nose)
          ?? mapFromBox(tip, this.cfg.interactionBox);
        cursor = this.pointingFilter.filter(raw, now);
      } else {
        if (pt.changed) this.cursorFilter.reset();
        const aimPoint = midpoint(lm[HAND.THUMB_TIP], lm[HAND.INDEX_TIP]);
        cursor = this.cursorFilter.filter(mapFromBox(aimPoint, this.cfg.interactionBox), now);
      }
      this.lastCursor = cursor;
      this.emit("cursor", cursor);

      if (pt.changed) this.emit(pt.pointing ? "pointStart" : "pointEnd", cursor);

      const p = this.pinch.update(lm, size);
      if (p.changed) this.emit(p.pinching ? "pinchStart" : "pinchEnd", cursor);
    }

    // 5. Stats
    if (this.lastFrameAt > 0) {
      const instantFps = 1000 / Math.max(t0 - this.lastFrameAt, 1);
      this.fps = this.fps === 0 ? instantFps : this.fps * 0.9 + instantFps * 0.1;
    }
    this.lastFrameAt = t0;
    this.frameCount++;

    const { target: controllerTarget, events: ownershipEvents } = this.controller.resolveOwnership(
      this.ownership, hands, this.faces, now, this.pose !== null,
    );
    for (const e of ownershipEvents) {
      this.emit(e.type, e.payload as never);
    }
    const handBands = this.roi ? this.handDistance.measure(hands) : null;
    this.emit("frame", {
      detectionLimits: { hands: this.cfg.numHands, faces: this.cfg.numFaces, poses: this.cfg.numPoses },
      ...(handBands && { inputQuality: {
        faceDistances: this.faceBands, handDistances: handBands,
        relativeDistance: (controllerTarget.faceId === null ? null : this.faceBands.get(controllerTarget.faceId))
          ?? (controllerId === null ? null : handBands.get(controllerId)) ?? null,
        scan: crop ? "crop" : "full",
      } }),
      hands,
      faces: this.faces,
      controller: this.controller.publicState,
      controllerTarget,
      ownershipState: controllerTarget.commitState,
      ownershipMode: this.ownership.mode,
      ownershipDebug: this.ownership.diagnostics(hands, now),
      ...((this.cfg.commitTracking || this.cfg.stableOwnership) && { enrolledStickerFaceId: this.ownership.enrolledFaceId }),
      pinching: this.pinch.isPinching,
      pointing: this.point.isPointing,
      cursor,
      pinchRatio: controller ? this.pinch.lastRatio : null,
      pointRatio: controller ? this.point.lastRatio : null,
      size,
      stats: {
        fps: this.fps,
        gestureMs: t1 - t0,
        faceMs: faceUpdated ? t2 - t1 : 0,
        poseMs: poseUpdated ? t3 - t2 : 0,
        totalMs: performance.now() - t0,
        faceUpdated,
      },
    });
  }
}
