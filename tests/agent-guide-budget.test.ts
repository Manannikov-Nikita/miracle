import { expect, it } from "vitest";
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
