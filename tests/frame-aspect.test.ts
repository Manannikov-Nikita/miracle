import { expect, it } from "vitest";
import {
  currentFramePreset,
  editFrameSize,
  FRAME_PRESETS,
  framePresetSize,
  type FramePreset,
} from "../src/client/board/frame-aspect";

const preset = (id: FramePreset["id"]) => FRAME_PRESETS.find(item => item.id === id)!;

it.each([
  { id: "a4", width: 210, height: 297 },
  { id: "letter", width: 850, height: 1100 },
  { id: "16:9", width: 640, height: 360 },
  { id: "4:3", width: 640, height: 480 },
  { id: "1:1", width: 640, height: 640 },
  { id: "phone", width: 360, height: 640 },
  { id: "tablet", width: 768, height: 1024 },
  { id: "browser", width: 1440, height: 900 },
] as const)("sets $id from the original width and recognises the result", ({ id, width, height }) => {
  const size = framePresetSize({ width, height: 555 }, preset(id));
  expect(size.width).toBe(width);
  expect(size.height).toBeCloseTo(height, 10);
  expect(currentFramePreset(size).id).toBe(id);
});

it("recognises either rounded side without changing custom proportions", () => {
  expect(currentFramePreset({ width: 640, height: 905 }).id).toBe("a4");
  expect(currentFramePreset({ width: 506, height: 900 }).id).toBe("phone");
  expect(currentFramePreset({ width: 1016, height: 572 }).id).toBe("16:9");
  const custom = { width: 640, height: 361 };
  expect(currentFramePreset(custom).id).toBe("custom");
  expect(framePresetSize(custom, preset("custom"))).toEqual(custom);
});

it("adjusts width only when the preset would exceed the height limits", () => {
  expect(framePresetSize({ width: 40, height: 40 }, preset("browser")))
    .toEqual({ width: 64, height: 40 });
  expect(framePresetSize({ width: 10_000, height: 100 }, preset("phone")))
    .toEqual({ width: 5625, height: 10_000 });
});

it("clamps only the edited side when unlocked and ignores non-finite inputs", () => {
  const original = { width: 400.5, height: 300 };
  expect(editFrameSize(original, "width", 0, false)).toEqual({ width: 40, height: 300 });
  expect(editFrameSize(original, "height", 12000, false)).toEqual({ width: 400.5, height: 10_000 });
  expect(editFrameSize(original, "height", NaN, true)).toEqual(original);
  expect(editFrameSize(original, "width", Infinity, false)).toEqual(original);
});

it("preserves a custom ratio through alternating edits without rounding drift", () => {
  const original = { width: 313, height: 257 };
  const wider = editFrameSize(original, "width", 521, true);
  expect(wider.width).toBe(521);
  expect(wider.height).toBeCloseTo(521 * 257 / 313, 10);
  const restored = editFrameSize(wider, "height", 257, true);
  expect(restored.height).toBe(257);
  expect(restored.width).toBeCloseTo(313, 10);
});

it("keeps both sides within bounds when the locked opposite side reaches a limit", () => {
  const wide = { width: 640, height: 320 };
  const tall = { width: 320, height: 640 };
  expect(editFrameSize(wide, "width", 40, true)).toEqual({ width: 80, height: 40 });
  expect(editFrameSize(wide, "height", 9999, true)).toEqual({ width: 10_000, height: 5000 });
  expect(editFrameSize(tall, "height", 40, true)).toEqual({ width: 40, height: 80 });
  expect(editFrameSize(tall, "width", 9999, true)).toEqual({ width: 5000, height: 10_000 });
});
