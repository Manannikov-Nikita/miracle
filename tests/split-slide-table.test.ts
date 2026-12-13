import { expect, it } from "vitest";
import { splitSlideTable } from "../src/client/board/split-slide-table";
import { presentationSlideContent } from "../src/client/board/presentation-model";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { PRESENTATION_MAX_SLIDES } from "../src/shared/presentation";
import type { BoardDocument, BoardNode } from "../src/shared/types";

const surface = { mode: "solid", color: "#123456", padding: 12 } as const;
function deck(): BoardDocument {
  const table: BoardNode = {
    id: "list",
    slideId: "sales",
    type: "artifact",
    position: { x: 90, y: 120 },
    width: 1200,
    height: 300,
    data: {
      kind: "table",
      title: "Сделки",
      slideTable: { surface },
      visualTable: {
        version: 1,
        columns: [{ id: "n", name: "Номер", type: "number" }],
        rows: Array.from({ length: 28 }, (_, n) => ({
          id: "r" + n,
          values: { n },
        })),
        edits: [],
        sort: { columnId: "n", direction: "desc" },
      },
    },
  };
  return {
    schemaVersion: 1,
    kind: "presentation",
    slides: [
      {
        id: "sales",
        title: "Продажи",
        background: "#ffffff",
        speakerNotes: "Выводы",
      },
      { id: "end", title: "Итоги", background: "#222222" },
    ],
    nodes: [
      {
        ...table,
        id: "frame",
        data: {
          kind: "frame",
          title: "",
          frame: {
            layout: "free",
            padding: 12,
            gap: 12,
            background: "#eeeeee",
            childIds: ["list"],
          },
        },
      },
      table,
      {
        ...table,
        id: "tip",
        data: { kind: "text", title: "", text: "Регион" },
      },
    ],
    edges: [{ id: "link", slideId: "sales", source: "tip", target: "list" }],
  };
}
const pages = [
  { offset: 0, limit: 10 },
  { offset: 10, limit: 10 },
  { offset: 20, limit: 8 },
];

it("inserts independent continuations with intact source rows, styling, frames and edges", () => {
  const source = deck();
  const old = structuredClone(source);
  const next = splitSlideTable(source, "list", pages);
  expect(source).toEqual(old);
  expect(boardDocumentSchema.parse(next)).toEqual(next);
  expect(next.slides?.map((s) => s.title)).toEqual([
    "Продажи",
    "Продажи · 2/3",
    "Продажи · 3/3",
    "Итоги",
  ]);
  expect(next.slides?.[0].id).toBe("sales");
  expect(next.nodes[1].id).toBe("list");
  for (const [i, slide] of next.slides!.slice(0, 3).entries()) {
    const {
      nodes: [frame, node, text],
      edges,
    } = presentationSlideContent(next, slide.id);
    expect(slide.speakerNotes).toBe("Выводы");
    expect(node.position).toEqual(source.nodes[1].position);
    expect(node.data.visualTable).toEqual(source.nodes[1].data.visualTable);
    if (i) {
      expect(node.data.visualTable).not.toBe(source.nodes[1].data.visualTable);
      expect(node.data.slideTable?.surface).not.toBe(surface);
    }
    expect(node.data.slideTable).toEqual({
      surface,
      offset: i * 10,
      ...(i < 2 && { limit: 10 }),
    });
    expect(frame.data).toMatchObject({
      kind: "frame",
      frame: { childIds: [node.id] },
    });
    expect(edges).toMatchObject([{ source: text.id, target: node.id }]);
  }
});

it("preserves the SQL snapshot and a bounded range, including the last page", () => {
  const source = deck();
  source.slides![0].title = "Я".repeat(200);
  const resultSetId = crypto.randomUUID();
  source.nodes[1].data = {
    kind: "result",
    title: "Заказы",
    resultSetId,
    source: { sql: "select * from orders", connectionId: crypto.randomUUID() },
    slideTable: { offset: 29500, limit: 500, surface },
  };
  const ranges = Array.from({ length: 25 }, (_, i) => ({
    offset: 29500 + i * 20,
    limit: 20,
  }));
  const next = splitSlideTable(source, "list", ranges);
  expect(next.slides![24].title).toHaveLength(200);
  for (const [i, slide] of next.slides!.slice(0, 25).entries()) {
    const copy = presentationSlideContent(next, slide.id).nodes[1];
    expect(copy.data.resultSetId).toBe(resultSetId);
    expect(copy.data.source).toEqual(source.nodes[1].data.source);
    expect(copy.data.slideTable).toEqual({ surface, ...ranges[i] });
  }
});

it("preserves room for new rows up to a partially populated explicit limit", () => {
  const source = deck();
  source.nodes[1].data.slideTable = { limit: 30 };
  const next = splitSlideTable(source, "list", pages);
  const last = presentationSlideContent(next, next.slides![2].id).nodes[1];
  expect(last.data.slideTable).toEqual({ offset: 20, limit: 10 });
});

it("rejects invalid targets and ranges without changing the slide", () => {
  const source = deck();
  const old = structuredClone(source);
  expect(() => splitSlideTable(source, "tip", pages)).toThrow(/таблиц/);
  expect(() => splitSlideTable(source, "missing", pages)).toThrow(/таблиц/);
  for (const ranges of [
    [],
    [pages[0]],
    pages.slice(1),
    [pages[0], pages[2]],
    [pages[0], pages[0]],
    [pages[0], { offset: 10, limit: 0 }],
    [pages[0], { offset: 10, limit: 2.5 }],
  ])
    expect(() => splitSlideTable(source, "list", ranges)).toThrow();
  expect(source).toEqual(old);
  source.nodes[1].data.slideTable = { limit: 27 };
  expect(() => splitSlideTable(source, "list", pages)).toThrow();
});

it("enforces presentation and document limits before returning any changes", () => {
  const source = deck();
  const tooMany = Array.from(
    { length: PRESENTATION_MAX_SLIDES },
    (_, offset) => ({ offset, limit: 1 }),
  );
  expect(() => splitSlideTable(source, "list", tooMany)).toThrow(/слайдов/);
  source.nodes[2].data.text = "Я".repeat(200000);
  const old = structuredClone(source);
  const many = Array.from({ length: 6 }, (_, offset) => ({ offset, limit: 1 }));
  expect(() => splitSlideTable(source, "list", many)).toThrow(/данных/);
  expect(source).toEqual(old);
});
