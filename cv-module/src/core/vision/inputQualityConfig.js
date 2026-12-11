export const INPUT_QUALITY = {
  enabled: false,
  windowSize: 5,
  // Normalized widths, measured at 0.8 m (160 px) and 1.0 m (150 px).
  face: { nearLimit: 160 / 1280, edgeLimit: 150 / 1280 },
  // Provisional open-hand fallback pending booth measurements.
  hand: { nearLimit: 0.14, edgeLimit: 0.10 },
  padding: 0.35,
  fullFrameEvery: 5,
  faceDetectionConfidence: 0.4,
  trackingConfidence: 0.55,
};
