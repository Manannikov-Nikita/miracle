import { expect, it } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import { convertShapeToConnector, shapeConnector } from "../src/client/board/shape-connector";
import { toBoardFlow } from "../src/client/board/edge-flow";
import { getNodeLineEndpoints } from "../src/shared/board-geometry";
import { boardDocumentSchema } from "../src/shared/board-schema";
import type { BoardDocument, BoardNode } from "../src/shared/types";

const center = { x: 400, y: 200 };
const arrow = createToolNode({ kind: "shape", shape: "arrow" }, center, { id: "arrow" });
const document: BoardDocument = { schemaVersion: 1, nodes: [arrow], edges: [] };

it("places a free connector at the dragged preview tips without storing anchor nodes", () => {
  const preview = createToolNode({ kind: "shape", shape: "connector" }, center, { id: "edge" });
  const edge = shapeConnector(preview, preview.id, "insert");
  const line = getNodeLineEndpoints(preview)!;
  expect(edge).toMatchObject({
    sourcePoint: line.start, targetPoint: line.end,
    appearance: { path: "smoothstep", startArrow: false, endArrow: true },
  });
  const saved = boardDocumentSchema.parse({ ...document, nodes: [], edges: [edge] });
  expect(saved.nodes).toEqual([]);
  const rendered = toBoardFlow(saved, new Set());
  expect(rendered.nodes.map((node) => node.type)).toEqual(["edge-anchor", "edge-anchor"]);
  expect(rendered.edges[0].edge).toEqual(edge);
});

it("preserves text and orientation when converting a filled arrow on a slide", () => {
  const rotated: BoardNode = {
    ...arrow,
    slideId: "slide",
    data: {
      ...arrow.data, text: "Рост",
      shape: { type: "arrow", rotation: 90, stroke: "#123456", strokeStyle: "dotted" },
    },
  };
  const result = convertShapeToConnector({ ...document, nodes: [rotated] }, rotated, "edge");
  expect(result.nodes).toEqual([]);
  expect(result.edges[0]).toMatchObject({
    slideId: "slide", label: "Рост",
    sourcePoint: { x: center.x, y: center.y - arrow.width / 2 },
    targetPoint: { x: center.x, y: center.y + arrow.width / 2 },
    appearance: { color: "#123456", line: "dotted", endArrow: true, path: "straight" },
  });
  expect(rotated.data.shape?.type).toBe("arrow");
});

it("keeps both tips of a rotated, double-ended line", () => {
  const node: BoardNode = {
    ...arrow,
    data: {
      ...arrow.data,
      shape: {
        type: "line", lineDirection: "diagonal-up", rotation: 31,
        lineStart: "arrow", lineEnd: "arrow", strokeWidth: 7,
      },
    },
  };
  const { start, end } = getNodeLineEndpoints(node)!;
  expect(shapeConnector(node, "edge", "convert")).toMatchObject({
    sourcePoint: start, targetPoint: end,
    appearance: { width: 3, startArrow: true, endArrow: true },
  });
});

it("rejects conversion that would drop a connection, group or label", () => {
  const connected = { ...document, edges: [{ id: "link", source: arrow.id, targetPoint: center }] };
  expect(() => convertShapeToConnector(connected, arrow, "edge")).toThrow(/отсоедините/);
  expect(() => convertShapeToConnector(document, { ...arrow, groupId: "group" }, "edge")).toThrow(/группы/);
  const long = { ...arrow, data: { ...arrow.data, text: "x".repeat(501) } };
  expect(() => convertShapeToConnector(document, long, "edge")).toThrow(/500/);
  expect(document.nodes).toEqual([arrow]);
});
