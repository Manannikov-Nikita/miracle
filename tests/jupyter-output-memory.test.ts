import { afterEach, expect, it, vi } from "vitest";
import { setMemoryPressure } from "../src/client/memory-pressure";
import {
  hasHeavyOutputs, notebookWriteBody, pinOutputs, prepareNotebook, prepareOutputs,
} from "../src/client/jupyter/notebook-output-memory";
import { newCell, notebookCellsEqual } from "../src/shared/notebook-cells";
import { normalizeOutputs } from "../src/shared/notebook-snapshot";
import type { JupyterNotebookModel } from "../src/shared/jupyter";

const output = { output_type: "stream", name: "stdout", text: "🍵 Квартиры\n".repeat(2200) };
const packed = (outputs: unknown[], key = 0) => !!Object.getOwnPropertyDescriptor(outputs, key)?.get;

afterEach(() => {
  vi.useRealTimers();
  setMemoryPressure(false);
  vi.unstubAllGlobals();
});

it("waits for 15 seconds out of view, resetting the delay after a quick tab switch", async () => {
  vi.useFakeTimers();
  const codec = vi.fn(function () { throw new Error("test probe"); });
  vi.stubGlobal("CompressionStream", codec);
  const outputs = prepareOutputs([output]);
  await vi.advanceTimersByTimeAsync(10_000);
  const unpin = pinOutputs(outputs)!;
  await vi.advanceTimersByTimeAsync(3_000);
  unpin();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(codec).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(codec).toHaveBeenCalledTimes(1);
});

it("reclaims hidden notebook results without changing the saved baseline, unsaved edits, export or clipboard", async () => {
  const chart = { output_type: "display_data", metadata: { custom: true }, data: {
    "application/vnd.plotly.v1+json": { data: [{ y: Array.from({ length: 10_000 }, (_, i) => i * 0.125) }] },
    "text/plain": "график",
  } };
  const model: JupyterNotebookModel = {
    type: "notebook", path: "день.ipynb", name: "день.ipynb", last_modified: "2026",
    content: { nbformat: 4, nbformat_minor: 5, metadata: { x: 1 }, cells: [
      { cell_type: "code", source: "print(x)", metadata: {}, outputs: [output, chart, { extra: 23 }], execution_count: 7 },
    ] },
  };
  const saved = prepareNotebook(model);
  const cell = saved.content.cells[0];
  const draft = { ...cell, source: "print(y)" };
  const outputs = cell.outputs!;
  expect(hasHeavyOutputs(cell)).toBe(true);
  expect(prepareNotebook(saved)).toBe(saved);
  const unpin = pinOutputs(outputs)!;
  const second = pinOutputs(outputs)!;
  unpin();
  setMemoryPressure(true);
  const hidden = prepareOutputs([output]);
  await vi.waitFor(() => expect(packed(hidden)).toBe(true));
  expect(packed(outputs)).toBe(false);
  second();
  await vi.waitFor(() => expect(packed(outputs) && packed(outputs, 1)).toBe(true));
  expect(packed(outputs, 2)).toBe(false);
  expect(draft.outputs).toBe(outputs);
  expect(draft.source).toBe("print(y)");
  expect(notebookCellsEqual(cell, model.content.cells[0])).toBe(true);
  expect(normalizeOutputs(outputs)).toEqual(normalizeOutputs(model.content.cells[0].outputs!));
  expect(JSON.stringify(saved)).toBe(JSON.stringify(model));
  const next = { ...saved, content: { ...saved.content, cells: [draft, newCell(5)] } };
  const body = await notebookWriteBody(next);
  expect(body).toBeInstanceOf(Blob);
  expect(JSON.parse(await (body as Blob).text())).toEqual({
    path: saved.path, expectedLastModified: saved.last_modified,
    content: { ...next.content, cells: [{ ...model.content.cells[0], source: draft.source }, next.content.cells[1]] },
  });
  expect(newCell(5, draft).outputs).toEqual(model.content.cells[0].outputs);
  expect(packed(outputs)).toBe(true);
  expect(packed(model.content.cells[0].outputs!)).toBe(false);
});

it("leaves small outputs alone and keeps the original on codec failure", async () => {
  const small = [{ ...output, text: "ok" }];
  expect(prepareOutputs(small)).toBe(small);
  const broken = vi.fn(function () { throw new Error("codec unavailable"); });
  vi.stubGlobal("CompressionStream", broken);
  setMemoryPressure(true);
  const outputs = prepareOutputs([output]);
  await vi.waitFor(() => expect(broken).toHaveBeenCalled());
  expect(outputs[0]).toBe(output);
  expect(packed(outputs)).toBe(false);
});
