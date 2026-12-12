import { describe, expect, it, vi } from "vitest";
import { VisionDiagnostics, drawDiagnostics, ownershipColors } from "./overlay";
import { visionDebugEnabled } from "../../config/visionDebug";

const config = { maxAgeMs: 350, ambiguityRatio: 0.7 };
const edge = (source, target, cost) => ({ source, target, cost });
const wrist = edge(1, 0, 0);
const sample = { at: 100, poses: [], wrists: [wrist], acceptedWrists: [wrist],
  heads: [], acceptedHeads: [], stablePairs: [] };
const frame = { hands: [{ id: 1 }], faces: [{ id: 2 }, { id: 3 }],
  controllerTarget: { status: "pending" } };

describe("vision diagnostics", () => {
  it("only enables the overlay on opt-in", () => {
    expect(visionDebugEnabled("")).toBe(false);
    expect(visionDebugEnabled("?debug=false")).toBe(false);
    expect(visionDebugEnabled("?debug=true")).toBe(true);
  });
  it("shows both rejected faces and their gap in resolver cost", () => {
    const debug = new VisionDiagnostics(config);
    debug.observe({ ...sample, heads: [edge(0, 2, 0.19), edge(0, 3, 0.2)] });
    debug.frame(frame, 102);
    expect(debug.links.map(link => link.faceId)).toEqual([2, 3]);
    expect(debug.links[0].status).toBe("ambiguous");
    expect(debug.links[0].gap).toBeCloseTo(5);
    debug.frame(frame, 451);
    expect(debug.links).toEqual([]);
  });
  it("ages from the actual observation and discards retired face IDs", () => {
    const debug = new VisionDiagnostics(config);
    debug.observe({ ...sample, stablePairs: [{ handId: 1, faceId: 2, seen: 100 }] });
    debug.frame(frame, 120);
    expect(debug.links[0].status).toBe("confirmed");
    debug.frame({ ...frame, faces: [{ id: 2, stale: true }] }, 140);
    expect(debug.links[0].status).toBe("stale");
    expect(debug.history.get(2).at).toBe(100);
    debug.frame({ ...frame, faces: [] }, 150);
    expect(debug.history.size).toBe(0);
  });
  it("hides rejected ambiguous links for an already-committed hand and face", () => {
    const debug = new VisionDiagnostics(config);
    debug.observe({ ...sample, heads: [edge(0, 2, 0.19), edge(0, 3, 0.2)] });
    debug.frame({
      hands: [{ id: 1 }],
      faces: [{ id: 2, stale: false }, { id: 3, stale: false }],
      controllerTarget: { status: "confirmed", commitState: "committed", handId: 1, faceId: 2, observedAt: 100 },
    }, 102);
    expect(debug.links).toEqual([
      expect.objectContaining({ status: "confirmed", handId: 1, faceId: 2 }),
    ]);
  });
});

describe("commit tracking overlay", () => {
  function scene() {
    const hand = id => ({ id, gesture: "Open_Palm", gestureScore: 1, landmarks: [{ x: 0.5, y: 0.5 }] });
    const face = id => ({ id, stale: false, landmarks: [{ x: id * 0.16, y: 0.3 }, { x: id * 0.16 + 0.1, y: 0.4 }] });
    const row = (handId, state, faceId, extra = {}) => ({
      handId, state, faceId, candidateFaceIds: faceId == null ? [] : [faceId],
      marginPercent: null, marginUnbounded: false, lostFrames: 0, ...extra,
    });
    const rows = [
      row(1, "pending", 1, { marginPercent: 25 }),
      row(2, "committed", 2, { lostFrames: 3, anchors: { wrist: { x: 0.25, y: 0.5 }, face: { x: 0.32, y: 0.35 } } }),
      row(3, "released", null), row(4, "unmatched", null),
    ];
    return {
      hands: [hand(1), hand(3), hand(4)], // The committed hand is temporarily missing.
      faces: [face(1), face(2), face(3), face(4)],
      controller: { kind: "locked", handId: 2 },
      controllerTarget: { status: "pending", commitState: "committed", handId: 2, faceId: 2 },
      ownershipMode: "commit",
      ownershipDebug: { tracks: rows, releases: [row(3, "released", 3, { releasedAt: 100, reason: "continuity" })] },
      stats: { fps: 30 }, size: { width: 1280, height: 720 },
    };
  }
  function canvas() {
    const strokes = [];
    const ctx = {
      clearRect() {}, fillRect() {}, fillText: vi.fn(), measureText: text => ({ width: text.length * 7 }),
      setLineDash(dash) { this.dash = dash; },
      strokeRect(...rect) { strokes.push({ color: this.strokeStyle, dash: this.dash, rect }); },
      beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, arc: vi.fn(),
    };
    return { strokes, ctx, surface: { width: 1280, height: 720, clientWidth: 1280, clientHeight: 720, getContext: () => ctx } };
  }

  it("draws all four colors, margin, loss, previous anchors and separate controller identity without a pose sample", () => {
    const data = scene(), debug = new VisionDiagnostics(config), drawing = canvas();
    debug.frame(data, 100);
    drawDiagnostics(drawing.surface, debug, data, { state: "paused", ms: 250 }, 100);
    for (const [state, dash] of [["unmatched", []], ["pending", [6, 4]], ["committed", []], ["released", [6, 4]]]) {
      expect(drawing.strokes).toContainEqual(expect.objectContaining({ color: ownershipColors[state], dash }));
    }
    const labels = drawing.ctx.fillText.mock.calls.map(([text]) => text);
    expect(labels.some(text => text.includes("F1 pending margin 25.0%"))).toBe(true);
    expect(labels.some(text => text.includes("F2 committed lostFrames: 3"))).toBe(true);
    expect(labels).toContain("H2[CONTROLLER] -> committed -> F2 -> lostFrames: 3");
    expect(labels).toContain("H1 -> pending -> F1 -> lostFrames: 0");
    expect(labels.some(text => text.includes("COMMIT-TRACK"))).toBe(true);
    expect(drawing.ctx.arc.mock.calls[0].slice(0, 3)).toEqual([320, 360, 5]);
    expect(drawing.ctx.arc).toHaveBeenCalledTimes(2);
  });

  it("expires the release flash even between CV frames and does not show old stale colors", () => {
    const data = scene(), debug = new VisionDiagnostics(config), drawing = canvas();
    debug.frame(data, 100);
    drawDiagnostics(drawing.surface, debug, data, null, 451);
    expect(drawing.strokes.some(stroke => stroke.color === ownershipColors.released)).toBe(false);
    const labels = drawing.ctx.fillText.mock.calls.map(([text]) => text);
    expect(labels.some(text => text.includes("F3 unmatched"))).toBe(true);
    expect(labels.some(text => text.includes("stale"))).toBe(true); // Live-face count, not a face state.
    expect(labels.some(text => /F\d+ stale/.test(text))).toBe(false);
  });

  it("refreshes lost frames from the current frame without waiting for pose observations", () => {
    const data = scene(), debug = new VisionDiagnostics(config);
    debug.frame(data, 100);
    data.ownershipDebug.tracks[1] = { ...data.ownershipDebug.tracks[1], lostFrames: 4 };
    debug.frame(data, 116);
    expect(debug.links.find(link => link.faceId === 2)).toMatchObject({ status: "committed", lostFrames: 4 });
  });
  it("draws anatomical links, wrist confidence and independent face-zone states", () => {
    const data = scene(), debug = new VisionDiagnostics(config), drawing = canvas();
    data.ownershipDebug.faces = [
      { faceId: 1, eligible: true, status: "IN_ZONE", coverage: 1 },
      { faceId: 2, eligible: false, status: "OUT_ZONE", coverage: 0.2, stickerLocked: true },
      { faceId: 3, eligible: true, status: "COOLDOWN", coverage: 0.8 },
    ];
    data.ownershipDebug.chains = [{ handId: 1, faceId: 1, source: "pose",
      nose: { x: 0.2, y: 0.35 }, shoulder: { x: 0.25, y: 0.45 },
      elbow: { x: 0.35, y: 0.5 }, wrist: { x: 0.48, y: 0.5 }, wristVisibility: 0.9, wristPresence: 0.95 }];
    drawing.ctx.moveTo = vi.fn(); drawing.ctx.lineTo = vi.fn();
    debug.frame(data, 100);
    drawDiagnostics(drawing.surface, debug, data, null, 100);
    expect(drawing.ctx.lineTo).toHaveBeenCalledTimes(5);
    const labels = drawing.ctx.fillText.mock.calls.map(([text]) => text);
    expect(labels).toContain("wrist v=0.90 p=0.95");
    expect(labels).toContain("IN_ZONE (eligible) 100%");
    expect(labels).toContain("OUT_ZONE (sticker_locked) 20%");
    expect(labels).toContain("COOLDOWN (cooldown) 80%");
  });

});
