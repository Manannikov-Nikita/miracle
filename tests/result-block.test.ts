import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { api, getResultRows } from "../src/client/api";
import { decodeResultBlock } from "../src/client/result-block";
import { buildApp } from "../src/server/app";
import { encodeResultBlock } from "../src/server/result-block";
import { resultBlockType } from "../src/shared/result-block";
import type { Cell, ResultPage } from "../src/shared/types";

function fixture(count = 500): ResultPage {
  const rows: Cell[][] = Array.from({ length: count }, (_, i) =>
    i === 33
      ? Array(8).fill(null)
      : [
          (i % 255) - 128,
          i * 5,
          i * 2_000_000,
          Math.PI * i,
          i % 2 === 0,
          i % 3 ? "900719925474099312345" : "000.0040",
          i % 2 ? "За́пад 🌲" : "",
          null,
        ],
  );
  return {
    result: {
      id: randomUUID(),
      columns: rows[0].map((_, i) => ({
        id: "c" + i,
        name: "поле" + i,
        type: i < 4 ? "Float64" : "String",
      })),
      rowCount: count,
      byteCount: Buffer.byteLength(JSON.stringify(rows)) - count - 1,
      source: { sql: "SELECT 1", connectionId: randomUUID() },
      createdAt: "now",
    },
    offset: 0,
    total: count,
    rows,
  };
}
const asArrayBuffer = (bytes: Buffer) => Uint8Array.from(bytes).buffer;
afterEach(() => vi.unstubAllGlobals());

it("round-trips numeric ranges, nulls, booleans and exact text in a smaller body", () => {
  const page = fixture();
  page.rows[0][3] = -0;
  page.rows[1][3] = Number.MAX_VALUE;
  page.rows[2][3] = Number.MIN_VALUE;
  page.rows[0][2] = 4294967294;
  const encoded = encodeResultBlock(page)!;
  expect(encoded.length).toBeLessThan(
    Buffer.byteLength(JSON.stringify(page)) / 2,
  );
  expect(decodeResultBlock(asArrayBuffer(encoded))).toStrictEqual(page);
});

it("preserves unique text IDs and large decimal strings in mixed pages", () => {
  const page = fixture();
  page.rows.forEach((row, i) => {
    row[0] = "SALE-" + i;
    row[5] = i % 2 ? "9007199254740993.000" + i : null;
  });
  expect(
    decodeResultBlock(asArrayBuffer(encodeResultBlock(page)!)),
  ).toStrictEqual(page);
});

it("keeps JSON for small, irregular, nested or high-cardinality string results", () => {
  expect(encodeResultBlock(fixture(100))).toBeUndefined();
  const page = fixture();
  page.rows[1][0] = ["A", 1];
  expect(encodeResultBlock(page)).toBeUndefined();
  page.rows[1][0] = "123";
  expect(encodeResultBlock(page)).toBeUndefined();
  page.rows.forEach((row, i) => {
    row[0] = row[1] = row[2] = String(i);
  });
  expect(encodeResultBlock(page)).toBeUndefined();
  page.rows[0].pop();
  expect(encodeResultBlock(page)).toBeUndefined();
});

it("rejects oversized dimensions, unknown types, corrupted codes and truncated vectors", () => {
  const valid = encodeResultBlock(fixture())!;
  const header = JSON.parse(
    valid.toString("utf8", 4, valid.readUInt32LE(0) + 4),
  );
  for (const patch of [
    { count: 100_000_000 },
    { layout: [{ kind: "other" }, ...header.layout.slice(1)] },
  ]) {
    const bytes = Buffer.from(JSON.stringify({ ...header, ...patch }));
    const bad = Buffer.concat([
      Buffer.alloc(4),
      bytes,
      valid.subarray(4 + valid.readUInt32LE(0)),
    ]);
    bad.writeUInt32LE(bytes.length);
    expect(() => decodeResultBlock(asArrayBuffer(bad))).toThrow();
  }
  expect(() =>
    decodeResultBlock(asArrayBuffer(valid.subarray(0, -1))),
  ).toThrow();
  valid[valid.length - 1] = 255;
  expect(() => decodeResultBlock(asArrayBuffer(valid))).toThrow();
});

it("accepts JSON from older servers, keeps API errors and refuses broken blocks", async () => {
  const page = fixture();
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json(page))
      .mockResolvedValueOnce(
        Response.json({ error: "Нет данных" }, { status: 422 }),
      )
      .mockResolvedValueOnce(
        new Response("broken", {
          headers: { "content-type": resultBlockType },
        }),
      ),
  );
  expect(await getResultRows(page.result.id)).toEqual(page);
  await expect(getResultRows(page.result.id)).rejects.toMatchObject({
    status: 422,
    message: "Нет данных",
  });
  await expect(getResultRows(page.result.id)).rejects.toMatchObject({
    status: 502,
  });
});

it("negotiates authenticated sorted pages and full tables, preserving JSON for old clients", async () => {
  const root = mkdtempSync(join(tmpdir(), "miracle-block-"));
  const host = "127.0.0.1:5178";
  const app = await buildApp({
    projectRoot: root,
    dataDir: join(root, ".miracle"),
    serveStatic: false,
    appOrigin: "http://" + host,
  });
  try {
    const { rows, result } = fixture(1200);
    app.miracle.db.query(
      "INSERT INTO result_sets(id,columns,row_count,byte_count,source) VALUES(?1,?2,?3,?4,?5)",
      [
        result.id,
        result.columns,
        result.rowCount,
        result.byteCount,
        result.source,
      ],
    );
    for (let i = 0; i < rows.length; i += 500)
      app.miracle.db.query(
        "INSERT INTO result_chunks(result_set_id,chunk_index,rows) VALUES(?1,?2,?3)",
        [result.id, i / 500, rows.slice(i, i + 500)],
      );
    const session = await app.inject({
      url: "/api/session",
      headers: { host },
    });
    const cookie = String(session.headers["set-cookie"]).split(";")[0];
    const path = "/api/result-sets/" + result.id;
    const url = path + "/rows?offset=345&limit=500&sort=c1&direction=desc";
    const denied = await app.inject({
      url,
      headers: { host, accept: resultBlockType },
    });
    expect(denied.statusCode).toBe(401);
    const request = (url: string, accept: string) =>
      app.inject({ url, headers: { host, cookie, accept } });
    const json = await request(url, "*/*");
    expect(json.headers["content-type"]).toMatch(/^application\/json/);
    expect((await request(url, resultBlockType + ";q=0")).json()).toEqual(
      json.json(),
    );
    const small = await request(path + "/rows?limit=1", resultBlockType);
    expect(small.headers["content-type"]).toMatch(/^application\/json/);
    vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
      const accept = new Headers(options.headers).get("accept")!;
      const response = await request(path, accept);
      expect(response.headers["content-type"]).toBe(resultBlockType);
      expect(response.headers.vary).toBe("Accept");
      return new Response(asArrayBuffer(response.rawPayload), {
        headers: { "content-type": resultBlockType },
      });
    });
    expect(
      await getResultRows(result.id, 345, 500, {
        sort: { column: "c1", direction: "desc" },
      }),
    ).toStrictEqual(json.json());
    const tableUrl = path + "/table?sort=c1&direction=asc";
    expect(await api(tableUrl)).toStrictEqual(
      (await request(tableUrl, "application/json")).json(),
    );
  } finally {
    await app.close();
    rmSync(root, { force: true, recursive: true });
  }
});
