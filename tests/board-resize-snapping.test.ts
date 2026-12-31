import { describe, expect, it } from "vitest";
import type { BoardNode } from "../src/shared/types";
import {
  limitTableResize,
  snapResizedNode,
  tableResizeMaximum,
  type ResizeSides,
} from "../src/client/board/resize-snapping";

const slideFrame = { x: 0, y: 0, right: 1600, bottom: 900 };

describe("table resize bounds", () => {
  const start = { x: 100, y: 150, width: 360, height: 220 };

  it("holds the right and bottom edges while clamping two moving edges", () => {
    const raw = { x: 40, y: 60, width: 420, height: 310 };
    const limited = limitTableResize(
      raw,
      start,
      { left: true, top: true },
      { width: 400, height: 280 },
    );
    expect(limited.rectangle).toEqual({ x: 60, y: 90, width: 400, height: 280 });
    expect(limited.snapSides.left).toBeFalsy();
    expect(limited.snapSides.top).toBeFalsy();
  });

  it("preserves an existing oversized width when only the height changes", () => {
    const raw = { ...start, height: 320 };
    const limited = limitTableResize(
      raw,
      start,
      { right: true, bottom: true },
      { width: 300, height: 280 },
    );
    expect(limited.rectangle).toEqual({
      x: 100,
      y: 150,
      width: 360,
      height: 280,
    });
    expect(limited.snapSides.right).toBeFalsy();
  });

  it("continues snapping the height while width is past its cap", () => {
    const raw = { ...start, width: 450, height: 250 };
    const limited = limitTableResize(
      raw,
      start,
      { right: true, bottom: true },
      { width: 400, height: 280 },
    );
    expect(limited.rectangle).toEqual({
      x: 100,
      y: 150,
      width: 400,
      height: 250,
    });
    expect(limited.snapSides.right).toBeFalsy();
    expect(limited.snapSides.bottom).toBe(true);
  });

  it("keeps the active edge at the minimum when the size is unavailable", () => {
    const limited = limitTableResize(
      { ...start, x: 370, width: 90 },
      start,
      { left: true },
      tableResizeMaximum(),
    );
    expect(limited.rectangle).toEqual({
      x: 180,
      y: 150,
      width: 280,
      height: 220,
    });
  });

  it("keeps the bottom edge anchored when the top reaches the last row's minimum", () => {
    const limited = limitTableResize(
      { ...start, y: 190, height: 180 },
      start,
      { top: true },
      tableResizeMaximum(),
      220, 320, 208,
    );
    expect(limited.rectangle).toEqual({ ...start, y: 162, height: 208 });
    expect(limited.snapSides.top).toBeFalsy();
  });

  it("stretches from the visible edge of a short table and caps huge tables", () => {
    const maximum = tableResizeMaximum({ width: 30_000, height: 130 });
    expect(maximum).toEqual({ width: 10_000, height: 10_000 });
    const limited = limitTableResize(
      { ...start, height: start.height + 5 },
      start,
      { top: true },
      maximum,
      130,
    );
    expect(limited.rectangle).toEqual({ ...start, y: 145, height: 135 });
    expect(limited.snapSides.top).toBe(true);
  });
});

describe("slide edge resize snapping", () => {
  it("snaps small shapes while preserving their 40-unit minimum", () => {
    const shape: BoardNode = {
      ...node("shape", 4, 4, 96, 76),
      data: { title: "Shape", kind: "shape", shape: { type: "rectangle" } },
    };
    const result = snapResizedNode(
      [shape],
      shape.id,
      { left: true, top: true },
      1,
      slideFrame,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 0, y: 0 },
      width: 100,
      height: 80,
    });
    const tiny = [
      { ...shape, position: { x: -4, y: -4 }, width: 40, height: 40 },
    ];
    expect(
      snapResizedNode(tiny, shape.id, { left: true, top: true }, 1, slideFrame)
        .nodes,
    ).toBe(tiny);
  });
  it.each<[ResizeSides, BoardNode, BoardNode["position"], number, number]>([
    [{ left: true }, node("a", 4, 123, 396, 300), { x: 0, y: 123 }, 400, 300],
    [
      { right: true },
      node("a", 1200, 123, 396, 300),
      { x: 1200, y: 123 },
      400,
      300,
    ],
    [{ top: true }, node("a", 123, 4, 400, 296), { x: 123, y: 0 }, 400, 300],
    [
      { bottom: true },
      node("a", 123, 600, 400, 296),
      { x: 123, y: 600 },
      400,
      300,
    ],
  ])(
    "snaps active side %o with no sibling blocks",
    (sides, original, position, width, height) => {
      const result = snapResizedNode([original], "a", sides, 1, slideFrame);
      expect(result.nodes[0]).toMatchObject({ position, width, height });
      expect(result.nodes[0].data).toBe(original.data);
      expect(result.guides).toHaveLength(1);
      expect(result.guides[0]).toMatchObject({
        from: 0,
        to: sides.left || sides.right ? 900 : 1600,
      });
    },
  );

  it("snaps corners and respects minimum size", () => {
    const result = snapResizedNode(
      [node("a", 4, 4, 396, 296)],
      "a",
      { left: true, top: true },
      1,
      slideFrame,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 0, y: 0 },
      width: 400,
      height: 300,
    });
    expect(result.guides).toHaveLength(2);
    const tiny = [node("a", -4, 100, 40, 300)];
    expect(
      snapResizedNode(tiny, "a", { left: true }, 1, slideFrame).nodes,
    ).toBe(tiny);
  });

  it("uses zoom-aware distance without clamping or affecting ordinary boards", () => {
    const nodes = [node("a", 1200, 123, 389, 300)];
    expect(
      snapResizedNode(nodes, "a", { right: true }, 0.5, slideFrame).nodes[0]
        .width,
    ).toBe(400);
    expect(
      snapResizedNode(nodes, "a", { right: true }, 1, slideFrame).nodes,
    ).toBe(nodes);
    expect(snapResizedNode(nodes, "a", { right: true }, 0.5).nodes).toBe(nodes);
  });

  it("chooses closer blocks but favors the slide edge on an equal-distance tie", () => {
    const moving = node("a", 1200, 123, 396, 300);
    expect(
      snapResizedNode(
        [moving, node("b", 1595, 600)],
        "a",
        { right: true },
        1,
        slideFrame,
      ).nodes[0].width,
    ).toBe(395);
    const result = snapResizedNode(
      [moving, node("b", 1592, 600)],
      "a",
      { right: true },
      1,
      slideFrame,
    );
    expect(result.nodes[0].width).toBe(400);
    expect(result.guides[0]).toEqual({
      axis: "x",
      coordinate: 1600,
      from: 0,
      to: 900,
    });
  });
});

function node(
  id: string,
  x: number,
  y: number,
  width = 400,
  height = 300,
  kind: BoardNode["data"]["kind"] = "note",
): BoardNode {
  return {
    id,
    type: "artifact",
    position: { x, y },
    width,
    height,
    data: { title: id, kind },
  };
}

describe("board resize snapping", () => {
  it("snaps a card edge to a line arrowhead instead of its empty container", () => {
    const moving = node("a", 400, -100, 400, 212);
    const arrow: BoardNode = {
      ...node("b", 0, 100, 260, 40),
      data: {
        title: "Arrow",
        kind: "shape",
        shape: { type: "line", lineEnd: "arrow" },
      },
    };
    const result = snapResizedNode([moving, arrow], "a", { bottom: true }, 1);
    expect(result.nodes[0].height).toBeCloseTo(216.4);
    expect(result.nodes[0].position).toEqual(moving.position);
    expect(result.nodes[1]).toBe(arrow);
    expect(result.guides).toHaveLength(1);
    expect(result.guides[0].coordinate).toBeCloseTo(116.4);
    expect(result.guides[0].from).toBeCloseTo(-2.4);
    expect(result.guides[0].to).toBe(808);
  });

  it("snaps a resizing card to the world edge of a rotated ellipse", () => {
    const moving = node("a", 0, 500, 556, 300);
    const ellipse: BoardNode = {
      ...node("b", 500, 0, 200, 80),
      data: {
        title: "Ellipse",
        kind: "shape",
        shape: { type: "ellipse", rotation: 90, strokeWidth: 0 },
      },
    };
    const result = snapResizedNode([moving, ellipse], "a", { right: true }, 1);
    expect(result.nodes[0].width).toBeCloseTo(560);
    expect(result.nodes[0].position).toEqual(moving.position);
    expect(result.guides).toHaveLength(1);
    expect(result.guides[0].coordinate).toBeCloseTo(560);
    expect(result.guides[0].from).toBeCloseTo(-68);
    expect(result.guides[0].to).toBe(808);
  });

  it.each<
    [ResizeSides, BoardNode, BoardNode, BoardNode["position"], number, number]
  >([
    [
      { left: true },
      node("a", 104, 107, 396, 300),
      node("b", 100, 700),
      { x: 100, y: 107 },
      400,
      300,
    ],
    [
      { right: true },
      node("a", 100, 107, 396, 300),
      node("b", 500, 700),
      { x: 100, y: 107 },
      400,
      300,
    ],
    [
      { top: true },
      node("a", 107, 104, 400, 296),
      node("b", 700, 100),
      { x: 107, y: 100 },
      400,
      300,
    ],
    [
      { bottom: true },
      node("a", 107, 100, 400, 296),
      node("b", 700, 400),
      { x: 107, y: 100 },
      400,
      300,
    ],
  ])(
    "snaps only the active side %o and preserves its opposite anchor",
    (sides, moving, target, position, width, height) => {
      const nodes = [moving, target];
      const before = structuredClone(moving);
      const result = snapResizedNode(nodes, "a", sides, 1);
      expect(result.nodes[0]).toMatchObject({ position, width, height });
      expect(result.nodes[1]).toBe(target);
      expect(result.nodes[0].data).toBe(moving.data);
      expect(moving).toEqual(before);
      expect(result.guides).toHaveLength(1);
    },
  );

  it.each<[ResizeSides, number, number, number, number]>([
    [{ left: true, top: true }, 104, 104, 100, 100],
    [{ right: true, top: true }, 100, 104, 500, 100],
    [{ left: true, bottom: true }, 104, 100, 100, 400],
    [{ right: true, bottom: true }, 100, 100, 500, 400],
  ])(
    "snaps the corner %o while preserving both opposite edges",
    (sides, x, y, targetX, targetY) => {
      const result = snapResizedNode(
        [
          node("a", x, y, 396, 296),
          node("x", targetX, 700),
          node("y", 700, targetY),
        ],
        "a",
        sides,
        1,
      );
      expect(result.nodes[0]).toMatchObject({
        position: { x: 100, y: 100 },
        width: 400,
        height: 300,
      });
      expect(result.guides.map(({ coordinate }) => coordinate)).toEqual([
        targetX,
        targetY,
      ]);
    },
  );

  it("snaps both corner axes to different targets and spans final bounds in guides", () => {
    const moving = node("a", 104, 104, 396, 296);
    const result = snapResizedNode(
      [moving, node("x", 100, 700), node("y", 700, 100)],
      "a",
      { left: true, top: true },
      1,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 100, y: 100 },
      width: 400,
      height: 300,
    });
    expect(result.guides).toEqual([
      { axis: "x", coordinate: 100, from: 92, to: 1008 },
      { axis: "y", coordinate: 100, from: 92, to: 1108 },
    ]);
    expect(moving.position).toEqual({ x: 104, y: 104 });
    expect(moving.width).toBe(396);
  });

  it("snaps active edges to target centers", () => {
    const result = snapResizedNode(
      [node("a", 0, 0, 496, 396), node("b", 300, 250, 400, 300)],
      "a",
      { right: true, bottom: true },
      1,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 0, y: 0 },
      width: 500,
      height: 400,
    });
    expect(
      result.guides.map(({ axis, coordinate }) => [axis, coordinate]),
    ).toEqual([
      ["x", 500],
      ["y", 400],
    ]);
  });

  it.each([
    [2, 3, true],
    [2, 3.01, false],
    [0.5, 12, true],
    [0.5, 12.01, false],
  ])(
    "uses six screen pixels at zoom %s and offset %s",
    (zoom, offset, snaps) => {
      const nodes = [
        node("a", 0, 0, 500 + Number(offset)),
        node("b", 500, 700),
      ];
      const result = snapResizedNode(nodes, "a", { right: true }, Number(zoom));
      expect(result.nodes[0].width).toBe(snaps ? 500 : 500 + Number(offset));
      if (!snaps) expect(result.nodes).toBe(nodes);
    },
  );

  it.each([0, -1, NaN, Infinity])("defaults invalid zoom %s to one", (zoom) => {
    expect(
      snapResizedNode(
        [node("a", 0, 0, 505), node("b", 500, 700)],
        "a",
        { right: true },
        zoom,
      ).nodes[0].width,
    ).toBe(500);
  });

  it.each<[BoardNode["data"]["kind"], number, number]>([
    ["markdown", 240, 140],
    ["note", 40, 40],
    ["result", 280, 180],
  ])(
    "rejects targets below %s minimum size and uses the next legal targets",
    (kind, minWidth, minHeight) => {
      const moving = node("a", 100, 100, minWidth + 1, minHeight + 1, kind);
      const nodes = [
        moving,
        node("illegal-x", 99 + minWidth, 900),
        node("legal-x", 105 + minWidth, 900),
        node("illegal-y", 900, 99 + minHeight),
        node("legal-y", 900, 105 + minHeight),
      ];
      const result = snapResizedNode(
        nodes,
        "a",
        { right: true, bottom: true },
        1,
      );
      expect(result.nodes[0]).toMatchObject({
        position: { x: 100, y: 100 },
        width: minWidth + 5,
        height: minHeight + 5,
      });
    },
  );

  it("allows snapping exactly to minimum dimensions from left and top", () => {
    const result = snapResizedNode(
      [node("a", 96, 96, 44, 44), node("b", 100, 100)],
      "a",
      { left: true, top: true },
      1,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 100, y: 100 },
      width: 40,
      height: 40,
    });
  });

  it("leaves geometry untouched when only illegal targets are nearby", () => {
    const nodes = [node("a", 100, 100, 41, 41), node("b", 139, 139)];
    expect(
      snapResizedNode(nodes, "a", { right: true, bottom: true }, 1),
    ).toEqual({ nodes, guides: [] });
  });

  it("snaps a proportional corner to the closer scale and shows only its guide", () => {
    const result = snapResizedNode(
      [node("a", 104, 104, 396, 297), node("x", 100, 700), node("y", 700, 102)],
      "a", { left: true, top: true, proportional: true }, 1,
    );
    expect(result.nodes[0].height).toBe(299);
    expect(result.nodes[0].width).toBeCloseTo(299 * 4 / 3);
    expect(result.nodes[0].position.x + result.nodes[0].width!).toBeCloseTo(500);
    expect(result.nodes[0].position.y).toBe(102);
    expect(result.guides.map(guide => guide.axis)).toEqual(["y"]);
  });

  it("skips proportional snaps that undershoot the other axis minimum", () => {
    const result = snapResizedNode(
      [node("a", 100, 100, 82, 41), node("illegal", 179, 900), node("legal", 187, 900)],
      "a", { right: true, bottom: true, proportional: true }, 1,
    );
    expect(result.nodes[0]).toMatchObject({ width: 87, height: 43.5 });
    expect(result.guides.map(guide => guide.coordinate)).toEqual([187]);
  });

  it("uses the nearest legal snap independently on each axis of a table", () => {
    const table = node("table", 100, 100, 399, 299, "table");
    const result = snapResizedNode(
      [
        table,
        node("past-right", 500, 900),
        node("inside-right", 495, 900),
        node("past-bottom", 900, 400),
        node("inside-bottom", 900, 395),
      ],
      table.id,
      { right: true, bottom: true },
      1,
      undefined,
      undefined,
      { width: 399, height: 299 },
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 100, y: 100 },
      width: 395,
      height: 295,
    });
    expect(result.guides.map(({ coordinate }) => coordinate)).toEqual([
      495, 395,
    ]);
  });

  it("allows a guide at the exact fit of a table smaller than its default minimum", () => {
    const table = node("table", 100, 100, 190, 130, "table");
    const nodes = [table, node("aligned", 290, 230)];
    const result = snapResizedNode(
      nodes,
      table.id,
      { right: true, bottom: true },
      1,
      undefined,
      undefined,
      tableResizeMaximum({ width: 190, height: 130 }),
      130,
    );
    expect(result.nodes).toBe(nodes);
    expect(result.guides.map(({ coordinate }) => coordinate)).toEqual([
      290, 230,
    ]);
  });

  it("skips a closer guide that would crop an unscrollable table's last row", () => {
    const table = node("table", 100, 100, 400, 301, "table");
    const result = snapResizedNode(
      [table, node("too-short", 900, 399), node("fits", 900, 405)],
      table.id,
      { bottom: true },
      1,
      undefined,
      undefined,
      tableResizeMaximum(),
      350, 320, 300,
    );
    expect(result.nodes[0].height).toBe(305);
    expect(result.guides.map(guide => guide.coordinate)).toEqual([405]);
  });

  it("uses only the active edge rather than the node center or fixed opposite edge", () => {
    const nodes = [
      node("a", 100, 100, 400, 300),
      node("b", 103, 103, 20, 20),
      node("c", 293, 243, 20, 20),
    ];
    expect(
      snapResizedNode(nodes, "a", { right: true, bottom: true }, 1),
    ).toEqual({ nodes, guides: [] });
  });

  it("breaks nearest ties by coordinate and target id independently of node order", () => {
    const moving = node("a", 0, 0, 500);
    const targets = [
      node("z", 504, 900),
      node("b", 496, 700),
      node("c", 496, 500),
    ];
    const first = snapResizedNode(
      [moving, ...targets],
      "a",
      { right: true },
      1,
    );
    const second = snapResizedNode(
      [moving, ...targets.toReversed()],
      "a",
      { right: true },
      1,
    );
    expect(first.nodes[0].width).toBe(496);
    expect(first.guides).toEqual([
      { axis: "x", coordinate: 496, from: -8, to: 1008 },
    ]);
    expect(second.guides).toEqual(first.guides);
  });

  it("keeps array identity when aligned while displaying the active guide", () => {
    const nodes = [node("a", 0, 0, 500), node("b", 500, 700)];
    const result = snapResizedNode(nodes, "a", { right: true }, 1);
    expect(result.nodes).toBe(nodes);
    expect(result.guides).toHaveLength(1);
  });

  it("uses the same 480 by 300 fallback dimensions as movement snapping", () => {
    const {
      width: _width,
      height: _height,
      ...unsizedTarget
    } = node("b", 300, 250);
    const {
      width: _movingWidth,
      height: _movingHeight,
      ...unsizedMoving
    } = node("a", 64, 104);
    const result = snapResizedNode(
      [unsizedMoving, unsizedTarget],
      "a",
      { right: true, bottom: true },
      1,
    );
    expect(result.nodes[0]).toMatchObject({
      position: { x: 64, y: 104 },
      width: 476,
      height: 296,
    });
  });

  it("does not snap to itself, missing nodes, inactive sides, or distant candidates", () => {
    const self = [node("a", 0, 0)];
    const nodes = [...self, node("b", 900, 900)];
    for (const result of [
      snapResizedNode(self, "a", { right: true }, 1),
      snapResizedNode(nodes, "missing", { right: true }, 1),
      snapResizedNode(nodes, "a", {}, 1),
      snapResizedNode(nodes, "a", { right: true }, 1),
    ]) {
      expect(result.guides).toEqual([]);
      expect(result.nodes).toBe(result.nodes.length === 1 ? self : nodes);
    }
  });
});
