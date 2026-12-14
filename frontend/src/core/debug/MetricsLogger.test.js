import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MetricsLogger } from "./MetricsLogger";
import { samplePointer } from "../../hooks/boothInteraction";

const key = "spacebooth_last_session_log";
const hand = { id: 7 };
const locked = { kind: "locked", handId: 7 };
const pose = { handId: 7, faceId: 4, source: "pose", wristVisibility: 0.83 };
const button = { dataset: { stickerKind: "hat" } };

function frame(overrides = {}) {
  return {
    hands: [hand], faces: [{ id: 4 }, { id: 6, stale: true }],
    controller: locked, controllerTarget: { status: "confirmed", faceId: 4, handId: 7 },
    ownershipMode: "commit", ownershipDebug: { chains: [pose] },
    stats: { gestureMs: 5, faceMs: 7, poseMs: 2, totalMs: 30 },
    cursor: { x: 0.25, y: 0.75 }, ...overrides,
  };
}

describe("MetricsLogger", () => {
  let logger, storage, link, blobs;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 0, 9, 3, 4, 5));
    vi.stubGlobal("window", new EventTarget());
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: k => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    });
    link = { click: vi.fn() };
    vi.stubGlobal("document", { createElement: () => link });
    blobs = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation(blob => {
      blobs.push(blob);
      return "blob:metrics";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    logger = new MetricsLogger();
  });

  afterEach(() => {
    logger.stop(false);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("times each hand separately and counts transitions once while that hand remains visible", () => {
    logger.start();
    logger.onFrame(frame({ hands: [{ id: 3 }], controller: { kind: "idle" }, cursor: null }));
    vi.advanceTimersByTime(100);
    logger.onFrame(frame({ controller: { kind: "arming", handId: 7 }, cursor: null }));
    vi.advanceTimersByTime(500);
    logger.onFrame(frame());
    logger.onCursorSpawn(frame().cursor, true);
    const fallback = frame({ ownershipDebug: { chains: [{ ...pose, source: "fallback" }] } });
    logger.onFrame(fallback);
    logger.onFrame(fallback);
    const uncertain = frame({ controllerTarget: { status: "ambiguous", handId: 7, faceId: null } });
    logger.onFrame(uncertain);
    logger.onFrame(uncertain);
    logger.onFrame(frame({ controller: { kind: "idle" }, cursor: null,
      ownershipDebug: { releases: [{ handId: 7, reason: "active_zone" }] } }));
    const report = logger.stop();
    expect(report.summary).toMatchObject({ avgTimeToLockMs: 500, lockDropCount: 2, ambiguousCount: 1,
      avgSpawnCursor: { x: 0.25, y: 0.75 } });
    expect(report.events).toEqual([
      { type: "HAND_APPEAR", elapsedMs: 0, handId: 3, wristVis: null },
      { type: "HAND_APPEAR", elapsedMs: 100, handId: 7, wristVis: 0.83 },
      { type: "CONTROLLER_LOCKED", elapsedMs: 600, faceId: 4, ttlMs: 500, mode: "pose" },
      { type: "CURSOR_SPAWN", elapsedMs: 600, normX: 0.25, normY: 0.75, blockedByEntryRequired: true },
      { type: "CONTROLLER_LOST", elapsedMs: 600, reason: "fallback", activeFaces: 1, wristVis: 0.83 },
      { type: "AMBIGUOUS", elapsedMs: 600, reason: "ambiguous", activeFaces: 1, wristVis: 0.83 },
      { type: "CONTROLLER_LOST", elapsedMs: 600, reason: "active_zone", activeFaces: 1, wristVis: null },
    ]);
  });

  it("ignores pre-existing locks and excludes missing hands from drop counts", () => {
    logger.start(frame());
    logger.onFrame(frame());
    const faces = [4, 5].map(id => ({ id, landmarks: [{ x: 0.2, y: 0.3 }, { x: 0.6, y: 0.7 }] }));
    const overlap = frame({ hands: [], faces, controller: { kind: "idle" }, cursor: null,
      ownershipDebug: { faces: faces.map(f => ({ faceId: f.id, eligible: true })) } });
    logger.onFrame(overlap);
    logger.onFrame(overlap);
    const report = logger.stop();
    expect(report.events.map(e => e.reason)).toEqual(["hand_missing", "face_overlap"]);
    expect(report.summary).toMatchObject({ avgTimeToLockMs: null, lockDropCount: 0, ambiguousCount: 1 });
  });

  it("uses processed frames and nearest-rank inference times, excluding a slow outlier", () => {
    logger.start();
    for (let i = 0; i < 19; i++) logger.onFrame(frame());
    logger.onFrame(frame({ stats: { gestureMs: 100, faceMs: 0, poseMs: 0 } }));
    vi.advanceTimersByTime(1000);
    expect(logger.stop().summary).toMatchObject({ durationSec: 1, avgFps: 20, p95InferenceMs: 14 });
  });

  it("counts displayed spawns only and clamps their normalized coordinates", () => {
    logger.start();
    logger.onFrame(frame());
    logger.onCursorSpawn({ x: -0.1, y: 1.01 }, false);
    logger.onFrame(frame({ cursor: null }));
    logger.onFrame(frame());
    logger.onCursorSpawn({ x: 0.8, y: 0.2 }, true);
    expect(logger.stop().summary.avgSpawnCursor).toEqual({ x: 0.4, y: 0.6 });
  });

  it("measures settled positions per hold and includes an unfinished hold exactly once", () => {
    logger.start();
    let pointer = null;
    function move(x, at, target = button) {
      pointer = samplePointer(pointer, { point: { x, y: 50 }, button: target, at, handId: 7, faceId: 4 });
      logger.onFrame(frame(), pointer);
    }
    move(70, 0, null);
    move(100, 100);
    move(100, 200);
    move(104, 300);
    expect(pointer.speed).toBe(0.04);
    expect(logger.saveDraft().summary.avgStaticJitterPx).toBe(2);
    move(130, 400, null);
    move(140, 500);
    move(140, 600);
    move(148, 700);
    expect(logger.stop().summary.avgStaticJitterPx).toBe(3);
  });

  it("only flags different consecutive stickers strictly under 1500 ms", () => {
    const pick = stickerId => logger.logEvent("STICKER_SELECTED", { stickerId, cursorSpeed: null });
    pick("ignored");
    logger.start();
    pick("hat");
    pick("hat");
    vi.advanceTimersByTime(1499);
    pick("glasses");
    vi.advanceTimersByTime(1500);
    pick("hat");
    const report = logger.stop();
    expect(report.events.map(e => e.isRapidSwitch)).toEqual([false, false, true, false]);
    expect(report.summary).toMatchObject({ stickerSelectCount: 4, rapidSwitchCount: 1 });
  });

  it("autosaves, flushes on pagehide, recovers after a new autosave, and downloads once on stop", async () => {
    logger.start();
    logger.start();
    logger.onFrame(frame());
    vi.advanceTimersByTime(2999);
    expect(storage.has(key)).toBe(false);
    vi.advanceTimersByTime(1);
    expect(JSON.parse(storage.get(key)).summary.durationSec).toBe(3);
    vi.advanceTimersByTime(200);
    window.dispatchEvent(new Event("pagehide"));
    const previous = JSON.parse(storage.get(key));
    expect(previous.summary.durationSec).toBe(3.2);
    logger.stop(false);
    logger.start();
    logger.stop(false); // StrictMode effect cleanup
    logger.start();
    vi.advanceTimersByTime(3000);
    const current = JSON.parse(storage.get(key));
    expect(current.sessionId).not.toBe(previous.sessionId);
    expect(current.events).toEqual([]);
    expect(logger.saveLast()).toBe(true);
    expect(JSON.parse(await blobs[0].text())).toEqual(previous);
    expect(link.download).toBe("spacebooth-metrics-20260109-030405.json");
    const report = logger.stop();
    logger.stop();
    logger.onFrame(frame());
    vi.advanceTimersByTime(6000);
    expect(link.click).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await blobs[1].text())).toEqual(report);
    expect(JSON.parse(storage.get(key))).toEqual(report);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("still downloads when storage is unavailable", () => {
    vi.stubGlobal("localStorage", null);
    logger.start();
    vi.advanceTimersByTime(3000);
    expect(logger.saveLast()).toBe(false);
    logger.stop();
    expect(link.click).toHaveBeenCalledOnce();
  });
});
