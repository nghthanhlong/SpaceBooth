import { describe, expect, it } from "vitest";
import { DEBUG_OVERLAY, visionDebugEnabled } from "../config/visionDebug";
import { faceConflict, INTERACTION, lossStatus, samplePointer, waitingForPointing } from "./boothInteraction";

const hat = { dataset: { stickerKind: "hat" } };
const glasses = { dataset: { stickerKind: "glasses" } };
const step = (previous, button, at, x = 100, handId = 1) =>
  samplePointer(previous, { point: { x, y: 100 }, button, at, handId, faceId: 3 });

describe("camera-sampled pointer", () => {
  it("blocks arrival on a sticker indefinitely and requires exit before settling", () => {
    let sample = null;
    for (let t = 0; t <= 1500; t += 100) {
      sample = step(sample, hat, t);
      expect(sample).toMatchObject({ blockedUntilExit: true, ready: false });
    }
    sample = step(sample, null, 1550, 90);
    sample = step(sample, hat, 1600);
    expect(step(sample, hat, 1659).ready).toBe(false);
    expect(step(sample, hat, 1660).ready).toBe(true);
    expect(step(sample, hat, 1720, 100, 2).blockedUntilExit).toBe(true);
    expect(samplePointer(sample, { point: null })).toBeNull();
  });

  it("requires continuous low speed on the same button and fresh camera frames", () => {
    const idle = step(null, null, 0, 0);
    const fast = step(idle, hat, 100, 45);
    expect(fast.since).toBeNull();
    const still = step(fast, hat, 150, 45);
    const jitter = step(still, hat, 170, 53); // 0.4 px/ms
    const settled = step(jitter, hat, 210, 45);
    expect(settled.ready).toBe(true);
    expect(step(settled, hat, 230, 60).ready).toBe(false);
    expect(step(settled, glasses, 290, 36).ready).toBe(false);
    expect(step(settled, hat, 700, 35).blockedUntilExit).toBe(true);
    expect(INTERACTION.dwellMs).toBe(500);
    expect(INTERACTION.postSelectCooldown).toBe(800);
  });

  it("does not bank settling time on an adjacent sticker during cooldown", () => {
    const input = { point: { x: 100, y: 100 }, handId: 1, faceId: 3, cooldownUntil: 800 };
    let sample = step(null, null, 0);
    for (const at of [100, 400, 700, 799]) {
      sample = samplePointer(sample, { ...input, button: glasses, at });
      expect(sample.since).toBeNull();
    }
    sample = samplePointer(sample, { ...input, button: glasses, at: 800 });
    expect(step(sample, glasses, 859).ready).toBe(false);
    expect(step(sample, glasses, 860).ready).toBe(true);
  });

  it("blocks a new pointing gesture on the same sticker", () => {
    const idle = step(null, null, 0);
    const ready = step(step(idle, hat, 40), hat, 100);
    expect(ready.ready).toBe(true);
    const lowered = samplePointer(ready, { point: null });
    expect(step(lowered, hat, 140).blockedUntilExit).toBe(true);
  });

  it("only waits for pointing to recover during the same pair's existing pause", () => {
    const dwell = { kind: "hat", handId: 1, faceId: 3, pausedAt: 100, holdUntil: 300 };
    const frame = { controller: { kind: "locked", handId: 1 }, faces: [{ id: 3 }], pointing: false,
      controllerTarget: { status: "confirmed", commitState: "committed", handId: 1, faceId: 3, observedAt: 230 } };
    expect(waitingForPointing(dwell, frame, 240)).toBe(true);
    expect(waitingForPointing(dwell, frame, 301)).toBe(false);
    expect(waitingForPointing({ ...dwell, faceId: 4 }, frame, 240)).toBe(false);
    expect(waitingForPointing(dwell, { ...frame, pointing: true }, 240)).toBe(false);
  });
});

describe("live notices", () => {
  it("suppresses brief tracking and release notices, clearing the delay on recovery", () => {
    for (const kind of ["missing", "released"]) {
      const previous = lossStatus(null, kind, 10);
      expect(lossStatus(previous, kind, 359).visible).toBe(false);
      expect(lossStatus(previous, kind, 360).visible).toBe(true);
      expect(lossStatus(previous, null, 200)).toBeNull();
    }
  });

  it("only warns on competing live, unstickered faces in the face zone", () => {
    const faces = [1, 2].map(id => ({ id, landmarks: [{ x: 0.4, y: 0.4 }, { x: 0.5, y: 0.5 }] }));
    const zones = faces.map(face => ({ faceId: face.id, eligible: true, stickerLocked: false }));
    const frame = { faces, ownershipDebug: { faces: zones, tracks: [] } };
    expect(faceConflict(frame)).toBe(true);
    zones[0].stickerLocked = true;
    expect(faceConflict(frame)).toBe(false);
    zones[0].stickerLocked = false;
    faces[0].stale = true;
    expect(faceConflict(frame)).toBe(false);
    faces[0].stale = false;
    zones[0].eligible = false;
    expect(faceConflict(frame)).toBe(false);
    zones[0].eligible = true;
    faces[1].landmarks = [{ x: 0.6, y: 0.4 }, { x: 0.65, y: 0.5 }];
    expect(faceConflict(frame)).toBe(false);
    frame.ownershipDebug.tracks.push({ state: "pending", candidateFaceIds: [1, 2], disputed: false });
    expect(faceConflict(frame)).toBe(false);
    frame.ownershipDebug.tracks[0].disputed = true;
    expect(faceConflict(frame)).toBe(true);
    faces[1].stickerIds = ["2:hat"];
    expect(faceConflict(frame)).toBe(false);
  });

  it("defaults to kiosk and allows explicit debug", () => {
    expect(DEBUG_OVERLAY).toBe(false);
    expect(visionDebugEnabled("")).toBe(false);
    expect(visionDebugEnabled("?debug=true")).toBe(true);
  });
});
