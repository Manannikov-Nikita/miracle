import {
  rectangleCornerRadii,
  resolveShape,
  type ShapeKind,
  type ShapeSpec,
} from "./shapes.js";
import type { BoardHandleSide, BoardNode } from "./types.js";

export type Point = { x: number; y: number };
export type VisualBounds = {
  x: number;
  y: number;
  right: number;
  bottom: number;
};

export function normalizeRotation(angle: number): number {
  if (!Number.isFinite(angle)) return 0;
  const remainder = angle % 360;
  return remainder === 0 ? 0 : remainder < 0 ? remainder + 360 : remainder;
}

export function supportsDataRotation(kind: BoardNode["data"]["kind"]): kind is "text" | "image" {
  return kind === "text" || kind === "image";
}

export function getNodeRotation(node: Pick<BoardNode, "data">): number {
  const { data } = node;
  if (data.kind === "shape") return normalizeRotation(data.shape?.rotation ?? 0);
  if (supportsDataRotation(data.kind)) return normalizeRotation(data.rotation ?? 0);
  return 0;
}

export function rotatePoint(point: Point, center: Point, angle: number): Point {
  const radians = (normalizeRotation(angle) * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cosine - dy * sine,
    y: center.y + dx * sine + dy * cosine,
  };
}

export const SHAPE_POLYGON_POINTS: Partial<
  Record<ShapeKind, readonly Point[]>
> = {
  triangle: [
    { x: 50, y: 0 },
    { x: 100, y: 100 },
    { x: 0, y: 100 },
  ],
  diamond: [
    { x: 50, y: 0 },
    { x: 100, y: 50 },
    { x: 50, y: 100 },
    { x: 0, y: 50 },
  ],
  hexagon: [
    { x: 25, y: 0 },
    { x: 75, y: 0 },
    { x: 100, y: 50 },
    { x: 75, y: 100 },
    { x: 25, y: 100 },
    { x: 0, y: 50 },
  ],
  parallelogram: [
    { x: 20, y: 0 },
    { x: 100, y: 0 },
    { x: 80, y: 100 },
    { x: 0, y: 100 },
  ],
  arrow: [
    { x: 0, y: 30 },
    { x: 62, y: 30 },
    { x: 62, y: 0 },
    { x: 100, y: 50 },
    { x: 62, y: 100 },
    { x: 62, y: 70 },
    { x: 0, y: 70 },
  ],
};

// Coordinates in the same 100 × 100 local space as SHAPE_POLYGON_POINTS.
// The canvas, alignment guides and vector export all use these paths.
export type ShapeCurveCommand =
  | readonly ["M" | "L", number, number]
  | readonly ["C", number, number, number, number, number, number]
  | readonly ["Z"];

export const CYLINDER_FACE_OPACITY = 0.14;

function ellipsePath(cx: number, cy: number, rx: number, ry: number): ShapeCurveCommand[] {
  // Quarter-circle control points, scaled to the two radii.
  const k = 4 * (Math.SQRT2 - 1) / 3;
  const dx = rx * k, dy = ry * k;
  return [
    ["M", cx, cy - ry],
    ["C", cx + dx, cy - ry, cx + rx, cy - dy, cx + rx, cy],
    ["C", cx + rx, cy + dy, cx + dx, cy + ry, cx, cy + ry],
    ["C", cx - dx, cy + ry, cx - rx, cy + dy, cx - rx, cy],
    ["C", cx - rx, cy - dy, cx - dx, cy - ry, cx, cy - ry],
    ["Z"],
  ];
}

const topFace = ellipsePath(50, 10, 50, 10);
const bottomFace = ellipsePath(50, 90, 50, 10);
const leftFace = ellipsePath(7, 50, 7, 50);
const rightFace = ellipsePath(93, 50, 7, 50);

export const SHAPE_CURVES: Partial<Record<ShapeKind, {
  outline: readonly ShapeCurveCommand[];
  face?: readonly ShapeCurveCommand[];
}>> = {
  cylinder: {
    outline: [
      ["M", 0, 10], topFace[4], topFace[1],
      ["L", 100, 90], bottomFace[2], bottomFace[3], ["Z"],
    ],
    face: topFace,
  },
  "horizontal-cylinder": {
    outline: [
      ["M", 7, 0], ["L", 93, 0], rightFace[1], rightFace[2],
      ["L", 7, 100], leftFace[3], leftFace[4], ["Z"],
    ],
    face: rightFace,
  },
  document: {
    outline: [
      ["M", 0, 0], ["L", 100, 0], ["L", 100, 90],
      ["C", 91, 83, 83, 80, 75, 80],
      ["C", 58, 80, 42, 100, 25, 100],
      ["C", 17, 100, 9, 97, 0, 90], ["Z"],
    ],
  },
  cloud: {
    outline: [
      ["M", 21, 100],
      ["C", 9, 100, 0, 89, 0, 75],
      ["C", 0, 62, 8, 51, 19, 50],
      ["C", 19, 22, 32, 0, 50, 0],
      ["C", 68, 0, 81, 22, 81, 50],
      ["C", 92, 51, 100, 62, 100, 75],
      ["C", 100, 89, 91, 100, 79, 100], ["Z"],
    ],
  },
  person: {
    outline: [
      ...ellipsePath(50, 22, 25, 22),
      ["M", 50, 55],
      ["C", 23, 55, 0, 69, 0, 88],
      ["C", 0, 95, 5, 100, 12, 100],
      ["L", 88, 100],
      ["C", 95, 100, 100, 95, 100, 88],
      ["C", 100, 69, 77, 55, 50, 55], ["Z"],
    ],
  },
};

/** Unrotated connection points in the same 100 × 100 space as the outlines. */
export function shapeHandlePosition(type: ShapeKind | undefined, side: BoardHandleSide): Point {
  if (side === "top" || side === "bottom")
    return {
      x: type === "arrow" ? 62 : 50,
      y: side === "top" ? 0 : type === "document" ? 90 : 100,
    };
  const inset = type === "triangle" ? 25 : type === "parallelogram" ? 10 : 0;
  return {
    x: side === "left" ? inset : 100 - inset,
    y: type === "cloud" ? 75 : type === "person" ? 88 : 50,
  };
}

function positive(value: number | undefined, fallback: number) {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function pointBounds(points: readonly Point[], radius = 0): VisualBounds {
  return {
    x: Math.min(...points.map((point) => point.x)) - radius,
    y: Math.min(...points.map((point) => point.y)) - radius,
    right: Math.max(...points.map((point) => point.x)) + radius,
    bottom: Math.max(...points.map((point) => point.y)) + radius,
  };
}

// After rotation an axis extremum can lie between the endpoints of a cubic.
// Solve its quadratic derivative in world space, separately for each axis.
function cubicExtrema(p0: number, p1: number, p2: number, p3: number) {
  const c = p1 - p0, b = p2 - p1 - c, a = p3 - p2 - c - 2 * b;
  const discriminant = b * b - a * c;
  if (discriminant <= 0) return [];
  const root = Math.sqrt(discriminant);
  const times = Math.abs(a) < 1e-10
    ? [-c / (2 * b)]
    : [(-b + root) / a, (-b - root) / a];
  return times.filter(t => t > 0 && t < 1).map(t =>
    p0 + t * (3 * c + t * (3 * b + t * a)),
  );
}

function curveBounds(
  path: readonly ShapeCurveCommand[],
  project: (x: number, y: number) => Point,
  radius: number,
): VisualBounds {
  const xs: number[] = [], ys: number[] = [];
  for (const command of path) {
    if (command[0] === "Z") continue;
    const first = project(command[1], command[2]);
    if (command[0] === "C") {
      const second = project(command[3], command[4]);
      const end = project(command[5], command[6]);
      xs.push(...cubicExtrema(xs[xs.length - 1], first.x, second.x, end.x), end.x);
      ys.push(...cubicExtrema(ys[ys.length - 1], first.y, second.y, end.y), end.y);
    } else {
      xs.push(first.x);
      ys.push(first.y);
    }
  }
  return {
    x: Math.min(...xs) - radius, y: Math.min(...ys) - radius,
    right: Math.max(...xs) + radius, bottom: Math.max(...ys) + radius,
  };
}

function unionBounds(boxes: readonly VisualBounds[]): VisualBounds {
  return {
    x: Math.min(...boxes.map((box) => box.x)),
    y: Math.min(...boxes.map((box) => box.y)),
    right: Math.max(...boxes.map((box) => box.right)),
    bottom: Math.max(...boxes.map((box) => box.bottom)),
  };
}

function shaftBounds(
  start: Point,
  end: Point,
  width: number,
  style: NonNullable<ShapeSpec["strokeStyle"]>,
  transform: (point: Point) => Point = (point) => point,
) {
  const length = Math.hypot(end.x - start.x, end.y - start.y);
  let paintedLength = length;
  if (width > 0 && length > 0 && style !== "solid") {
    const period = width * (style === "dotted" ? 2.5 : 6);
    const ratio = length / period;
    // SVG starts a subsequent dash only before the path end. Remove arithmetic
    // noise around exact pattern boundaries (especially for diagonal lengths).
    if (Number.isFinite(ratio)) {
      const nearest = Math.round(ratio);
      const cycles =
        Math.abs(ratio - nearest) <= Number.EPSILON * Math.max(1, ratio) * 8
          ? nearest
          : ratio;
      const lastStart = Math.max(0, Math.ceil(cycles) - 1) * period;
      paintedLength =
        style === "dotted"
          ? lastStart
          : Math.min(length, lastStart + width * 4);
    }
  }
  const paintedEnd =
    length > 0
      ? {
          x: start.x + (end.x - start.x) * (paintedLength / length),
          y: start.y + (end.y - start.y) * (paintedLength / length),
        }
      : start;
  // The first and last painted intervals give all extrema of a straight shaft;
  // intermediate collinear dashes/dots cannot enlarge its axis-aligned bounds.
  // Resolve the pattern in local coordinates before rotation, keeping its phase
  // independent of the floating-point length of transformed endpoints.
  start = transform(start);
  end = transform(paintedEnd);
  const radius = width / 2;
  if (style === "dotted") return pointBounds([start, end], radius);
  const paintedDistance = Math.hypot(end.x - start.x, end.y - start.y);
  if (!paintedDistance) return pointBounds([start]);
  const x = ((end.y - start.y) / paintedDistance) * radius;
  const y = ((end.x - start.x) / paintedDistance) * radius;
  return pointBounds([
    { x: start.x + x, y: start.y - y },
    { x: start.x - x, y: start.y + y },
    { x: end.x + x, y: end.y - y },
    { x: end.x - x, y: end.y + y },
  ]);
}

function arrowPoints(tip: Point, toward: Point, length: number): Point[] {
  const distance = Math.hypot(toward.x - tip.x, toward.y - tip.y);
  const dx = (toward.x - tip.x) / (distance || 1);
  const dy = (toward.y - tip.y) / (distance || 1);
  const halfWidth = length * 0.45;
  const base = { x: tip.x + dx * length, y: tip.y + dy * length };
  return [
    tip,
    { x: base.x - dy * halfWidth, y: base.y + dx * halfWidth },
    { x: base.x + dy * halfWidth, y: base.y - dx * halfWidth },
  ];
}

export type LineGeometry = {
  start: Point;
  end: Point;
  shaftStart: Point;
  shaftEnd: Point;
  startHead?: Point[];
  endHead?: Point[];
  bounds: VisualBounds;
};

/** The existing line layout, in unzoomed local pixels. Never rewrites saved frames. */
export function getLineGeometry(
  shape: ShapeSpec | undefined,
  width: number,
  height: number,
): LineGeometry {
  const spec = resolveShape(shape);
  width = positive(width, 260);
  height = positive(height, 40);
  const startArrow = spec.lineStart === "arrow" && spec.strokeWidth > 0;
  const endArrow = spec.lineEnd === "arrow" && spec.strokeWidth > 0;
  const desiredHead = Math.min(
    Math.max(8, spec.strokeWidth * 4),
    Math.min(width, height) * 0.35,
  );
  const padding = Math.min(
    spec.strokeWidth / 2 +
      1 +
      (startArrow || endArrow ? desiredHead * 0.45 : 0),
    width / 3,
    height / 3,
  );
  let start: Point;
  let end: Point;
  if (spec.lineDirection === "vertical") {
    start = { x: width / 2, y: padding };
    end = { x: width / 2, y: height - padding };
  } else if (spec.lineDirection === "diagonal-down") {
    start = { x: padding, y: padding };
    end = { x: width - padding, y: height - padding };
  } else if (spec.lineDirection === "diagonal-up") {
    start = { x: padding, y: height - padding };
    end = { x: width - padding, y: padding };
  } else {
    start = { x: padding, y: height / 2 };
    end = { x: width - padding, y: height / 2 };
  }
  const headLength = Math.min(
    desiredHead,
    Math.hypot(end.x - start.x, end.y - start.y) /
      (startArrow && endArrow ? 3 : 2),
  );
  const distance = Math.hypot(end.x - start.x, end.y - start.y) || 1;
  const dx = (end.x - start.x) / distance;
  const dy = (end.y - start.y) / distance;
  // Preserve pointed heads: the shaft ends at their bases, never at their tips.
  const shaftStart = startArrow
    ? { x: start.x + dx * headLength, y: start.y + dy * headLength }
    : start;
  const shaftEnd = endArrow
    ? { x: end.x - dx * headLength, y: end.y - dy * headLength }
    : end;
  const startHead = startArrow
    ? arrowPoints(start, end, headLength)
    : undefined;
  const endHead = endArrow ? arrowPoints(end, start, headLength) : undefined;
  return {
    start,
    end,
    shaftStart,
    shaftEnd,
    startHead,
    endHead,
    bounds: unionBounds([
      shaftBounds(shaftStart, shaftEnd, spec.strokeWidth, spec.strokeStyle),
      ...[startHead, endHead].flatMap((head) =>
        head ? [pointBounds(head)] : [],
      ),
    ]),
  };
}

/** Tight world bounds of painted geometry. Hit targets and control handles are excluded. */
export function getNodeVisualBounds(node: BoardNode): VisualBounds {
  const width = positive(node.width, 480);
  const height = positive(node.height, 300);
  const { x, y } = node.position;
  const center = { x: x + width / 2, y: y + height / 2 };
  if (node.data.kind !== "shape") {
    const angle = getNodeRotation(node) % 180;
    if (!angle) return { x, y, right: x + width, bottom: y + height };
    const radians = (angle * Math.PI) / 180;
    const cosine = angle === 90 ? 0 : Math.abs(Math.cos(radians));
    const sine = Math.sin(radians);
    const extentX = (width * cosine + height * sine) / 2;
    const extentY = (width * sine + height * cosine) / 2;
    return {
      x: center.x - extentX,
      y: center.y - extentY,
      right: center.x + extentX,
      bottom: center.y + extentY,
    };
  }
  const spec = resolveShape(node.data.shape);
  const transform = (point: Point) =>
    rotatePoint({ x: x + point.x, y: y + point.y }, center, spec.rotation);
  if (spec.type === "line") {
    const line = getLineGeometry(spec, width, height);
    return unionBounds([
      shaftBounds(
        line.shaftStart,
        line.shaftEnd,
        spec.strokeWidth,
        spec.strokeStyle,
        transform,
      ),
      ...[line.startHead, line.endHead].flatMap((head) =>
        head ? [pointBounds(head.map(transform))] : [],
      ),
    ]);
  }

  const radius = spec.strokeWidth / 2;
  const innerWidth = Math.max(0, width - spec.strokeWidth);
  const innerHeight = Math.max(0, height - spec.strokeWidth);
  const polygon = SHAPE_POLYGON_POINTS[spec.type];
  if (polygon)
    return pointBounds(
      polygon.map((point) =>
        transform({
          x: radius + (point.x * innerWidth) / 100,
          y: radius + (point.y * innerHeight) / 100,
        }),
      ),
      radius,
    );

  const radians = (spec.rotation * Math.PI) / 180;
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  if (spec.type === "ellipse") {
    const extentX = Math.hypot(innerWidth * cosine, innerHeight * sine) / 2 + radius;
    const extentY = Math.hypot(innerWidth * sine, innerHeight * cosine) / 2 + radius;
    return {
      x: center.x - extentX,
      y: center.y - extentY,
      right: center.x + extentX,
      bottom: center.y + extentY,
    };
  }
  if (!spec.rotation || spec.rotation === 360)
    return { x, y, right: x + width, bottom: y + height };

  const curve = SHAPE_CURVES[spec.type];
  if (curve)
    return curveBounds(curve.outline, (u, v) => transform({
      x: radius + u * innerWidth / 100,
      y: radius + v * innerHeight / 100,
    }), radius);

  const corners = rectangleCornerRadii(width, height, spec.cornerRadius);
  // Each world axis points into one local quadrant. Project that arc's center
  // and add its outer radius. Opposite arcs can have different radii.
  const extent = (horizontal: number, vertical: number) => {
    const corner = vertical < 0
      ? (horizontal < 0 ? corners.topLeft : corners.topRight)
      : (horizontal < 0 ? corners.bottomLeft : corners.bottomRight);
    return (
      (width / 2 - corner) * Math.abs(horizontal) +
      (height / 2 - corner) * Math.abs(vertical) +
      corner
    );
  };
  return {
    x: center.x - extent(-cosine, sine),
    y: center.y - extent(-sine, -cosine),
    right: center.x + extent(cosine, -sine),
    bottom: center.y + extent(sine, cosine),
  };
}

/** Nominal path endpoints in board coordinates. Dashes and dots can end earlier. */
export function getNodeLineEndpoints(node: BoardNode) {
  if (node.data.kind !== "shape" || node.data.shape?.type !== "line")
    return undefined;
  const spec = resolveShape(node.data.shape);
  const width = positive(node.width, 480);
  const height = positive(node.height, 300);
  const { x, y } = node.position;
  const center = { x: x + width / 2, y: y + height / 2 };
  const line = getLineGeometry(spec, width, height);
  const world = (point: Point) =>
    rotatePoint({ x: point.x + x, y: point.y + y }, center, spec.rotation);
  return {
    start: world(line.start),
    end: world(line.end),
    startArrow: !!line.startHead,
    endArrow: !!line.endHead,
  };
}
