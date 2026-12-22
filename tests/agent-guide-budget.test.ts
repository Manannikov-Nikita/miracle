import { expect, it, vi } from "vitest";
import Ajv2020 from "ajv/dist/2020";
import { miracleTools } from "../src/server/agents/tools";
import { chartGuide } from "../src/server/chart-guide";
import { sourceSchema } from "../src/server/validation";
import { customChartGuide } from "../src/server/custom-chart-guide";
import { presentationGuide } from "../src/server/presentation-guide";
import { tableGuide } from "../src/server/table-guide";
import { createGuideReader } from "../src/server/agents/guide-pages";

const reader = createGuideReader(chartGuide);

it("documents the font choices and validates table fonts in the agent schema", () => {
  for (const guide of [presentationGuide.typography.fonts, tableGuide.appearance.fonts]) {
    for (const key of ["onest", "arial", "arialBlack", "helveticaNeue", "local:"])
      expect(guide).toContain(key);
  }
  const tool = miracleTools.find((tool) => tool.name === "board_table_patch")!;
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(tool.inputSchema);
  const patch = (headerFontFamily: string, rowFontFamily: string) =>
    validate({
      id: "00000000-0000-4000-8000-000000000001",
      nodeId: "table",
      baseRevision: 0,
      mutationId: "00000000-0000-4000-8000-000000000002",
      appearance: { headerFontFamily, rowFontFamily },
    });
  expect(patch("arialBlack", "local:Альфа (Book)")).toBe(true);
  expect(patch("local:PT Sans", "helveticaNeue")).toBe(true);
  expect(patch("local: Title", "arial")).toBe(false);
  expect(patch("onest", "local:Text\u2066")).toBe(false);
});

it("keeps the catalog lightweight and exposes the exact chart schema on demand", () => {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const patch = miracleTools.find((tool) => tool.name === "board_patch")!;
  expect(size(patch)).toBeLessThan(9_000);
  const notebook = miracleTools.find(tool => tool.name === "jupyter_read_notebook")!;
  expect(notebook.inputSchema.properties!.connectionId).toEqual({ type: "string", format: "uuid" });
  const index = reader.read({});
  expect(size(index)).toBeLessThan(1_500);
  expect(index).toMatchObject({
    sections: expect.arrayContaining(["schema", "controls"]),
  });
  expect(reader.read({ section: "schema" })).toEqual({
    schema: chartGuide.schema,
  });
  expect(() => reader.read({ section: "toString" })).toThrow();
});

it("reconstructs the full guide from bounded, parseable JSON text pages", () => {
  let offset = 0;
  let json = "";
  for (;;) {
    const page = reader.read({ section: "all", offset, limit: 500 });
    if (!("json" in page)) throw Error("missing text page");
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
    json += page.json;
    if (page.nextOffset === null) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(JSON.parse(json)).toEqual(chartGuide);
});

it("caps 12000-character requests and reconstructs every custom chart guide section", () => {
  const custom = createGuideReader(customChartGuide);
  const index = custom.read({});
  expect(index).toMatchObject({
    usage: expect.stringMatching(/1024.*nextOffset/),
  });
  for (const [section, value] of Object.entries({
    ...customChartGuide,
    all: customChartGuide,
  })) {
    const expected = section === "all" ? value : { [section]: value };
    if (section !== "all") expect(custom.read({ section })).toEqual(expected);
    let json = "";
    let offset: number | undefined;
    for (;;) {
      const page = custom.read({ section, limit: 12_000, offset });
      if (!("json" in page)) throw Error("missing text page");
      expect(page).toMatchObject({
        section,
        offset: json.length,
        totalLength: JSON.stringify(expected).length,
      });
      expect(page.json.length).toBeLessThanOrEqual(1024);
      expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
      json += page.json;
      if (page.nextOffset === null) break;
      expect(page.nextOffset).toBe(json.length);
      expect(page.json.length).toBe(1024);
      offset = page.nextOffset;
    }
    expect(JSON.parse(json)).toEqual(expected);
  }
});

it("accepts oversized positive guide page requests in both the schema and reader", () => {
  const tool = miracleTools.find((t) => t.name === "custom_chart_guide")!;
  const validate = new Ajv2020({ strict: false }).compile(tool.inputSchema);
  const custom = createGuideReader(customChartGuide);
  expect(validate({ section: "example", limit: 12_000 })).toBe(true);
  expect(custom.read({ section: "example", limit: 5 })).toMatchObject({
    nextOffset: 5,
  });
  for (const limit of [0, -1, 1.5, "12000", null, true]) {
    const args = { section: "example", limit };
    expect(validate(args)).toBe(false);
    expect(() => custom.read(args)).toThrow();
  }
});

it("publishes the live guide topics so callers can skip the index request", () => {
  for (const [name, guide] of [["chart_guide", chartGuide], ["custom_chart_guide", customChartGuide]] as const) {
    const tool = miracleTools.find(tool => tool.name === name)!;
    expect(tool.inputSchema.properties!.section).toMatchObject({ enum: [...Object.keys(guide), "all"] });
  }
  const toJSON = vi.fn(() => "x".repeat(12_000));
  const large = createGuideReader({ contract: { toJSON } });
  for (let offset = 0; offset < 12_000; offset += 1024) large.read({ section: "contract", offset });
  expect(toJSON).toHaveBeenCalledTimes(1);
});

it("advertises the SQL source accepted by run_query, including date batch fields", () => {
  const tool = miracleTools.find(tool => tool.name === "run_query")!;
  const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(tool.inputSchema);
  const uuid = "00000000-0000-4000-8000-000000000001";
  const request = { connectionId: uuid, mutationId: uuid, sql: "select 1" };
  const dateRange = { startDate: "2026-01-01", endDate: "2026-01-03", granularity: "day", retries: 0 };
  for (const example of [request, { ...request, dateRange }, { ...request, dateRange: {} }, { ...request, sql: "" }])
    expect(validate(example)).toBe(sourceSchema.safeParse(example).success);
  expect(validate({ ...request, name: "ignored" })).toBe(false);
});

it("advertises only the fields accepted by each board operation", () => {
  const schema = miracleTools.find(
    (tool) => tool.name === "board_patch",
  )!.inputSchema;
  const validate = new Ajv2020({
    strict: false,
    validateFormats: false,
  }).compile(schema);
  const check = (operation: object) =>
    validate({
      id: "00000000-0000-4000-8000-000000000001",
      mutationId: "00000000-0000-4000-8000-000000000002",
      baseRevision: 0,
      operations: [operation],
    });
  const note = {
    id: "note",
    type: "artifact",
    position: { x: 0, y: 0 },
    data: { kind: "note", title: "Sales" },
  };
  const partialNode = {
    id: "split",
    type: "artifact",
    width: 0,
    data: { kind: "note" },
  };
  expect(
    validate({
      id: "00000000-0000-4000-8000-000000000001",
      mutationId: "00000000-0000-4000-8000-000000000002",
      baseRevision: 0,
      operations: [
        { type: "add_node", node: partialNode },
        {
          type: "update_node",
          id: "split",
          patch: {
            width: 200,
            position: { x: 0, y: 0 },
            data: { title: "Complete" },
          },
        },
      ],
    }),
  ).toBe(true);
  expect(check({ type: "add_node", node: partialNode })).toBe(false);
  // Legacy non-frame blocks may carry arbitrary metadata under `frame`.
  expect(
    check({
      type: "add_node",
      node: { ...note, data: { ...note.data, frame: "legacy" } },
    }),
  ).toBe(true);
  expect(check({ type: "add_node", node: note })).toBe(true);
  const textPatch = (fontFamily: string, inline: string) =>
    check({
      type: "update_node",
      id: "heading",
      patch: {
        data: {
          textStyle: { fontFamily },
          textRuns: [{ start: 0, end: 3, fontFamily: inline, italic: true }],
        },
      },
    });
  expect(textPatch("caveat", "rubikPixels")).toBe(true);
  expect(textPatch("onest", "local:Книга (TT)-2.0")).toBe(true);
  expect(textPatch("local:ＭＳ　Ｐゴシック", "arialBlack")).toBe(true);
  expect(textPatch("arial", "helveticaNeue")).toBe(true);
  expect(textPatch("local:Name;", "sans")).toBe(false);
  expect(textPatch("sans", "local:A\u202eB")).toBe(false);
  expect(textPatch("local:" + "A".repeat(129), "sans")).toBe(false);
  expect(textPatch("caveat", "unknown")).toBe(false);
  expect(textPatch("unknown", "marck")).toBe(false);
  const edgePatch = (width: number | string, targetHandle: string) =>
    check({
      type: "update_edge",
      id: "edge",
      patch: { targetHandle, appearance: { width } },
    });
  expect(edgePatch(2, "left")).toBe(true);
  expect(edgePatch(2, "middle")).toBe(false);
  expect(edgePatch(4, "left")).toBe(false);
  expect(edgePatch("2", "left")).toBe(false);
  expect(
    check({
      type: "update_node",
      id: "note",
      patch: { data: { title: "Sales 2026" } },
    }),
  ).toBe(true);
  expect(
    check({
      type: "add_edge",
      edge: { id: "edge", source: "note", targetPoint: { x: 10, y: 0 } },
    }),
  ).toBe(true);
  expect(
    check({
      type: "update_edge",
      id: "edge",
      patch: { target: null, targetPoint: { x: 5, y: 10 } },
    }),
  ).toBe(true);
  expect(
    check({
      type: "update_slide",
      id: "intro",
      patch: { backgroundGradient: null },
    }),
  ).toBe(true);
  expect(check({ type: "update_slide", id: "intro", patch: { id: "renamed" } })).toBe(false);
  expect(check({ type: "add_slide", slide: { id: "intro" } })).toBe(false);
  expect(check({
    type: "add_slide", slide: { id: "intro", title: "Intro", background: "#ABCDEF" },
  })).toBe(true);
  expect(check({
    type: "update_node", id: "table",
    patch: { data: { titleColor: "#ABCDEF", tablePadding: { top: 4, bottom: 6, left: 8, right: 0 } } },
  })).toBe(true);
  expect(check({
    type: "update_node", id: "table",
    patch: { data: { tablePadding: { top: 1, left: 2 } } },
  })).toBe(false);
  expect(check({ type: "add_node", node: { ...note, type: "note" } })).toBe(
    false,
  );
  expect(check({ type: "add_node", node: { id: "note", data: {} } })).toBe(
    false,
  );
  expect(
    check({ type: "update_node", id: "note", patch: { title: "misplaced" } }),
  ).toBe(false);
  expect(check({ type: "add_edge", edge: { id: "e", source: "n" } })).toBe(
    false,
  );
  expect(check({ type: "update_edge", id: "edge" })).toBe(false);
  for (const bend of [null, { x: 10, y: -2 }])
    expect(check({ type: "update_edge", id: "edge", patch: { bend } })).toBe(true);
  expect(check({ type: "update_edge", id: "edge", patch: { bend: { x: 10 } } })).toBe(false);
  expect(check({ type: "remove_node" })).toBe(false);
});
