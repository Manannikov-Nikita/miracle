import { describe, expect, it } from "vitest";
import {
  containsBoardChanges,
  protectBoardChanges,
} from "../src/client/board/agent-work";
import type { AgentEntityWork } from "../src/shared/agent-work";
import type { Board, BoardNode } from "../src/shared/types";
import { resizeGroup, groupDragChanges, moveGroupEdges } from "../src/client/board/board-groups";
import { boardDocumentSchema } from "../src/shared/board-schema";
import {
  createBoardFragment,
  pasteBoardFragment,
  readBoardClipboard,
  writeBoardClipboard,
} from "../src/client/board/clipboard";
import {
  addPresentationSlide,
  constrainSlideViewport,
  duplicatePresentationSlide,
  fitPresentationSlide,
  presentationSlideContent,
  removePresentationSlide,
} from "../src/client/board/presentation-model";

describe("slide panning", () => {
  it("fits each slide's dimensions with room for tools only in the editor", () => {
    const portrait = { width: 600, height: 1200 };
    const fit = fitPresentationSlide(900, 756, undefined, portrait);
    expect(fit).toEqual({ x: 300, y: 78, zoom: 0.5 });
    expect(constrainSlideViewport({ x: -300, y: 500, zoom: fit.zoom }, 900, 756, portrait))
      .toEqual(fit);
    expect(fitPresentationSlide(1200, 900, 0, portrait)).toEqual({ x: 375, y: 0, zoom: 0.75 });
    expect(fitPresentationSlide(1920, 1080, 0, { width: 1280, height: 720 }))
      .toEqual({ x: 0, y: 0, zoom: 1.5 });
  });

  it.each([[1282, 919], [900, 600], [2400, 1440]])("keeps a fitted slide centered in a %i × %i canvas", (width, height) => {
    const fit = fitPresentationSlide(width, height);
    const moved = constrainSlideViewport({ x: -5000, y: 5000, zoom: fit.zoom }, width, height);
    expect(moved.x).toBeCloseTo(fit.x);
    expect(moved.y).toBeCloseTo(fit.y);
  });

  it("allows panning on the overflowing axis only", () => {
    expect(constrainSlideViewport({ x: 4000, y: -4000, zoom: 1 }, 1800, 800))
      .toEqual({ x: 100, y: -178, zoom: 1 });
    expect(constrainSlideViewport({ x: -4000, y: 4000, zoom: 1 }, 1200, 1100))
      .toEqual({ x: -424, y: 100, zoom: 1 });
  });

  it("keeps all four edges reachable at high zoom and leaves the show borderless", () => {
    expect(constrainSlideViewport({ x: 4000, y: 4000, zoom: 2 }, 1200, 800))
      .toEqual({ x: 48, y: 156, zoom: 2 });
    expect(constrainSlideViewport({ x: -4000, y: -4000, zoom: 2 }, 1200, 800))
      .toEqual({ x: -2048, y: -1156, zoom: 2 });
    expect(fitPresentationSlide(1920, 1080, 0)).toEqual({ x: 0, y: 0, zoom: 1.2 });
  });
});

const note = (id: string, x: number, slideId?: string): BoardNode => ({
  id,
  type: "artifact",
  slideId,
  position: { x, y: 50 },
  width: 400,
  height: 200,
  data: { kind: "note", title: id, text: "Context" },
});
const deck = (): Board => ({
  id: "deck",
  name: "Deck",
  revision: 1,
  updatedAt: "",
  document: {
    schemaVersion: 1,
    kind: "presentation",
    slides: [
      { id: "slide-a", title: "First", background: "#ffffff" },
      { id: "slide-b", title: "Second", background: "#aabbcc" },
    ],
    nodes: [
      note("a", 0, "slide-a"),
      note("b", 3000, "slide-a"),
      note("c", 50, "slide-b"),
    ],
    edges: [
      {
        id: "ab",
        source: "a",
        target: "b",
        slideId: "slide-a",
        label: "Internal",
      },
      {
        id: "free",
        sourcePoint: { x: 10, y: 10 },
        targetPoint: { x: 20, y: 20 },
        slideId: "slide-a",
      },
    ],
  },
});
describe("presentation canvas documents", () => {
  it("inserts after the current slide and inherits its size and lock without copying its content", () => {
    const { document } = deck();
    const size = { width: 540.5, height: 960, lockAspectRatio: true };
    const [first, second] = document.slides!;
    Object.assign(first, size, { background: "#112233", speakerNotes: "Вступление" });
    const original = structuredClone(document);
    const added = addPresentationSlide(document, undefined, first.id);
    expect(added.slide).toMatchObject({ ...size, title: "Слайд 3", background: "#ffffff" });
    expect(added.slide.speakerNotes).toBeUndefined();
    expect(added.document.slides).toEqual([first, added.slide, second]);
    expect(presentationSlideContent(added.document, added.slide.id)).toEqual({ nodes: [], edges: [] });
    expect(document).toEqual(original);
    expect(addPresentationSlide(document, undefined, second.id).slide)
      .toMatchObject({ width: 1600, height: 900 });
    expect(() => addPresentationSlide(document, undefined, "removed")).toThrow(/удалён/);
  });

  it("preserves editable shape content and styling when copied from a board and duplicated on a slide", () => {
    const source: Board = {
      ...deck(),
      id: "shape-board",
      document: {
        schemaVersion: 1,
        nodes: [
          {
            ...note("shape", 100),
            data: {
              kind: "shape",
              title: "Решение",
              text: "Продолжаем?\nДа / Нет",
              shape: {
                type: "diamond",
                fill: "#fef3c7",
                strokeStyle: "dashed",
                bold: true,
                fontSize: 32,
              },
            },
          },
        ],
        edges: [],
      },
    };
    const before = structuredClone(source);
    const fragment = createBoardFragment(
      source,
      "project",
      new Set(["shape"]),
    )!;
    const clipboard = new Map<string, string>();
    const transfer = {
      getData: (key: string) => clipboard.get(key) ?? "",
      setData: (key: string, value: string) => {
        clipboard.set(key, value);
      },
    };
    writeBoardClipboard(transfer, fragment);
    const pasted = pasteBoardFragment(
      readBoardClipboard(transfer)!,
      deck(),
      { x: 800, y: 450 },
      0,
      { slideId: "slide-b", placement: "center" },
    );
    const copy = pasted.document.nodes.find((node) => pasted.ids.has(node.id))!;
    expect(copy.id).not.toBe("shape");
    expect(copy.slideId).toBe("slide-b");
    expect(copy.data).toEqual(source.document.nodes[0].data);
    const duplicated = duplicatePresentationSlide(pasted.document, "slide-b");
    const duplicate = duplicated.document.nodes.find(
      (node) =>
        node.slideId === duplicated.slide.id && node.data.kind === "shape",
    )!;
    expect(duplicate.id).not.toBe(copy.id);
    expect(duplicate.data).toEqual(copy.data);
    expect(source).toEqual(before);
    const edited = structuredClone(pasted.document);
    edited.nodes.find((node) => node.id === copy.id)!.data.text = "Изменено";
    const locks = [
      { target: { kind: "board-node", boardId: "deck", id: copy.id } },
    ] as AgentEntityWork[];
    expect(
      protectBoardChanges("deck", pasted.document, edited, locks).nodes.find(
        (node) => node.id === copy.id,
      )?.data,
    ).toEqual(copy.data);
  });
  it("copies a slide fragment through the clipboard with fresh identities and bounded placement", () => {
    const source = deck();
    source.document.nodes[0].groupId = source.document.nodes[1].groupId = "pair";
    const snapshot = structuredClone(source);
    const copied = createBoardFragment(
      source,
      "project",
      new Set(["a"]),
      "slide-a",
    )!;
    const values = new Map<string, string>();
    const clipboard = {
      getData: (type: string) => values.get(type) ?? "",
      setData: (type: string, value: string) => {
        values.set(type, value);
      },
    };
    writeBoardClipboard(clipboard, copied);
    const fragment = readBoardClipboard(clipboard)!;
    const pasted = pasteBoardFragment(fragment, source, { x: 800, y: 450 }, 0, {
      slideId: "slide-b",
      placement: "center",
    });
    const nodes = pasted.document.nodes.filter((node) =>
      pasted.ids.has(node.id),
    );
    expect(nodes.map((node) => node.slideId)).toEqual(["slide-b", "slide-b"]);
    expect(nodes[0].groupId).toBeTruthy();
    expect(nodes[0].groupId).toBe(nodes[1].groupId);
    expect(nodes[0].groupId).not.toBe("pair");
    expect(
      nodes.every(
        (node) =>
          node.position.x >= 32 && node.position.x + node.width! <= 1568,
      ),
    ).toBe(true);
    expect(nodes[0].data).toEqual(source.document.nodes[0].data);
    expect(pasted.ids.has("a")).toBe(false);
    expect(pasted.document.edges.at(-1)).toMatchObject({
      source: nodes[0].id,
      target: nodes[1].id,
      slideId: "slide-b",
      label: "Internal",
    });
    expect(source).toEqual(snapshot);
  });

  it("duplicates slide metadata and its free and attached arrows at the original coordinates", () => {
    const source = deck().document;
    source.nodes[0].groupId = source.nodes[1].groupId = "pair";
    const result = duplicatePresentationSlide(source, "slide-a");
    const copy = presentationSlideContent(result.document, result.slide.id);
    expect(copy.nodes[0].groupId).toBeTruthy();
    expect(copy.nodes[0].groupId).toBe(copy.nodes[1].groupId);
    expect(copy.nodes[0].groupId).not.toBe("pair");
    expect(result.document.slides?.map((slide) => slide.id)).toEqual([
      "slide-a",
      result.slide.id,
      "slide-b",
    ]);
    expect(result.slide.background).toBe("#ffffff");
    expect(copy.nodes.map((node) => node.position)).toEqual(
      source.nodes.slice(0, 2).map((node) => node.position),
    );
    expect(copy.edges).toMatchObject([
      { source: copy.nodes[0].id, target: copy.nodes[1].id },
      { sourcePoint: { x: 10, y: 10 }, targetPoint: { x: 20, y: 20 } },
    ]);
  });

  it("scales typography, rotated shapes and internal arrow offsets about a common corner", () => {
    const source = deck().document;
    source.nodes[0].data = {
      kind: "text", title: "Text", text: "hello",
      textStyle: { fontSize: 40, padding: 10 },
      textRuns: [{ start: 0, end: 3, fontSize: 24 }],
    };
    source.nodes[1].data = {
      kind: "shape", title: "Ellipse",
      shape: { type: "ellipse", rotation: 40, strokeWidth: 4 },
    };
    source.edges[0].bend = { x: 50, y: -40 };
    source.edges[0].labelOffset = { x: 20, y: 30 };
    const next = resizeGroup(source, new Set(["a", "b"]), { x: 0, y: 50 }, .5);
    expect(boardDocumentSchema.safeParse(next).success).toBe(true);
    expect(next.nodes[0].data).toMatchObject({
      textStyle: { fontSize: 20, padding: 5 }, textRuns: [{ fontSize: 12 }],
    });
    expect(next.nodes[1]).toMatchObject({
      position: { x: 1500, y: 50 }, width: 200, height: 100,
      data: { shape: { rotation: 40, strokeWidth: 2 } },
    });
    expect(next.edges[0]).toMatchObject({
      bend: { x: 25, y: -20 }, labelOffset: { x: 10, y: 15 },
    });
    expect(next.edges[1]).toBe(source.edges[1]);
    expect(next.nodes[2]).toBe(source.nodes[2]);
  });

  it("does not split a group on drag while a member is claimed", () => {
    const source = deck().document;
    source.nodes[0].groupId = source.nodes[1].groupId = "pair";
    expect(groupDragChanges(source.nodes, [
      { type: "position", id: "a", position: { x: 40, y: 30 }, dragging: true },
    ], id => id !== "b")).toEqual([]);
  });

  it("moves loose arrows with their group and remaps them on duplicate, copy and resize", () => {
    const source = deck();
    const { nodes, edges } = source.document;
    nodes[0].groupId = nodes[1].groupId = edges[1].groupId = "pair";
    edges[1].labelOffset = { x: 4, y: 8 };
    const movedNodes = nodes.map(node => ({
      ...node, position: { x: node.position.x + 15, y: node.position.y - 20 },
    }));
    const changed = new Set<string>();
    const moved = moveGroupEdges(nodes, movedNodes, edges, changed, "slide-a");
    expect(changed).toEqual(new Set(["free"]));
    expect(moved[1]).toMatchObject({
      sourcePoint: { x: 25, y: -10 }, targetPoint: { x: 35, y: 0 },
      labelOffset: { x: 4, y: 8 },
    });
    const resized = resizeGroup(source.document, new Set(["a", "b"]), { x: 0, y: 10 }, .5);
    expect(resized.edges[1]).toMatchObject({
      sourcePoint: { x: 5, y: 10 }, targetPoint: { x: 10, y: 15 },
      labelOffset: { x: 2, y: 4 },
    });
    const copy = duplicatePresentationSlide(source.document, "slide-a");
    const duplicated = presentationSlideContent(copy.document, copy.slide.id);
    expect(duplicated.edges[1].groupId).toBe(duplicated.nodes[0].groupId);
    expect(duplicated.edges[1].groupId).not.toBe("pair");
    const fragment = createBoardFragment(source, "workspace", new Set(["a"]), "slide-a")!;
    expect(fragment.document.edges).toHaveLength(2);
    const target: Board = { ...source, id: "other", document: { schemaVersion: 1, nodes: [], edges: [] } };
    const result = pasteBoardFragment(fragment, target, { x: 2000, y: 500 }, 0);
    const arrow = result.document.edges[1];
    expect(arrow.groupId).toBe(result.document.nodes[0].groupId);
    expect(arrow.groupId).not.toBe("pair");
    expect(arrow.sourcePoint!.x - result.document.nodes[0].position.x).toBe(10);
    expect(boardDocumentSchema.parse(result.document).edges[1].groupId).toBe(arrow.groupId);
  });

  it("removes exactly one slide and prevents deleting the final slide", () => {
    const remaining = removePresentationSlide(deck().document, "slide-a");
    expect(remaining.nodes.map((node) => node.id)).toEqual(["c"]);
    expect(remaining.edges).toEqual([]);
    expect(() => removePresentationSlide(remaining, "slide-b")).toThrow();
  });

  it("protects a claimed slide deletion while applying disjoint block edits", () => {
    const base = deck().document;
    const next = removePresentationSlide(base, "slide-a");
    next.nodes = next.nodes.map((node) => ({
      ...node,
      position: { x: 72, y: 50 },
    }));
    const locks = [
      { target: { kind: "board-slide", boardId: "deck", id: "slide-a" } },
    ] as AgentEntityWork[];
    const protectedDoc = protectBoardChanges("deck", base, next, locks);
    expect(protectedDoc.slides).toEqual(base.slides);
    expect(protectedDoc.nodes.map((node) => node.position.x)).toEqual([
      0, 3000, 72,
    ]);
    expect(protectedDoc.edges).toEqual(base.edges);
  });

  it("requires slide changes to match before accepting a save echo", () => {
    const base = deck().document;
    const sent = { ...base, slides: [...base.slides!].reverse() };
    expect(containsBoardChanges(base, sent, base)).toBe(false);
    expect(containsBoardChanges(base, sent, sent)).toBe(true);
    const renamed = {
      ...base,
      slides: base.slides!.map((slide) => ({ ...slide, title: "New title" })),
    };
    expect(containsBoardChanges(base, renamed, base)).toBe(false);
  });
});
