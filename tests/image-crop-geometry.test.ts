import { expect, it } from "vitest";
import { BOARD_IMAGE_MIN_CROP } from "../src/shared/board-images";
import { dragImageCrop } from "../src/client/board/image-crop-geometry";

const original = { x: -120, y: -70, width: 600, height: 360 };
const frame = { x: 30, y: 20, width: 200, height: 100 };

it.each([
  ["n", 30, 30, 200, 90],
  ["ne", 30, 30, 216, 90],
  ["e", 30, 20, 216, 100],
  ["se", 30, 20, 216, 110],
  ["s", 30, 20, 200, 110],
  ["sw", 46, 20, 184, 110],
  ["w", 46, 20, 184, 100],
  ["nw", 46, 30, 184, 90],
] as const)("moves only the selected %s crop edges in screen coordinates", (handle, x, y, width, height) => {
  expect(dragImageCrop(original, frame, handle, 16, 10, 2)).toEqual({ x, y, width, height });
});

it("clamps panning and expansion to the full image, including off-canvas pixels", () => {
  expect(dragImageCrop(original, frame, "move", -999, 999, 1)).toEqual({
    ...frame, x: -120, y: 190,
  });
  expect(dragImageCrop(original, frame, "nw", -999, -999, 1)).toEqual({
    x: -120, y: -70, width: 350, height: 190,
  });
  expect(dragImageCrop(original, frame, "se", 999, 999, 1)).toEqual({
    x: 30, y: 20, width: 450, height: 270,
  });
});

it("scales both axes around the opposite corner when Shift is held", () => {
  expect(dragImageCrop(original, frame, "nw", -999, -999, 1, true)).toEqual({
    x: -120, y: -55, width: 350, height: 175,
  });
  expect(dragImageCrop(original, frame, "sw", 999, -999, 2, true)).toEqual({
    x: 70, y: 20, width: 160, height: 80,
  });
});

it("projects pointer and keyboard movement into the rotated image axes", () => {
  // The original west grip is now the top edge. Dragging down crops it.
  expect(dragImageCrop(original, frame, "w", 16, 10, 1, false, 90)).toEqual({
    x: 40, y: 20, width: 190, height: 100,
  });
  expect(dragImageCrop(original, frame, "move", 1, 0, 1, false, 90)).toEqual({
    ...frame, y: 19,
  });
  expect(dragImageCrop(original, frame, "se", -80, 160, 1, true, -90)).toEqual({
    ...frame, width: 80, height: 40,
  });
});

it("keeps a diagonal drag on the rotated side's local axis", () => {
  const next = dragImageCrop(original, frame, "e", 10, 10, 1, false, 45);
  expect(next.width).toBeCloseTo(frame.width + Math.hypot(10, 10));
  expect(next).toMatchObject({ x: frame.x, y: frame.y, height: frame.height });
});

it("enforces the zoomed minimum without enlarging tiny existing frames", () => {
  expect(dragImageCrop(original, frame, "nw", 999, 999, 0.5)).toEqual({
    x: 210, y: 100, width: 20, height: 20,
  });
  const tiny = { ...frame, width: 3, height: 6 };
  expect(dragImageCrop(original, tiny, "se", -20, -20, 2)).toEqual(tiny);
});

it("keeps extreme crops within both normalized and document size limits", () => {
  const huge = { x: 0, y: 0, width: 10_000_000, height: 5_000_000 };
  const smallest = dragImageCrop(huge, frame, "se", -500, -500, 1);
  expect(smallest.width / huge.width).toBeGreaterThanOrEqual(BOARD_IMAGE_MIN_CROP);
  expect(smallest.height / huge.height).toBeGreaterThanOrEqual(BOARD_IMAGE_MIN_CROP);
  expect(dragImageCrop(huge, frame, "se", 50000, 50000, 0.5)).toEqual({
    ...frame, width: 5000, height: 5000,
  });
});
