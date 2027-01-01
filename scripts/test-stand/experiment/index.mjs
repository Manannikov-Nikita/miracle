// node --import tsx scripts/test-stand/experiment/index.mjs --replay [--ui]
// Only --live <task> can start a real model. Never retry a paid turn.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { assess, grade } from "./score.mjs";
import { reference } from "./reference.mjs";
import { tasks } from "./tasks.mjs";
import { play } from "./trial.mjs";
import { withExperiment, validateSample, checkCapacity } from "./workspace.mjs";

const args = process.argv.slice(2);
const ui = args.at(-1) === "--ui";
if (ui) args.pop();
const [mode, task = "full"] = args;
const live = mode === "--live";
if (
  !(live
    ? args.length === 2 && Object.hasOwn(tasks, task)
    : args.length === 1 && (mode === "--replay" || (mode === "--check" && !ui)))
) {
  throw Error("Use --check, --replay [--ui], or --live full|analysis|visual [--ui] (one paid turn).");
}
const browserViewId = ui ? randomUUID() : undefined;
const setup =
  mode === "--check"
    ? null
    : async (app, home) => {
        const { serve } = await import("./browser.mjs");
        return serve(app, home, browserViewId);
      };
const terminal = ui ? createInterface({ input: process.stdin, output: process.stdout }) : null;

function checkRendering(receipt) {
  const nodes = receipt.rendering?.nodes ?? [];
  assert.equal(nodes.length, 4, "Open the target board in the paired browser before starting");
  for (const id of ["comparison", "interaction", "intervals", "table"]) {
    const node = nodes.find((n) => n.nodeId === id);
    assert.ok(node?.observed && !node.partlyOutside, "Bring the full dashboard into view: " + id);
    if (id === "table") {
      assert.equal(node.table?.renderedHeaders, 7);
      assert.equal(node.table.clippedHeaders, 0);
      assert.equal(node.table.horizontalOverflow, false);
      for (const key of ["expandedWidth", "expandedHeight", "clippedCellSamples", "lowContrastSamples"])
        assert.ok(!node.table[key], key);
    } else {
      assert.equal(node.chart?.status, id === "comparison" ? "rendered" : "initialized");
      assert.deepEqual(node.chart.plotScroll, { horizontal: false, vertical: false });
      if (id === "comparison") {
        assert.equal(node.chart.labelsChecked, 8);
        assert.equal(node.chart.overlappingLabels, 0);
        assert.equal(node.chart.truncatedLabels, 0);
        assert.ok(!node.chart.truncatedAxisNames);
      }
    }
  }
}
try {
  await withExperiment(
    setup,
    async (ctx) => {
      const { board, archive, workload, sample, origin } = ctx;
      console.log(
        JSON.stringify({
          mode,
          task,
          sample,
          workload,
          nodes: [board.document.nodes.length, archive.document.nodes.length],
        }),
      );
      if (mode === "--check") {
        const { calibrate } = await import("./calibration.mjs");
        console.log(
          JSON.stringify({
            verifiedStrata: await validateSample(ctx.api),
            ...(await calibrate(ctx.api)),
            ...(await checkCapacity(ctx)),
            ...reference(),
          }),
        );
        return;
      }
      if (ui) {
        console.log("OPEN", origin + "/", board.name);
        const start = await terminal.question("Open this board in one tab. Type start to run: ");
        if (start.trim() !== "start") return;
      }
      const turn = await play(ctx, task, { live, browserViewId });
      if (ui) await delay(1200);
      const report = await grade(ctx, task);
      const assessment = assess(turn, report, task);
      console.log(JSON.stringify({ turn, report, assessment }));
      if (!live) {
        assert.equal(turn.children, 0);
        assert.deepEqual(turn.failures, []);
        assert.deepEqual(report.mismatches, { E24_arms: [], E24_tests: [] });
        assert.equal(report.preserved && report.archivePreserved, true);
        assert.equal(report.added, 10);
        assert.equal(report.scene.filter((c) => c.snapshot && c.rows === 4).length, 4);
        assert.deepEqual(report.scene.find((c) => c.role === "table")?.testRows, []);
        assert.deepEqual(report.outside, []);
        assert.deepEqual(report.overlaps, []);
        if (ui) checkRendering(turn.receipt);
      }
      if (assessment.failures.length) process.exitCode = 1;
      if (ui) {
        while ((await terminal.question("Enter to stop, or type score to refresh: ")).trim() === "score")
          console.log(JSON.stringify(await grade(ctx, task)));
      }
    },
    task,
  );
} finally {
  terminal?.close();
}
