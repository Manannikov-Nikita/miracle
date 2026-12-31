import { describe, expect, it } from "vitest";
import { createToolNode, type ShapeTool } from "../src/client/board/canvas-tools";
import { drawShape } from "../src/client/board/draw-shape";
import { shapeConnector } from "../src/client/board/shape-connector";
import { getNodeLineEndpoints, type Point } from "../src/shared/board-geometry";
import { boardDocumentSchema } from "../src/shared/board-schema";

const start = { x: 110.5, y: 205.25 };
const template = (shape: ShapeTool) =>
  createToolNode({ kind: "shape", shape }, { x: 0, y: 0 }, { id: "shape" });

function expectPoint(actual: Point, expected: Point) {
  expect(actual.x).toBeCloseTo(expected.x, 7);
  expect(actual.y).toBeCloseTo(expected.y, 7);
}

describe("drawing a shape between two board points", () => {
  it.each([
    [170, 55],
    [170, -55],
    [-170, 55],
    [-170, -55],
  ])("anchors the opposite corners for a drag of %i, %i", (dx, dy) => {
    const source = { ...template("rectangle"), slideId: "slide" };
    const before = structuredClone(source);
    const node = drawShape(source, start, { x: start.x + dx, y: start.y + dy });
    expect(node).toEqual({
      ...source,
      width: 170,
      height: 55,
      position: { x: start.x + Math.min(dx, 0), y: start.y + Math.min(dy, 0) },
    });
    expect(source).toEqual(before);
  });

  it("keeps the initial corner when Shift constrains the longer axis to a square", () => {
    const end = { x: start.x - 55, y: start.y + 120 };
    expect(drawShape(template("ellipse"), start, end, true)).toMatchObject({
      position: { x: start.x - 120, y: start.y },
      width: 120,
      height: 120,
    });
  });

  it("clamps each dimension independently while drawing backwards", () => {
    expect(drawShape(template("triangle"), start, { x: start.x - 1, y: -20000 })).toMatchObject({
      position: { x: start.x - 40, y: start.y - 10000 },
      width: 40,
      height: 10000,
    });
  });

  it("draws a free frame from its starting corner without adding shape metadata", () => {
    const source = createToolNode({ kind: "frame" }, start, { id: "frame" });
    const frame = drawShape(source, start, { x: start.x - 320, y: start.y + 12 });
    expect(frame).toEqual({
      ...source,
      position: { x: start.x - 320, y: start.y },
      width: 320,
      height: 40,
    });
    expect(frame.data.frame).toMatchObject({ layout: "free", childIds: [] });
    expect(frame.data.shape).toBeUndefined();
    expect(boardDocumentSchema.safeParse({ schemaVersion: 1, nodes: [frame], edges: [] }).success).toBe(true);
  });

  it.each([
    { x: 415.75, y: start.y },
    { x: start.x, y: -134.6 },
    { x: -110.9, y: 18.45 },
    { x: -320, y: 405 },
  ])("puts both visible tips at the requested points for a line ending at %o", (end) => {
    const source = template("line");
    const node = drawShape(source, start, end);
    const line = getNodeLineEndpoints(node)!;
    expectPoint(line.start, start);
    expectPoint(line.end, end);
    expect(source.data.shape).toEqual({ type: "line" });
    expect(boardDocumentSchema.safeParse({ schemaVersion: 1, nodes: [node], edges: [] }).success).toBe(true);
  });

  it("includes the inset of a thick connector and preserves its backwards direction", () => {
    const source = template("connector");
    source.data.shape!.strokeWidth = 12;
    const end = { x: -500, y: 0 };
    const node = drawShape(source, start, end);
    const edge = shapeConnector(node, node.id, "insert");
    expectPoint(edge.sourcePoint!, start);
    expectPoint(edge.targetPoint!, end);
    expect(edge.appearance).toMatchObject({ startArrow: false, endArrow: true });
    expect(node.data.shape?.strokeWidth).toBe(12);
  });

  it("snaps a reverse drag to 15 degrees without shifting its start or changing length", () => {
    const end = { x: start.x - 200, y: start.y - 80 };
    const node = drawShape(template("connector"), start, end, true);
    expect(node.data.shape?.rotation).toBe(195);
    const tips = getNodeLineEndpoints(node)!;
    expectPoint(tips.start, start);
    expect(Math.hypot(tips.end.x - start.x, tips.end.y - start.y)).toBeCloseTo(Math.hypot(200, 80), 7);
  });

  it.each([[0, 40], [-1, 40], [25000, 10000]])(
    "keeps the first tip fixed for a clamped horizontal line of length %i",
    (dx, width) => {
      const end = { x: start.x + dx, y: start.y };
      const node = drawShape(template("line"), start, end);
      expect(node).toMatchObject({ width, height: 40 });
      const tips = getNodeLineEndpoints(node)!;
      expectPoint(tips.start, start);
      expectPoint(tips.end, { x: start.x + (dx < 0 ? -1 : 1) * (width - 4), y: start.y });
    },
  );
});
