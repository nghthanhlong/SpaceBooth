import { afterEach, expect, it, vi } from "vitest";
import { ROIProcessor } from "../../src/core/vision/ROIProcessor.js";

afterEach(() => vi.unstubAllGlobals());

it("pads the previous mirrored detection, rescans periodically and resets on loss", () => {
  const drawImage = vi.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  vi.stubGlobal("document", { createElement: () => canvas });
  const roi = new ROIProcessor({ padding: 0.5, fullFrameEvery: 3 });
  const video = { videoWidth: 800, videoHeight: 400 };
  const far = { id: 1, landmarks: [{ x: 0.75, y: 0.25 }, { x: 0.875, y: 0.5 }] };
  expect(roi.prepare(video)).toBeNull();
  roi.observe([far], []);
  expect(roi.prepare(video)).toMatchObject({ x: 0.0625, y: 0, width: 0.25, height: 1 });
  expect(drawImage).toHaveBeenCalledWith(video, 50, 0, 200, 400, 0, 0, 200, 400);
  const near = { id: 2, landmarks: [{ x: 0, y: 0.25 }, { x: 0.375, y: 0.5 }] };
  roi.observe([far, near], []);
  expect(roi.prepare(video)).toBeNull();
  expect(roi.prepare(video)).toBeNull();
  roi.observe([], []);
  expect(roi.prepare(video)).toBeNull();
});
