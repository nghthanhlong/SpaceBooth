import { afterEach, expect, it, vi } from "vitest";
import { ROI_CONFIG, ROIProcessor } from "../../src/core/vision/ROIProcessor.js";

afterEach(() => vi.unstubAllGlobals());

it("pads the previous mirrored detection, rescans periodically and resets on loss", () => {
  const drawImage = vi.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  vi.stubGlobal("document", { createElement: () => canvas });
  const roi = new ROIProcessor({ optimalWidth: 0.25, farWidth: 0.125 }, 1,
    { ...ROI_CONFIG, padding: 0.5, fullFrameEvery: 3 });
  const video = { videoWidth: 800, videoHeight: 400 };
  const far = { id: 1, landmarks: [{ x: 0.75, y: 0.25 }, { x: 0.875, y: 0.5 }] };
  expect(roi.prepare(video)).toBeNull();
  roi.observe([far]);
  expect(far.relativeDistance).toBe("FAR");
  expect(roi.prepare(video)).toMatchObject({ x: 0.0625, y: 0.125, width: 0.25, height: 0.5 });
  expect(drawImage).toHaveBeenCalledWith(video, 50, 50, 200, 200, 0, 0, 350, 350);
  const near = { id: 2, landmarks: [{ x: 0, y: 0.25 }, { x: 0.375, y: 0.5 }] };
  roi.observe([far, near]);
  expect(roi.prepare(video)).toMatchObject({ x: 0, width: 1 });
  expect(roi.prepare(video)).toBeNull();
  roi.observe([]);
  expect(roi.prepare(video)).toBeNull();
});
