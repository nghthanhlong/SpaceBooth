import { faceConflict } from "../../hooks/boothInteraction";

const STORAGE_KEY = "spacebooth_last_session_log";
const pad = n => String(n).padStart(2, "0");
const average = (sum, count) => count ? sum / count : null;
const clamp = v => Math.min(1, Math.max(0, v));

function download(report) {
  const date = new Date(report.startTime);
  const day = date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
  const time = pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds());
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const link = document.createElement("a");
  link.download = `spacebooth-metrics-${day}-${time}.json`;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

function readLast() {
  try {
    const report = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (report?.sessionId && Number.isFinite(Date.parse(report.startTime)) &&
        report.summary && Array.isArray(report.events)) return report;
  } catch { /* Storage may be disabled or contain a corrupt draft. */ }
  return null;
}

// Nearest rank in 0.1 ms buckets. Only visit the histogram on save.
function p95(histogram, frames) {
  let rank = Math.ceil(frames * 0.95);
  for (const bucket of [...histogram.keys()].sort((a, b) => a - b)) {
    rank -= histogram.get(bucket);
    if (rank <= 0) return bucket / 10;
  }
  return null;
}

function wristVisibility(frame, handId, debug, now) {
  const sample = debug?.sample;
  if (sample && now - sample.at > debug.config.maxAgeMs) return null;
  const chain = frame.ownershipDebug?.chains?.find(c => c.handId === handId);
  if (chain?.wristVisibility != null) return chain.wristVisibility;
  const index = sample?.acceptedWrists.find(edge => edge.source === handId)?.target;
  return index == null ? null : sample.poses[Math.floor(index / 2)]?.[15 + index % 2]?.visibility ?? null;
}

function lockedId(frame) {
  return frame?.controller.kind === "locked" ? frame.controller.handId : null;
}

function source(frame, id) {
  return frame?.ownershipDebug?.chains?.find(c => c.handId === id &&
    (frame.controllerTarget.faceId == null || c.faceId === frame.controllerTarget.faceId))?.source;
}

// Population standard deviation of the 2D position in CSS pixels, per settled hold.
function jitter(hold) {
  return Math.sqrt(hold.m2 / hold.count);
}

export class MetricsLogger {
  active = false;

  start(currentFrame) {
    if (this.active) return;
    // Preserve the interrupted session even after this session's first autosave.
    this.previous = readLast();
    this.sessionId = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.startTime = new Date().toISOString();
    this.started = performance.now();
    this.events = [];
    this.inference = new Map();
    this.frames = 0;
    this.lockMs = this.lockSamples = this.drops = this.ambiguities = 0;
    this.spawnX = this.spawnY = this.spawns = 0;
    this.hold = null;
    this.jitterSum = this.holds = 0;
    this.selections = this.switches = 0;
    this.lastSticker = null;
    // Never synthesize a zero-duration acquisition when D is pressed mid-lock.
    this.appeared = new Map(currentFrame?.hands.map(h => [h.id, null]));
    this.locked = lockedId(currentFrame);
    this.fallback = source(currentFrame, this.locked) === "fallback";
    this.ambiguous = currentFrame?.controllerTarget.status === "ambiguous";
    this.active = true;
    this.timer = setInterval(this.saveDraft, 3000);
    window.addEventListener("pagehide", this.saveDraft);
  }

  get elapsedMs() {
    return this.active ? Math.round(performance.now() - this.started) : 0;
  }

  logEvent(type, fields, at = performance.now()) {
    if (!this.active) return;
    const elapsedMs = Math.round(at - this.started);
    if (type === "STICKER_SELECTED") {
      const isRapidSwitch = !!this.lastSticker && this.lastSticker.id !== fields.stickerId &&
        at - this.lastSticker.at < 1500;
      this.lastSticker = { id: fields.stickerId, at };
      this.selections++;
      if (isRapidSwitch) this.switches++;
      fields = { ...fields, isRapidSwitch };
    }
    this.events.push({ type, elapsedMs, ...fields });
  }

  onFrame(frame, pointer, debug, at = performance.now()) {
    if (!this.active) return;
    const { stats, hands, faces, controllerTarget: target } = frame;
    this.frames++;
    const bucket = Math.round((stats.gestureMs + stats.faceMs + stats.poseMs) * 10);
    this.inference.set(bucket, (this.inference.get(bucket) ?? 0) + 1);

    for (const id of this.appeared.keys()) {
      if (!hands.some(h => h.id === id)) this.appeared.delete(id);
    }
    for (const { id } of hands) {
      if (this.appeared.has(id)) continue;
      this.appeared.set(id, at);
      this.logEvent("HAND_APPEAR", { handId: id, wristVis: wristVisibility(frame, id, debug, at) }, at);
    }

    const id = lockedId(frame);
    const mode = source(frame, id);
    const lost = this.locked != null && id !== this.locked;
    const fellBack = id != null && id === this.locked && mode === "fallback" && !this.fallback;
    if (lost || fellBack) {
      const visible = this.appeared.has(this.locked);
      const release = frame.ownershipDebug?.releases?.find(r => r.handId === this.locked);
      const reason = fellBack ? "fallback" : release?.reason ?? (visible ? "released" : "hand_missing");
      this.logEvent("CONTROLLER_LOST", { reason, wristVis: wristVisibility(frame, this.locked, debug, at),
        activeFaces: faces.filter(f => !f.stale).length }, at);
      if (visible) this.drops++;
    }
    if (id != null && id !== this.locked) {
      const appeared = this.appeared.get(id);
      const ttlMs = appeared == null ? null : Math.round(at - appeared);
      if (ttlMs != null) {
        this.lockMs += ttlMs;
        this.lockSamples++;
      }
      this.logEvent("CONTROLLER_LOCKED", { faceId: target.faceId, ttlMs, mode: mode ?? frame.ownershipMode }, at);
    }
    if (id !== this.locked || mode) this.fallback = mode === "fallback";
    this.locked = id;

    const ambiguous = target.status === "ambiguous" || (faces.length > 1 && faceConflict(frame));
    if (ambiguous && !this.ambiguous) {
      const handId = frame.controller.handId ?? target.handId ?? hands[0]?.id;
      this.ambiguities++;
      this.logEvent("AMBIGUOUS", { reason: target.status === "ambiguous" ? "ambiguous" : "face_overlap",
        wristVis: wristVisibility(frame, handId, debug, at), activeFaces: faces.filter(f => !f.stale).length }, at);
    }
    this.ambiguous = ambiguous;

    this.sampleHold(pointer);
  }

  onCursorSpawn(cursor, blockedByEntryRequired) {
    if (!this.active) return;
    const normX = clamp(cursor.x), normY = clamp(cursor.y);
    this.spawnX += normX;
    this.spawnY += normY;
    this.spawns++;
    this.logEvent("CURSOR_SPAWN", { normX, normY, blockedByEntryRequired });
  }

  sampleHold(pointer) {
    const sticker = pointer?.ready && pointer.button?.dataset.stickerKind;
    if (this.hold && (!sticker || this.hold.since !== pointer.since)) {
      if (this.hold.count > 1) {
        this.jitterSum += jitter(this.hold);
        this.holds++;
      }
      this.hold = null;
    }
    if (!sticker) return;
    const hold = this.hold ??= { since: pointer.since, x: 0, y: 0, count: 0, m2: 0 };
    const { x, y } = pointer.point;
    const dx = x - hold.x, dy = y - hold.y;
    hold.count++;
    hold.x += dx / hold.count;
    hold.y += dy / hold.count;
    hold.m2 += dx * (x - hold.x) + dy * (y - hold.y);
  }

  snapshot() {
    const durationSec = this.elapsedMs / 1000;
    const unfinished = this.hold?.count > 1;
    return {
      sessionId: this.sessionId, startTime: this.startTime,
      summary: {
        durationSec, avgFps: average(this.frames, durationSec), p95InferenceMs: p95(this.inference, this.frames),
        avgTimeToLockMs: average(this.lockMs, this.lockSamples),
        lockDropCount: this.drops, ambiguousCount: this.ambiguities,
        avgSpawnCursor: this.spawns ? { x: this.spawnX / this.spawns, y: this.spawnY / this.spawns } : null,
        avgStaticJitterPx: average(this.jitterSum + (unfinished ? jitter(this.hold) : 0), this.holds + Number(unfinished)),
        stickerSelectCount: this.selections, rapidSwitchCount: this.switches,
      },
      events: this.events,
    };
  }

  saveDraft = () => {
    if (!this.active) return;
    const report = this.snapshot();
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(report));
    } catch { /* Keep the in-memory download available even when storage is full. */ }
    return report;
  };

  saveLast() {
    const report = this.previous ?? readLast();
    if (report) download(report);
    return !!report;
  }

  stop(autoDownload = true) {
    if (!this.active) return;
    // React StrictMode immediately cleans up an empty mount in development.
    const report = autoDownload || this.frames || this.events.length ? this.saveDraft() : null;
    this.active = false;
    clearInterval(this.timer);
    window.removeEventListener("pagehide", this.saveDraft);
    this.previous = null;
    this.events = [];
    this.inference.clear();
    if (autoDownload) download(report);
    return report;
  }
}
