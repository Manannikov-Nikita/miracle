import type { BoardNode } from "../../shared/types";
import type { ShapeSpec } from "../../shared/shapes";
import type { CanvasPoint } from "./canvas-tools";
import { getLineGeometry } from "./shape-geometry";
import { snapRotation } from "./shape-rotation";

const clampSize = (value: number) => Math.min(10000, Math.max(40, value));

/** Convert painted tips into the horizontal frame used by drawing and endpoint edits. */
export function lineFrameFromTips(
  shape: ShapeSpec,
  start: CanvasPoint,
  end: CanvasPoint,
  shift = false,
  edit?: {
    fixedEnd: boolean;
    original: { start: CanvasPoint; end: CanvasPoint };
    height: number;
  },
) {
  const fixed = edit?.fixedEnd ? end : start;
  const sign = edit?.fixedEnd ? -1 : 1;
  const requestedLength = Math.hypot(end.x - start.x, end.y - start.y);
  const direction = requestedLength > 1e-9 ? { start, end } : edit?.original;
  const rotation = snapRotation(
    direction
      ? (Math.atan2(
          direction.end.y - direction.start.y,
          direction.end.x - direction.start.x,
        ) * 180) / Math.PI
      : 0,
    shift,
  );
  const height = edit?.height ?? 40;
  const horizontal: ShapeSpec = { ...shape, lineDirection: "horizontal" };
  const lengthAt = (width: number) => {
    const line = getLineGeometry(horizontal, width, height);
    return line.end.x - line.start.x;
  };
  let low = 40;
  let high = 10000;
  if (height === 40) {
    // All legal widths are at least the frame height, so padding is constant.
    low = high = clampSize(requestedLength + (40 - lengthAt(40)));
  } else if (requestedLength <= lengthAt(low)) high = low;
  else if (requestedLength >= lengthAt(high)) low = high;
  else {
    // Padding depends on head size for very short lines. Solve the same
    // geometry used by painting instead of approximating its endpoint inset.
    for (let iteration = 0; iteration < 48; iteration++) {
      const middle = (low + high) / 2;
      if (lengthAt(middle) < requestedLength) low = middle;
      else high = middle;
    }
  }
  const width = (low + high) / 2;
  const radians = (rotation * Math.PI) / 180;
  const halfLength = (lengthAt(width) * sign) / 2;
  const center = {
    x: fixed.x + Math.cos(radians) * halfLength,
    y: fixed.y + Math.sin(radians) * halfLength,
  };
  return {
    lineDirection: "horizontal" as const,
    rotation,
    rectangle: {
      x: center.x - width / 2,
      y: center.y - height / 2,
      width,
      height,
    },
  };
}

export function drawShape(
  template: BoardNode,
  start: CanvasPoint,
  end: CanvasPoint,
  shift = false,
): BoardNode {
  const shape = template.data.shape;
  if (shape?.type === "line") {
    const { rectangle, rotation, lineDirection } = lineFrameFromTips(shape, start, end, shift);
    const { x, y, width, height } = rectangle;
    return {
      ...template,
      position: { x, y },
      width,
      height,
      data: { ...template.data, shape: { ...shape, rotation, lineDirection } },
    };
  }
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const size = Math.max(Math.abs(dx), Math.abs(dy));
  const width = clampSize(shift ? size : Math.abs(dx));
  const height = clampSize(shift ? size : Math.abs(dy));
  return {
    ...template,
    position: {
      x: dx < 0 ? start.x - width : start.x,
      y: dy < 0 ? start.y - height : start.y,
    },
    width,
    height,
  };
}
