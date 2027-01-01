import { describe, expect, it } from "vitest";
import { boardDocumentSchema } from "../src/shared/board-schema";
import { emptyPresentationDocument } from "../src/shared/presentation";
import { instantiatePresentationTemplate } from "../src/shared/presentation-template";
import type { BoardDocument, BoardNode } from "../src/shared/types";

describe("presentation templates", () => {
  it("preserves slide order and settings independently of the editor viewport", () => {
    const template = emptyPresentationDocument();
    template.isTemplate = true;
    template.viewport = { x: 90, y: 80, zoom: 2 };
    template.slides!.push({
      id: "appendix",
      title: "Приложение",
      width: 540.5,
      height: 960,
      lockAspectRatio: true,
      background: "#ffffff",
      backgroundGradient: { endColor: "#112233", angle: 90 },
      speakerNotes: "Вопросы",
      skipped: true,
    });
    const copy = instantiatePresentationTemplate(template);
    expect(copy).not.toHaveProperty("isTemplate");
    expect(template.isTemplate).toBe(true);
    expect(copy.viewport).toBeUndefined();
    expect(copy.slides).toHaveLength(2);
    for (const [index, slide] of template.slides!.entries()) {
      const { id, ...settings } = copy.slides![index];
      expect(id).not.toBe(slide.id);
      expect({ ...settings, id: slide.id }).toEqual(slide);
    }
    expect(copy.slides![0].grid).not.toBe(template.slides![0].grid);
    expect(copy.slides![1].backgroundGradient).not.toBe(
      template.slides![1].backgroundGradient,
    );
  });

  it("reconnects frame members, groups and arrows without replacing project data", () => {
    const template = emptyPresentationDocument();
    const slideId = template.slides![0].id;
    const block = (id: string, data: BoardNode["data"]): BoardNode => ({
      id, slideId, type: "artifact", position: { x: 30, y: 20 }, data,
    });
    template.nodes.push(
      block("frame", {
        kind: "frame",
        title: "Данные",
        frame: {
          layout: "free", background: "#ffffff", padding: 10, gap: 0,
          childIds: ["logo", "table"],
        },
      }),
      block("table", {
        kind: "result", title: "Таблица",
        source: { connectionId: crypto.randomUUID(), sql: "select 1" },
        resultSetId: crypto.randomUUID(),
      }),
      block("logo", {
        kind: "image", title: "Логотип",
        image: { id: "a".repeat(64), name: "logo.png", mimeType: "image/png", size: 200 },
      }),
    );
    template.nodes[1].groupId = template.nodes[2].groupId = "group";
    template.edges.push(
      { id: "linked", slideId, source: "table", target: "logo" },
      { id: "loose", slideId, groupId: "group", source: "table", targetPoint: { x: 1, y: 2 } },
    );
    const original = structuredClone(template);
    const copy = instantiatePresentationTemplate(template);
    const other = instantiatePresentationTemplate(template);
    const ids = (doc: BoardDocument) =>
      [...doc.slides!, ...doc.nodes, ...doc.edges].map(({ id }) => id);
    const allIds = [template, copy, other].flatMap(ids);
    expect(new Set(allIds).size).toBe(allIds.length);
    expect(boardDocumentSchema.parse(copy)).toEqual(copy);
    const [frame, table, logo] = copy.nodes;
    expect(frame.data.frame).toMatchObject({ childIds: [logo.id, table.id] });
    expect(table.data).toEqual(template.nodes[1].data);
    expect(logo.data).toEqual(template.nodes[2].data);
    expect(table.groupId).toBeTruthy();
    expect(table.groupId).not.toBe("group");
    expect(table.groupId).not.toBe(other.nodes[1].groupId);
    expect(logo.groupId).toBe(table.groupId);
    expect(copy.edges[0]).toMatchObject({ source: table.id, target: logo.id });
    expect(copy.edges[1]).toMatchObject({
      groupId: table.groupId, source: table.id, targetPoint: { x: 1, y: 2 },
    });
    table.data.source!.sql = "select 2";
    copy.edges[1].targetPoint!.x = 40;
    expect(template).toEqual(original);
  });

  it("rejects boards and decks with no slides", () => {
    const board: BoardDocument = { schemaVersion: 1, nodes: [], edges: [] };
    expect(() => instantiatePresentationTemplate(board)).toThrow(/презентация/);
    expect(() => instantiatePresentationTemplate({
      ...board, kind: "presentation", slides: [],
    })).toThrow(/слайдами/);
  });
});
