import { describe, it, expect } from "vitest";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import { DEFAULT_OWNERSHIP, OwnershipResolver, LegacyOwnershipResolver } from "./ownership";
import { FACE } from "./landmarks";
import type { ControllerState, TrackedFace, TrackedHand } from "./types";

const size = { width: 1280, height: 720 };
const point = (x: number, y: number, visibility = 1): NormalizedLandmark => ({ x, y, z: 0, visibility });
function person(id: number, x: number, wristX = x) {
  const landmarks = Array.from({ length: 478 }, () => point(x, 0.25));
  landmarks[FACE.RIGHT_EYE_OUTER] = point(x - 0.04, 0.22);
  landmarks[FACE.LEFT_EYE_OUTER] = point(x + 0.04, 0.22);
  const face: TrackedFace = { id, stale: false, landmarks };
  const pose = Array.from({ length: 33 }, () => point(x, 0.25));
  pose[11] = point(x - 0.1, 0.5);
  pose[12] = point(x + 0.1, 0.5);
  pose[15] = point(wristX, 0.4);
  pose[16] = point(x + 0.1, 0.65);
  const hand: TrackedHand = { id, landmarks: Array.from({ length: 21 }, () => point(wristX, 0.4)),
    gesture: "Open_Palm", gestureScore: 1, handedness: "Left" };
  return { face, pose, hand };
}
const locked = (handId: number): ControllerState => ({ kind: "locked", handId });

describe("body ownership (commit-once-then-track)", () => {
  it("uses the body's wrist, not the face nearest the hand, even with crossed arms", () => {
    const a = person(1, 0.3, 0.7), b = person(2, 0.7, 0.3);
    const resolver = new OwnershipResolver();
    for (const now of [0, 100, 200]) {
      const poses = now === 100 ? [b.pose, a.pose] : [a.pose, b.pose];
      resolver.observe([a.hand, b.hand], [a.face, b.face], poses, size, now);
    }
    expect(resolver.target(locked(1), [a.hand, b.hand], [a.face, b.face], 200, true))
      .toMatchObject({ status: "confirmed", commitState: "committed", handId: 1, faceId: 1 });
    resolver.beginAcquisition();
    expect(resolver.target(locked(2), [a.hand, b.hand], [a.face, b.face], 200, true))
      .toMatchObject({ status: "confirmed", commitState: "committed", handId: 2, faceId: 2 });
  });

  it("keeps committed target across missed pose frames and releases only after continuity grace expires", () => {
    const a = person(1, 0.72, 0.63), b = person(2, 0.48, 0.63);
    a.pose[13] = point(0.96, 0.60); // impossible shoulder-elbow span for A
    b.pose[13] = point(0.48, 0.60);
    for (const tip of [17, 19, 21]) b.pose[tip] = point(0.63, 0.4);
    const resolver = new OwnershipResolver(undefined, undefined, true);
    const faces = [a.face, b.face], hands = [b.hand];
    for (const now of [0, 100, 200]) {
      resolver.observe(hands, faces, now === 100 ? [b.pose, a.pose] : [a.pose, b.pose], size, now);
      resolver.target(locked(2), hands, faces, now, true);
    }
    expect(resolver.target(locked(2), hands, faces, 200, true)).toMatchObject({
      status: "confirmed", commitState: "committed", faceId: 2,
    });
    // Pose drops completely while hand & face remain continuous -> stays committed without re-matching
    resolver.observe(hands, faces, [], size, 300);
    expect(resolver.target(locked(2), hands, faces, 300, true)).toMatchObject({
      status: "confirmed", commitState: "committed", faceId: 2,
    });
    // Hand disappears -> holds committed through grace window (<= 200ms), then releases (> 200ms)
    expect(resolver.target(locked(2), [], faces, 450, true)).toMatchObject({
      status: "pending", commitState: "committed", faceId: 2,
    });
    expect(resolver.target(locked(2), [], faces, 501, true)).toMatchObject({
      status: "pending", commitState: "released", faceId: null,
    });
  });

  it("releases a teleported/reused hand ID after grace and allows clean re-entry without bias", () => {
    const a = person(1, 0.3), b = person(2, 0.6);
    const resolver = new OwnershipResolver(undefined, undefined, true);
    const step = (now: number, who: typeof a, gesture: TrackedHand["gesture"]) => {
      const hands = [{ ...who.hand, id: 1, gesture }];
      resolver.observe(hands, [who.face], [who.pose], size, now);
      return resolver.target(locked(1), hands, [who.face], now, true);
    };
    for (const t of [0, 100, 200]) step(t, a, "Open_Palm");
    expect(resolver.commitState).toBe("committed");

    // Hand 1 teleports to B and A's face vanishes: fails continuity -> grace (300, 400) -> released (500)
    expect(step(300, b, "Pointing_Up")).toMatchObject({ status: "pending", commitState: "committed", faceId: 1 });
    expect(step(400, b, "Pointing_Up")).toMatchObject({ status: "pending", commitState: "committed", faceId: 1 });
    expect(step(500, b, "Pointing_Up")).toMatchObject({ status: "pending", commitState: "released", faceId: null });

    // Clean re-entry for B via Open_Palm across 3 observations (no bias from A)
    expect(step(600, b, "Open_Palm")).toMatchObject({ commitState: "pending", faceId: null });
    expect(step(700, b, "Open_Palm")).toMatchObject({ commitState: "pending", faceId: null });
    expect(step(800, b, "Open_Palm")).toMatchObject({ status: "confirmed", commitState: "committed", faceId: 2 });
  });

  it("resolves coincident wrists when only one forearm follows the visible palm direction", () => {
    const a = person(1, 0.60, 0.55), b = person(2, 0.45, 0.55);
    a.pose[13] = point(0.64, 0.40);
    b.pose[13] = point(0.47, 0.40);
    b.hand.landmarks[9] = point(0.59, 0.40);
    for (const pose of [a.pose, b.pose]) for (const i of [17, 19, 21]) pose[i] = point(0.55, 0.40);
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200]) {
      resolver.observe([b.hand], [a.face, b.face], [a.pose, b.pose], size, t);
      resolver.target(locked(2), [b.hand], [a.face, b.face], t, true);
    }
    expect(resolver.target(locked(2), [b.hand], [a.face, b.face], 200, true).faceId).toBe(2);
  });

  it.each([0.22, 0.78])("enrolls B, holds grace on brief teleport, then resumes B when back in grace with A at x=%s", x => {
    const a = person(1, x), b = person(2, 0.5);
    for (const who of [a, b]) {
      for (const tip of [17, 19, 21]) who.pose[tip] = who.pose[15];
    }
    const resolver = new OwnershipResolver(undefined, undefined, true);
    const faces = [a.face, b.face];
    function step(time: number, who: typeof a, gesture: TrackedHand["gesture"], state = locked(2)) {
      const hand = { ...who.hand, id: 2, gesture };
      resolver.observe([hand], faces, [a.pose, b.pose], size, time);
      return resolver.target(state, [hand], faces, time, true);
    }
    for (const t of [0, 100, 200]) {
      expect(step(t, b, "Open_Palm", { kind: "arming", handId: 2, progress: t / 300 }).status).toBe("pending");
    }
    expect(resolver.enrolledFaceId).toBe(2);
    expect(step(300, b, "Pointing_Up")).toMatchObject({ status: "confirmed", commitState: "committed", faceId: 2 });
    // Brief discontinuity (100ms <= 200ms grace) withholds confirmation without releasing
    expect(step(400, a, "Pointing_Up")).toMatchObject({ status: "pending", commitState: "committed" });
    expect(resolver.enrolledFaceId).toBe(2);
    // B returns within grace window -> resumes committed confirmation immediately
    expect(step(480, b, "Pointing_Up")).toMatchObject({ status: "confirmed", commitState: "committed", faceId: 2 });
  });

  it("hard-excludes bystander faces once committed, even when pointing sweeps across A's face", () => {
    const a = person(1, 0.75), b = person(2, 0.4);
    for (const tip of [17, 19, 21]) b.pose[tip] = b.pose[15];
    a.face.landmarks[234] = point(0.69, 0.25);
    a.face.landmarks[454] = point(0.81, 0.25);
    a.face.landmarks[10] = point(0.75, 0.15);
    a.face.landmarks[152] = point(0.75, 0.35);
    const faces = [a.face, b.face], hands = [b.hand];
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200]) {
      resolver.observe(hands, faces, [a.pose, b.pose], size, t);
      resolver.target(locked(2), hands, faces, t, true);
    }
    expect(resolver.commitState).toBe("committed");
    b.hand.gesture = "Pointing_Up";
    // B's wrist moves smoothly rightward and fingertip sweeps over A's face -> stays committed
    b.hand.landmarks[0] = point(0.45, 0.38);
    b.hand.landmarks[8] = point(0.75, 0.25);
    resolver.observe(hands, faces, [a.pose, b.pose], size, 233);
    expect(resolver.target(locked(2), hands, faces, 233, true)).toMatchObject({
      status: "confirmed", commitState: "committed", faceId: 2,
    });
  });

  it("requires fresh consecutive entry observations after a missed pose", () => {
    const a = person(1, 0.4), hands = [a.hand], faces = [a.face];
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200, 300, 400]) {
      resolver.observe(hands, faces, t === 100 ? [] : [a.pose], size, t);
      const target = resolver.target(locked(1), hands, faces, t, true);
      expect(target.faceId).toBe(t === 400 ? 1 : null);
    }
  });

  it("counts only distinct open-palm samples for the controlling hand and excludes stale competitors", () => {
    const a = person(1, 0.3), b = person(2, 0.6);
    const faces = [a.face, { ...b.face, stale: true }];
    a.pose[13].visibility = 0;
    const resolver = new OwnershipResolver(undefined, undefined, true);
    const step = (t: number, id: number, gesture: TrackedHand["gesture"], score = 1) => {
      const hands = [{ ...a.hand, id, gesture, gestureScore: score }];
      resolver.observe(hands, faces, [a.pose], size, t);
      return resolver.target(locked(id), hands, faces, t, true);
    };
    for (const t of [0, 100, 200]) expect(step(t, 1, "Pointing_Up").faceId).toBeNull();
    expect(step(300, 1, "Open_Palm").faceId).toBeNull();
    expect(step(400, 1, "Open_Palm", 0.3).faceId).toBeNull();
    expect(step(500, 1, "Open_Palm").faceId).toBeNull();
    expect(step(500, 1, "Open_Palm").faceId).toBeNull();
    expect(step(600, 1, "Open_Palm").faceId).toBeNull();
    expect(step(700, 1, "Open_Palm").faceId).toBe(1);
    for (const t of [800, 900, 1000]) expect(step(t, 3, "Pointing_Up").faceId).toBeNull();
  });

  it("cannot acquire the bystander's face when only their pose sees the pointing hand across their face", () => {
    const a = person(1, 0.65), b = person(2, 0.35, 0.65);
    a.pose[13] = point(0.60, 0.45);
    for (const tip of [17, 19, 21]) a.pose[tip] = point(0.65, 0.40);
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200, 300]) {
      resolver.observe([b.hand], [a.face, b.face], [a.pose], size, t);
      expect(resolver.target(locked(2), [b.hand], [a.face, b.face], t, true))
        .toMatchObject({ status: "ambiguous", commitState: "pending", faceId: null });
    }
  });

  it("requires three distinct observations, holds through brief loss, and releases after grace", () => {
    const a = person(1, 0.3), resolver = new OwnershipResolver();
    const observe = (now: number) => resolver.observe([a.hand], [a.face], [a.pose], size, now);
    const target = (now: number) => resolver.target(locked(1), [a.hand], [a.face], now, true);
    expect(resolver.target(locked(1), [], [a.face], 0, true).commitState).toBe("unmatched");
    observe(0); observe(0); observe(200);
    expect(target(200)).toMatchObject({ status: "pending", commitState: "pending" });
    observe(300);
    expect(target(300)).toMatchObject({ status: "confirmed", commitState: "committed", faceId: 1 });
    expect(target(650)).toMatchObject({ status: "confirmed", commitState: "committed", faceId: 1 });
    // Missing hand or stale face enters grace window without releasing immediately
    expect(resolver.target(locked(1), [], [a.face], 700, true)).toMatchObject({
      status: "pending", commitState: "committed", faceId: 1,
    });
    expect(resolver.target(locked(1), [a.hand], [{ ...a.face, stale: true }], 750, true)).toMatchObject({
      status: "pending", commitState: "committed", faceId: 1,
    });
    // Beyond commitGraceMs (200ms from lastValidAt=650) -> released
    expect(resolver.target(locked(1), [], [a.face], 851, true)).toMatchObject({
      status: "pending", commitState: "released", faceId: null,
    });
  });

  it("does not transfer a committed target when the face ID changes, and releases after grace", () => {
    const a = person(1, 0.3), resolver = new OwnershipResolver();
    for (const now of [0, 100, 200]) resolver.observe([a.hand], [a.face], [a.pose], size, now);
    expect(resolver.target(locked(1), [a.hand], [a.face], 200, true).faceId).toBe(1);
    const newFace = { ...a.face, id: 9 };
    for (const now of [300, 400]) {
      resolver.observe([a.hand], [newFace], [a.pose], size, now);
      expect(resolver.target(locked(1), [a.hand], [newFace], now, true)).toMatchObject({
        status: "pending", commitState: "committed", faceId: 1,
      });
    }
    resolver.observe([a.hand], [newFace], [a.pose], size, 500);
    expect(resolver.target(locked(1), [a.hand], [newFace], 500, true)).toMatchObject({
      status: "pending", commitState: "released", faceId: null,
    });
    // Fresh entry phase cleanly acquires newFace
    for (const now of [600, 700, 800]) resolver.observe([a.hand], [newFace], [a.pose], size, now);
    expect(resolver.target(locked(1), [a.hand], [newFace], 800, true)).toMatchObject({
      status: "confirmed", commitState: "committed", faceId: 9,
    });
    resolver.reset();
    expect(resolver.target(locked(1), [a.hand], [newFace], 800, true)).toMatchObject({
      status: "pending", commitState: "unmatched",
    });
    expect(resolver.target(locked(1), [a.hand], [newFace], 800, false).status).toBe("unavailable");
  });

  it.each(["wrist", "face", "visibility", "noPose"])("rejects ambiguous or missing evidence: %s", mode => {
    const a = person(1, 0.3), resolver = new OwnershipResolver();
    const hands = mode === "wrist" ? [a.hand, { ...a.hand, id: 2 }] : [a.hand];
    const faces = mode === "face" ? [a.face, { ...a.face, id: 2 }] : [a.face];
    if (mode === "visibility") a.pose[11].visibility = 0.2;
    for (const now of [0, 100, 200]) resolver.observe(hands, faces, mode === "noPose" ? [] : [a.pose], size, now);
    expect(resolver.target(locked(1), hands, faces, 200, true).status).not.toBe("confirmed");
  });

  it("starts over after an interrupted observation or new hand ID", () => {
    const a = person(1, 0.3), resolver = new OwnershipResolver();
    for (const now of [0, 100, 200]) resolver.observe([a.hand], [a.face], [a.pose], size, now);
    resolver.observe([], [a.face], [], size, 300);
    resolver.observe([a.hand], [a.face], [a.pose], size, 400);
    expect(resolver.target(locked(1), [a.hand], [a.face], 400, true).status).toBe("pending");
    const newHand = { ...a.hand, id: 2 };
    resolver.observe([newHand], [a.face], [a.pose], size, 500);
    expect(resolver.target(locked(2), [newHand], [a.face], 500, true).status).toBe("pending");
  });

  it("associates four people independently of detection order", () => {
    const people = [0.15, 0.38, 0.62, 0.85].map((x, i) => person(i + 1, x));
    const resolver = new OwnershipResolver();
    const hands = people.map(p => p.hand), faces = people.map(p => p.face);
    for (const now of [0, 100, 200]) {
      resolver.observe([...hands].reverse(), faces, people.map(p => p.pose).reverse(), size, now);
    }
    for (const p of people) {
      resolver.beginAcquisition();
      expect(resolver.target(locked(p.hand.id), hands, faces, 200, true))
        .toMatchObject({ status: "confirmed", commitState: "committed", faceId: p.face.id });
    }
  });

  it("keeps enrolled B confirmed when B reaches across near A and A's pose wrist hallucinates nearby", () => {
    const a = person(1, 0.76, 0.72), b = person(2, 0.42, 0.56);
    a.pose[13] = point(0.66, 0.45);
    b.pose[13] = point(0.32, 0.55);
    b.pose[15] = point(0.32, 0.65);
    b.pose[14] = point(0.54, 0.45);
    b.pose[16] = point(0.56, 0.40);
    for (const tip of [17, 19, 21]) a.pose[tip] = a.pose[15];
    for (const tip of [18, 20, 22]) b.pose[tip] = b.pose[16];
    const resolver = new OwnershipResolver(undefined, undefined, true);
    const faces = [a.face, b.face];
    for (const t of [0, 100, 200]) {
      resolver.observe([b.hand], faces, [a.pose, b.pose], size, t);
      resolver.target({ kind: "arming", handId: 2, progress: t / 300 }, [b.hand], faces, t, true);
    }
    expect(resolver.enrolledFaceId).toBe(2);

    // Once committed, local continuity keeps B confirmed even if A's pose places a wrist near B's hand
    const reachHand: TrackedHand = {
      ...b.hand,
      gesture: "Pointing_Up",
      landmarks: Array.from({ length: 21 }, () => point(0.68, 0.46)),
    };
    a.pose[15] = point(0.70, 0.46);
    resolver.observe([reachHand], faces, [a.pose, b.pose], size, 300);
    expect(resolver.target(locked(2), [reachHand], faces, 300, true))
      .toMatchObject({ status: "confirmed", commitState: "committed", handId: 2, faceId: 2 });
  });

  it("blocks enrolling A when only A's pose exists and B's palm crosses A's face box", () => {
    const a = person(1, 0.70), b = person(2, 0.40);
    a.face.landmarks[234] = point(0.64, 0.25);
    a.face.landmarks[454] = point(0.76, 0.25);
    a.face.landmarks[10] = point(0.70, 0.15);
    a.face.landmarks[152] = point(0.70, 0.35);
    a.pose[15] = point(0.70, 0.34);
    for (const tip of [17, 19, 21]) a.pose[tip] = a.pose[15];
    const crossingHand: TrackedHand = {
      ...b.hand,
      landmarks: Array.from({ length: 21 }, () => point(0.70, 0.34)),
    };
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200]) {
      resolver.observe([crossingHand], [a.face, b.face], [a.pose], size, t);
      expect(resolver.target(locked(2), [crossingHand], [a.face, b.face], t, true).faceId).toBeNull();
    }
    expect(resolver.enrolledFaceId).toBeNull();
  });

  it("does not use the old enrollment grace buffer in commit mode", () => {
    const a = person(1, 0.4), hands = [a.hand], faces = [a.face];
    const resolver = new OwnershipResolver(undefined, undefined, true);
    resolver.observe(hands, faces, [a.pose], size, 0);
    resolver.target(locked(1), hands, faces, 0, true);
    resolver.observe(hands, faces, [a.pose], size, 100);
    resolver.target(locked(1), hands, faces, 100, true);
    resolver.observe(hands, faces, [], size, 180);
    resolver.target(locked(1), hands, faces, 180, true);
    for (const now of [240, 340, 440]) {
      resolver.observe(hands, faces, [a.pose], size, now);
      expect(resolver.target(locked(1), hands, faces, now, true))
        .toMatchObject(now === 440 ? { status: "confirmed", commitState: "committed", faceId: 1 } :
          { status: "pending", commitState: "pending", faceId: null });
    }
  });

  it("stays pending in entry phase when competitor margin is smaller than configured entryMargin", () => {
    const a = person(1, 0.30, 0.40);
    const b = person(2, 0.65, 0.435); // best cost = 0.02 / 0.2 = 0.10; second = 0.015? Wait: hand at 0.42
    const hand: TrackedHand = { ...a.hand, id: 10, landmarks: Array.from({ length: 21 }, () => point(0.42, 0.4)) };
    // wrist(a)=0.40 -> d=0.02 (cost 0.10); wrist(b)=0.445 -> d=0.025 (cost 0.125, only +25% < 45% entryMargin)
    b.pose[15] = point(0.445, 0.4);
    const resolver = new OwnershipResolver({ ...DEFAULT_OWNERSHIP, entryMargin: 0.45 });
    for (const t of [0, 100, 200]) {
      resolver.observe([hand], [a.face, b.face], [a.pose, b.pose], size, t);
      expect(resolver.target(locked(10), [hand], [a.face, b.face], t, true)).toMatchObject({
        status: "pending", commitState: "pending", faceId: null,
      });
    }
    expect(resolver.commitState).toBe("pending");
  });

  it("excludes an already-committed face from competing entry candidates for another hand", () => {
    const a = person(1, 0.30);
    const resolver = new OwnershipResolver(undefined, undefined, true);
    for (const t of [0, 100, 200]) {
      resolver.observe([a.hand], [a.face], [a.pose], size, t);
      resolver.target(locked(1), [a.hand], [a.face], t, true);
    }
    expect(resolver.commitState).toBe("committed");

    // A bystander hand appears right next to A's face/pose: A's face is hard-excluded from entry matching
    const intruder: TrackedHand = { ...a.hand, id: 99 };
    resolver.observe([a.hand, intruder], [a.face], [a.pose], size, 300);
    expect(resolver.target(locked(1), [a.hand, intruder], [a.face], 300, true)).toMatchObject({
      status: "confirmed", commitState: "committed", handId: 1, faceId: 1,
    });
  });

  it("releases immediately when committed hand exits configured activeZone", () => {
    const a = person(1, 0.50);
    const resolver = new OwnershipResolver({
      ...DEFAULT_OWNERSHIP,
      activeZone: { xMin: 0.3, xMax: 0.7, yMin: 0.05, yMax: 0.95 },
    }, undefined, true);
    for (const t of [0, 100, 200]) {
      resolver.observe([a.hand], [a.face], [a.pose], size, t);
      resolver.target(locked(1), [a.hand], [a.face], t, true);
    }
    expect(resolver.commitState).toBe("committed");

    // Hand steps outside activeZone (x=0.20 < 0.30) -> immediate release
    const outsideHand: TrackedHand = { ...a.hand, landmarks: Array.from({ length: 21 }, () => point(0.20, 0.4)) };
    expect(resolver.target(locked(1), [outsideHand], [a.face], 250, true)).toMatchObject({
      status: "pending", commitState: "released", faceId: null,
    });
    expect(resolver.lastReleaseReason).toBe("active_zone");
    expect(resolver.enrolledFaceId).toBeNull();
  });
});

describe("ownership A/B scenarios and diagnostics", () => {
  it("waits through a close-person tie, commits only with enough margin, and never targets A", () => {
    const a = person(1, 0.45, 0.50), b = person(2, 0.60, 0.54);
    const resolver = new OwnershipResolver();
    const events: import("./types").OwnershipTransition[] = [];
    resolver.setTransitionListener(event => events.push(event));
    const faces = [a.face, b.face];
    const bHand = (x: number) => ({ ...b.hand, landmarks: b.hand.landmarks.map(p => ({ ...p, x })) });
    for (const now of [0, 100, 200]) {
      const hands = [bHand(0.52)];
      resolver.observe(hands, faces, [a.pose, b.pose], size, now);
      expect(resolver.target(locked(2), hands, faces, now, true)).toMatchObject({ commitState: "pending", faceId: null });
      const row = resolver.diagnostics(hands, now).tracks[0];
      expect(row.candidateFaceIds.sort()).toEqual([1, 2]);
      expect(row.marginPercent).toBeCloseTo(0);
    }
    b.pose[15] = point(0.53, 0.4);
    for (const now of [300, 400, 500]) {
      const hands = [bHand(0.54)];
      resolver.observe(hands, faces, [a.pose, b.pose], size, now);
      const target = resolver.target(locked(2), hands, faces, now, true);
      expect(target.faceId).toBe(now === 500 ? 2 : null);
    }
    expect(events.map(event => event.type)).toEqual(["entry_started", "committed"]);
    expect(events[1]).toMatchObject({ at: 500, handId: 2, faceId: 2 });
    expect(events[1].marginPercent).toBeCloseTo(300);
  });

  it("hard-excludes all committed edges while B reaches near A and retains the previous anchors", () => {
    const a = person(1, 0.70, 0.70), b = person(2, 0.50, 0.50);
    let sample: import("./ownership").OwnershipObservation | null = null;
    const resolver = new OwnershipResolver(undefined, observation => { sample = observation; });
    const faces = [a.face, b.face];
    for (const now of [0, 100, 200]) {
      resolver.observe([b.hand], faces, [a.pose, b.pose], size, now);
      resolver.target(locked(2), [b.hand], faces, now, true);
    }
    const reach = { ...b.hand, landmarks: b.hand.landmarks.map(p => ({ ...p, x: 0.64 })) };
    resolver.observe([reach, a.hand], faces, [a.pose, b.pose], size, 300);
    expect(resolver.target(locked(2), [reach, a.hand], faces, 300, true)).toMatchObject({ commitState: "committed", faceId: 2 });
    const observed = sample as unknown as import("./ownership").OwnershipObservation;
    expect(observed.wrists.every(edge => edge.source !== 2)).toBe(true);
    expect(observed.heads.every(edge => edge.target !== 2)).toBe(true);
    expect(observed.wrists.every(edge => Math.floor(edge.target / 2) !== 1)).toBe(true);
    expect(observed.acceptedWrists.every(edge => edge.source !== 2)).toBe(true);
    expect(observed.acceptedHeads.every(edge => edge.target !== 2)).toBe(true);
    const snapshot = resolver.diagnostics([reach], 300);
    expect(snapshot.tracks[0]).toMatchObject({ state: "committed", faceId: 2, lostFrames: 0,
      anchors: { wrist: { x: 0.5, y: 0.4 }, face: { x: 0.5, y: 0.25 } } });

    resolver.target(locked(2), [], faces, 350, true);
    resolver.target(locked(2), [], faces, 350, true); // Duplicate query is not a second lost frame.
    expect(resolver.diagnostics([], 350).tracks[0].lostFrames).toBe(1);
    expect(snapshot.tracks[0].lostFrames).toBe(0); // Published snapshots are immutable.
    expect(resolver.target(locked(2), [], faces, 501, true).commitState).toBe("released");
    expect(resolver.diagnostics([], 501).releases[0]).toMatchObject({
      faceId: 2, reason: "continuity", lostFrames: 2, releasedAt: 501,
    });
    expect(resolver.diagnostics([], 501).tracks[0]).toMatchObject({ state: "released", faceId: 2, lostFrames: 2 });
    expect(resolver.diagnostics([], 852).releases).toEqual([]);
  });

  it("keeps the easy far-away handoff working in both architectures", () => {
    for (const resolver of [new OwnershipResolver(), new LegacyOwnershipResolver()]) {
      const a = person(1, 0.15), b = person(2, 0.6);
      for (const now of [0, 100, 200]) {
        resolver.observe([a.hand], [a.face], [a.pose], size, now);
        resolver.target(locked(1), [a.hand], [a.face], now, true);
      }
      resolver.beginAcquisition();
      for (const now of [300, 400, 500]) {
        resolver.observe([b.hand], [a.face, b.face], [a.pose, b.pose], size, now);
        const target = resolver.target(locked(2), [b.hand], [a.face, b.face], now, true);
        expect(target.faceId).toBe(now === 500 ? 2 : null);
      }
    }
  });

  it("keeps rematching and the previous pose-gap buffer only in legacy mode", () => {
    const a = person(1, 0.4);
    const legacy = new LegacyOwnershipResolver(undefined, undefined, true);
    const committed = new OwnershipResolver(undefined, undefined, true);
    for (const now of [0, 100, 200, 300]) {
      for (const resolver of [legacy, committed]) {
        resolver.observe([a.hand], [a.face], now === 100 ? [] : [a.pose], size, now);
        resolver.target(locked(1), [a.hand], [a.face], now, true);
      }
    }
    expect(legacy.target(locked(1), [a.hand], [a.face], 300, true)).toMatchObject({ status: "confirmed", faceId: 1 });
    expect(legacy.commitState).not.toBe("committed");
    expect(committed.target(locked(1), [a.hand], [a.face], 300, true)).toMatchObject({ commitState: "pending" });
    legacy.observe([a.hand], [a.face], [], size, 400);
    expect(legacy.target(locked(1), [a.hand], [a.face], 400, true)).toMatchObject({ status: "pending", faceId: 1 });
  });

  it("releases rather than reviving a pair when recovery arrives after grace", () => {
    const a = person(1, 0.5), resolver = new OwnershipResolver();
    const events: import("./types").OwnershipTransition[] = [];
    resolver.setTransitionListener(event => events.push(event));
    for (const now of [0, 100, 200]) {
      resolver.observe([a.hand], [a.face], [a.pose], size, now);
      resolver.target(locked(1), [a.hand], [a.face], now, true);
    }
    expect(resolver.target(locked(1), [], [a.face], 250, true).commitState).toBe("committed");
    expect(resolver.target(locked(1), [a.hand], [a.face], 401, true).commitState).toBe("released");
    expect(events.filter(event => event.type === "released")).toEqual([
      expect.objectContaining({ reason: "continuity", at: 401, lostFrames: 2 }),
    ]);
  });

  it("logs each active-zone release once with its reason", () => {
    const a = person(1, 0.5);
    const resolver = new OwnershipResolver({ activeZone: { xMin: 0.4, xMax: 0.6, yMin: 0, yMax: 1 } });
    const events: import("./types").OwnershipTransition[] = [];
    resolver.setTransitionListener(event => events.push(event));
    for (const now of [0, 100, 200]) {
      resolver.observe([a.hand], [a.face], [a.pose], size, now);
      resolver.target(locked(1), [a.hand], [a.face], now, true);
    }
    const outside = { ...a.hand, landmarks: a.hand.landmarks.map(p => ({ ...p, x: 0.7 })) };
    resolver.target(locked(1), [outside], [a.face], 250, true);
    resolver.target(locked(1), [], [a.face], 251, true);
    expect(events.filter(event => event.type === "released")).toEqual([
      expect.objectContaining({ reason: "active_zone", handId: 1, faceId: 1, at: 250 }),
    ]);
  });
});
