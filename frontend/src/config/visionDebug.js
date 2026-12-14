export const DEBUG_OVERLAY = false;

export const visionDebug = {
  enabled: DEBUG_OVERLAY,
  activeZone: { xMin: 0.3, xMax: 0.7, yMin: 0.05, yMax: 0.95 },
  // Provisional face-width bands at 1280px input for baseline measurement.
  edgeMaxPx: 115,
  optimalMaxPx: 160,
};

export function visionDebugEnabled(search = window.location.search) {
  const value = new URLSearchParams(search).get("debug");
  return value === null ? visionDebug.enabled : value === "true";
}
