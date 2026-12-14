import { OWNERSHIP_RELEASE_FLASH_MS } from "spacebooth-cv";
import { visionDebug } from "../../config/visionDebug";

const colors = {
  confirmed: "#4ade80", stale: "#facc15", ambiguous: "#fb5058", unpaired: "#aab3be",
};

export const ownershipColors = {
  unmatched: "#9ca3af", pending: "#f59e0b", committed: "#10b981", released: "#7dd3fc",
};

function marginLabel(track) {
  return track.marginUnbounded ? "margin \u221e%" :
    track.marginPercent == null ? "margin ?" : "margin " + track.marginPercent.toFixed(1) + "%";
}

// Limit candidates to the resolver's gated edges and its actual ambiguity ratio.
// The distance gap is computed within the stage that rejected the assignment.
function contenders(edges, source, accepted, ratio) {
  const winner = accepted.find(e => e.source === source);
  if (winner) return [winner];
  const ranked = edges.filter(e => e.source === source).sort((a, b) => a.cost - b.cost);
  return ranked.filter(e => e.cost === ranked[0].cost || ranked[0].cost > e.cost * ratio);
}

function rejectedLinks(sample, ratio) {
  const result = [];
  for (const handId of new Set(sample.wrists.map(e => e.source))) {
    const wrists = contenders(sample.wrists, handId, sample.acceptedWrists, ratio);
    const candidates = new Map();
    for (const wrist of wrists) {
      const pose = Math.floor(wrist.target / 2);
      const heads = contenders(sample.heads, pose, sample.acceptedHeads, ratio);
      for (const head of heads) {
        if (sample.acceptedWrists.includes(wrist) && sample.acceptedHeads.includes(head)) continue;
        const cost = wrists.length > 1 ? wrist.cost : head.cost;
        if (cost < (candidates.get(head.target) ?? Infinity)) candidates.set(head.target, cost);
      }
    }
    const best = [...candidates].sort((a, b) => a[1] - b[1]).slice(0, 2);
    const gap = best.length === 2 ? (best[1][1] ? 100 * (1 - best[0][1] / best[1][1]) : 0) : null;
    for (const [faceId] of best) result.push({ handId, faceId, status: "ambiguous", gap });
  }
  return result;
}

export class VisionDiagnostics {
  constructor(config, stableOwnership = false) {
    this.stableOwnership = stableOwnership;
    this.mode = "legacy";
    this.rows = [];
    this.config = config;
    this.history = new Map();
    this.links = [];
    this.seenAt = -Infinity;
    this.observe(null);
  }

  observe = sample => {
    this.sample = sample;
    this.rejected = sample ? rejectedLinks(sample, this.config.ambiguityRatio) : [];
    if (!sample) this.history.clear();
  };

  frame(data, now) {
    this.seenAt = now;
    this.mode = data.ownershipMode ?? "legacy";
    if (this.mode === "commit") {
      this.rows = data.ownershipDebug?.tracks ?? [];
      this.links = this.rows.flatMap(track =>
        (track.state === "committed" ? [track.faceId] :
          track.state === "pending" ? track.candidateFaceIds : [])
          .filter(faceId => faceId != null).map(faceId => ({ ...track, faceId, status: track.state })));
      for (const release of data.ownershipDebug?.releases ?? []) {
        if (now - release.releasedAt <= OWNERSHIP_RELEASE_FLASH_MS) this.links.push({ ...release, status: "released" });
      }
      return;
    }
    this.rows = [];
    const fresh = this.sample && now - this.sample.at <= this.config.maxAgeMs;
    const target = data.controllerTarget;
    const isCommitted = target.commitState === "committed" && target.handId != null && target.faceId != null;
    const links = fresh ? this.rejected.filter(l =>
      !(isCommitted && (l.handId === target.handId || l.faceId === target.faceId))) : [];
    const faces = new Map(data.faces.map(f => [f.id, f]));
    const hands = new Set(data.hands.map(h => h.id));
    for (const id of this.history.keys()) if (!faces.has(id)) this.history.delete(id);
    for (const pair of (fresh ? this.sample.stablePairs : [])) {
      if (!faces.has(pair.faceId) || faces.get(pair.faceId).stale || !hands.has(pair.handId)) continue;
      if (target.handId === pair.handId && target.status === "ambiguous") {
        links.push({ ...pair, status: "ambiguous" });
        continue;
      }
      if (target.handId === pair.handId && target.status !== "confirmed") continue;
      this.history.set(pair.faceId, { handId: pair.handId, at: pair.seen });
      links.push({ ...pair, status: "confirmed" });
    }
    // The locked target may mature between pose passes.
    if (target.status === "confirmed" && !links.some(l => l.status === "confirmed" && l.handId === target.handId)) {
      this.history.set(target.faceId, { handId: target.handId, at: target.observedAt });
      links.push({ ...target, status: "confirmed" });
    }
    for (const [faceId, previous] of this.history) {
      if (!links.some(l => l.handId === previous.handId) && now - previous.at <= this.config.maxAgeMs) {
        links.push({ faceId, handId: previous.handId, status: "stale" });
      }
    }
    this.links = links.filter(l => faces.has(l.faceId) && hands.has(l.handId));
  }
}

function bounds(points, width, height) {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const p of points) {
    left = Math.min(left, p.x);
    top = Math.min(top, p.y);
    right = Math.max(right, p.x);
    bottom = Math.max(bottom, p.y);
  }
  return { x: left, y: top, cx: (left + right) / 2, cy: (top + bottom) / 2,
    w: (right - left) * width, h: (bottom - top) * height };
}

function distanceBand(width, inputWidth) {
  const normalized = width * 1280 / inputWidth;
  if (normalized <= visionDebug.edgeMaxPx) return "EDGE";
  return normalized <= visionDebug.optimalMaxPx ? "OPTIMAL" : "NEAR";
}

export function drawDiagnostics(canvas, debug, frame, dwell, now) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  ctx.font = "bold 12px monospace";
  function label(x, y, message, color) {
    const width = ctx.measureText(message).width + 8;
    x = Math.max(0, Math.min(x, w - width));
    y = Math.max(15, Math.min(y, h - 2));
    ctx.fillStyle = "rgba(5,12,20,.88)";
    ctx.fillRect(x, y - 14, width, 17);
    ctx.fillStyle = color;
    ctx.fillText(message, x + 4, y);
  }
  if (!frame || !debug || now - debug.seenAt > 500) {
    label(6, 18, "CV DEBUG | waiting for camera / CV frame", "#facc15");
    return;
  }
  const { width, height } = frame.size;
  const scale = Math.max(w / width, h / height);
  const x = v => (v - 0.5) * width * scale + w / 2;
  const y = v => (v - 0.5) * height * scale + h / 2;
  const zone = frame.ownershipDebug?.activeZone ?? visionDebug.activeZone;
  ctx.fillStyle = "rgba(34,211,238,.09)";
  ctx.strokeStyle = "#67e8f9";
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  const rect = [x(zone.xMin), y(zone.yMin), x(zone.xMax) - x(zone.xMin), y(zone.yMax) - y(zone.yMin)];
  ctx.fillRect(...rect);
  ctx.strokeRect(...rect);
  label(rect[0], rect[1] + 16, frame.ownershipDebug?.activeZone
    ? "face zone" : "zone guide (release disabled)", "#67e8f9");
  const handZone = frame.ownershipDebug?.handZone;
  if (handZone) {
    ctx.strokeStyle = "#c4b5fd";
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(x(handZone.xMin), y(handZone.yMin), x(handZone.xMax) - x(handZone.xMin), y(handZone.yMax) - y(handZone.yMin));
    label(x(handZone.xMin), y(handZone.yMax) - 3, "hand zone", "#c4b5fd");
  }

  function line(a, b, color, dashed = false) {
    ctx.strokeStyle = color;
    ctx.setLineDash(dashed ? [5, 4] : []);
    ctx.beginPath();
    ctx.moveTo(x(a.x), y(a.y));
    ctx.lineTo(x(b.x), y(b.y));
    ctx.stroke();
  }
  const poses = debug.sample && now - debug.sample.at <= debug.config.maxAgeMs ? debug.sample.poses : [];
  for (const pose of poses) {
    for (const index of [15, 16]) {
      const wrist = pose[index];
      if (!wrist || !Number.isFinite(wrist.x) || !Number.isFinite(wrist.y)) continue;
      const valid = wrist.visibility > debug.config.wristConfidence && wrist.presence > debug.config.wristConfidence;
      label(x(wrist.x), y(wrist.y) - 3,
        `wrist v=${wrist.visibility?.toFixed(2) ?? "?"} p=${wrist.presence?.toFixed(2) ?? "missing"}${valid ? "" : " rejected"}`,
        valid ? "#93c5fd" : "#fb5058");
    }
    for (const [a, b] of [[0, 11], [0, 12], [11, 12], [11, 13], [13, 15], [12, 14], [14, 16]]) {
      if (pose[a]?.visibility >= debug.config.minConfidence && pose[b]?.visibility >= debug.config.minConfidence) {
        line(pose[a], pose[b], "#93c5fd");
      }
    }
  }
  const boxes = new Map(frame.faces.map(f => [f.id, bounds(f.landmarks, width, height)]));
  const statusByFace = new Map();
  const isCommit = debug.mode === "commit";
  const palette = isCommit ? ownershipColors : colors;
  const priority = isCommit ? { unmatched: 0, pending: 1, released: 2, committed: 3 } :
    { stale: 1, confirmed: 2, ambiguous: 3 };
  const detailsByFace = new Map();
  for (const link of debug.links) {
    if (link.status === "released" && now - link.releasedAt > OWNERSHIP_RELEASE_FLASH_MS) continue;
    const box = boxes.get(link.faceId);
    const wrist = frame.hands.find(hand => hand.id === link.handId)?.landmarks[0];
    if (!box) continue;
    if (priority[link.status] > (priority[statusByFace.get(link.faceId)] ?? 0)) {
      statusByFace.set(link.faceId, link.status);
      detailsByFace.set(link.faceId, link);
    }
    if (!wrist) continue;
    const chain = frame.ownershipDebug?.chains?.find(c => c.handId === link.handId && c.faceId === link.faceId);
    if (chain?.source === "pose") {
      const points = [{ x: box.cx, y: box.cy }, chain.nose, chain.shoulder, chain.elbow, chain.wrist, wrist].filter(Boolean);
      for (let i = 1; i < points.length; i++) line(points[i - 1], points[i], palette[link.status], link.status !== "committed");
      label(x(chain.wrist.x), y(chain.wrist.y) + 15,
        `wrist v=${chain.wristVisibility.toFixed(2)} p=${chain.wristPresence.toFixed(2)}`, palette[link.status]);
    } else if (chain?.source === "fallback") {
      label(x(wrist.x), y(wrist.y) + 15, `H${link.handId} -> F${link.faceId} fallback`, palette[link.status]);
    } else if (!isCommit) {
      line(wrist, { x: box.cx, y: box.cy }, palette[link.status], link.status !== "confirmed");
    }
    if (link.gap != null) label(x((wrist.x + box.cx) / 2), y((wrist.y + box.cy) / 2),
      `Δ ${link.gap.toFixed(1)}%`, colors.ambiguous);
  }
  function boxOutline(box, color, dashed, weight) {
    ctx.strokeStyle = color;
    ctx.lineWidth = weight;
    ctx.setLineDash(dashed ? [6, 4] : []);
    ctx.strokeRect(x(box.x), y(box.y), box.w * scale, box.h * scale);
  }
  for (const [id, box] of boxes) {
    const last = debug.history.get(id);
    const status = statusByFace.get(id) ?? (isCommit ? "unmatched" : last ? "stale" : "unpaired");
    const detail = detailsByFace.get(id);
    const age = last ? Math.max(0, Math.round(now - last.at)) + "ms" : "\u2014";
    const info = isCommit
      ? status === "pending" ? marginLabel(detail)
        : status === "committed" ? "lostFrames: " + detail.lostFrames
          : status === "released" ? detail.reason : ""
      : age;
    const dashed = isCommit ? status === "pending" || status === "released" : status === "stale" || status === "ambiguous";
    boxOutline(box, palette[status], dashed, 2);
    const zoneState = frame.ownershipDebug?.faces?.find(face => face.faceId === id);
    if (zoneState) label(x(box.x), y(box.y) + box.h * scale + 15,
      `${zoneState.status} (${zoneState.status === "COOLDOWN" ? "cooldown" : zoneState.eligible ? "eligible" :
        zoneState.stickerLocked ? "sticker_locked" : "ineligible"}) ${Math.round(zoneState.coverage * 100)}%`, palette[status]);
    const band = frame.inputQuality?.faceDistances.get(id);
    label(x(box.x), y(box.y) - 3, "F" + id + " " + status + " " + info + " " +
      Math.round(box.w) + "\u00d7" + Math.round(box.h) + "px" + (band ? " " + band : ""), palette[status]);
  }
  const target = boxes.get(frame.controllerTarget.faceId);
  const distance = frame.inputQuality ? (frame.inputQuality.relativeDistance ?? "—") : target ? distanceBand(target.w, width) : "—";
  for (const hand of frame.hands) {
    const locked = frame.controller.kind === "locked" && frame.controller.handId === hand.id;
    const box = bounds(hand.landmarks, width, height);
    boxOutline(box, "#fb923c", false, locked ? 5 : 2);
    label(x(box.x), y(box.y) + box.h * scale + 15,
      `H${hand.id} ${hand.gesture} ${hand.gestureScore.toFixed(2)}${locked ? " CONTROLLER " + distance : ""}`, "#fb923c");
  }
  if (isCommit) {
    for (const track of debug.rows) {
      if (track.state !== "committed" || !track.anchors) continue;
      for (const [kind, anchor] of Object.entries(track.anchors)) {
        ctx.strokeStyle = ownershipColors.committed;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x(anchor.x), y(anchor.y), 5, 0, Math.PI * 2);
        ctx.stroke();
        label(x(anchor.x) + 7, y(anchor.y) + 16,
          (kind === "wrist" ? "H" + track.handId : "F" + track.faceId) + " anchor", ownershipColors.committed);
      }
    }
  }
  const owner = frame.controllerTarget;
  const controller = frame.controller.kind === "locked" ? "H" + frame.controller.handId : "--";
  const targetId = owner.faceId == null ? "--" : "F" + owner.faceId;
  const commitTag = owner.commitState ? ` [${owner.commitState}]` : "";
  const enrollment = debug.stableOwnership && frame.controller.kind !== "idle"
    ? (frame.enrolledStickerFaceId == null ? " | hold open palm" : ` | enrolled F${frame.enrolledStickerFaceId}`)
    : "";
  label(6, 90, "ownership " + (isCommit ? "COMMIT-TRACK" : "LEGACY buffers " + (debug.stableOwnership ? "ON" : "OFF")) +
    " | " + controller + " -> " + targetId + " " + owner.status + commitTag + enrollment, "white");
  if (isCommit) {
    debug.rows.forEach((track, index) => {
      const control = frame.controller.kind === "locked" && frame.controller.handId === track.handId ? "[CONTROLLER]" : "";
      label(6, 126 + index * 18,
        "H" + track.handId + control + " -> " + track.state + " -> " +
        (track.faceId == null ? "--" : "F" + track.faceId) + " -> lostFrames: " + track.lostFrames,
        ownershipColors[track.state]);
    });
  }
  if (dwell?.lastSnap) label(6, 108, `Last gesture sticker: H${dwell.lastSnap.handId} -> F${dwell.lastSnap.faceId}`, "white");
  const fps = frame.stats.fps;
  label(6, 18, `FPS ${fps.toFixed(1)} | ${width}×${height}`, fps < 30 ? "#facc15" : "white");
  const live = frame.faces.filter(face => !face.stale).length;
  label(6, 36, `hands ${frame.hands.length} / faces ${live} live + ${boxes.size - live} stale / poses ${poses.length}/${frame.detectionLimits?.poses ?? "?"}`, "white");
  label(6, 54, `dwell ${dwell?.ms ?? 0}/${dwell?.duration ?? 500}ms ${dwell?.state ?? "reset"}`, "white");
  label(6, 72, `relativeDistance ${distance}${frame.inputQuality ? " | " + frame.inputQuality.scan : ""}`, "white");
}
