// node --expose-gc --import tsx scripts/benchmark-notebook-outputs.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { setMemoryPressure } from "../src/client/memory-pressure.ts";
import {
  prepareNotebook,
  pinOutputs,
  notebookWriteBody,
} from "../src/client/jupyter/notebook-output-memory.ts";

assert.ok(global.gc, "Run this benchmark with --expose-gc");
function notebook() {
  const cells = Array.from({ length: 40 }, (_, i) => ({
    cell_type: "code",
    metadata: {},
    source: "show(" + i + ")",
    execution_count: i + 1,
    outputs: [
      {
        output_type: "display_data",
        metadata: {},
        data: {
          "application/vnd.plotly.v1+json": {
            data: [
              {
                type: "scatter",
                x: Array.from({ length: 20000 }, (_, j) => j),
                y: Array.from(
                  { length: 20000 },
                  (_, j) => Math.round(1000 * Math.sin(i + 0.001 * j)) / 1000,
                ),
              },
            ],
          },
        },
      },
    ],
  }));
  // Model the object graph returned by a JSON API, including repeated keys.
  return JSON.parse(
    JSON.stringify({
      name: "demo",
      path: "demo.ipynb",
      type: "notebook",
      last_modified: "1",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells },
    }),
  );
}

function rawOutputs(model) {
  return model.content.cells.filter(
    (c) => !Object.getOwnPropertyDescriptor(c.outputs, 0).get,
  ).length;
}
async function waitFor(model, count) {
  for (let tries = 0; tries < 2000 && rawOutputs(model) !== count; tries++)
    await pause(10);
  assert.equal(rawOutputs(model), count);
}
async function sample() {
  for (let index = 0; index < 2; index++) {
    await pause(0);
    global.gc();
  }
  const { heapUsed, arrayBuffers } = process.memoryUsage();
  return heapUsed + arrayBuffers;
}
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const start = await sample();
let before = notebook();
const expected = digest(before);
const jsonBytes = Buffer.byteLength(JSON.stringify(before));
const originalBytes = (await sample()) - start;
before = null;
await sample();

const model = prepareNotebook(notebook());
const unpins = model.content.cells
  .slice(0, 3)
  .map((cell) => pinOutputs(cell.outputs));
const time = performance.now();
setMemoryPressure(true);
await waitFor(model, 3);
const threeVisibleBytes = (await sample()) - start;
for (const unpin of unpins) unpin();
await waitFor(model, 0);
const elapsedMs = Math.round(performance.now() - time);
const hiddenBytes = (await sample()) - start;
const body = await notebookWriteBody(model);
assert.deepEqual(JSON.parse(await body.text()).content, model.content);
assert.equal(digest(model), expected);
assert.equal(rawOutputs(model), 0);
console.log(
  JSON.stringify({
    jsonBytes,
    originalBytes,
    threeVisibleBytes,
    hiddenBytes,
    elapsedMs,
  }),
);
