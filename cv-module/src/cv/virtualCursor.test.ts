import { describe, expect, it } from "vitest";
import { AdaptiveCursorFilter, VirtualTrackpad } from "./virtualCursor";

const size = { width: 1280, height: 720 };
const point = (x: number, y: number) => ({ x: x / size.width, y: y / size.height, z: 0, visibility: 1 });
const nose = point(640, 200);
const pose = Array.from({ length: 33 }, () => nose);
pose[11] = point(440, 500);
pose[12] = point(840, 500);
const empty = { at: 0, poses: [], wrists: [], heads: [], acceptedHeads: [], acceptedWrists: [], stablePairs: [] };

function calibrated(side = 1) {
  const pad = new VirtualTrackpad();
  pad.observe({
    ...empty, poses: [[], pose],
    acceptedHeads: [{ source: 1, target: 7, cost: 0 }],
    acceptedWrists: [{ source: 3, target: 2 + side, cost: 0 }],
  });
  return pad;
}

describe("virtual trackpad", () => {
  it.each([[0, 520], [1, 760]])("centers wrist side %i and spans 340 by 260 camera pixels", (side, x) => {
    const pad = calibrated(side);
    const map = (dx: number, dy: number) => pad.map(point(x + dx, 240 + dy), size, 3, 7, nose)!;
    expect(map(0, 0).x).toBeCloseTo(0.5);
    expect(map(0, 0).y).toBeCloseTo(0.5);
    expect(map(-170, -130).x).toBeCloseTo(0);
    expect(map(-170, -130).y).toBeCloseTo(0);
    expect(map(170, 130).x).toBeCloseTo(1);
    expect(map(170, 130).y).toBeCloseTo(1);
    expect(map(300, -200)).toEqual({ x: 1, y: 0 });
  });

  it("keeps the committed shoulders across skipped pose frames and follows the current nose", () => {
    const pad = calibrated();
    pad.observe({ ...empty, committedPair: { handId: 3, faceId: 7, lostFrames: 1 } });
    expect(pad.map(point(760, 280), size, 3, 7, point(640, 240))?.y).toBeCloseTo(0.5);
    expect(pad.map(point(760, 240), size, 3, 7)?.y).toBeCloseTo(0.5);
    expect(pad.map(nose, size, 4, 7, nose)).toBeNull();
    expect(pad.map(nose, size, 3, 8, nose)).toBeNull();
    pad.observe(null);
    expect(pad.map(nose, size, 3, 7, nose)).toBeNull();
  });
});

describe("adaptive pointing filter", () => {
  it("attenuates tremor, follows swipes and starts each gesture at its raw hit", () => {
    const filter = new AdaptiveCursorFilter();
    const center = { x: 0.5, y: 0.5 };
    expect(filter.filter(center, 0)).toEqual(center);
    expect(filter.filter({ ...center, x: 0.505 }, 33).x).toBeCloseTo(0.5009, 6);
    expect(filter.filter({ x: 1, y: 0 }, 66).y).toBeCloseTo(0.14, 6);
    filter.reset();
    expect(filter.filter(center, 99)).toEqual(center);
  });
});
