import {
  layoutBoardFrames,
  reconcileFrameNodes,
} from "../src/shared/board-frames";
import { toBoardFlow } from "../src/client/board/edge-flow";
import { createToolNode } from "../src/client/board/canvas-tools";
import { updateFrameNode, wrapInFrame } from "../src/client/board/frame-tools";
import { protectBoardChanges } from "../src/client/board/agent-work";

import { mergeBoardDocuments } from "../src/shared/board-merge";
import { removeNode } from "../src/client/board/model";
import { describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import type { Board, BoardDocument, BoardNode } from "../src/shared/types";
import {
  createBoardFragment,
  pasteBoardFragment,
  readBoardClipboard,
  BOARD_CLIPBOARD_MIME,
} from "../src/client/board/clipboard";
import { duplicatePresentationSlide } from "../src/client/board/presentation-model";

const note = (id: string, x = 70, y = 90): BoardNode => ({
  id,
  type: "artifact",
  position: { x, y },
  width: 80,
  height: 40,
  data: { kind: "note", title: id },
});
const frame = (
  id: string,
  childIds: string[],
  layout: "free" | "row" | "column" = "free",
): BoardNode => ({
  ...note(id, 20, 30),
  data: {
    kind: "frame",
    title: id,
    frame: {
      layout,
      childIds,
      padding: 10,
      gap: 5,
      background: "#abcdef",
    },
  },
});
const doc = (...nodes: BoardNode[]): BoardDocument => ({
  schemaVersion: 1,
  nodes,
  edges: [],
});
const board = (document: BoardDocument) => ({ id: "board", document }) as Board;

describe("board frame membership", () => {
  it.each([
    { width: 200 },
    { childIds: "foreign" },
    {
      layout: "row",
      childIds: ["other"],
      background: "#abcdef",
      padding: 2,
      gap: 3,
    },
    null,
  ])(
    "retains opaque legacy frame metadata through schema, drafts, scene and clipboard",
    (metadata) => {
      const legacy = JSON.parse(
        JSON.stringify({
          ...note("legacy"),
          data: {
            kind: "note",
            title: "Legacy",
            frame: metadata,
            legacyFrame: "preserve",
          },
        }),
      ) as BoardNode;
      const input = doc(legacy, note("other"));
      expect(boardDocumentSchema.parse(input)).toEqual(input);
      expect(reconcileFrameNodes([], input.nodes)).toBe(input.nodes);
      expect(toBoardFlow(input, new Set()).nodes[0].zIndex).toBeUndefined();
      const source = board(input);
      const fragment = createBoardFragment(
        source,
        "workspace",
        new Set(["legacy"]),
      )!;
      expect(fragment.document.nodes).toHaveLength(1);
      const decoded = readBoardClipboard({
        getData: (type) =>
          type === BOARD_CLIPBOARD_MIME ? JSON.stringify(fragment) : "",
        setData: () => {},
      });
      expect(decoded).toEqual(fragment);
      const pasted = pasteBoardFragment(
        decoded!,
        source,
        { x: 200, y: 200 },
        0,
      );
      expect(pasted.document.nodes.at(-1)?.data).toEqual(legacy.data);
    },
  );
  it("keeps the settings of genuine frame nodes mandatory and strictly typed", () => {
    for (const metadata of [
      undefined,
      null,
      { width: 200 },
      { ...frame("a", []).data.frame, childIds: "external" },
    ]) {
      const node = note("a");
      expect(
        boardDocumentSchema.safeParse({
          ...doc(),
          nodes: [
            { ...node, data: { ...node.data, kind: "frame", frame: metadata } },
          ],
        }).success,
      ).toBe(false);
    }
  });
  it("persists nested frames, ordered children and their background", () => {
    const input = doc(frame("a", ["b"]), frame("b", ["c"], "row"), note("c"));
    expect(boardDocumentSchema.safeParse(input).success).toBe(true);
    expect(
      boardDocumentSchema.parse(JSON.parse(JSON.stringify(input))),
    ).toEqual(input);
  });
  it("rejects dangling, duplicated, cyclic and cross-slide membership", () => {
    for (const nodes of [
      [frame("a", ["b"])],
      [frame("a", ["b", "b"]), note("b")],
      [frame("a", ["c"]), frame("b", ["c"]), note("c")],
      [frame("a", ["b"]), frame("b", ["a"])],
    ])
      expect(boardDocumentSchema.safeParse(doc(...nodes)).success).toBe(false);
    const presentation = {
      ...doc(
        { ...frame("a", ["b"]), slideId: "1" },
        { ...note("b"), slideId: "2" },
      ),
      kind: "presentation",
      slides: ["1", "2"].map((id) => ({
        id,
        title: id,
        background: "#ffffff",
      })),
    };
    expect(boardDocumentSchema.safeParse(presentation).success).toBe(false);
  });
  it("copies descendants once, remaps their membership and preserves independent child copies", () => {
    const input = board(doc(frame("a", ["b"]), frame("b", ["c"]), note("c")));
    const fragment = createBoardFragment(input, "w", new Set(["a", "c"]))!;
    expect(fragment.document.nodes).toHaveLength(3);
    const pasted = pasteBoardFragment(
      fragment,
      input,
      { x: 0, y: 0 },
      0,
    ).document.nodes.slice(3);
    expect(pasted[0].data.frame?.childIds).toEqual([pasted[1].id]);
    expect(pasted[1].data.frame?.childIds).toEqual([pasted[2].id]);
    expect(
      createBoardFragment(input, "w", new Set(["c"]))?.document.nodes,
    ).toHaveLength(1);
  });
  it("duplicates slide frames using the new slide's child IDs", () => {
    const input = doc(
      ...[frame("a", ["b"]), note("b")].map((node) => ({
        ...node,
        slideId: "s",
      })),
    );
    input.kind = "presentation";
    input.slides = [{ id: "s", title: "Slide", background: "#ffffff" }];
    const copy = duplicatePresentationSlide(input, "s");
    expect(copy.document.nodes[2].data.frame?.childIds).toEqual([
      copy.document.nodes[3].id,
    ]);
  });
});

describe("frame geometry", () => {
  it("wraps the visible table and keeps its viewport available for later rows", () => {
    const table = createToolNode({ kind: "table" }, { x: 300, y: 200 }, { id: "table" });
    table.height = 1000;
    const heights = new Map([[table.id, 106]]);
    const wrapped = wrapInFrame([table], frame("a", []), new Set([table.id]), heights);
    expect(wrapped[1].height).toBe(126);
    expect(wrapped[0].height).toBe(1000);
    const next = structuredClone(wrapped[1]);
    next.data.frame!.padding = { top: 4, bottom: 8, left: 3, right: 12 };
    expect(updateFrameNode(wrapped, next, heights)[1].height).toBe(118);
  });
  it.each(["row", "column", "free"] as const)("resolves independent sides for %s frames", (mode) => {
    const root = frame("outer", ["a"], mode);
    const before = [root, note("a")];
    const next = structuredClone(root);
    next.data.frame!.padding = { top: 20, right: 3, bottom: 1, left: 15 };
    const fitted = reconcileFrameNodes(before, updateFrameNode(before, next));
    expect(fitted[0]).toMatchObject({ width: 98, height: 61 });
    expect(fitted[1].position).toEqual({ x: 35, y: 50 });
    expect(boardDocumentSchema.parse(doc(...fitted))).toEqual(doc(...fitted));
    expect(layoutBoardFrames(fitted)).toBe(fitted);
  });
  it("fits padding around a free group without rearranging members or shifting a nested child twice", () => {
    const root = frame("outer", ["inner", "b"]);
    const before = [
      root,
      { ...frame("inner", ["a"]), position: { x: 30, y: 40 } },
      note("a", 45, 50),
      note("b", 170, 120),
      note("outside", 320, 10),
    ];
    const next = structuredClone(root);
    next.data.frame!.padding = 24;
    const fitted = reconcileFrameNodes(before, updateFrameNode(before, next));
    expect(fitted[0]).toMatchObject({ width: 268, height: 168 });
    expect(fitted[1].position).toEqual({ x: 44, y: 54 });
    expect(fitted[2].position).toEqual({ x: 59, y: 64 });
    expect(fitted[3].position).toEqual({ x: 184, y: 134 });
    expect(fitted[4]).toBe(before[4]);
    expect(reconcileFrameNodes(before, fitted)).toBe(fitted);
    const reset = structuredClone(fitted[0]);
    reset.data.frame!.padding = 0;
    const flush = reconcileFrameNodes(fitted, updateFrameNode(fitted, reset));
    expect(flush[0]).toMatchObject({ width: 220, height: 120 });
    expect(flush[1].position).toEqual(root.position);
  });

  it("places row and column children in the declared order and fits the background", () => {
    for (const [mode, second, size] of [
      ["row", { x: 115, y: 40 }, [185, 60]],
      ["column", { x: 30, y: 85 }, [100, 105]],
    ] as const) {
      const nodes = layoutBoardFrames([
        frame("a", ["c", "b"], mode),
        note("b"),
        note("c"),
      ]);
      expect(nodes[2].position).toEqual({ x: 30, y: 40 });
      expect(nodes[1].position).toEqual(second);
      expect([nodes[0].width, nodes[0].height]).toEqual(size);
      expect(layoutBoardFrames(nodes)).toBe(nodes);
    }
  });
  it("moves nested frames once, also when a descendant was explicitly moved", () => {
    const before = [
      frame("a", ["b", "d"]),
      frame("b", ["c"]),
      note("c"),
      note("d"),
    ];
    const moved = reconcileFrameNodes(
      before,
      before.map((node, i) =>
        i === 0 || i === 3
          ? {
              ...node,
              position: { x: node.position.x + 50, y: node.position.y + 7 },
            }
          : node,
      ),
    );
    expect(moved.map((node) => node.position)).toEqual(
      before.map((n) => ({ x: n.position.x + 50, y: n.position.y + 7 })),
    );
    expect(reconcileFrameNodes(before, moved)).toBe(moved);
  });
  it("removes a deleted child from its frame and releases children when their frame is deleted", () => {
    const before = [frame("a", ["b"]), note("b")];
    expect(
      reconcileFrameNodes(before, before.slice(0, 1))[0].data.frame?.childIds,
    ).toEqual([]);
    expect(reconcileFrameNodes(before, before.slice(1))).toEqual([before[1]]);
    expect(
      boardDocumentSchema.safeParse(removeNode(doc(...before), "b")).success,
    ).toBe(true);
  });
  it("creates a frame from the canvas tool and paints each nested background below its content", () => {
    expect(
      createToolNode({ kind: "frame" }, { x: 0, y: 0 }, { id: "f" })?.data.frame
        ?.layout,
    ).toBe("free");
    const rendered = toBoardFlow(
      doc(frame("a", ["b"]), note("c"), frame("b", ["c"])),
      new Set(["a"]),
    );
    const [outer, noteNode, inner] = rendered.nodes;
    expect(outer.zIndex! + 1000).toBeLessThan(inner.zIndex!);
    expect(inner.zIndex! + 1000).toBeLessThan(noteNode.zIndex ?? 0);
  });
  it("keeps a locked child with its free frame on group movement", () => {
    const before = doc(frame("a", ["b"]), note("b"));
    const next = {
      ...before,
      nodes: reconcileFrameNodes(before.nodes, [
        { ...before.nodes[0], position: { x: 40, y: 80 } },
        before.nodes[1],
      ]),
    };
    const locks = [
      { target: { kind: "board-node", boardId: "board", id: "b" } },
    ] as Parameters<typeof protectBoardChanges>[3];
    expect(protectBoardChanges("board", before, next, locks)).toEqual(before);
  });
});

it("keeps rotated child layout exactly stable across saves", () => {
  const child = {
    ...note("shape", 988763.456, 72214.33),
    data: {
      kind: "shape" as const,
      title: "shape",
      shape: { type: "rectangle" as const, rotation: 33 },
    },
  };
  const container = {
    ...frame("panel", ["shape"], "row"),
    position: { x: -58630.47, y: -377.68 },
  };
  const result = layoutBoardFrames([container, child]);
  expect(layoutBoardFrames(result)).toBe(result);
});

it("reports concurrent memberships of the same child as a conflict", () => {
  const base = doc(frame("a", []), frame("b", []), note("c"));
  const local = doc(frame("a", ["c"]), base.nodes[1], base.nodes[2]);
  const remote = doc(base.nodes[0], frame("b", ["c"]), base.nodes[2]);
  const merged = mergeBoardDocuments(base, local, remote);
  expect(merged.conflicts).toContainEqual({
    kind: "document",
    id: "frames.membership",
  });
  expect(merged.document).toEqual(remote);
});
