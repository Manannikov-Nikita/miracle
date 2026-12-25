import { expect, it } from "vitest";
import { resolveBoardDocumentColors } from "../src/shared/board-role-colors";
import { boardDocumentSchema, chartSpecSchema, presentationSlideSchema } from "../src/shared/board-schema";
import { resolveColorRoles } from "../src/shared/color-roles";
import type { BoardDocument, BoardNode, BoardNodeData } from "../src/shared/types";

const dark = resolveColorRoles("miracle");
const light = resolveColorRoles("material-light", { positive: "#038259" });
const node = (id: string, data: BoardNodeData): BoardNode =>
  ({ id, type: "artifact", position: { x: 0, y: 0 }, data });

it("keeps roles on disk and projects only paint fields when the theme changes", () => {
  const document: BoardDocument = {
    schemaVersion: 1,
    nodes: [
      node("group", {
        kind: "frame", title: "role:warning",
        frame: { background: "role:card", layout: "free", childIds: ["note"], padding: 5, gap: 5 },
      }),
      node("note", {
        kind: "note", title: "", text: "role:positive", color: "role:accent",
        textStyle: { textColor: "role:text" },
        textRuns: [
          { start: 0, end: 4, textColor: "#AbCdEf" },
          { start: 5, end: 13, textColor: "role:positive" },
        ],
      }),
      node("fixed", { kind: "note", title: "", color: "yellow", frame: { background: "role:text" } }),
      node("markdown", {
        kind: "markdown", title: "", text: "role:accent",
        textStyle: { textColor: "role:muted", background: "role:background" },
      }),
    ],
    edges: [],
  };
  const saved = boardDocumentSchema.parse(JSON.parse(JSON.stringify(document)));
  for (const colors of [light, dark]) {
    const view = resolveBoardDocumentColors(saved, colors);
    expect(view.nodes[0].data).toMatchObject({ title: "role:warning", frame: { background: colors.card } });
    expect(view.nodes[1].data).toMatchObject({
      text: "role:positive", color: colors.accent, textStyle: { textColor: colors.text },
      textRuns: [{ textColor: "#AbCdEf" }, { textColor: colors.positive }],
    });
    expect(view.nodes[1].data.textRuns![0]).toBe(saved.nodes[1].data.textRuns![0]);
    expect(view.nodes[2]).toBe(saved.nodes[2]);
    expect(view.nodes[3].data).toMatchObject({
      text: "role:accent", textStyle: { textColor: colors.muted, background: colors.background },
    });
    expect(view.edges).toBe(saved.edges);
    expect(resolveBoardDocumentColors(view, colors)).toBe(view);
  }
  expect(saved).toEqual(document);
});

it("projects presentation shapes, arrows and card surfaces without changing slide backgrounds or SQL", () => {
  const slideId = "s";
  const id = "00000000-0000-4000-8000-000000000001";
  const document = boardDocumentSchema.parse({
    schemaVersion: 1, kind: "presentation",
    slides: [{ id: slideId, title: "Test", background: "#ffffff" }],
    nodes: [
      node("arrow", {
        kind: "shape", title: "",
        shape: { type: "arrow", fill: "transparent", stroke: "role:border", textColor: "role:text" },
      }),
      node("sql", {
        kind: "result", title: "role:negative", titleColor: "role:warning", subtitleColor: "role:muted",
        resultSetId: id, source: { sql: "SELECT 'role:text'", connectionId: id },
        chart: { kind: "bar", legend: true, x: "role:card", y: ["y"], surface: { mode: "solid", color: "role:card" } },
        slideTable: { surface: { mode: "solid", color: "role:background" } },
        table: { version: 1, sourceSchema: "", appearance: { headerBackground: "role:card", rowColor: "role:text" } },
      }),
    ].map((item) => ({ ...item, slideId })),
    edges: [{ id: "e", slideId, source: "arrow", target: "sql", label: "role:text", appearance: { color: "role:negative" } }],
  });
  const view = resolveBoardDocumentColors(document, dark);
  expect(view.slides).toBe(document.slides);
  expect(view.edges[0]).toMatchObject({ label: "role:text", appearance: { color: dark.negative } });
  expect(view.nodes[0].data.shape).toMatchObject({ fill: "transparent", stroke: dark.border, textColor: dark.text });
  expect(view.nodes[1].data).toMatchObject({
    title: "role:negative", titleColor: dark.warning, subtitleColor: dark.muted,
    chart: { x: "role:card", surface: { color: dark.card } },
    slideTable: { surface: { color: dark.background } },
    table: { appearance: { headerBackground: dark.card, rowColor: dark.text } },
  });
  expect(view.nodes[1].data.source).toBe(document.nodes[1].data.source);
});

it("resolves linked table paint without inspecting cell content", () => {
  const document = boardDocumentSchema.parse({
    schemaVersion: 1, edges: [],
    nodes: [
      node("base", {
        kind: "table", title: "",
        visualTable: {
          version: 1, columns: [{ id: "x", name: "role:accent", type: "text" }],
          rows: [{ id: "r", values: { x: "role:card" } }], edits: [],
        },
      }),
      node("link", {
        kind: "table", title: "", view: "table", linkedTableId: "base",
        linkedView: { table: { version: 1, sourceSchema: "", appearance: { alternateBackground: "role:card" } } },
      }),
    ],
  });
  const view = resolveBoardDocumentColors(document, light);
  expect(view.nodes[0]).toBe(document.nodes[0]);
  expect(view.nodes[1].data.linkedView?.table.appearance?.alternateBackground).toBe(light.card);
});

it("rejects unknown roles and keeps the separate HEX-only constraints on series and slides", () => {
  for (const color of ["role:", "role:unknown", "role:__proto__", "role:constructor"]) {
    const note = node("n", { kind: "note", title: "", color });
    expect(boardDocumentSchema.safeParse({ schemaVersion: 1, nodes: [note], edges: [] }).success).toBe(false);
  }
  const chart = { kind: "bar", legend: true, x: "x", y: ["y"] };
  expect(chartSpecSchema.safeParse({ ...chart, seriesColors: { y: "role:accent" } }).success).toBe(false);
  expect(chartSpecSchema.safeParse({ ...chart, customPalette: { id: "p", name: "p", colors: ["role:accent"] } }).success).toBe(false);
  expect(presentationSlideSchema.safeParse({ id: "s", title: "Test", background: "role:card" }).success).toBe(false);
});
