import type { TrackedFace } from "./types";
import type { ActiveZoneBox, OwnershipConfig } from "./ownership";

export function faceBox(face: TrackedFace) {
  const points = face.landmarks.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (!points.length) return null;
  const xMin = Math.min(...points.map(p => p.x)), xMax = Math.max(...points.map(p => p.x));
  const yMin = Math.min(...points.map(p => p.y)), yMax = Math.max(...points.map(p => p.y));
  return { xMin, xMax, yMin, yMax, x: (xMin + xMax) / 2, y: (yMin + yMax) / 2 };
}

export function inside(p: { x: number; y: number }, zone: ActiveZoneBox) {
  return p.x >= zone.xMin && p.x <= zone.xMax && p.y >= zone.yMin && p.y <= zone.yMax;
}

/** Coverage is intersection / face area, NOT intersection / union with the large zone. */
export function zoneMembership(face: TrackedFace, cfg: OwnershipConfig, previous = false) {
  const box = faceBox(face), zone = cfg.activeZone;
  if (!box) return { eligible: false, coverage: 0 };
  if (!zone) return { eligible: true, coverage: 1 };
  const area = (box.xMax - box.xMin) * (box.yMax - box.yMin);
  const coverage = area > 0 ?
    Math.max(0, Math.min(box.xMax, zone.xMax) - Math.max(box.xMin, zone.xMin)) *
    Math.max(0, Math.min(box.yMax, zone.yMax) - Math.max(box.yMin, zone.yMin)) / area : 0;
  const hardGate = inside(box, zone) || coverage >= 0.65;
  return { coverage, eligible: previous ? coverage >= cfg.zoneExitCoverage :
    hardGate && coverage >= cfg.zoneEnterCoverage };
}

export function handZone(cfg: OwnershipConfig): ActiveZoneBox | null {
  const zone = cfg.activeZone;
  if (!zone) return null;
  const padding = (zone.xMax - zone.xMin) * cfg.handZonePadding;
  return { ...zone, xMin: Math.max(0, zone.xMin - padding), xMax: Math.min(1, zone.xMax + padding) };
}
