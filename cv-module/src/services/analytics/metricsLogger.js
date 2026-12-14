import { TrackDistances } from "../../core/vision/DistanceEstimator.js";
import { INPUT_QUALITY } from "../../core/vision/inputQualityConfig.js";

function accumulator() {
  return { n: 0, mean: 0, m2: 0 };
}

function add(stat, value) {
  stat.n++;
  const delta = value - stat.mean;
  stat.mean += delta / stat.n;
  stat.m2 += delta * (value - stat.mean);
}

function deviation(stat) {
  return stat.n > 1 ? Math.sqrt(stat.m2 / (stat.n - 1)) : null;
}

// One bounded-memory window. Keep only the preceding actual observation of
// each track and log aggregate statistics, without storing camera images.
export class QualityMetrics {
  constructor(enabled) {
    this.mode = enabled ? "B" : "A";
    this.faceBands = new TrackDistances(INPUT_QUALITY.face);
    this.handBands = new TrackDistances(INPUT_QUALITY.hand);
    this.previous = { hands: new Map(), faces: new Map() };
    this.reset();
  }

  reset() {
    this.start = null;
    this.frames = 0;
    this.crops = 0;
    this.confidence = accumulator();
    this.bands = {};
    this.jitter = {};
    for (const kind of ["faces", "hands"]) {
      this.bands[kind] = { NEAR: 0, OPTIMAL: 0, EDGE: 0 };
      this.jitter[kind] = { x: accumulator(), y: accumulator() };
    }
  }

  sample(kind, tracks, bands, size) {
    const next = new Map();
    for (const track of tracks) {
      if (track.stale) continue;
      const band = bands.get(track.id);
      if (band) this.bands[kind][band]++;
      if (kind === "hands" && Number.isFinite(track.gestureScore)) add(this.confidence, track.gestureScore);
      const points = track.landmarks;
      const previous = this.previous[kind].get(track.id);
      if (previous?.length === points.length) {
        for (let i = 0; i < points.length; i++) {
          add(this.jitter[kind].x, (points[i].x - previous[i].x) * size.width);
          add(this.jitter[kind].y, (points[i].y - previous[i].y) * size.height);
        }
      }
      next.set(track.id, points);
    }
    this.previous[kind] = next;
  }

  frame(data, now) {
    this.start ??= now;
    this.frames++;
    if (data.inputQuality?.scan === "crop") this.crops++;
    this.sample("hands", data.hands, data.inputQuality?.handDistances ?? this.handBands.measure(data.hands), data.size);
    if (data.stats.faceUpdated) {
      this.sample("faces", data.faces, data.inputQuality?.faceDistances ?? this.faceBands.measure(data.faces), data.size);
    }
    const elapsed = now - this.start;
    if (elapsed < 5000) return;
    const jitterPx = Object.fromEntries(Object.entries(this.jitter).map(([kind, stat]) =>
      [kind, { dx: deviation(stat.x), dy: deviation(stat.y), samples: stat.x.n }]));
    const report = { mode: this.mode, frames: this.frames, fps: this.frames * 1000 / elapsed,
      cropFrames: this.crops, relativeDistanceCounts: this.bands,
      meanGestureConfidence: this.confidence.n ? this.confidence.mean : null, jitterPx };
    console.info("[SpaceBooth inputQuality]", report);
    this.reset();
    this.start = now;
    return report;
  }
}

// Event counters use bounded memory and contain IDs/timings only, never images.
// Target changes are a diagnostic proxy, not a claim that a placement was wrong.
export class OwnershipMetrics {
  constructor(mode, legacyStability = false, write = (event) => console.info("[SpaceBooth ownership]", event)) {
    this.mode = mode;
    this.legacyStability = legacyStability;
    this.write = write;
    this.reset();
  }

  reset() {
    this.startedAt = null;
    this.lastReportAt = null;
    this.frames = 0;
    this.processingMs = 0;
    this.entries = 0;
    this.commits = 0;
    this.releases = { continuity: 0, active_zone: 0, handoff: 0 };
    this.pauses = 0;
    this.resumes = 0;
    this.placements = 0;
    this.targetChangesWithoutRelease = 0;
    this.previousTargets = new Map();
    this.previousLegacy = new Map();
    this.legacyAttempts = new Set();
  }

  event = event => {
    if (event.type === "entry_started") this.entries++;
    if (event.type === "committed") this.commits++;
    if (event.type === "released") {
      if (event.reason in this.releases) this.releases[event.reason]++;
      this.previousTargets.delete(event.handId);
    }
    if (event.type === "dwell_pause") this.pauses++;
    if (event.type === "dwell_resume") this.resumes++;
    if (event.type === "sticker_applied") this.placements++;
    this.write({ mode: this.mode, legacyStability: this.legacyStability, ...event });
  };

  frame(data, now) {
    this.startedAt ??= now;
    this.lastReportAt ??= now;
    this.frames++;
    this.processingMs += data.stats.totalMs;
    const active = new Set(data.hands.map(hand => hand.id));
    if (data.controller.kind !== "idle") active.add(data.controller.handId);
    for (const id of this.previousTargets.keys()) if (!active.has(id)) this.previousTargets.delete(id);
    for (const id of this.previousLegacy.keys()) if (!active.has(id)) {
      this.previousLegacy.delete(id);
      this.legacyAttempts.delete(id);
    }
    if (data.controller.kind !== "locked") this.previousTargets.clear();
    const target = data.controllerTarget;
    if (this.mode === "legacy" && target.handId != null) {
      const previous = this.previousLegacy.get(target.handId);
      if (target.status !== "unavailable" && target.status !== "confirmed" && !this.legacyAttempts.has(target.handId)) {
        this.entries++;
        this.legacyAttempts.add(target.handId);
      }
      if (target.status === "confirmed" && previous !== "confirmed") {
        if (!this.legacyAttempts.has(target.handId)) this.entries++;
        this.commits++;
        this.legacyAttempts.delete(target.handId);
      }
      this.previousLegacy.set(target.handId, target.status);
    }
    if (target.status === "confirmed" && target.handId != null && target.faceId != null) {
      const previous = this.previousTargets.get(target.handId);
      if (previous != null && previous !== target.faceId) {
        this.targetChangesWithoutRelease++;
        this.event({ type: "target_changed", at: now, handId: target.handId,
          previousFaceId: previous, faceId: target.faceId });
      }
      this.previousTargets.set(target.handId, target.faceId);
    }
    if (now - this.lastReportAt < 5000) return;
    const report = this.summary(now);
    this.write(report);
    this.lastReportAt = now;
    return report;
  }

  summary(now) {
    const elapsed = this.startedAt === null ? 0 : now - this.startedAt;
    return {
      type: "summary", mode: this.mode, legacyStability: this.legacyStability,
      frames: this.frames, fps: elapsed > 0 ? this.frames * 1000 / elapsed : null,
      meanProcessingMs: this.frames ? this.processingMs / this.frames : null,
      entryAttempts: this.entries, commits: this.commits,
      entryCommitRate: this.entries ? this.commits / this.entries : null,
      releases: { ...this.releases }, dwellPauses: this.pauses, dwellResumes: this.resumes,
      placements: this.placements, targetChangesWithoutRelease: this.targetChangesWithoutRelease,
    };
  }
}
