import { expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { DRAWING_POINT_LIMIT, drawingBrushes, drawingSchema, type DrawingPoint } from "../src/shared/drawing";
import { appendSample, drawingNode, erasesStroke, nibPath, smoothPath, strokePaths } from "../src/client/board/drawing-geometry";

const style = { brush: "pen", size: 2, color: "#93c9fe" } as const;

it.each(drawingBrushes)("persists %s strokes with local coordinates and pressure on boards and slides", brush => {
  const samples: DrawingPoint[] = [[-50, 20, .2], [40, 100, 1], [70, 40, .4]];
  const stroke = drawingNode(samples, { ...style, brush }, "ink");
  expect(stroke.data.drawing.points.map(([x, y, p]) =>
    [x + stroke.position.x, y + stroke.position.y, p])).toEqual(samples);
  const board = { schemaVersion: 1, nodes: [stroke], edges: [] };
  expect(boardDocumentSchema.parse(board).nodes[0]).toMatchObject(stroke);
  const slideNode = drawingNode([[65, 50, .5]], { ...style, brush }, "dot", "a");
  const presentation = boardDocumentSchema.parse({
    ...board, kind: "presentation", nodes: [slideNode],
    slides: [{ id: "a", title: "Слайд", background: "#ffffff" }],
  });
  expect(presentation.nodes[0]).toMatchObject(slideNode);
  expect(smoothPath(slideNode.data.drawing.points)).not.toContain("NaN");
  expect(nibPath(stroke.data.drawing)).toMatch(/^M.*Q.*Z$/);
});

it("reuses exact paths between preview and live cards without reusing a previous pointer sample", () => {
  const samples: DrawingPoint[] = [[1, 2, .3]];
  const dot = drawingNode(samples, style, "ink").data.drawing;
  expect(strokePaths(dot)).toEqual({ line: smoothPath(dot.points) });
  samples.push([20, 10, .7], [30, 50, 1]);
  const stroke = drawingNode(samples, style, "ink").data.drawing;
  const paths = strokePaths(stroke);
  expect(strokePaths(stroke)).toBe(paths);
  expect(paths).toEqual({ line: smoothPath(stroke.points), outline: nibPath(stroke) });
  expect(strokePaths({ ...stroke, brush: "marker" }).outline).toBeUndefined();
  expect(strokePaths({ ...stroke, size: 3 }).outline).not.toEqual(paths.outline);
});

it("filters subpixel movements and keeps both ends of a long pen gesture", () => {
  const points: DrawingPoint[] = [];
  appendSample(points, { x: 0, y: 0 }, .1, 2);
  appendSample(points, { x: .3, y: 0 }, 1, 2);
  expect(points).toHaveLength(1);
  for (let i = 1; i <= DRAWING_POINT_LIMIT + 10; i++)
    appendSample(points, { x: i, y: i % 5 }, .85, 2);
  expect(points.length).toBeLessThanOrEqual(DRAWING_POINT_LIMIT);
  expect(points[0]).toEqual([0, 0, .1]);
  expect(points.at(-1)?.[0]).toBe(DRAWING_POINT_LIMIT + 10);
  expect(drawingSchema.safeParse(drawingNode(points, style, "long").data.drawing).success).toBe(true);
});

it("erases crossing strokes, but leaves the inside of a loop and adjacent cards alone", () => {
  const loop = drawingNode([[0, 0, 1], [100, 0, 1], [100, 100, 1], [0, 100, 1], [0, 0, 1]], style, "a");
  const center = { x: 50, y: 50 };
  expect(erasesStroke(loop, center, center, 5)).toBe(false);
  expect(erasesStroke(loop, center, { x: 150, y: 50 }, 5)).toBe(true);
  const bigger = { ...loop, width: loop.width * 2, height: loop.height * 2 };
  expect(erasesStroke(bigger, center, { x: 150, y: 50 }, 5)).toBe(false);
  expect(erasesStroke(bigger, center, { x: 300, y: 50 }, 5)).toBe(true);
  expect(erasesStroke({ ...loop, data: { kind: "text", title: "A" } }, center, center, 100)).toBe(false);
});

it("rejects malformed, oversized and out-of-frame samples", () => {
  const { drawing } = drawingNode([[4, 5, 1]], style, "a").data;
  for (const points of [[], [[0, 0, 1.1]], [[drawing.width + 1, 0, .5]], Array(DRAWING_POINT_LIMIT + 1).fill([0, 0, .5])])
    expect(drawingSchema.safeParse({ ...drawing, points }).success).toBe(false);
});
