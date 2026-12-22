// node --import tsx scripts/benchmark-duckdb-budget.ts
// One process per sample so that maxRSS is never inherited from a prior batch.
import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openDuckDB, projectMemory } from "../src/server/memory-budget";

const limits = [256, 128, 256, 128] as const;
const rows = 600_000;
const options = {
  enable_external_access: "false",
  max_temp_directory_size: "0B",
};
type Mode = "independent" | "budgeted";

async function batch(mode: Mode) {
  const { DuckDBInstance } = await import("@duckdb/node-api");
  async function independent(limit: number) {
    const instance = await DuckDBInstance.create(":memory:", {
      ...options,
      threads: "2",
      memory_limit: limit + "MB",
    });
    return { instance, close: () => instance.closeSync() };
  }
  const budgetMB = projectMemory.snapshot().budget / 1e6;
  const queryThreads = mode === "budgeted" ? projectMemory.queryThreads() : 2;
  let liveMB = 0,
    peakLimitMB = 0,
    live = 0,
    peakInstances = 0;
  const start = performance.now();
  const results = await Promise.all(
    limits.map(async (limit, index) => {
      const db =
        mode === "budgeted"
          ? await openDuckDB(limit, undefined, options)
          : await independent(limit);
      liveMB += limit;
      peakLimitMB = Math.max(peakLimitMB, liveMB);
      peakInstances = Math.max(peakInstances, ++live);
      try {
        const connection = await db.instance.connect();
        try {
          // The checksum depends on rank, forcing a full sort with deterministic ties.
          const reader = await connection.runAndReadAll(`
          SELECT count(*)::INTEGER, sum(i)::BIGINT, sum(rank_id * i)::BIGINT,
                 current_setting('threads'), current_setting('memory_limit')
          FROM (
            SELECT i, row_number() OVER (ORDER BY hash(i + ${index}), i) AS rank_id
            FROM range(${rows}) AS input(i)
          )`);
          try {
            const [count, sum, checksum, threads, memoryLimit] =
              reader.getRows()[0];
            equal(count, rows);
            equal(Number(sum), (rows * (rows - 1)) / 2);
            equal(Number(threads), queryThreads);
            ok(typeof checksum === "bigint" && checksum > 0n);
            return {
              checksum: String(checksum),
              memoryLimit: String(memoryLimit),
            };
          } finally {
            reader.closeSync();
          }
        } finally {
          connection.closeSync();
        }
      } finally {
        db.close();
        liveMB -= limit;
        live--;
      }
    }),
  );
  const elapsedMs = performance.now() - start;
  const peakKiB = process.resourceUsage().maxRSS;
  equal(projectMemory.snapshot().reserved, 0);
  return {
    mode,
    budgetMB: mode === "budgeted" ? budgetMB : null,
    queryThreads,
    peakLimitMB,
    peakInstances,
    peakKiB,
    elapsedMs,
    results,
  };
}

type Sample = Awaited<ReturnType<typeof batch>>;
function median(values: number[]) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
}
function compare() {
  const samples: Sample[] = [];
  const modes: Mode[] = ["independent", "budgeted"];
  for (let pair = 0; pair < 9; pair++) {
    for (const mode of pair % 2 ? [...modes].reverse() : modes) {
      const raw = execFileSync(
        process.execPath,
        ["--import", "tsx", fileURLToPath(import.meta.url), mode],
        { encoding: "utf8", timeout: 60_000 },
      );
      const sample: Sample = JSON.parse(raw);
      if (samples.length) deepStrictEqual(sample.results, samples[0].results);
      samples.push(sample);
    }
  }
  const medians = modes.map((mode) => {
    const group = samples.filter((s) => s.mode === mode);
    return {
      mode,
      threads: median(group.map((s) => s.queryThreads)),
      peakLimitMB: median(group.map((s) => s.peakLimitMB)),
      peakInstances: median(group.map((s) => s.peakInstances)),
      peakMiB: median(group.map((s) => s.peakKiB)) / 1024,
      elapsedMs: median(group.map((s) => s.elapsedMs)),
    };
  });
  console.log(
    JSON.stringify(
      {
        node: process.version,
        platform: process.platform,
        arch: process.arch,
        rows,
        limitsMB: limits,
        checkedResults: samples[0].results,
        medians,
        samples: samples.map(({ results, ...metrics }) => metrics),
      },
      null,
      2,
    ),
  );
}

const mode = process.argv[2];
if (mode === "independent" || mode === "budgeted") {
  console.log(JSON.stringify(await batch(mode)));
} else {
  compare();
}
