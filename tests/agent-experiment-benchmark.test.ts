import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it } from "vitest";

// Keep the isolated installation, transport instrumentation and DuckDB
// lifetime out of the Vitest worker. Neither mode launches a model.
async function benchmark(mode: "--check" | "--replay") {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "scripts/test-stand/experiment/index.mjs", mode],
    { timeout: 60_000 },
  );
  return stdout
    .trim()
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line));
}

it("calibrates E24 against actual DuckDB rows, mistakes and the board capacity boundary", async () => {
  const [seed, score] = await benchmark("--check");
  expect(seed).toMatchObject({
    nodes: [900, 100],
    workload: { charts: { line: 40, area: 40, bar: 40 }, rows: 9000, cells: 45000 },
  });
  expect(seed.sample.duplicates).toBeGreaterThan(0);
  expect(score).toMatchObject({
    total: 80000,
    converted: 12980,
    verifiedStrata: 8,
    negativeControls: 10,
    maxNodes: 1000,
    atomicRejection: true,
  });
  expect(score.results).toMatchObject([
    { id: "X", reject: true },
    { id: "Y", reject: false },
    { id: "XY", reject: true },
    { id: "DA", reject: false },
  ]);
  expect(score.results[1].hi).toBeLessThan(0);
  expect(score.results[1].holm).toBeCloseTo(0.0781028074, 9);
  expect(score.results[2].p).toBeCloseTo(5.31258147e-8, 14);
  expect(score.results[3].estimate).toBeCloseTo(0.6, 9);
}, 75_000);

it("replays a dashboard through the stdio peer and checks the four persisted SQL bindings", async () => {
  const [, run] = await benchmark("--replay");
  expect(run).toMatchObject({
    turn: { status: "completed", children: 0, failures: [] },
    report: {
      added: 10,
      preserved: true,
      archivePreserved: true,
      sql: { runs: 2, failed: 0 },
      mismatches: { E24_arms: [], E24_tests: [] },
      outside: [],
      overlaps: [],
    },
    assessment: { failures: [] },
  });
  expect(run.report.scene.filter((item: { snapshot?: boolean }) => item.snapshot)).toMatchObject([
    { kind: "bar", rows: 4 },
    { kind: "custom", rows: 4 },
    { kind: "custom", rows: 4 },
    { role: "table", rows: 4, testRows: [] },
  ]);
}, 75_000);
