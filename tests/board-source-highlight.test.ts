import { expect, it } from "vitest";
import {
  relatedSourceNodeIds,
  withSourceHighlight,
  type BoardCanvasNode,
} from "../src/client/board/edge-flow";

// Resolved cards can display the same snapshot without belonging to the
// same source. Only an explicit link establishes the relationship.
function card(
  id: string,
  linkedTableId?: string,
  selected = false,
  view: "table" | "chart" = linkedTableId ? "chart" : "table",
): BoardCanvasNode {
  return {
    id,
    type: "artifact",
    position: { x: 0, y: 0 },
    selected,
    data: {
      kind: "result",
      title: id,
      view,
      resultSetId: "shared-snapshot",
      linkedTableId,
    },
  };
}

it("preserves the identity of stationary highlighted cards across drag frames", () => {
  const node = { ...card("chart", "sales"), className: "custom" };
  const highlighted = withSourceHighlight(node);
  expect(withSourceHighlight(node)).toBe(highlighted);
  expect(highlighted.className).toBe("custom board-source-related");
  expect(node.className).toBe("custom");
  expect(withSourceHighlight({ ...node, position: { x: 20, y: 30 } }).position.x).toBe(20);
});

it("highlights every linked chart when its table is selected, regardless of node order", () => {
  const nodes = [
    card("first", "sales"),
    card("sales", undefined, true),
    card("second", "sales"),
    card("other"),
    card("third", "other"),
  ];
  const before = structuredClone(nodes);
  expect(relatedSourceNodeIds(nodes)).toEqual(new Set(["first", "second"]));
  expect(nodes).toEqual(before);
});

it("highlights the source and sibling charts, excluding the selected chart and detached copies", () => {
  const nodes: BoardCanvasNode[] = [
    card("sales"),
    card("first", "sales", true),
    card("second", "sales"),
    card("copy", undefined, false, "chart"),
  ];
  expect(relatedSourceNodeIds(nodes)).toEqual(new Set(["sales", "second"]));
});

it("combines selected families without replacing the ordinary selection", () => {
  const nodes = [
    card("sales", undefined, true),
    card("first", "sales", true),
    card("second", "sales"),
    card("returns"),
    card("third", "returns", true),
    card("fourth", "returns"),
  ];
  expect(relatedSourceNodeIds(nodes)).toEqual(new Set(["second", "returns", "fourth"]));
});

it("links visible siblings even when their hidden source was omitted from the canvas", () => {
  const charts = [
    card("first", "sales", true),
    card("second", "sales"),
    { ...card("third", "sales"), hidden: true },
  ];
  const source: BoardCanvasNode = {
    id: "sales",
    type: "artifact",
    position: { x: 0, y: 0 },
    data: { kind: "table", title: "Sales", sourceOnly: true },
  };
  expect(relatedSourceNodeIds([source, ...charts])).toEqual(new Set(["second"]));
  expect(relatedSourceNodeIds(charts)).toEqual(new Set(["second"]));
});

it("clears highlights with the selection and ignores unrelated objects and edge anchors", () => {
  const nodes = [card("sales"), card("first", "sales")];
  expect(relatedSourceNodeIds(nodes)).toEqual(new Set());
  expect(relatedSourceNodeIds([
    ...nodes,
    card("other", undefined, true),
    { id: "anchor", type: "edge-anchor", position: { x: 0, y: 0 }, data: {}, hidden: true },
    { id: "note", type: "artifact", position: { x: 0, y: 0 }, data: { kind: "note", title: "Note" }, selected: true },
  ])).toEqual(new Set());
});
