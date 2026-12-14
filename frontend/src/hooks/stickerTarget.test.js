import { describe, expect, it, vi } from "vitest";
import { confirmedStickerFace, faceAtPoint, ownershipCommitState, stickerHold, legacyStickerHold, syncStickerDwell, cursorHold, resumeStickerDwell } from "./stickerTarget";

const face = (id, x = 0.2) => ({ id, stale: false, landmarks: [{ x, y: 0.2 }, { x: x + 0.2, y: 0.4 }] });
const frame = () => ({ controller: { kind: "locked", handId: 1 }, faces: [face(7)],
  controllerTarget: { status: "confirmed", commitState: "committed", handId: 1, faceId: 7, observedAt: 200 } });
const dwellAt = (button = {}) => ({ button, kind: "hat", handId: 1, faceId: 7, startTime: 50, lastActiveAt: 200 });
function loseContinuity(data, until = 400) {
  Object.assign(data.controllerTarget, { status: "pending", continuityGraceUntil: until });
  data.cursor = null;
  data.pointing = false;
  data.faces[0].stale = true;
}

describe("sticker target gates", () => {
  it("only accepts fresh evidence for the current controller and live face", () => {
    const data = frame();
    expect(confirmedStickerFace(data, 550)).toBe(7);
    expect(confirmedStickerFace(data, 551)).toBeNull();
    expect(confirmedStickerFace(data, 199)).toBeNull();
    data.controller.handId = 2;
    expect(confirmedStickerFace(data, 200)).toBeNull();
    data.controller.handId = 1;
    data.faces[0].stale = true;
    expect(confirmedStickerFace(data, 200)).toBeNull();
    data.faces[0].stale = false;
    data.controller.kind = "arming";
    expect(confirmedStickerFace(data, 200)).toBeNull();
  });

  it.each(["pending", "ambiguous", "unavailable"])("blocks sticker placement while %s", status => {
    const data = frame(); data.controllerTarget.status = status;
    expect(confirmedStickerFace(data, 200)).toBeNull();
  });

  it.each(["unmatched", "pending", "released", undefined])("requires an explicit committed pair, rejecting %s", state => {
    const data = frame();
    expect(confirmedStickerFace(data, 200)).toBe(7);
    expect(ownershipCommitState(data)).toBe("committed");
    data.controllerTarget.commitState = state;
    data.ownershipState = "committed"; // A frame-level hint cannot authorize this pair.
    expect(confirmedStickerFace(data, 200)).toBeNull();
    expect(syncStickerDwell(dwellAt(), data, 200)).toBe(false);
  });

  it("pauses the same committed pair through lost face/cursor and resumes without counting the gap", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    expect(stickerHold(dwell, data, 250)).toBe(true);
    expect(stickerHold(dwell, data, 390)).toBe(true); // Beyond the old 150ms cursor hold.
    expect(dwell.pausedAt - dwell.startTime).toBe(150);
    expect(confirmedStickerFace(data, 390)).toBeNull();
    data.controllerTarget.status = "confirmed";
    data.controllerTarget.observedAt = 400;
    data.faces[0].stale = false;
    expect(syncStickerDwell(dwell, data, 400)).toBe(true);
    expect(400 - dwell.startTime).toBe(150);
    expect(dwell.pausedAt).toBeUndefined();
    expect(950 - dwell.startTime).toBe(700);
  });

  it("uses the track's configured grace deadline and never extends it on repeated UI paints", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data, 700);
    expect(stickerHold(dwell, data, 600)).toBe(true);
    expect(dwell.holdUntil).toBe(700);
    expect(stickerHold(dwell, data, 700)).toBe(true);
    expect(stickerHold(dwell, data, 701)).toBe(false);
    expect(stickerHold(dwell, data, 199)).toBe(false);
    delete data.controllerTarget.continuityGraceUntil;
    expect(stickerHold(dwell, data, 250)).toBe(false);
  });

  it.each(["unmatched", "pending", "released", undefined])("does not preserve dwell for entry/release state %s", state => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    data.controllerTarget.commitState = state;
    expect(stickerHold(dwell, data, 250)).toBe(false);
    expect(dwell.pausedAt).toBeUndefined();
  });

  it("does not allow another hand, face, or controller session to inherit progress", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    data.controllerTarget.faceId = 8;
    expect(stickerHold(dwell, data, 250)).toBe(false);
    data.controllerTarget.faceId = 7;
    data.controllerTarget.handId = 2;
    expect(stickerHold(dwell, data, 250)).toBe(false);
    data.controllerTarget.handId = 1;
    data.controller.handId = 2;
    expect(stickerHold(dwell, data, 250)).toBe(false);
    data.controller.handId = 1;
    data.controller.kind = "idle";
    expect(stickerHold(dwell, data, 250)).toBe(false);
  });

  it("discards a released dwell even if the same pair recommits before the next UI paint", () => {
    const data = frame();
    let dwell = dwellAt();
    loseContinuity(data);
    const onFrame = now => { if (dwell && !syncStickerDwell(dwell, data, now)) dwell = null; };
    onFrame(250);
    expect(dwell.pausedAt).toBe(200);
    data.controllerTarget.commitState = "released";
    onFrame(401);
    expect(dwell).toBeNull();
    data.controllerTarget.commitState = "pending";
    onFrame(450);
    Object.assign(data.controllerTarget, { status: "confirmed", commitState: "committed", observedAt: 700 });
    data.faces[0].stale = false;
    onFrame(700);
    expect(dwell).toBeNull();
    expect(confirmedStickerFace(data, 700)).toBe(7); // A new dwell may now start from zero.
  });

  it("preserves elapsed time across recovery and another loss between UI paints", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    expect(syncStickerDwell(dwell, data, 250)).toBe(true);
    Object.assign(data.controllerTarget, { status: "confirmed", observedAt: 350 });
    data.faces[0].stale = false;
    expect(syncStickerDwell(dwell, data, 350)).toBe(true);
    loseContinuity(data, 550);
    expect(syncStickerDwell(dwell, data, 360)).toBe(true);
    Object.assign(data.controllerTarget, { status: "confirmed", observedAt: 500 });
    data.faces[0].stale = false;
    expect(syncStickerDwell(dwell, data, 500)).toBe(true);
    expect(500 - dwell.startTime).toBe(150);
  });

  it("resets elapsed time if the UI first sees recovery after the grace deadline", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    expect(stickerHold(dwell, data, 250)).toBe(true);
    resumeStickerDwell(dwell, 401);
    expect(dwell.startTime).toBe(401);
  });

  it("keeps progress when recovery was observed within grace but inference finishes later", () => {
    const data = frame(), dwell = dwellAt();
    loseContinuity(data);
    expect(syncStickerDwell(dwell, data, 250)).toBe(true);
    Object.assign(data.controllerTarget, { status: "confirmed", observedAt: 390 });
    data.faces[0].stale = false;
    expect(syncStickerDwell(dwell, data, 420)).toBe(true);
    expect(420 - dwell.startTime).toBe(150);
  });

  it("requires an explicit unambiguous face hit for mouse selection", () => {
    expect(faceAtPoint([face(1), face(2, 0.6)], { x: 0.3, y: 0.3 })).toBe(1);
    expect(faceAtPoint([face(1), face(2)], { x: 0.3, y: 0.3 })).toBeNull();
    expect(faceAtPoint([face(1)], { x: 0.9, y: 0.3 })).toBeNull();
    expect(faceAtPoint([{ ...face(1), stale: true }], { x: 0.3, y: 0.3 })).toBeNull();
  });

  it("keeps cursor-only holds for ordinary buttons without bypassing sticker ownership", () => {
    const button = {};
    expect(cursorHold(dwellAt(button), button, 1, 250, 300, 150)).toBe(false);
    const dwell = { button, kind: null, handId: 1, startTime: 100 };
    expect(cursorHold(dwell, button, 1, 250, 300, 150)).toBe(true);
    expect(cursorHold(dwell, button, 1, 250, 390, 150)).toBe(true);
    expect(cursorHold(dwell, button, 1, 250, 401, 150)).toBe(false);
    expect(cursorHold(dwell, {}, 1, 250, 390, 150)).toBe(false);
    resumeStickerDwell(dwell, 395);
    expect(395 - dwell.startTime).toBe(200);
  });
});

describe("dwell A/B logging", () => {
  it("logs exactly one pause and one resume across repeated CV/UI updates", () => {
    const data = frame(), dwell = dwellAt();
    dwell.onTransition = vi.fn();
    data.ownershipDebug = { tracks: [{ handId: 1, lostFrames: 2 }] };
    loseContinuity(data);
    for (const now of [250, 260, 270]) {
      expect(syncStickerDwell(dwell, data, now)).toBe(true);
      expect(stickerHold(dwell, data, now)).toBe(true);
    }
    Object.assign(data.controllerTarget, { status: "confirmed", observedAt: 300 });
    data.faces[0].stale = false;
    syncStickerDwell(dwell, data, 300);
    syncStickerDwell(dwell, data, 310);
    expect(dwell.onTransition.mock.calls.map(([event]) => event)).toEqual([
      { type: "dwell_pause", at: 250, handId: 1, faceId: 7, reason: "continuity", lostFrames: 2 },
      { type: "dwell_resume", at: 300, handId: 1, faceId: 7, reason: "continuity", lostFrames: 0 },
    ]);
  });

  it("does not log resume after a release", () => {
    const data = frame(), dwell = dwellAt();
    dwell.onTransition = vi.fn();
    loseContinuity(data);
    syncStickerDwell(dwell, data, 250);
    data.controllerTarget.commitState = "released";
    expect(syncStickerDwell(dwell, data, 401)).toBe(false);
    expect(dwell.onTransition).toHaveBeenCalledTimes(1);
  });

  it("only accepts old confirmation and old buffers in explicit legacy mode", () => {
    const data = frame(), dwell = dwellAt();
    delete data.controllerTarget.commitState;
    expect(confirmedStickerFace(data, 200)).toBeNull();
    data.ownershipMode = "legacy";
    expect(confirmedStickerFace(data, 200)).toBe(7);
    data.controllerTarget.status = "pending";
    expect(stickerHold(dwell, data, 250)).toBe(false);
    expect(legacyStickerHold(dwell, dwell.button, data, 250, 320)).toBe(true);
    expect(legacyStickerHold(dwell, dwell.button, data, 521, 320)).toBe(false);
    data.ownershipMode = "commit";
    expect(legacyStickerHold(dwell, dwell.button, data, 250, 320)).toBe(false);
  });
});
