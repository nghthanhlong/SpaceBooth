import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FACE, HAND } from "./landmarks";
import type { FrameInfo } from "./types";
import { CvEngine, DEFAULT_ENGINE } from "./engine";

const models = vi.hoisted(() => ({
  gesture: vi.fn(), face: vi.fn(), pose: vi.fn(), loadPose: vi.fn(), closePose: vi.fn(),
}));
vi.mock("@mediapipe/tasks-vision", () => ({
  FilesetResolver: { forVisionTasks: vi.fn(async () => ({})) },
  GestureRecognizer: { createFromOptions: vi.fn(async () => ({ recognizeForVideo: models.gesture })) },
  FaceLandmarker: { createFromOptions: vi.fn(async () => ({ detectForVideo: models.face })) },
  PoseLandmarker: { createFromOptions: models.loadPose },
}));
const p = (x: number, y: number) => ({ x, y, z: 0, visibility: 1, presence: 1 });

describe("ownership pipeline", () => {
  beforeEach(() => {
    models.loadPose.mockResolvedValue({ detectForVideo: models.pose, close: models.closePose });
    models.gesture.mockReturnValue({ landmarks: [Array.from({ length: 21 }, () => p(0.3, 0.4))],
      gestures: [[{ categoryName: "Open_Palm", score: 1 }]], handedness: [[{ categoryName: "Left" }]] });
    const face = Array.from({ length: 478 }, () => p(0.3, 0.25));
    face[FACE.LEFT_EYE_OUTER] = p(0.34, 0.22);
    face[FACE.RIGHT_EYE_OUTER] = p(0.26, 0.22);
    models.face.mockReturnValue({ faceLandmarks: [face] });
    const pose = Array.from({ length: 33 }, () => p(0.3, 0.25));
    pose[11] = p(0.2, 0.5); pose[12] = p(0.4, 0.5);
    pose[15] = p(0.3, 0.4); pose[16] = p(0.4, 0.65);
    models.pose.mockReturnValue({ landmarks: [pose] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

  function engine(inputQuality = false, stableOwnership = false, commitTracking = true, dwellMs = 200) {
    const video = { videoWidth: 1280, videoHeight: 720, requestVideoFrameCallback: vi.fn() };
    const engine = new CvEngine(video as unknown as HTMLVideoElement, {
      inputQuality, stableOwnership, commitTracking,
      controller: { ...DEFAULT_ENGINE.controller, dwellMs },
    });
    const frames: FrameInfo[] = [];
    engine.on("frame", frame => frames.push(frame));
    const tick = (now: number) => {
      vi.spyOn(performance, "now").mockReturnValue(now);
      (engine as unknown as { processFrame(): void }).processFrame();
    };
    return { engine, frames, tick };
  }

  it("publishes a confirmed target without changing acquisition timing, and resets on stop", async () => {
    const { engine: e, frames, tick } = engine();
    await e.start();
    tick(1); tick(101); tick(201);
    expect(frames[0].controller.kind).toBe("arming");
    expect(frames[2].controllerTarget).toMatchObject({ status: "confirmed", faceId: 1, handId: 1 });
    tick(250);
    expect(models.pose).toHaveBeenCalledTimes(3);
    expect(frames[3].stats.poseMs).toBe(0);
    e.stop();
    tick(301);
    expect(frames[4].controllerTarget.status).toBe("pending");
    expect(frames[4].controller.kind).toBe("arming");
  });

  it("carries the arming hand's face evidence through activation and clears it on release", async () => {
    const { engine: e, frames, tick } = engine(false, true);
    await e.start();
    tick(1); tick(101); tick(201);
    expect(frames[1].controller.kind).toBe("arming");
    expect(frames[1].controllerTarget.status).toBe("pending");
    expect(frames[2].enrolledStickerFaceId).toBe(1);
    expect(frames[2].controllerTarget).toMatchObject({ status: "confirmed", faceId: 1 });
    e.releaseControl();
    tick(301);
    expect(frames[3].enrolledStickerFaceId).toBeNull();
    e.stop();
  });

  it("keeps full-frame input during interaction and withholds actions on a missing hand", async () => {
    const { engine: e, frames, tick } = engine(true, true);
    await e.start();
    tick(1); tick(101); tick(201);
    expect(frames[2].controllerTarget.status).toBe("confirmed");
    models.gesture.mockReturnValueOnce({ landmarks: [], gestures: [], handedness: [] });
    tick(251);
    expect(frames[3].controller).toMatchObject({ kind: "locked", handId: 1 });
    expect(frames[3].cursor).toBeNull();
    expect(frames[3].controllerTarget.status).toBe("pending");
    tick(301);
    expect(frames[4].controllerTarget).toMatchObject({ status: "confirmed", faceId: 1, handId: 1 });
    expect(frames[4].cursor).not.toBeNull();
    expect(frames.every(f => f.inputQuality?.scan === "full")).toBe(true);
    const video = models.gesture.mock.calls[0][0];
    expect(models.gesture.mock.calls.every(([image]) => image === video)).toBe(true);
    expect(models.face.mock.calls.every(([image]) => image === video)).toBe(true);
    e.stop();
  });

  it.each([false, true])("publishes grace, recovery, release and fresh entry with stableOwnership=%s", async stable => {
    const { engine: e, frames, tick } = engine(false, stable);
    await e.start();
    tick(1); tick(101); tick(201);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({
      status: "confirmed", commitState: "committed", handId: 1, faceId: 1,
    });
    const visibleHand = models.gesture.getMockImplementation()!;
    models.gesture.mockReturnValue({ landmarks: [], gestures: [], handedness: [] });
    tick(251); tick(360);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({
      status: "pending", commitState: "committed", handId: 1, faceId: 1,
      observedAt: 201, continuityGraceUntil: 401,
    });
    expect(frames.at(-1)?.cursor).toBeNull();
    models.gesture.mockImplementation(visibleHand);
    tick(390);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({
      status: "confirmed", commitState: "committed", handId: 1, faceId: 1,
    });
    expect(models.pose).toHaveBeenCalledTimes(3);

    models.gesture.mockReturnValue({ landmarks: [], gestures: [], handedness: [] });
    tick(440); tick(591);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({ commitState: "released", faceId: null });
    expect(frames.at(-1)?.controllerTarget.continuityGraceUntil).toBeUndefined();
    models.gesture.mockImplementation(visibleHand);
    tick(691);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({ commitState: "pending", faceId: null });
    tick(791);
    expect(frames.at(-1)?.controllerTarget.status).toBe("pending");
    tick(891);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({ status: "pending", commitState: "committed" });
    expect(frames.at(-1)?.controller.kind).toBe("arming");
    tick(991); tick(1091);
    expect(frames.at(-1)?.controllerTarget).toMatchObject({
      status: "confirmed", commitState: "committed", handId: 1, faceId: 1,
    });
    e.stop();
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])(
    "separates pipelines for commitTracking=%s, legacy stability=%s", async (commit, stability) => {
      const { engine: e, frames, tick } = engine(false, stability, commit);
      await e.start();
      tick(1); tick(101); tick(201); tick(301);
      expect(e.cfg.stableOwnership).toBe(!commit && stability);
      expect(frames.at(-1)?.ownershipMode).toBe(commit ? "commit" : "legacy");
      expect(frames.at(-1)?.controllerTarget.status).toBe("confirmed");
      expect(frames.at(-1)?.controllerTarget.commitState).toBe(commit ? "committed" : undefined);
      expect(models.pose).toHaveBeenCalledTimes(commit ? 3 : 4);
      e.stop();
    });

  it("centers the first pointing frame on the enrolled shoulders without extra pose passes", async () => {
    const { engine: e, frames, tick } = engine();
    await e.start();
    tick(1); tick(101); tick(201);
    const hand = Array.from({ length: 21 }, () => p(0.3, 0.4));
    // Mirrored shoulder midpoint x = 0.7, left wrist, 256 px across shoulders.
    hand[HAND.INDEX_TIP] = p(0.36, 0.25 + 25.6 / 720);
    models.gesture.mockReturnValue({ landmarks: [hand], handedness: [],
      gestures: [[{ categoryName: "Pointing_Up", score: 1 }]] });
    tick(251); tick(301);
    expect(frames.at(-1)?.pointing).toBe(true);
    expect(frames.at(-1)?.cursor?.x).toBeCloseTo(0.5);
    expect(frames.at(-1)?.cursor?.y).toBeCloseTo(0.5);
    expect(models.pose).toHaveBeenCalledTimes(3);
    e.stop();
  });

  it("maps crops back to the same selfie coordinates and forces a face pass on frame six", async () => {
    let region = [0, 0, 1280, 720];
    const canvas = { getContext: () => ({ drawImage: (_: unknown, ...args: number[]) => {
      region = args.slice(0, 4);
    } }) };
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      const { engine: e, frames, tick } = engine(true, false, false);
      const points = (image: unknown, count: number) => {
        const [x, y, w, h] = image === canvas ? region : [0, 0, 1280, 720];
        return Array.from({ length: count }, (_, i) => ({
          ...p(((i ? 410 : 560) - x) / w, ((i ? 200 : 390) - y) / h), z: -12 / w,
        }));
      };
      models.face.mockImplementation(image => ({ faceLandmarks: [points(image, 478)] }));
      models.gesture.mockImplementation(image => ({ landmarks: [points(image, 21)], gestures: [], handedness: [] }));
      await e.start();
      for (let i = 0; i < 6; i++) tick(1 + i * 15);
      expect(frames.map(f => f.inputQuality?.scan)).toEqual(["full", "crop", "crop", "crop", "crop", "full"]);
      expect(frames[5].stats.faceUpdated).toBe(true);
      for (const f of frames) {
        expect(f.inputQuality?.faceDistances.get(1)).toBe("OPTIMAL");
        for (const track of [f.hands[0], f.faces[0]]) {
          expect(track.id).toBe(1);
          expect(track.landmarks[0].x).toBeCloseTo(1 - 560 / 1280);
          expect(track.landmarks[0].y).toBeCloseTo(390 / 720);
          expect(track.landmarks[0].z).toBeCloseTo(-12 / 1280);
        }
      }
      e.stop();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps gestures and frames available when the pose model cannot load", async () => {
    models.loadPose.mockRejectedValueOnce(new Error("offline"));
    const { engine: e, frames, tick } = engine();
    await expect(e.start()).resolves.toBeUndefined();
    tick(1); tick(201);
    expect(frames[1].controller.kind).toBe("locked");
    expect(frames[1].controllerTarget.status).toBe("unavailable");
    expect(frames[1].faces).toHaveLength(1);
    e.stop();
  });

  it("disables ownership safely after an inference failure", async () => {
    models.pose.mockImplementationOnce(() => { throw new Error("GPU failure"); });
    const { engine: e, frames, tick } = engine();
    await e.start(); tick(1); tick(201);
    expect(frames[1].controllerTarget.status).toBe("unavailable");
    expect(models.closePose).toHaveBeenCalledTimes(1);
    expect(models.pose).toHaveBeenCalledTimes(1);
    e.stop();
  });

  it("prioritizes face detections with stickers and skips pose when arms are lowered", async () => {
    const { engine: e, frames, tick } = engine();
    await e.start();
    tick(1);
    e.setFaceTrackingActive(true);
    models.gesture.mockReturnValue({ landmarks: [], gestures: [], handedness: [] });
    tick(51); tick(201);
    expect(models.face).toHaveBeenCalledTimes(3);
    expect(models.pose).toHaveBeenCalledTimes(1);
    expect(frames[2].faces[0].lastSeen).toBe(201);
    expect(frames[2].stats.poseMs).toBe(0);
    e.setFaceTrackingActive(false);
    tick(251);
    expect(models.face).toHaveBeenCalledTimes(3);
    expect(frames[3].faces[0].lastSeen).toBe(201);
    e.stop();
  });

  it("supports up to 4 poses by default and avoids stacking face + pose when faces were just updated", async () => {
    const { engine: e, frames, tick } = engine(false, true);
    expect(e.cfg.numPoses).toBe(4);
    await e.start();
    tick(1);
    tick(34);
    tick(67);
    tick(101); // poseUpdated = true, face was updated 34ms ago at t=67
    expect(frames[3].stats.poseMs).toBeGreaterThanOrEqual(0);
    expect(frames[3].stats.faceUpdated).toBe(false);
    expect(models.pose).toHaveBeenCalledTimes(2);
    expect(models.face).toHaveBeenCalledTimes(2);
    e.stop();
  });

  it("exposes ownershipState transitions and releases controller when exiting activeZone", async () => {
    const video = { videoWidth: 1280, videoHeight: 720, requestVideoFrameCallback: vi.fn() };
    const e = new CvEngine(video as unknown as HTMLVideoElement, {
      stableOwnership: true,
      ownership: {
        ...DEFAULT_ENGINE.ownership,
        activeZone: { xMin: 0.3, xMax: 0.7, yMin: 0.05, yMax: 0.95 },
      },
      controller: { ...DEFAULT_ENGINE.controller, dwellMs: 200 },
    });
    const frames: FrameInfo[] = [];
    const releases: unknown[] = [];
    e.on("frame", frame => frames.push(frame));
    e.on("release", evt => releases.push(evt));
    const tick = (now: number) => {
      vi.spyOn(performance, "now").mockReturnValue(now);
      (e as unknown as { processFrame(): void }).processFrame();
    };
    await e.start();
    // Raw sensor x = 0.5 -> mirrored selfie x = 0.5 (inside activeZone)
    const handAt = (rawX: number) => ({
      landmarks: [Array.from({ length: 21 }, () => p(rawX, 0.4))],
      gestures: [[{ categoryName: "Open_Palm", score: 1 }]],
      handedness: [[{ categoryName: "Left" }]],
    });
    const faceAt = (rawX: number) => {
      const f = Array.from({ length: 478 }, () => p(rawX, 0.25));
      f[FACE.LEFT_EYE_OUTER] = p(rawX + 0.04, 0.22);
      f[FACE.RIGHT_EYE_OUTER] = p(rawX - 0.04, 0.22);
      return { faceLandmarks: [f] };
    };
    const poseAt = (rawX: number) => {
      const ps = Array.from({ length: 33 }, () => p(rawX, 0.25));
      ps[11] = p(rawX - 0.1, 0.5); ps[12] = p(rawX + 0.1, 0.5);
      ps[13] = p(rawX - 0.05, 0.45); ps[15] = p(rawX, 0.4); ps[16] = p(rawX + 0.1, 0.65);
      for (const tip of [17, 19, 21]) ps[tip] = p(rawX, 0.4);
      return { landmarks: [ps] };
    };
    models.gesture.mockImplementation(() => handAt(0.5));
    models.face.mockImplementation(() => faceAt(0.5));
    models.pose.mockImplementation(() => poseAt(0.5));

    tick(1);
    expect(frames[0].ownershipState).toBe("pending");
    tick(101);
    tick(201);
    expect(frames[2].ownershipState).toBe("committed");
    expect(frames[2].controllerTarget.status).toBe("confirmed");

    // Move hand smoothly outside activeZone (rawX 0.5 -> 0.65 -> 0.75, mirrored x 0.5 -> 0.35 -> 0.25 < 0.30)
    models.gesture.mockImplementation(() => handAt(0.65));
    tick(234);
    expect(frames[3].ownershipState).toBe("committed");
    models.gesture.mockImplementation(() => handAt(0.75));
    tick(267);
    expect(frames[4].ownershipState).toBe("committed"); // x=0.25 is inside the expanded hand zone.
    models.gesture.mockImplementation(() => handAt(0.85));
    tick(300);
    expect(frames[5].ownershipState).toBe("released");
    expect(releases).toHaveLength(1);
    e.stop();
  });
  it("retains per-face sticker state through 45 missed detections and control release", async () => {
    const { engine: e, frames, tick } = engine();
    await e.start();
    e.setFaceTrackingActive(true);
    tick(1); tick(101); tick(201);
    e.setFaceStickers([{ faceId: 1, id: "1:hat" }], 201);
    const detected = models.face.getMockImplementation()!;
    models.face.mockReturnValue({ faceLandmarks: [] });
    for (let i = 1; i <= 45; i++) tick(201 + i * 33);
    expect(frames.at(-1)?.faces).toContainEqual(expect.objectContaining({ id: 1, stale: true, stickerIds: ["1:hat"] }));
    e.releaseControl();
    models.face.mockImplementation(detected);
    tick(1801);
    expect(frames.at(-1)?.faces).toContainEqual(expect.objectContaining({ id: 1, stale: false, stickerIds: ["1:hat"] }));
    expect(e.cfg.numFaces).toBeGreaterThanOrEqual(6);
    expect(frames.at(-1)?.detectionLimits).toEqual({ faces: 6, hands: 4, poses: 4 });
    e.stop();
  });

  it("finishes the default 750ms controller dwell after ownership commits at 200ms", async () => {
    const { engine: e, frames, tick } = engine(false, false, true, DEFAULT_ENGINE.controller.dwellMs);
    await e.start();
    tick(1); tick(101); tick(201);
    expect(frames.at(-1)?.controller.kind).toBe("arming");
    expect(frames.at(-1)?.ownershipState).toBe("committed");
    tick(301); tick(401); tick(501); tick(601); tick(701); tick(750);
    expect(frames.at(-1)?.controller.kind).toBe("arming");
    tick(751);
    expect(frames.at(-1)?.controller).toEqual({ kind: "locked", handId: 1 });
    expect(frames.at(-1)?.controllerTarget).toMatchObject({ status: "confirmed", faceId: 1 });
    expect(models.pose).toHaveBeenCalledTimes(3);
    e.stop();
  });

  it("runs global face detection on the camera even when the idle ROI requests a crop", async () => {
    const { engine: e, frames, tick } = engine(true);
    await e.start();
    const roi = (e as unknown as { roi: { prepare: () => unknown } }).roi;
    const cropImage = {};
    vi.spyOn(roi, "prepare").mockReturnValue({ image: cropImage, x: 0.2, y: 0.1, width: 0.5, height: 0.5 });
    models.gesture.mockReturnValue({ landmarks: [], gestures: [], handedness: [] });
    tick(1);
    expect(models.face.mock.calls[0][0]).toBe(models.gesture.mock.calls[0][0]);
    expect(models.face.mock.calls[0][0]).not.toBe(cropImage);
    expect(frames[0].faces[0].landmarks[FACE.NOSE_TIP].x).toBeCloseTo(0.7);
    e.stop();
  });

});
