import { describe, expect, it } from "vitest";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { OwnershipResolver, DEFAULT_OWNERSHIP } from "./ownership";
import { ControllerLock, DEFAULT_CONTROLLER } from "./controller";
import { FACE } from "./landmarks";
import type { TrackedFace, TrackedHand } from "./types";

const size = { width: 1280, height: 720 };
const zone = { xMin: 0.3, xMax: 0.7, yMin: 0.05, yMax: 0.95 };
const p = (x: number, y: number): NormalizedLandmark => ({ x, y, z: 0, visibility: 1, presence: 1 });
function person(id: number, x: number, wristX = x, y = 0.27) {
  const landmarks = Array.from({ length: 478 }, () => p(x, y));
  landmarks[234] = p(x - 0.06, y); landmarks[454] = p(x + 0.06, y);
  landmarks[10] = p(x, y - 0.08); landmarks[152] = p(x, y + 0.08);
  landmarks[FACE.RIGHT_EYE_OUTER] = p(x - 0.04, y - 0.03);
  landmarks[FACE.LEFT_EYE_OUTER] = p(x + 0.04, y - 0.03);
  const face: TrackedFace = { id, landmarks, stale: false };
  const pose = Array.from({ length: 33 }, () => p(x, y));
  pose[11] = p(x - 0.1, y + 0.25); pose[12] = p(x + 0.1, y + 0.25);
  pose[13] = p((x - 0.1 + wristX) / 2, y + 0.3);
  pose[15] = p(wristX, y + 0.23);
  pose[16] = { ...p(x + 0.1, 1.1), visibility: 0.2, presence: 0.1 };
  const hand: TrackedHand = { id, landmarks: Array.from({ length: 21 }, () => p(wristX, y + 0.23)),
    gesture: "Open_Palm", gestureScore: 1, handedness: "Left" };
  return { face, pose, hand };
}
const resolver = () => new OwnershipResolver({ activeZone: zone }, undefined, true);
const locked = (handId: number) => ({ kind: "locked" as const, handId });
function acquire(r: OwnershipResolver, id: number, hands: TrackedHand[], faces: TrackedFace[], poses: NormalizedLandmark[][], start = 0) {
  let target;
  for (const now of [start, start + 100, start + 200]) {
    r.observe(hands, faces, poses, size, now);
    target = r.target(locked(id), hands, faces, now, true);
  }
  return target!;
}

describe("multi-person active-zone acceptance", () => {
  it.each([0.73, 0.76, 0.9])("A outside at %s keeps the sticker while B reaches toward A", x => {
    const a = person(1, x, 0.745), b = person(2, 0.5, 0.74), r = resolver();
    a.face.stickerIds = ["1:hat"];
    const faces = [a.face, b.face], hands = [b.hand];
    for (const now of [0, 100, 200, 300, 400, 500]) {
      r.observe(hands, faces, now % 200 === 0 ? [a.pose, b.pose] : [b.pose, a.pose], size, now);
      const target = r.target(locked(2), hands, faces, now, true);
      expect(target.status).not.toBe("ambiguous");
      if (now >= 200) expect(target).toMatchObject({ status: "confirmed", faceId: 2 });
      expect(a.face.stickerIds).toEqual(["1:hat"]);
      expect(r.diagnostics(hands, now).faces).toContainEqual(expect.objectContaining({
        faceId: 1, eligible: false, stickerLocked: true, status: "OUT_ZONE",
      }));
      expect(r.diagnostics(hands, now).tracks[0].candidateFaceIds).not.toContain(1);
    }
  });

  it.each([
    { visibility: 0.65, presence: 1 }, { visibility: 1, presence: 0.65 },
    { visibility: 0.2, presence: 0.2 }, { visibility: 1, presence: undefined },
    { visibility: 1, presence: NaN },
  ])("rejects phantom wrists with %j, even at different head heights", confidence => {
    const a = person(1, 0.4, 0.55, 0.37), b = person(2, 0.6, 0.55, 0.2), r = resolver();
    a.pose[15] = { ...b.pose[15], ...confidence };
    expect(acquire(r, 2, [b.hand], [a.face, b.face], [a.pose, b.pose])).toMatchObject({ status: "confirmed", faceId: 2 });
    const alone = resolver();
    a.hand.landmarks = a.hand.landmarks.map(() => ({ ...a.pose[15] }));
    expect(acquire(alone, 1, [a.hand], [a.face], [a.pose]).faceId).toBeNull();
  });

  it("accepts a visible wrist with a cropped elbow and no hips or legs", () => {
    const a = person(1, 0.5, 0.74), r = resolver();
    a.pose[13] = { ...p(0.5, 1.2), visibility: 0.1, presence: 0.1 };
    for (let i = 23; i < 33; i++) a.pose[i] = { ...p(0.5, 1.2), visibility: 0, presence: 0 };
    expect(acquire(r, 1, [a.hand], [a.face], [a.pose])).toMatchObject({ status: "confirmed", faceId: 1 });
    expect(r.diagnostics([a.hand], 200).chains![0]).toMatchObject({ source: "pose", wristVisibility: 1, wristPresence: 1 });
    expect(r.diagnostics([a.hand], 200).chains![0].elbow).toBeUndefined();
  });

  it("uses face fallback only for free hands, never an outside person's pose-bound hand", () => {
    const a = person(1, 0.75, 0.64), b = person(2, 0.5, 0.3), r = resolver();
    const faces = [a.face, b.face];
    expect(acquire(r, 1, [a.hand], faces, [a.pose]).faceId).toBeNull();
    r.reset();
    expect(acquire(r, 2, [a.hand, b.hand], faces, [a.pose], 300)).toMatchObject({ status: "confirmed", faceId: 2 });
    expect(r.diagnostics([a.hand, b.hand], 500).chains).toContainEqual({ source: "fallback", handId: 2, faceId: 2 });
  });

  it("applies 70% entry / 40% exit coverage, including center-inside and re-entry", () => {
    const r = resolver();
    for (const [index, [x, eligible]] of [[0.69, false], [0.66, true], [0.69, true], [0.708, true],
      [0.72, false], [0.69, false], [0.66, true]].entries()) {
      r.updateFaces([person(1, x as number).face], index * 100);
      expect(r.diagnostics([], index * 100).faces![0].eligible).toBe(eligible);
    }
  });

  it("soft-locks open-palm dwell against a newly arriving edge face", () => {
    const a = person(1, 0.5), b = person(2, 0.66, 0.5), r = resolver();
    r.observe([a.hand], [a.face], [a.pose], size, 0);
    r.target({ kind: "arming", handId: 1, progress: 0.1 }, [a.hand], [a.face], 0, true);
    for (const now of [100, 200]) {
      r.observe([a.hand], [a.face, b.face], [b.pose, a.pose], size, now);
      const target = r.target(locked(1), [a.hand], [a.face, b.face], now, true);
      expect(target.status).not.toBe("ambiguous");
      if (now === 200) expect(target.faceId).toBe(1);
    }
    const out = person(1, 0.75).face;
    expect(r.target(locked(1), [a.hand], [out, b.face], 250, true).commitState).toBe("released");
  });

  it("prioritizes a new eligible person over a sticker owner in cooldown without swapping their hands", () => {
    const a = person(1, 0.39, 0.3), b = person(2, 0.6, 0.72), r = resolver();
    a.face.stickerIds = ["1:hat"]; a.face.stickerCommittedAt = 0;
    const hands = [a.hand, b.hand], faces = [a.face, b.face];
    r.observe(hands, faces, [a.pose, b.pose], size, 1);
    const ordered = r.acquisitionHands(hands, faces, 1);
    expect(ordered.map(h => h.id)).toEqual([2, 1]);
    const controller = new ControllerLock(DEFAULT_CONTROLLER);
    controller.update(hands, 1, undefined, ordered);
    expect(controller.publicState).toMatchObject({ kind: "arming", handId: 2 });
    expect(r.diagnostics(hands, 1).faces).toContainEqual(expect.objectContaining({ faceId: 1, status: "COOLDOWN" }));
    r.updateFaces(faces, DEFAULT_OWNERSHIP.postCommitCooldownMs + 1);
    expect(r.diagnostics(hands, 4001).faces).toContainEqual(expect.objectContaining({ faceId: 1, status: "IN_ZONE" }));
  });

  it("keeps three outside sticker owners excluded while the fourth person selects", () => {
    const group = [person(1, 0.1), person(2, 0.25), person(3, 0.88), person(4, 0.5, 0.72)];
    group.slice(0, 3).forEach(who => { who.face.stickerIds = [`${who.face.id}:hat`]; });
    const r = resolver(), faces = group.map(who => who.face);
    expect(acquire(r, 4, [group[3].hand], faces, group.map(who => who.pose).reverse()))
      .toMatchObject({ status: "confirmed", faceId: 4 });
    expect(r.diagnostics([group[3].hand], 200).faces!.filter(face => face.eligible).map(face => face.faceId)).toEqual([4]);
    expect(faces.slice(0, 3).map(face => face.stickerIds)).toEqual([["1:hat"], ["2:hat"], ["3:hat"]]);
  });
  it("yields after a sticker commit to a verified newcomer, except during an active sticker dwell", () => {
    const a = person(1, 0.4, 0.3), b = person(2, 0.6, 0.72), r = resolver();
    expect(acquire(r, 1, [a.hand], [a.face], [a.pose]).faceId).toBe(1);
    a.face.stickerIds = ["1:hat"]; a.face.stickerCommittedAt = 250;
    r.setStickerDwellFace(1);
    for (const now of [300, 400, 500]) {
      r.observe([a.hand, b.hand], [a.face, b.face], [a.pose, b.pose], size, now);
      expect(r.target(locked(1), [a.hand, b.hand], [a.face, b.face], now, true).faceId).toBe(1);
    }
    r.setStickerDwellFace(null);
    const target = r.target(locked(1), [a.hand, b.hand], [a.face, b.face], 501, true);
    expect(target.commitState).toBe("released");
    expect(r.lastReleaseReason).toBe("handoff");
    expect(r.acquisitionHands([a.hand, b.hand], [a.face, b.face], 501)[0].id).toBe(2);
    expect(a.face.stickerIds).toEqual(["1:hat"]);
  });

  it("does not resolve a tied nose by assigning the pose to a more distant third face", () => {
    const a = person(1, 0.5), b = person(2, 0.5), c = person(3, 0.58), r = resolver();
    expect(acquire(r, 1, [a.hand], [a.face, b.face, c.face], [a.pose]).faceId).toBeNull();
  });

});
