import { expect, it } from "vitest";
import Ajv2020 from "ajv/dist/2020";
import { miracleTools } from "../src/server/agents/tools";
import { chartGuide } from "../src/server/chart-guide";
import { readGuide } from "../src/server/agents/guide-pages";

it("keeps the catalog lightweight and exposes the exact chart schema on demand", () => {
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  const patch = miracleTools.find((tool) => tool.name === "board_patch")!;
  expect(size(patch)).toBeLessThan(9_000);
  const index = readGuide(chartGuide, {});
  expect(size(index)).toBeLessThan(1_500);
  expect(index).toMatchObject({
    sections: expect.arrayContaining(["schema", "controls"]),
  });
  expect(readGuide(chartGuide, { section: "schema" })).toEqual({
    schema: chartGuide.schema,
  });
  expect(() => readGuide(chartGuide, { section: "toString" })).toThrow();
});

it("reconstructs the full guide from bounded, parseable JSON text pages", () => {
  let offset = 0;
  let json = "";
  for (;;) {
    const page = readGuide(chartGuide, { section: "all", offset, limit: 500 });
    if (!("json" in page)) throw Error("missing text page");
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(8192);
    json += page.json;
    if (page.nextOffset === null) break;
    expect(page.nextOffset).toBeGreaterThan(offset);
    offset = page.nextOffset;
  }
  expect(JSON.parse(json)).toEqual(chartGuide);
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
  expect(check({ type: "remove_node" })).toBe(false);
});
