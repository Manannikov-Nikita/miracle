import { rotatePoint } from "../../shared/board-geometry";
import { BOARD_IMAGE_MIN_CROP, type ImageCrop } from "../../shared/board-images";

export type CropHandle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw" | "move";

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

// The frame stays in unrotated image coordinates. Project screen movement
// onto the image axes before clamping. Only board limits use document units.
export function dragImageCrop(
  original: ImageCrop,
  start: ImageCrop,
  handle: CropHandle,
  screenX: number,
  screenY: number,
  zoom: number,
  proportional = false,
  rotation = 0,
): ImageCrop {
  const { x: dx, y: dy } = rotatePoint({ x: screenX, y: screenY }, { x: 0, y: 0 }, -rotation);
  const { x, y, width, height } = start;
  const right = original.x + original.width;
  const bottom = original.y + original.height;
  if (handle === "move") {
    return {
      ...start,
      x: clamp(x + dx, original.x, right - width),
      y: clamp(y + dy, original.y, bottom - height),
    };
  }

  const west = handle.includes("w");
  const north = handle.includes("n");
  const dw = west ? -dx : handle.includes("e") ? dx : 0;
  const dh = north ? -dy : handle.includes("s") ? dy : 0;
  const minWidth = Math.max(original.width * BOARD_IMAGE_MIN_CROP, Math.min(40 * zoom, width));
  const minHeight = Math.max(original.height * BOARD_IMAGE_MIN_CROP, Math.min(40 * zoom, height));
  const maxWidth = Math.min(10000 * zoom, west ? x + width - original.x : right - x);
  const maxHeight = Math.min(10000 * zoom, north ? y + height - original.y : bottom - y);
  let w = clamp(width + dw, minWidth, maxWidth);
  let h = clamp(height + dh, minHeight, maxHeight);
  if (proportional && handle.length === 2) {
    // Project the pointer onto the diagonal, then constrain both axes together.
    const scale = clamp(
      1 + (dw * width + dh * height) / (width ** 2 + height ** 2),
      Math.max(minWidth / width, minHeight / height),
      Math.min(maxWidth / width, maxHeight / height),
    );
    w = clamp(width * scale, minWidth, maxWidth);
    h = clamp(height * scale, minHeight, maxHeight);
  }
  return {
    x: west ? x + (width - w) : x,
    y: north ? y + (height - h) : y,
    width: w,
    height: h,
  };
}
