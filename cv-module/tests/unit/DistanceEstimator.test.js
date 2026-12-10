import { describe, expect, it } from "vitest";
import { DistanceEstimator, landmarkBox } from "../../src/core/vision/DistanceEstimator.js";

const calibration = { optimalWidth: 0.25, farWidth: 0.125 };
const box = width => ({ left: 0, right: width, top: 0.1, bottom: 0.4 });

describe("relative distance", () => {
  it.each([[0.4, "NEAR"], [0.3125, "NEAR"], [0.25, "OPTIMAL"],
    [0.1875, "FAR"], [0.125, "FAR"]])("classifies width %s", (width, label) => {
    expect(new DistanceEstimator(calibration).update(box(width))).toBe(label);
  });

  it("smooths short changes, expires old samples and clears history on loss", () => {
    const estimator = new DistanceEstimator(calibration, 3);
    for (let i = 0; i < 3; i++) estimator.update(box(0.25));
    expect(estimator.update(box(0.125))).toBe("OPTIMAL");
    expect(estimator.update(box(0.125))).toBe("FAR");
    expect(estimator.update(null)).toBeUndefined();
    expect(estimator.update(box(0.4))).toBe("NEAR");
  });

  it("clips landmarks to the visible frame and rejects degenerate boxes", () => {
    expect(landmarkBox([{ x: -0.1, y: 0.2 }, { x: 0.2, y: 1.1 }]))
      .toEqual({ left: 0, top: 0.2, right: 0.2, bottom: 1 });
    expect(landmarkBox([])).toBeNull();
    expect(landmarkBox([{ x: 0.4, y: 0.2 }])).toBeNull();
  });
});
