// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { snapBoardNodes } from "../src/client/board/alignment";
import { applyBoardNodeChanges, toArtifactFlowNode } from "../src/client/board/flow-nodes";
import { slideGridSettings } from "../src/client/board/presentation-grid";
import { snapResizedNode } from "../src/client/board/resize-snapping";
import type { BoardNode } from "../src/shared/types";

const table: BoardNode = {
  id: "table",
  type: "artifact",
  position: { x: 100, y: 100 },
  width: 400,
  height: 200,
  data: { kind: "table", title: "", view: "table" },
};

function text(x: number, y: number, rotation = 0): BoardNode {
  return {
    id: "text",
    type: "artifact",
    position: { x, y },
    width: 160,
    height: 80,
    data: {
      kind: "text",
      title: "",
      text: "Текст",
      rotation,
      textStyle: {
        sizing: "fixed",
        padding: { left: 18, right: 3, top: 9, bottom: 1 },
      },
    },
  };
}

it("keeps the selection frame and its handles on the same edges as the text container", () => {
  const style = document.createElement("style");
  style.textContent = readFileSync("src/client/board/text-block.css", "utf8");
  const node = document.createElement("div");
  node.className = "board-artifact board-artifact-text";
  node.innerHTML = '<div class="react-flow__resize-control board-resize-line left top"></div>';
  document.head.append(style);
  document.body.append(node);
  try {
    expect(getComputedStyle(node).getPropertyValue("--board-resize-inset")).toBe("");
    const handle = getComputedStyle(node.firstElementChild!);
    expect(handle.marginLeft).toMatch(/^0(px)?$/);
    expect(handle.marginTop).toMatch(/^0(px)?$/);
  } finally {
    node.remove();
    style.remove();
  }
});

it.each([0.5, 1, 2])("aligns the padded frame with the table corner at zoom %s", (zoom) => {
  const moving = text(500 + 3 / zoom, 300 - 2 / zoom);
  const result = snapBoardNodes([moving, table], new Set(["text"]), zoom);
  expect(result.nodes[0].position).toEqual({ x: 500, y: 300 });
  expect(result.nodes[0].data).toBe(moving.data);
  expect(result.guides).toEqual([
    expect.objectContaining({ axis: "x", coordinate: 500 }),
    expect.objectContaining({ axis: "y", coordinate: 300 }),
  ]);
});

it("resizes the text frame to both table guides without moving the opposite corner", () => {
  const moving = text(503, 298);
  const result = snapResizedNode([moving, table], "text", { left: true, top: true }, 1);
  expect(result.nodes[0]).toMatchObject({
    position: { x: 500, y: 300 },
    width: 163,
    height: 78,
  });
  expect(result.nodes[0].data).toBe(moving.data);
  expect(result.guides.map((guide) => guide.coordinate)).toEqual([500, 300]);
});

it("snaps a rotated text frame only while the grid is visible, regardless of legacy snap", () => {
  // The 160×80 frame becomes 80×160 around the same center, shifting its origin by (40, -40).
  const original = { ...text(200, 200, 90), slideId: "slide" };
  // With the 78 px grid the two edges of the rotated 160 px box compete
  // when its top is at 58. At 59 only the top is inside the snap radius.
  const [moving] = applyBoardNodeChanges(
    [{ type: "position", id: original.id, position: { x: 102, y: 59 }, dragging: true }],
    [original],
  );
  const grid = { ...slideGridSettings(), visible: true, snap: false, marginX: 100, marginY: 60 };
  const result = snapBoardNodes([moving], new Set(["text"]), 1, undefined, grid);
  expect(result.nodes[0].position.x).toBeCloseTo(60);
  expect(result.nodes[0].position.y).toBeCloseTo(100);
  expect(result.nodes[0].data).toBe(moving.data);
  const frame = toArtifactFlowNode(result.nodes[0], original.id);
  expect(frame.position.x).toBeCloseTo(100);
  expect(frame.position.y).toBeCloseTo(60);
  expect(result.guides.map((guide) => guide.coordinate)).toEqual([100, 60]);

  const hidden = { ...grid, visible: false, snap: true };
  const free = snapBoardNodes([moving], new Set(["text"]), 1, undefined, hidden);
  expect(free.nodes[0].position).toEqual(moving.position);
  expect(free.guides).toEqual([]);
});
