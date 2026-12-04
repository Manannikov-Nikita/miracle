import { expect, it } from "vitest";
import { listPage } from "../src/server/agents/list-page";

it("returns small catalogs directly and follows a byte-bounded cursor for larger ones", () => {
  const items = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    name: "абв".repeat(150),
  }));
  expect(listPage(items.slice(0, 3), {})).toEqual(items.slice(0, 3));
  let offset = 0;
  const collected = [];
  for (;;) {
    const result = listPage(items, offset === 0 ? {} : { offset });
    if (Array.isArray(result)) throw Error("missing page");
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(8192);
    collected.push(...result.items);
    if (result.nextOffset === null) break;
    expect(result.nextOffset).toBeGreaterThan(offset);
    offset = result.nextOffset;
  }
  expect(collected).toEqual(items);
});
