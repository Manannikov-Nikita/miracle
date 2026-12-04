import { expect, it, vi } from "vitest";
import { readResultPage } from "../src/server/agents/result-preview";

const id = "00000000-0000-4000-8000-000000000001";
function fixture(
  rows: unknown[][],
  count = rows.length,
  width = rows[0]?.length ?? 0,
) {
  const meta = {
    id,
    columns: Array.from({ length: width }, (_, i) => ({
      id: String(i),
      name: "col" + i,
      type: "String",
    })),
    rowCount: count,
    byteCount: 1234,
    createdAt: "2026-01-01",
    source: { connectionId: id, sql: "select 1" },
    partial: false,
  };
  return {
    meta,
    result: async () => ({ ...meta }),
    rows: vi.fn(async (_id: string, start: number, limit: number) =>
      rows.slice(start, start + limit),
    ),
  };
}

it("traverses a rectangular result exactly once using horizontal pages followed by nextOffset", async () => {
  const values = Array.from({ length: 13 }, (_, r) => [
    r,
    "\u0000".repeat(300),
    "界🪐".repeat(300),
    r * 9,
    ["x".repeat(300)],
  ]);
  const services = fixture(values);
  const seen = new Set<string>();
  let row: number | null = 0;
  let pages = 0;
  do {
    let col: number | null = 0;
    const end = Math.min(row + 5, values.length);
    do {
      const page = await readResultPage(services, {
        id,
        offset: row,
        columnOffset: col,
      });
      if (!("rows" in page)) throw new Error("Missing row page");
      expect(page.rows).toHaveLength(end - row);
      expect(page.nextOffset).toBe(end < values.length ? end : null);
      expect(
        Buffer.byteLength(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(page) }],
              isError: false,
            },
          }),
        ),
      ).toBeLessThanOrEqual(8192);
      for (let r = 0; r < page.rows.length; r++)
        for (let c = 0; c < page.result.columns.length; c++) {
          const key = [row + r, col + c].join(",");
          expect(seen.has(key)).toBe(false);
          seen.add(key);
        }
      col = page.nextColumnOffset;
      if (++pages > 200) throw new Error("Non-advancing page");
    } while (col !== null);
    row = end < values.length ? end : null;
  } while (row !== null);
  expect(seen.size).toBe(values.length * values[0].length);
});

it("recovers escaped Unicode cell JSON and wide metadata exactly across UTF-16 offsets", async () => {
  const value = { rows: ['界🪐\\"\u0000'.repeat(7000)] };
  const services = fixture([[value]]);
  const column = services.meta.columns[0];
  Object.assign(column, {
    id: "\u0000".repeat(600),
    type: "🚀".repeat(600),
    name: '"龍'.repeat(600),
  });
  const page = await readResultPage(services, { id });
  expect(page).toMatchObject({
    truncatedCells: [[0, 0]],
    truncatedColumns: [0],
  });
  for (const kind of ["cell", "column"] as const) {
    let offset: number | null = 0,
      json = "";
    do {
      const part = await readResultPage(services, {
        id,
        [kind]:
          kind === "cell"
            ? { row: 0, column: 0, offset, limit: 223 }
            : { index: 0, offset, limit: 223 },
      });
      if (!("json" in part)) throw new Error("Missing JSON fragment");
      if (part.nextOffset !== null)
        expect(part.nextOffset).toBeGreaterThan(offset);
      json += part.json;
      offset = part.nextOffset;
    } while (offset !== null);
    expect(JSON.parse(json)).toEqual(kind === "cell" ? value : column);
  }
  await expect(
    readResultPage(services, {
      id,
      cell: { row: 0, column: 0, offset: 99999999 },
    }),
  ).rejects.toMatchObject({ code: "INVALID_RESULT_OFFSET" });
});

it("never includes appended rows beyond the captured count or a caller's pinned prefix", async () => {
  const services = fixture([[1], [2], [3], [4]], 2);
  const first = await readResultPage(services, { id });
  expect(first).toMatchObject({ total: 2, rows: [[1], [2]], nextOffset: null });
  await expect(
    readResultPage(services, { id, cell: { row: 2, column: 0 } }),
  ).rejects.toMatchObject({ code: "INVALID_RESULT_ROW" });
  services.meta.rowCount = 4;
  const pinned = await readResultPage(services, { id, snapshotRowCount: 2 });
  expect(pinned).toMatchObject({
    result: { rowCount: 4, partial: true },
    total: 2,
    rows: [[1], [2]],
    nextOffset: null,
  });
  await expect(
    readResultPage(services, {
      id,
      snapshotRowCount: 2,
      cell: { row: 3, column: 0 },
    }),
  ).rejects.toMatchObject({ code: "INVALID_RESULT_ROW" });
  await expect(
    readResultPage(services, { id, snapshotRowCount: 5 }),
  ).rejects.toThrow();
});

it("prepares a large nested value just once even while fitting many subsequent columns", async () => {
  const encode = vi.fn(() => ({ k: "x".repeat(600000) }));
  const services = fixture([[{ toJSON: encode }, ...Array(95).fill(1)]]);
  const page = await readResultPage(services, {
    id,
    mode: "detail",
    columnLimit: 96,
  });
  expect(page).toMatchObject({
    nextColumnOffset: null,
    truncatedCells: [[0, 0]],
  });
  expect(encode).toHaveBeenCalledTimes(1);
});

it("fails cleanly if even the invariant metadata exceeds the byte budget", async () => {
  const services = fixture([[1]]);
  services.meta.createdAt = "x".repeat(9000);
  await expect(readResultPage(services, { id })).rejects.toThrow();
});

it.each([
  ["preview", 64, 8192],
  ["detail", 500, 65536],
] as const)(
  "keeps %s rows on the same stride at the maximum requested limit",
  async (mode, stride, budget) => {
    const text = "\u0000".repeat(3000);
    const services = fixture(Array.from({ length: 501 }, (_, i) => [i, text]));
    for (const columnOffset of [0, 1]) {
      const page = await readResultPage(services, {
        id,
        mode,
        columnOffset,
        columnLimit: 1,
        limit: 500,
      });
      if (!("rows" in page)) throw new Error("Missing row page");
      expect(page.rows).toHaveLength(stride);
      expect(page.nextOffset).toBe(stride);
      const wire = JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(page) }],
          isError: false,
        },
      });
      expect(Buffer.byteLength(wire)).toBeLessThanOrEqual(budget);
    }
  },
);
