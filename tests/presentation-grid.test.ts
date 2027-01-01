import { describe, expect, it } from "vitest";
import { getNodeVisualBounds } from "../src/shared/board-geometry";
import { boardDocumentSchema } from "../src/shared/board-schema";
import {
  DEFAULT_PRESENTATION_GRID,
  emptyPresentationDocument,
  presentationGridLines,
} from "../src/shared/presentation";
import type { Board, BoardNode, PresentationGrid } from "../src/shared/types";
import {
  snapResizedNode,
  type ResizeSides,
} from "../src/client/board/resize-snapping";
import { snapBoardNodes } from "../src/client/board/alignment";
import {
  createBoardFragment,
  pasteBoardFragment,
} from "../src/client/board/clipboard";
import { placePresentationNodes } from "../src/client/board/presentation-grid";
import {
  addPresentationSlide,
  duplicatePresentationSlide,
} from "../src/client/board/presentation-model";

const grid: PresentationGrid = {
  columns: 4,
  marginX: 100,
  marginY: 60,
  gutter: 20,
  rowStep: 40,
  visible: true,
  snap: true,
};
const legacyGrid = { ...grid, snap: false };
const slideFrame = { x: 0, y: 0, right: 1600, bottom: 900 };
const block = (id: string, x: number, y: number): BoardNode => ({
  id,
  type: "artifact",
  position: { x, y },
  width: 111,
  height: 91,
  data: { kind: "note", title: id },
});

describe("presentation layout grid", () => {
  it("divides the legacy 1600 × 900 content area into 80 cells with even rows", () => {
    const { columns, y } = presentationGridLines(DEFAULT_PRESENTATION_GRID);
    expect(columns).toHaveLength(8);
    expect(y).toHaveLength(11);
    expect(y[5]).toBe(450);
    expect(y.slice(1).every((line, index) => line - y[index] === 78)).toBe(true);
  });

  it("uses the current slide dimensions for the grid and center guides", () => {
    const slide = emptyPresentationDocument().slides![0];
    const { frame, columns } = presentationGridLines(slide.grid!, slide);
    expect(frame).toEqual({ x: 80, y: 60, right: 1200, bottom: 660 });
    expect(columns.at(-1)?.end).toBe(1200);
    const area = { x: 0, y: 0, right: slide.width!, bottom: slide.height! };
    const moved = snapBoardNodes([block("a", 584, 314)], new Set(["a"]), 1, area, grid);
    expect(moved.nodes[0].position).toEqual({ x: 584.5, y: 314.5 });
    expect(moved.guides).toEqual([
      { kind: "slide-center", axis: "x", coordinate: 640, from: 0, to: 720 },
      { kind: "slide-center", axis: "y", coordinate: 360, from: 0, to: 1280 },
    ]);
  });

  it("ignores hidden grid lines during movement, resize and insertion even with legacy snap enabled", () => {
    const hidden = { ...grid, visible: false };
    const nodes = [block("a", 103, 62)];
    const ids = new Set(["a"]);
    expect(snapBoardNodes(nodes, ids, 1, slideFrame, hidden)).toEqual({ nodes, guides: [] });
    expect(snapResizedNode(nodes, "a", { left: true, top: true }, 1, slideFrame, hidden))
      .toEqual({ nodes, guides: [] });
    expect(placePresentationNodes(nodes, hidden)).toBe(nodes);
    expect(placePresentationNodes(nodes, { ...hidden, visible: true })[0].position)
      .toEqual({ x: 100, y: 60 });
  });

  it("centers a group on the slide independently of the grid and preserves offsets", () => {
    const nodes = [block("a", 648, 352), block("b", 848, 462)];
    const ids = new Set(["a", "b"]);
    for (const settings of [undefined, grid, { ...grid, visible: false }, legacyGrid]) {
      const { nodes: moved, guides } = snapBoardNodes(nodes, ids, 1, slideFrame, settings);
      expect(moved.map(node => node.position)).toEqual([
        { x: 644.5, y: 349.5 },
        { x: 844.5, y: 459.5 },
      ]);
      expect(guides).toEqual([
        { kind: "slide-center", axis: "x", coordinate: 800, from: 0, to: 900 },
        { kind: "slide-center", axis: "y", coordinate: 450, from: 0, to: 1600 },
      ]);
    }
    expect(snapBoardNodes(nodes, ids, 1).nodes).toBe(nodes);
  });

  it("prefers the slide center to an exact grid edge within the screen radius only", () => {
    // The top edge matches y=380. The middle of the block is at y=454.
    const nodes = [{ ...block("a", 200, 380), height: 148 }];
    const ids = new Set(["a"]);
    const near = snapBoardNodes(nodes, ids, 1, slideFrame, grid);
    expect(near.nodes[0].position.y).toBe(376);
    expect(near.guides).toEqual([
      { kind: "slide-center", axis: "y", coordinate: 450, from: 0, to: 1600 },
    ]);
    expect(snapBoardNodes(nodes, ids, 2, slideFrame, grid).nodes[0].position.y).toBe(380);
  });

  it("snaps only the dragged corner to the slide center and respects minimum size", () => {
    const node = { ...block("a", 400, 200), width: 398, height: 253 };
    const sides = { right: true, bottom: true };
    const resized = snapResizedNode([node], "a", sides, 1, slideFrame);
    expect(resized.nodes[0]).toMatchObject({ position: node.position, width: 400, height: 250 });
    expect(resized.guides.map(guide => guide.kind)).toEqual(["slide-center", "slide-center"]);
    const small = { ...block("a", 763, 100), width: 40 };
    const limited = snapResizedNode([small], "a", { right: true }, 1, slideFrame);
    expect(limited.nodes[0]).toBe(small);
    expect(limited.guides).toEqual([]);
  });

  it("does not shift an already centered insertion onto a nearby grid line", () => {
    const centered = [block("a", 744.5, 404.5)];
    expect(placePresentationNodes(centered, grid)).toBe(centered);
    expect(placePresentationNodes([block("a", 744.5, 102)], grid)[0].position)
      .toEqual({ x: 744.5, y: 100 });
  });

  it("round-trips optional slide settings and rejects columns that cannot fit", () => {
    const document = emptyPresentationDocument();
    const slide = document.slides![0];
    expect(slide.grid).toEqual({ ...DEFAULT_PRESENTATION_GRID, visible: false, snap: false });
    delete slide.grid;
    expect(boardDocumentSchema.parse(document)).toEqual(document);
    slide.grid = grid;
    expect(boardDocumentSchema.parse(document)).toEqual(document);
    slide.grid = legacyGrid;
    expect(boardDocumentSchema.safeParse(document).success).toBe(true);
    slide.grid = { ...grid, columns: 24, marginX: 760, gutter: 200 };
    expect(boardDocumentSchema.safeParse(document).success).toBe(false);
  });

  it("initializes new slides and duplicates independent settings without moving existing blocks", () => {
    const deck = emptyPresentationDocument();
    const slide = deck.slides![0];
    slide.grid = grid;
    slide.backgroundGradient = { endColor: "#112233", angle: 90 };
    deck.nodes.push({ ...block("block", -300, -20), slideId: slide.id });
    expect(addPresentationSlide(deck).slide.grid).toEqual(
      DEFAULT_PRESENTATION_GRID,
    );
    const duplicate = duplicatePresentationSlide(deck, slide.id);
    expect(duplicate.slide.grid).toEqual(grid);
    expect(duplicate.slide.grid).not.toBe(grid);
    expect(duplicate.slide.backgroundGradient).toEqual(
      slide.backgroundGradient,
    );
    expect(duplicate.document.nodes[1].position).toEqual({ x: -300, y: -20 });
  });

  it("computes the outside margins, column edges and baseline positions", () => {
    const lines = presentationGridLines(grid);
    expect(lines.x).toEqual([100, 435, 455, 790, 810, 1145, 1165, 1500]);
    expect(lines.y.slice(0, 3)).toEqual([60, 100, 140]);
    expect(lines.y.at(-1)).toBe(840);
    expect(presentationGridLines({ ...grid, gutter: 0 }).x).toEqual([
      100, 450, 800, 1150, 1500,
    ]);
  });

  it("snaps only the dragged edges of all eight resize handles at each zoom", () => {
    const handles: ResizeSides[] = [
      { left: true },
      { right: true },
      { top: true },
      { bottom: true },
      { left: true, top: true },
      { right: true, top: true },
      { left: true, bottom: true },
      { right: true, bottom: true },
    ];
    for (const zoom of [0.25, 1, 2]) {
      for (const sides of handles) {
        const offset = 2 / zoom;
        const x = 100 + offset,
          y = 60 + offset;
        const right = 435 - offset,
          bottom = 300 - offset;
        const node = {
          ...block("a", x, y),
          width: right - x,
          height: bottom - y,
        };
        const result = snapResizedNode(
          [node],
          "a",
          sides,
          zoom,
          undefined,
          grid,
        );
        const box = getNodeVisualBounds(result.nodes[0]);
        expect([box.x, box.y, box.right, box.bottom]).toEqual([
          sides.left ? 100 : x,
          sides.top ? 60 : y,
          sides.right ? 435 : right,
          sides.bottom ? 300 : bottom,
        ]);
        expect(result.guides).toHaveLength(Object.keys(sides).length);
        expect(result.guides.every((guide) => guide.kind === "grid")).toBe(
          true,
        );
        expect(
          snapResizedNode([node], "a", sides, zoom, undefined, legacyGrid),
        ).toEqual(result);
      }
    }
  });

  it("translates the group's visual bounds live at the same scaled distance", () => {
    for (const zoom of [0.25, 1, 2]) {
      const x = 100 + 2 / zoom;
      const y = 100 + 2 / zoom;
      const nodes = [block("a", x, y), block("b", x + 153, y + 71)];
      const ids = new Set(["a", "b"]);
      const preview = snapBoardNodes(nodes, ids, zoom, undefined, grid);
      expect(preview.nodes.map(({ position }) => position)).toEqual([
        { x: 100, y: 100 },
        { x: 253, y: 171 },
      ]);
      expect(preview.guides).toEqual([
        { kind: "grid", axis: "x", coordinate: 100, from: 60, to: 840 },
        { kind: "grid", axis: "y", coordinate: 100, from: 100, to: 1500 },
      ]);
      const legacy = snapBoardNodes(nodes, ids, zoom, undefined, legacyGrid);
      expect(legacy).toEqual(preview);
    }
  });

  it("aligns a rotated shape by its visual edge, without changing its angle or group offsets", () => {
    const shape: BoardNode = {
      ...block("shape", 0, 0),
      data: {
        kind: "shape",
        title: "Shape",
        shape: { type: "rectangle", rotation: 30 },
      },
    };
    const box = getNodeVisualBounds(shape);
    shape.position = { x: 101 - box.x, y: 101 - box.y };
    const second = block(
      "second",
      shape.position.x + 123,
      shape.position.y + 321,
    );
    const snapped = snapBoardNodes(
      [shape, second],
      new Set([shape.id, second.id]),
      2,
      undefined,
      grid,
    );
    expect(getNodeVisualBounds(snapped.nodes[0]).x).toBeCloseTo(100);
    expect(getNodeVisualBounds(snapped.nodes[0]).y).toBeCloseTo(100);
    expect(snapped.nodes[0].data.shape?.rotation).toBe(30);
    expect(
      snapped.nodes[1].position.x - snapped.nodes[0].position.x,
    ).toBeCloseTo(123);
    expect(
      snapped.nodes[1].position.y - snapped.nodes[0].position.y,
    ).toBeCloseTo(321);
  });

  it("pulls progressively near the boundary and locks exactly near a guide", () => {
    const sample = (x: number) =>
      snapBoardNodes([block("a", x, 155)], new Set(["a"]), 1, undefined, grid);
    expect(sample(106.01).nodes[0].position.x).toBe(106.01);
    expect(sample(105.99).nodes[0].position.x).toBeCloseTo(105.99, 3);
    const entering = sample(105);
    expect(entering.nodes[0].position.x).toBeGreaterThan(100);
    expect(entering.nodes[0].position.x).toBeLessThan(105);
    expect(entering.guides.map((guide) => guide.axis)).not.toContain("x");
    const locked = sample(103);
    expect(locked.nodes[0].position.x).toBe(100);
    expect(locked.guides).toContainEqual({
      kind: "grid",
      axis: "x",
      coordinate: 100,
      from: 60,
      to: 840,
    });
    expect(sample(94.01).nodes[0].position.x).toBeCloseTo(94.01, 3);
    expect(sample(93.99).nodes[0].position.x).toBe(93.99);
  });

  it("does not jump between overlapping magnets for the group's two edges", () => {
    const sample = (x: number) =>
      snapBoardNodes(
        [{ ...block("a", x, 155), width: 360 }],
        new Set(["a"]),
        1,
        undefined,
        grid,
      );
    expect(sample(431).nodes[0].position.x).toBe(430);
    expect(sample(434).nodes[0].position.x).toBe(435);
    expect(sample(432.49).nodes[0].position.x).toBeCloseTo(432.49);
    expect(sample(432.51).nodes[0].position.x).toBeCloseTo(432.51);
  });

  it("leaves room for free travel when the slide is zoomed far out", () => {
    const nodes = [block("a", 118, 155)];
    expect(
      snapBoardNodes(nodes, new Set(["a"]), 0.03, undefined, grid).nodes,
    ).toBe(nodes);
  });

  it("uses the destination grid to place a pasted group within the slide margins", () => {
    const document = emptyPresentationDocument();
    const slide = document.slides![0];
    slide.grid = grid;
    const board: Board = {
      id: "deck",
      name: "Deck",
      revision: 1,
      updatedAt: "",
      document,
    };
    const source: Board = {
      ...board,
      id: "source",
      document: {
        schemaVersion: 1,
        nodes: [block("a", 0, 0), block("b", 170, 140)],
        edges: [
          { id: "link", source: "a", target: "b", bend: { x: 25, y: -15 } },
        ],
      },
    };
    const fragment = createBoardFragment(
      source,
      "workspace",
      new Set(["a", "b"]),
    )!;
    const result = pasteBoardFragment(fragment, board, { x: 0, y: 0 }, 0, {
      slideId: slide.id,
      placement: "pointer",
    });
    expect(result.document.nodes.map(({ position }) => position)).toEqual([
      { x: 100, y: 60 },
      { x: 270, y: 200 },
    ]);
    expect(result.document.edges).toMatchObject([
      {
        source: result.document.nodes[0].id,
        target: result.document.nodes[1].id,
        slideId: slide.id,
        bend: { x: 25, y: -15 },
      },
    ]);
    const repeated = pasteBoardFragment(
      fragment,
      { ...board, document: result.document },
      {
        x: 0,
        y: 0,
      },
      1,
      { slideId: slide.id },
    );
    expect(repeated.document.nodes[2].position).not.toEqual(
      result.document.nodes[0].position,
    );
    slide.grid = { ...grid, visible: false };
    const free = pasteBoardFragment(fragment, board, { x: 243.5, y: 177.5 }, 0, {
      slideId: slide.id,
      placement: "pointer",
    });
    expect(free.document.nodes.map(({ position }) => position)).toEqual([
      { x: 103, y: 62 },
      { x: 273, y: 202 },
    ]);
  });

  it("moves repeated copies back into the slide at the bottom right margin", () => {
    const document = emptyPresentationDocument();
    const slideId = document.slides![0].id;
    const source = {
      ...block("a", 1100, 560),
      width: 100,
      height: 100,
      slideId,
    };
    document.nodes.push(source);
    const board: Board = {
      id: "deck",
      name: "Deck",
      revision: 1,
      updatedAt: "",
      document,
    };
    const fragment = createBoardFragment(
      board,
      "space",
      new Set([source.id]),
      slideId,
    )!;
    let index = 0;
    for (let i = 0; i < 3; i++) {
      const result = pasteBoardFragment(
        fragment,
        board,
        { x: 1100, y: 560 },
        index,
        { slideId },
      );
      const placed = result.document.nodes.at(-1)!;
      expect(
        board.document.nodes.some(
          (n) =>
            n.position.x === placed.position.x &&
            n.position.y === placed.position.y,
        ),
      ).toBe(false);
      expect(placed.position.x).toBeLessThanOrEqual(1100);
      expect(placed.position.y).toBeLessThanOrEqual(560);
      board.document = result.document;
      index = result.nextIndex;
    }
  });

  it("snaps new blocks to visible guides regardless of legacy snap and only clamps when hidden", () => {
    const nodes = [block("a", 107, 104), block("b", 200, 200)];
    const placed = placePresentationNodes(nodes, grid);
    expect(placed.map(({ position }) => position)).toEqual([
      { x: 100, y: 100 },
      { x: 193, y: 196 },
    ]);
    expect(placePresentationNodes(nodes, legacyGrid)).toEqual(placed);
    const hidden = { ...grid, visible: false };
    expect(placePresentationNodes(nodes, hidden)).toBe(nodes);
    expect(
      placePresentationNodes([block("a", -100, -100)], hidden)[0].position,
    ).toEqual({ x: 100, y: 60 });
    expect(placePresentationNodes(nodes, undefined)).toBe(nodes);
  });
});
