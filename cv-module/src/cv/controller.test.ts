import { describe, it, expect, beforeEach, vi } from "vitest";
import { OwnershipResolver } from "./ownership";
import { FACE } from "./landmarks";
import { ControllerLock, DEFAULT_CONTROLLER } from "./controller";
import { CvEngine } from "./engine";
import type { GestureName, TrackedFace, TrackedHand } from "./types";
import type { NormalizedLandmark } from "@mediapipe/tasks-vision";

function mockHand(
  id: number,
  gesture: GestureName = "Open_Palm",
  score = 0.9,
  x = 0.5,
  y = 0.5,
): TrackedHand {
  const landmarks: NormalizedLandmark[] = Array.from({ length: 21 }, () => ({
    x,
    y,
    z: 0,
    visibility: 1,
  }));
  return {
    id,
    landmarks,
    gesture,
    gestureScore: score,
    handedness: "Right",
  };
}

describe("ControllerLock", () => {
  let lock: ControllerLock;

  beforeEach(() => {
    lock = new ControllerLock();
  });

  describe("committed ownership integration", () => {
    const size = { width: 1280, height: 720 };
    function person(id: number, x: number) {
      const point = (px: number, y: number) => ({ x: px, y, z: 0, visibility: 1, presence: 1 });
      const hand = mockHand(id, "Open_Palm", 1, x, 0.4);
      const landmarks = Array.from({ length: 478 }, () => point(x, 0.25));
      landmarks[FACE.LEFT_EYE_OUTER] = point(x + 0.04, 0.22);
      landmarks[FACE.RIGHT_EYE_OUTER] = point(x - 0.04, 0.22);
      const face: TrackedFace = { id, landmarks, stale: false };
      const pose = Array.from({ length: 33 }, () => point(x, 0.25));
      pose[11] = point(x - 0.1, 0.5); pose[12] = point(x + 0.1, 0.5);
      pose[15] = point(x, 0.4); pose[16] = point(x + 0.1, 0.65);
      return { hand, face, pose };
    }

    it("reads a committed track without rerunning matching when competitors appear", () => {
      const a = person(1, 0.3), b = person(2, 0.7);
      const ownership = new OwnershipResolver();
      lock.acquireLock({ requiredHoldMs: 0 });
      lock.update([a.hand], 0);
      for (const now of [0, 100, 200]) {
        ownership.observe([a.hand], [a.face], [a.pose], size, now);
        lock.resolveOwnership(ownership, [a.hand], [a.face], now, true);
      }
      expect(lock.ownershipState).toBe("committed");
      const observe = vi.spyOn(ownership, "observe");
      for (const now of [250, 300, 400]) {
        lock.update([b.hand, a.hand], now);
        const { target, events } = lock.resolveOwnership(ownership, [b.hand, a.hand], [b.face, a.face], now, true);
        expect(target).toMatchObject({ status: "confirmed", commitState: "committed", handId: 1, faceId: 1 });
        expect(events).toEqual([]);
      }
      expect(observe).not.toHaveBeenCalled();
      observe.mockRestore();
    });

    it("keeps candidate selection order when several hands are pending", () => {
      const a = person(1, 0.3), b = person(2, 0.7);
      const ownership = new OwnershipResolver();
      ownership.observe([a.hand, b.hand], [a.face, b.face], [a.pose, b.pose], size, 0);
      expect(ownership.getPairState(1)).toBe("pending");
      expect(ownership.getPairState(2)).toBe("pending");
      lock.acquireLock({ requiredHoldMs: 0 });
      lock.update([b.hand, a.hand], 0);
      const { target } = lock.resolveOwnership(ownership, [a.hand, b.hand], [a.face, b.face], 0, true);
      expect(lock.publicState).toEqual({ kind: "locked", handId: 2 });
      expect(target).toMatchObject({ handId: 2, commitState: "pending" });
      expect(lock.update([a.hand, b.hand], 100).controller?.id).toBe(2);
      lock.release();
      expect(lock.update([a.hand, b.hand], 200).controller?.id).toBe(1);
    });


    it.each(["continuity", "active_zone", "handoff"] as const)("releases the controller on its own %s release", reason => {
      lock.acquireLock({ requiredHoldMs: 0 });
      lock.update([mockHand(1)], 0);
      const events = lock.syncOwnership({ status: "pending", commitState: "released", handId: 1, faceId: null, observedAt: null }, reason);
      expect(events).toContainEqual({ type: "release", payload: { handId: 1, reason: "lost" } });
      expect(lock.publicState).toEqual({ kind: "idle" });
    });

    it("ignores a foreign release and requires explicit ownership state", () => {
      lock.acquireLock({ requiredHoldMs: 0 });
      lock.update([mockHand(1)], 0);
      expect(lock.syncOwnership({
        status: "pending", commitState: "released", handId: 2, faceId: null, observedAt: null,
      }, "active_zone")).toEqual([]);
      expect(lock.publicState).toEqual({ kind: "locked", handId: 1 });
      lock.syncOwnership({ status: "confirmed", handId: 1, faceId: 7, observedAt: 0 });
      expect(lock.ownershipState).toBe("unmatched");
    });
  });

  describe("automatic interaction session", () => {
    function activate() {
      lock.update([mockHand(1)], 0);
      expect(lock.update([mockHand(1)], 200).controller).toBeNull();
      expect(lock.update([mockHand(1)], 1499).controller).toBeNull();
      expect(lock.update([mockHand(1)], 1500).controller?.id).toBe(1);
    }

    it("uses cold dwell initially and fast dwell for repeated acquisitions with new IDs", () => {
      activate();
      let lastSeen = 1500;
      for (const id of [2, 3, 4]) {
        lock.update([], lastSeen + 1501);
        lock.update([mockHand(id)], lastSeen + 1600);
        expect(lock.update([mockHand(id)], lastSeen + 1999).controller).toBeNull();
        const result = lock.update([mockHand(id)], lastSeen + 2000);
        expect(result.controller?.id).toBe(id);
        expect(result.events.filter(e => e.type === "activate")).toHaveLength(1);
        expect(lock.update([mockHand(id)], lastSeen + 2001).events.some(e => e.type === "activate")).toBe(false);
        lastSeen += 2001;
      }
    });

    it("retains control during brief loss and excludes other hands", () => {
      activate();
      expect(lock.update([mockHand(2)], 2000).controller).toBeNull();
      expect(lock.publicState).toEqual({ kind: "locked", handId: 1 });
      expect(lock.update([mockHand(1), mockHand(2)], 2500).controller?.id).toBe(1);
    });

    it("expires exactly at 30 seconds, including during fast arming", () => {
      activate();
      lock.update([], 3001);
      lock.update([mockHand(2)], 31400);
      const expired = lock.update([mockHand(2)], 31500);
      expect(expired.controller).toBeNull();
      expect(lock.publicState).toMatchObject({ kind: "arming", progress: 0 });
      expect(lock.update([mockHand(2)], 31600).controller).toBeNull();
      expect(lock.update([mockHand(2)], 32999).controller).toBeNull();
      expect(lock.update([mockHand(2)], 33000).controller?.id).toBe(2);
    });

    it("bystanders and unsuccessful arming do not extend the session", () => {
      activate();
      lock.update([mockHand(2, "Pointing_Up")], 3001);
      lock.update([mockHand(2)], 10000);
      lock.update([], 10300);
      lock.update([mockHand(2, "Pointing_Up")], 31000);
      lock.update([mockHand(2)], 31500);
      expect(lock.update([mockHand(2)], 31700).controller).toBeNull();
      expect(lock.update([mockHand(2)], 33000).controller?.id).toBe(2);
    });

    it("refreshes the session only while the controlling hand is seen", () => {
      activate();
      lock.update([mockHand(1, "Pointing_Up")], 31000);
      lock.update([], 32501);
      lock.update([mockHand(2)], 60000);
      expect(lock.update([mockHand(2)], 60400).controller?.id).toBe(2);
    });

    it.each(["locked", "idle", "arming"])("manual release clears the session from %s", (state) => {
      activate();
      if (state !== "locked") lock.update([], 3001);
      if (state === "arming") lock.update([mockHand(2)], 3100);
      lock.release();
      lock.update([mockHand(3)], 4000);
      expect(lock.update([mockHand(3)], 4200).controller).toBeNull();
      expect(lock.update([mockHand(3)], 5500).controller?.id).toBe(3);
    });

    it.each([
      mockHand(2, "Pointing_Up"), mockHand(2, "Open_Palm", 0.1),
      mockHand(2, "Open_Palm", 0.9, 0.9, 0.9),
    ])("does not complete warm arming with an ineligible hand: %j", (invalid) => {
      lock = new ControllerLock({ ...DEFAULT_CONTROLLER, activationZone: { x0: 0.2, y0: 0.2, x1: 0.8, y1: 0.8 } });
      activate();
      lock.update([], 3001);
      expect(lock.update([invalid], 3100).controller).toBeNull();
      expect(lock.publicState.kind).toBe("idle");
      lock.update([mockHand(2)], 3200);
      expect(lock.update([invalid], 3400).controller).toBeNull();
      lock.update([invalid], 3501);
      expect(lock.publicState.kind).toBe("idle");
    });

    it("cannot activate a missing hand within the arming grace period", () => {
      lock.acquireLock({ requiredHoldMs: 100 });
      lock.update([mockHand(1)], 0);
      expect(lock.update([], 100).events.some(e => e.type === "activate")).toBe(false);
    });

    it("override alone does not open a session and clearing it restores automatic timing", () => {
      lock.acquireLock({ requiredHoldMs: 0 });
      lock.update([], 0);
      lock.acquireLock();
      lock.update([mockHand(1)], 100);
      expect(lock.update([mockHand(1)], 300).controller).toBeNull();
      expect(lock.update([mockHand(1)], 1600).controller?.id).toBe(1);
      lock.update([], 3101);
      lock.acquireLock({ requiredHoldMs: 500 });
      lock.update([mockHand(2)], 3200);
      expect(lock.update([mockHand(2)], 3400).controller).toBeNull();
      expect(lock.update([mockHand(2)], 3700).controller?.id).toBe(2);
    });

    it("counts down for 8 seconds even after the controller lowers their hand", () => {
      activate();
      lock.update([mockHand(1, "Victory")], 1600);
      expect(lock.update([mockHand(1, "Victory")], 2399).events.some(e => e.type === "countdownStart")).toBe(false);
      const start = lock.update([mockHand(1, "Victory")], 2400);
      expect(start.events).toContainEqual({ type: "countdownStart", payload: { durationMs: 8000, victoryHands: 1 } });
      expect(start.events).toContainEqual({ type: "countdown", payload: { secondsLeft: 8 } });
      lock.update([], 3901);
      expect(lock.update([], 10399).events.some(e => e.type === "capture")).toBe(false);
      expect(lock.update([], 10400).events.some(e => e.type === "capture")).toBe(true);
    });

    it("uses the configured reacquisition time in warm mode unless overridden", () => {
      const engine = new CvEngine({} as HTMLVideoElement, {
        controller: { ...DEFAULT_CONTROLLER, reacquireDwellMs: 450 },
      });
      const controller = (engine as unknown as { controller: ControllerLock }).controller;
      engine.setControllerMode("warm");
      expect(controller.getAcquireOptions().requiredHoldMs).toBe(450);
      engine.setControllerMode("warm", { requiredHoldMs: 100 });
      expect(controller.getAcquireOptions().requiredHoldMs).toBe(100);
    });

    it("engine stop resets automatic acquisition to cold", () => {
      const engine = new CvEngine({} as HTMLVideoElement);
      const controller = (engine as unknown as { controller: ControllerLock }).controller;
      controller.update([mockHand(1)], 0);
      controller.update([mockHand(1)], 1500);
      engine.stop();
      controller.update([mockHand(2)], 2000);
      expect(controller.update([mockHand(2)], 2200).controller).toBeNull();
      expect(controller.update([mockHand(2)], 3500).controller?.id).toBe(2);
    });
  });

  describe("Task 3.5: Multi-person open palm conflict", () => {
    it("when 2 people show open palm simultaneously, only 1 acquires the lock", () => {
      const hand1 = mockHand(1, "Open_Palm");
      const hand2 = mockHand(2, "Open_Palm");

      // Frame 1 at t=0
      const r1 = lock.update([hand1, hand2], 0);
      expect(lock.publicState.kind).toBe("arming");
      expect((lock.publicState as { handId: number }).handId).toBe(1);
      expect(r1.controller).toBeNull();

      // Advance past dwellMs (1500ms) with both hands still present
      const r2 = lock.update([hand1, hand2], 1500);
      expect(lock.publicState.kind).toBe("locked");
      expect((lock.publicState as { handId: number }).handId).toBe(1);
      expect(r2.controller?.id).toBe(1);

      // Verify activate event was emitted specifically for hand 1
      const activateEvt = r2.events.find((e) => e.type === "activate");
      expect(activateEvt).toBeDefined();
      expect(activateEvt?.payload).toEqual({ handId: 1 });
    });
  });

  describe("Task 3.5: Warm re-entry hold-time bypass", () => {
    it("default cold mode requires 1.5s hold time", () => {
      const hand = mockHand(1, "Open_Palm");

      lock.update([hand], 0);
      expect(lock.publicState.kind).toBe("arming");

      // At 500ms -> still arming
      const mid = lock.update([hand], 500);
      expect(lock.publicState.kind).toBe("arming");
      expect(mid.controller).toBeNull();

      // At 1500ms -> locked
      const end = lock.update([hand], 1500);
      expect(lock.publicState.kind).toBe("locked");
      expect(end.controller?.id).toBe(1);
    });

    it("calling acquireLock with requiredHoldMs=0 locks immediately on first frame", () => {
      lock.acquireLock({ requiredHoldMs: 0 });
      const hand = mockHand(1, "Open_Palm");

      const res = lock.update([hand], 0);
      expect(lock.publicState.kind).toBe("locked");
      expect(res.controller?.id).toBe(1);
      expect(res.events).toContainEqual({
        type: "activate",
        payload: { handId: 1 },
      });
    });

    it("calling acquireLock with low requiredHoldMs (100ms) locks quickly without waiting 1.5s", () => {
      lock.acquireLock({ requiredHoldMs: 100 });
      const hand = mockHand(1, "Open_Palm");

      // At 0ms -> arming
      const r0 = lock.update([hand], 0);
      expect(lock.publicState.kind).toBe("arming");
      expect(r0.controller).toBeNull();

      // At 50ms -> arming
      lock.update([hand], 50);
      expect(lock.publicState.kind).toBe("arming");

      // At 100ms -> locked!
      const r2 = lock.update([hand], 100);
      expect(lock.publicState.kind).toBe("locked");
      expect(r2.controller?.id).toBe(1);
      expect(r2.events).toContainEqual({
        type: "activate",
        payload: { handId: 1 },
      });
    });
  });

  describe("Task 3.4 & 3.5: Release timeout and multi-person isolation", () => {
    it("after acquiring lock in warm mode, release timeout still uses lostTimeoutMs (1500ms)", () => {
      // Warm re-entry
      lock.acquireLock({ requiredHoldMs: 100 });
      const hand = mockHand(1, "Open_Palm");
      lock.update([hand], 0);
      lock.update([hand], 100);
      expect(lock.publicState.kind).toBe("locked");

      // Hand disappears at t=200
      const missing1 = lock.update([], 200);
      expect(lock.publicState.kind).toBe("locked");
      expect(missing1.controller).toBeNull();

      // At t=1200 (1000ms missing, less than lostTimeoutMs 1500ms) -> still locked!
      const missing2 = lock.update([], 1200);
      expect(lock.publicState.kind).toBe("locked");
      expect(missing2.events.some((e) => e.type === "release")).toBe(false);

      // Hand reappears at t=1300 -> retains control seamlessly
      const recovered = lock.update([hand], 1300);
      expect(lock.publicState.kind).toBe("locked");
      expect(recovered.controller?.id).toBe(1);

      // Hand disappears again at t=1400
      lock.update([], 1400);

      // Advance to t=2901 (1501ms missing > lostTimeoutMs) -> released!
      const released = lock.update([], 2901);
      expect(lock.publicState.kind).toBe("idle");
      expect(released.controller).toBeNull();
      expect(released.events).toContainEqual({
        type: "release",
        payload: { handId: 1, reason: "lost" },
      });
    });

    it("Task 3.4 scenario: bystander hands waving in background do not steal control from current controller", () => {
      const controllerHand = mockHand(1, "Open_Palm");
      const bystander1 = mockHand(2, "Open_Palm");
      const bystander2 = mockHand(3, "Pointing_Up");

      // Controller hand locks
      lock.update([controllerHand], 0);
      lock.update([controllerHand], 1500);
      expect(lock.publicState.kind).toBe("locked");

      // 2 bystanders wave their hands in view
      const r = lock.update([controllerHand, bystander1, bystander2], 1600);
      expect(lock.publicState.kind).toBe("locked");
      expect(r.controller?.id).toBe(1); // Control stays strictly with hand 1!
      expect(r.events.some((e) => e.type === "activate" || e.type === "release")).toBe(false);

      // Controller hand changes gesture to Pointing_Up (operating cursor)
      const controllerPointing = mockHand(1, "Pointing_Up");
      const r2 = lock.update([controllerPointing, bystander1], 1700);
      expect(r2.controller?.id).toBe(1);
    });
  });
});
