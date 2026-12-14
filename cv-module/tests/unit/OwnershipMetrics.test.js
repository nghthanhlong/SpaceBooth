import { describe, expect, it, vi } from "vitest";
import { OwnershipMetrics } from "../../src/services/analytics/metricsLogger.js";

const frame = (status = "pending", faceId = null) => ({
  hands: [{ id: 1 }], controller: { kind: "locked", handId: 1 },
  controllerTarget: { status, handId: 1, faceId }, stats: { totalMs: 8 },
});

describe("ownership comparison metrics", () => {
  it("logs margins and release reasons and summarizes measured counters", () => {
    const write = vi.fn(), metrics = new OwnershipMetrics("commit", false, write);
    metrics.frame(frame(), 0);
    for (const at of [0, 100, 200]) metrics.event({ type: "entry_started", at, handId: at + 1, faceId: 2 });
    metrics.event({ type: "committed", at: 300, handId: 1, faceId: 2, marginPercent: 50, marginUnbounded: false, lostFrames: 0 });
    metrics.event({ type: "dwell_pause", at: 350, handId: 1, faceId: 2, reason: "continuity" });
    metrics.event({ type: "dwell_resume", at: 400, handId: 1, faceId: 2, reason: "continuity" });
    metrics.event({ type: "sticker_applied", at: 450, handId: 1, faceId: 2 });
    metrics.event({ type: "released", at: 650, handId: 1, faceId: 2, reason: "continuity" });
    metrics.event({ type: "released", at: 750, handId: 2, faceId: 3, reason: "active_zone" });
    metrics.event({ type: "released", at: 800, handId: 3, faceId: 4, reason: "handoff" });
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ mode: "commit", type: "committed", marginPercent: 50 }));
    expect(metrics.frame(frame(), 5000)).toMatchObject({
      type: "summary", mode: "commit", entryAttempts: 3, commits: 1, entryCommitRate: 1 / 3,
      releases: { continuity: 1, active_zone: 1, handoff: 1 }, dwellPauses: 1, dwellResumes: 1,
      placements: 1, meanProcessingMs: 8, targetChangesWithoutRelease: 0,
    });
  });

  it("counts target changes without confusing a released/new session with a jump", () => {
    const metrics = new OwnershipMetrics("commit", false, vi.fn());
    metrics.frame(frame("confirmed", 2), 0);
    metrics.frame(frame("confirmed", 3), 100);
    expect(metrics.summary(100).targetChangesWithoutRelease).toBe(1);
    metrics.event({ type: "released", at: 150, handId: 1, faceId: 3, reason: "continuity" });
    metrics.frame(frame("confirmed", 4), 200);
    metrics.frame({ ...frame(), controller: { kind: "idle" } }, 250);
    metrics.frame(frame("confirmed", 5), 300);
    expect(metrics.summary(300).targetChangesWithoutRelease).toBe(1);
  });

  it("counts legacy pending episodes once and identifies the actual architecture", () => {
    const metrics = new OwnershipMetrics("legacy", true, vi.fn());
    for (const now of [0, 100, 200]) metrics.frame(frame(), now);
    metrics.frame(frame("confirmed", 2), 300);
    metrics.frame(frame("confirmed", 2), 400);
    metrics.frame(frame(), 500);
    expect(metrics.summary(500)).toMatchObject({ mode: "legacy", legacyStability: true,
      entryAttempts: 2, commits: 1, entryCommitRate: 0.5 });
  });
});
