// node --expose-gc --import tsx scripts/benchmark-result-block.ts
// Both paths start with identical SQL cells and end with the client's row
// arrays. No HTTP, SQLite, compression, DOM or server startup is timed.
import { deepStrictEqual, ok } from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { decodeResultBlock } from "../src/client/result-block";
import { encodeResultBlock } from "../src/server/result-block";
import type { Cell, ResultPage } from "../src/shared/types";

function measure(rows: Cell[][], name: string) {
  const count = rows.length;
  const page: ResultPage = {
    result: {
      id: "benchmark",
      columns: rows[0].map((cell, i) => ({
        id: "c" + i,
        name: "value" + i,
        type: typeof cell === "string" ? "String" : "Float64",
      })),
      rowCount: 40000,
      byteCount:
        ((Buffer.byteLength(JSON.stringify(rows)) - count - 1) * 40000) / count,
      source: { sql: "SELECT ...", connectionId: "benchmark" },
      createdAt: "now",
    },
    offset: 0,
    total: 40000,
    rows,
  };
  const json = () => Buffer.from(JSON.stringify(page));
  const binary = () => encodeResultBlock(page)!;
  const encoded = binary();
  ok(encoded);
  const jsonBody = json();
  const bytes = Uint8Array.from(encoded).buffer;
  const parse = () => JSON.parse(jsonBody.toString("utf8"));
  const decode = () => decodeResultBlock(bytes);
  deepStrictEqual(decode(), parse());
  const repeat = count < 1000 ? 50 : 2;
  const tasks = [json, binary, parse, decode];
  const samples = tasks.map(() => [] as number[]);
  for (let trial = 0; trial < 21; trial++) {
    for (let i = 0; i < tasks.length; i++) {
      const index = trial % 2 ? i : tasks.length - 1 - i;
      const start = performance.now();
      for (let j = 0; j < repeat; j++) tasks[index]();
      if (trial >= 6) samples[index].push((performance.now() - start) / repeat);
    }
  }
  const [stringify, encode, parseJson, decodeBlock] = samples.map(
    (times) => +times.sort((a, b) => a - b)[7].toFixed(3),
  );
  function retained(read: () => unknown) {
    if (!global.gc) return undefined;
    global.gc();
    const before = process.memoryUsage().heapUsed;
    const copies = Array.from({ length: 5 }, read);
    global.gc();
    const delta = process.memoryUsage().heapUsed - before;
    ok(copies.every(Boolean));
    return Math.round(delta / 5);
  }
  console.log(
    JSON.stringify({
      name,
      count,
      columns: rows[0].length,
      medianMs: { stringify, encode, parseJson, decodeBlock },
      wireBytes: { json: jsonBody.length, binary: encoded.length },
      retainedHeapPerPage: { json: retained(parse), binary: retained(decode) },
    }),
  );
}

for (const size of [500, 40000]) {
  measure(
    Array.from({ length: size }, (_, i) =>
      Array.from({ length: 6 }, (_, j) => (i * 13753 + j) % 40001),
    ),
    "integers",
  );
  measure(
    Array.from({ length: size }, (_, i) => [
      ["Центр", "Юг", "Север", "Восток", "Запад", "Набережная"][i % 6],
      113000 + ((i * 23777) % 450000),
      "2024-" + String((i % 12) + 1).padStart(2, "0"),
      30 + ((i * 7919) % 1000) / 10,
      i / 113,
      i % 3 === 1,
    ]),
    "apartments",
  );
  measure(
    Array.from({ length: size }, (_, i) => [
      "SALE-" + i,
      "2024-" + String((i % 12) + 1).padStart(2, "0"),
      ["Центр", "Юг", "Север", "Восток", "Запад", "Набережная"][i % 6],
      i % 2 ? "первичный" : "вторичный",
      i % 5,
      30 + ((i * 7919) % 1000) / 10,
      i % 40,
      String(10000000 + i * 121),
      String(9000000 + i * 113),
      i % 365,
    ]),
    "apartments_with_text_ids_and_bigints",
  );
}
