import { describe, expect, it } from "vitest";
import {
  insertTemplateSlide,
  presentationSlideContent,
} from "../src/client/board/presentation-model";
import {
  DEFAULT_PRESENTATION_GRID,
  emptyPresentationDocument,
  PRESENTATION_MAX_SLIDES,
} from "../src/shared/presentation";
import type { BoardDocument, BoardNode } from "../src/shared/types";

const note = (id: string, slideId: string): BoardNode => ({
  id,
  slideId,
  type: "artifact",
  position: { x: 120, y: 80 },
  data: { kind: "note", title: id },
});

function template(): BoardDocument {
  return {
    schemaVersion: 1,
    kind: "presentation",
    isTemplate: true,
    slides: [
      { id: "first", title: "Обзор", background: "#ffffff" },
      {
        id: "second",
        title: "Обзор",
        background: "#112233",
        backgroundGradient: { endColor: "#333333", angle: 90 },
        grid: { ...DEFAULT_PRESENTATION_GRID, columns: 4 },
        speakerNotes: "Вопросы",
        skipped: true,
      },
    ],
    nodes: [
      note("other", "first"),
      {
        ...note("frame", "second"),
        data: {
          kind: "frame",
          title: "Детали",
          frame: {
            layout: "free", background: "#ffffff", gap: 4, padding: 8,
            childIds: ["b", "a"],
          },
        },
      },
      { ...note("a", "second"), groupId: "pair" },
      { ...note("b", "second"), groupId: "pair" },
    ],
    edges: [
      { id: "link", slideId: "second", source: "a", target: "b" },
      {
        id: "arrow", slideId: "second", groupId: "arrows",
        sourcePoint: { x: 2, y: 3 }, targetPoint: { x: 4, y: 5 },
      },
    ],
  };
}

describe("inserting a template slide", () => {
  it("uses the chosen ID even for equal titles and inserts after the current slide", () => {
    const source = template();
    const target = emptyPresentationDocument();
    const first = target.slides![0];
    const last = { ...first, id: "last", title: "Конец" };
    target.slides!.push(last);
    target.nodes.push(note("a", first.id));
    const before = structuredClone({ source, target });

    const { document, slide } = insertTemplateSlide(target, first.id, source, "second");
    expect(document.isTemplate).toBeUndefined();
    expect(document.slides).toEqual([first, slide, last]);
    expect(slide.id).not.toBe("second");
    expect(slide).toEqual({ ...source.slides![1], id: slide.id });
    expect(slide.grid).not.toBe(source.slides![1].grid);
    expect(document.nodes).toHaveLength(4);
    expect(document.nodes[0]).toBe(target.nodes[0]);
    const { nodes, edges } = presentationSlideContent(document, slide.id);
    const [frame, a, b] = nodes;
    expect(nodes.map(node => node.data.title)).toEqual(["Детали", "a", "b"]);
    expect(frame.data.frame).toMatchObject({ childIds: [b.id, a.id] });
    expect(a.groupId).toBeTruthy();
    expect(a.groupId).toBe(b.groupId);
    expect(a.groupId).not.toBe("pair");
    expect(edges[0]).toMatchObject({ source: a.id, target: b.id });
    expect(edges[1].groupId).toBeTruthy();
    expect(edges[1].groupId).not.toBe("arrows");
    expect(edges[1].sourcePoint).toEqual({ x: 2, y: 3 });
    const oldIds = new Set([...source.nodes, ...source.edges].map(item => item.id));
    for (const item of [...nodes, ...edges]) expect(oldIds.has(item.id)).toBe(false);
    a.position.x++;
    edges[1].sourcePoint!.x++;
    expect({ source, target }).toEqual(before);
  });

  it("rejects a missing selection, a regular deck or a deleted destination", () => {
    const target = emptyPresentationDocument();
    const after = target.slides![0].id;
    expect(() => insertTemplateSlide(target, after, template(), "missing")).toThrow(/Слайд шаблона/);
    expect(() => insertTemplateSlide(target, after, target, after)).toThrow(/Шаблон/);
    expect(() => insertTemplateSlide(target, "missing", template(), "first")).toThrow(/удалён/);
  });

  it("enforces capacity and validates the assembled document before insertion", () => {
    const target = emptyPresentationDocument();
    const first = target.slides![0];
    const source = template();
    const insert = () => insertTemplateSlide(target, first.id, source, "first");
    target.slides!.push(...Array.from({ length: PRESENTATION_MAX_SLIDES - 1 },
      (_, index) => ({ ...first, id: String(index) })));
    expect(insert).toThrow(/слайдов/);
    target.slides!.pop();
    target.nodes = Array.from({ length: 1000 }, (_, index) => note(String(index), first.id));
    expect(insert).toThrow(/1000 блоков/);
    target.nodes.pop();
    expect(insert().document.nodes).toHaveLength(1000);
    source.slides![0].background = "invalid";
    expect(insert).toThrow(/разместить блоки/);
    expect(target.nodes).toHaveLength(999);
    expect(target.slides).toHaveLength(PRESENTATION_MAX_SLIDES - 1);
  });
});
