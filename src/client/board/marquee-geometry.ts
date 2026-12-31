import {
  getLineGeometry, getNodeRotation, SHAPE_CURVES, SHAPE_POLYGON_POINTS,
  type Point, type VisualBounds,
} from "../../shared/board-geometry";
import { rectangleCornerRadii, resolveShape } from "../../shared/shapes";
import type { BoardNode } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";

// React Flow positions shapes by their painted bounds, but rotations and
// shape paths use the original local frame. Tables use their measured size.
export function marqueeNode(node: ArtifactFlowNode): BoardNode {
  const frame = node.data.shapeFrame;
  return {
    id: node.id, type: "artifact", data: node.data, groupId: node.groupId, slideId: node.slideId,
    position: frame ? { x: node.position.x + frame.x, y: node.position.y + frame.y } : node.position,
    width: frame?.width ?? node.measured?.width ?? node.width,
    height: frame?.height ?? node.measured?.height ?? node.height,
  };
}

// Separating axes for a segment and an axis-aligned box. Equality means
// contact, including when the marquee has zero width or height.
function touches(a: Point, b: Point, box: VisualBounds, r: number) {
  const left = box.x - r, top = box.y - r, right = box.right + r, bottom = box.bottom + r;
  if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right ||
      Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) return false;
  const dx = a.x - b.x, dy = a.y - b.y;
  return Math.abs(dx * (top + bottom - 2 * a.y) - dy * (left + right - 2 * a.x))
    <= Math.abs(dx) * (bottom - top) + Math.abs(dy) * (right - left) + 1e-8;
}

type Test = (box: VisualBounds) => boolean;

function contourTest(node: BoardNode): Test {
  const { width: w = 480, height: h = 300 } = node;
  const cx = node.position.x + w / 2, cy = node.position.y + h / 2;
  const rad = getNodeRotation(node) * Math.PI / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const point = (x: number, y: number) => ({
    x: cx + (x - w / 2) * cos - (y - h / 2) * sin,
    y: cy + (x - w / 2) * sin + (y - h / 2) * cos,
  });
  const shape = node.data.kind === "shape" ? resolveShape(node.data.shape) : undefined;
  const type = shape?.type ?? "rectangle";
  if (type === "line") {
    const line = getLineGeometry(shape, w, h);
    const project = (p: Point) => point(p.x, p.y);
    const a = project(line.shaftStart), b = project(line.shaftEnd);
    const heads = [line.startHead, line.endHead].flatMap(head => head ? [head.map(project)] : []);
    return box => touches(a, b, box, (shape?.strokeWidth ?? 0) / 2) ||
      heads.some(head => crosses(head, box));
  }
  if (type === "ellipse") {
    // In the ellipse's unit circle, test the nearest point of each side.
    const unit = (x: number, y: number) => ({
      x: 2 * ((x - cx) * cos + (y - cy) * sin) / w,
      y: 2 * ((y - cy) * cos - (x - cx) * sin) / h,
    });
    return ({ x, y, right, bottom }) => {
      const corners = [unit(x, y), unit(right, y), unit(right, bottom), unit(x, bottom)];
      if (corners.every(p => p.x * p.x + p.y * p.y < 1)) return false;
      if (x <= cx && cx <= right && y <= cy && cy <= bottom) return true;
      return corners.some((a, i) => {
        const b = corners[(i + 1) % 4];
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, -(a.x * dx + a.y * dy) / (dx * dx + dy * dy || 1)));
        return (a.x + t * dx) ** 2 + (a.y + t * dy) ** 2 <= 1 + 1e-10;
      });
    };
  }

  // Flatten only curved sections, once per immutable projected node. Keep
  // disconnected contours separate (e.g. the head and body of a person).
  const paths: Point[][] = [];
  const project = (x: number, y: number) => point(x * w / 100, y * h / 100);
  const polygon = SHAPE_POLYGON_POINTS[type], curve = SHAPE_CURVES[type];
  if (polygon) paths.push(polygon.map(p => project(p.x, p.y)));
  else if (curve) {
    let path: Point[] = [];
    for (const c of curve.outline) {
      if (c[0] === "Z") continue;
      if (c[0] === "M") paths.push(path = []);
      if (c[0] !== "C") {
        path.push(project(c[1], c[2]));
        continue;
      }
      const a = path[path.length - 1], b = project(c[1], c[2]), d = project(c[3], c[4]), e = project(c[5], c[6]);
      for (let i = 1; i <= 16; i++) {
        const t = i / 16, s = 1 - t;
        const at = (axis: "x" | "y") => s ** 3 * a[axis] + 3 * s * t * (s * b[axis] + t * d[axis]) + t ** 3 * e[axis];
        path.push({ x: at("x"), y: at("y") });
      }
    }
  } else {
    const path: Point[] = [];
    const corner = (x: number, y: number, radius: number, quadrant: number) => {
      if (!radius) return path.push(point(x, y));
      for (let i = 0; i <= 12; i++) {
        const angle = (quadrant + i / 12) * Math.PI / 2;
        path.push(point(x + radius * Math.cos(angle), y + radius * Math.sin(angle)));
      }
    };
    const r = rectangleCornerRadii(w, h, shape?.cornerRadius ?? 0);
    corner(r.topLeft, r.topLeft, r.topLeft, 2);
    corner(w - r.topRight, r.topRight, r.topRight, 3);
    corner(w - r.bottomRight, h - r.bottomRight, r.bottomRight, 0);
    corner(r.bottomLeft, h - r.bottomLeft, r.bottomLeft, 1);
    paths.push(path);
  }
  return box => paths.some(path => crosses(path, box));
}

function crosses(path: Point[], box: VisualBounds) {
  return path.some((p, i) => touches(p, path[(i + 1) % path.length], box, 0));
}

const tests = new WeakMap<ArtifactFlowNode, Test>();
export function touchesContour(node: ArtifactFlowNode, box: VisualBounds) {
  let test = tests.get(node);
  if (!test) {
    test = contourTest(marqueeNode(node));
    tests.set(node, test);
  }
  return test(box);
}
