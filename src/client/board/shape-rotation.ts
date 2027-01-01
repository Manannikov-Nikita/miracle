import { preserveResizeAspect, type ResizeRectangle } from "./resize-aspect";
import type { ResizeSides } from "./resize-snapping";

import {
  normalizeRotation,
  rotatePoint,
  type Point,
} from "../../shared/board-geometry";

export { normalizeRotation, rotatePoint };

export function snapRotation(angle: number, shift = false): number {
  const normalized = normalizeRotation(angle);
  return shift
    ? normalizeRotation(Math.round(normalized / 15) * 15)
    : normalized;
}

/** Only the corner has a magnetic zone. Line endpoints must follow the pointer. */
export function snapCornerRotation(angle: number, shift = false): number {
  if (shift) return snapRotation(angle, true);
  const rotation = normalizeRotation(angle);
  const nearest = Math.round(rotation / 45) * 45;
  return Math.abs(rotation - nearest) <= 3 ? normalizeRotation(nearest) : rotation;
}

/** Clockwise degrees from the top of the object. */
export function pointerRotation(center: Point, pointer: Point): number {
  if (center.x === pointer.x && center.y === pointer.y) return 0;
  return normalizeRotation(
    (Math.atan2(pointer.x - center.x, center.y - pointer.y) * 180) / Math.PI,
  );
}

/**
 * Resize in the shape's local axes. Delta is measured in board coordinates
 * (the caller removes zoom), while x/y remain the unrotated layout box.
 * Moving the center by half the resized local extent keeps the opposite
 * corner/edge fixed in world coordinates, even when dimensions are clamped.
 */
export function rotatedResize(
  start: ResizeRectangle,
  angle: number,
  sides: ResizeSides,
  delta: Point,
  minimum = 40,
  keepAspect: boolean | "circle" | "movement" = false,
): ResizeRectangle {
  if (
    ![
      start.x,
      start.y,
      start.width,
      start.height,
      angle,
      delta.x,
      delta.y,
      minimum,
    ].every(Number.isFinite) ||
    start.width <= 0 ||
    start.height <= 0 ||
    minimum <= 0 ||
    minimum > 10000
  )
    return { ...start };
  const horizontal = Boolean(sides.left) !== Boolean(sides.right);
  const vertical = Boolean(sides.top) !== Boolean(sides.bottom);
  if (!horizontal && !vertical) return { ...start };
  const xSign = horizontal ? (sides.right ? 1 : -1) : 0;
  const ySign = vertical ? (sides.bottom ? 1 : -1) : 0;
  const localDelta = rotatePoint(delta, { x: 0, y: 0 }, -angle);
  const clamp = (value: number) => Math.min(10000, Math.max(minimum, value));
  let width = horizontal
    ? clamp(start.width + xSign * localDelta.x)
    : start.width;
  let height = vertical
    ? clamp(start.height + ySign * localDelta.y)
    : start.height;
  if (keepAspect === "circle") {
    // Project the pointer onto the diagonal through the fixed corner. Taking
    // the larger extent would ignore a horizontal or vertical inward drag.
    // A side handle instead resizes around its opposite midpoint.
    width = height = horizontal && vertical
      ? (width + height) / 2
      : horizontal ? width : height;
  } else if (keepAspect && horizontal && vertical) {
    const constrained = preserveResizeAspect(
      { ...start, width, height },
      start,
      sides,
      { width: minimum, height: minimum },
      keepAspect === "movement" ? "movement" : "extent",
    );
    width = constrained.width;
    height = constrained.height;
  }
  const centerShift = rotatePoint(
    {
      x: (xSign * (width - start.width)) / 2,
      y: (ySign * (height - start.height)) / 2,
    },
    { x: 0, y: 0 },
    angle,
  );
  return {
    x: start.x + start.width / 2 + centerShift.x - width / 2,
    y: start.y + start.height / 2 + centerShift.y - height / 2,
    width,
    height,
  };
}
