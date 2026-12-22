import { inflate } from "pako/lib/inflate.js";
import type { JupyterCell, JupyterNotebookModel } from "../../shared/jupyter";
import { memoryPressure, subscribeMemoryPressure } from "../memory-pressure";

// Output arrays are immutable snapshots shared by the draft and its save baseline.
// Only their storage changes. Keep array identity for scroll anchors and conflicts.
type Snapshot = {
  outputs: WeakRef<unknown[]>;
  indices: number[];
  packed: Map<number, Uint8Array<ArrayBuffer>>;
  views: number;
  readyAt: number;
};

const snapshots = new WeakMap<readonly unknown[], Snapshot>();
const waiting = new Set<Snapshot>();
const minChars = 16 * 1024;
const graceMs = 15_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let busy = false;

// Bound work at load time even on large Plotly vectors. Only stringify candidates
// in the background, one result per idle turn.
function candidate(value: unknown) {
  let budget = minChars;
  let nodes = 512;
  function visit(item: unknown): boolean {
    if (--nodes <= 0) return true;
    if (typeof item === "string") return (budget -= item.length) <= 0;
    if (Array.isArray(item)) return item.length >= nodes || item.some(visit);
    if (item && typeof item === "object") {
      for (const key in item) if (visit((item as Record<string, unknown>)[key])) return true;
    }
    return false;
  }
  return visit(value);
}

// Keep the compressed buffer alone in the closure. A save, export or clipboard
// clone reads each item synchronously without caching its decoded copy.
function reader(data: Uint8Array) {
  return () => JSON.parse(new TextDecoder().decode(inflate(data)));
}

async function compress(snapshot: Snapshot) {
  const outputs = snapshot.outputs.deref();
  if (!outputs || snapshot.views) return;
  const index = snapshot.indices.pop();
  if (index === undefined) return;
  const text = JSON.stringify(outputs[index]);
  if (text.length < minChars) return;
  const stream = new Response(text).body!.pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  if (bytes.length >= text.length * 0.9) return;
  if (snapshot.views) {
    snapshot.indices.push(index);
    return;
  }
  Object.defineProperty(outputs, index, { enumerable: true, configurable: true, get: reader(bytes) });
  snapshot.packed.set(index, bytes);
}

function schedule() {
  if (busy || timer !== undefined) return;
  const next = waiting.values().next().value;
  if (!next) return;
  timer = setTimeout(() => {
    timer = undefined;
    busy = true;
    const run = async () => {
      if (!waiting.has(next) || (!memoryPressure() && next.readyAt > Date.now())) {
        busy = false;
        schedule();
        return;
      }
      waiting.delete(next);
      try {
        await compress(next);
      } catch {
        // Unsupported codecs or allocation failures leave the original intact.
      } finally {
        if (next.outputs.deref() && !next.views && next.indices.length) waiting.add(next);
        busy = false;
        schedule();
      }
    };
    if (typeof requestIdleCallback === "function" && !memoryPressure())
      requestIdleCallback(run, { timeout: 1000 });
    else void run();
  }, memoryPressure() ? 0 : Math.max(0, next.readyAt - Date.now()));
}

subscribeMemoryPressure(() => {
  clearTimeout(timer);
  timer = undefined;
  schedule();
});

function enqueue(snapshot: Snapshot) {
  if (!snapshot.indices.length) return;
  snapshot.readyAt = Date.now() + graceMs;
  waiting.add(snapshot);
  schedule();
}

export function pinOutputs(outputs: readonly unknown[]) {
  const snapshot = snapshots.get(outputs);
  if (!snapshot) return;
  snapshot.views++;
  waiting.delete(snapshot);
  return () => {
    if (!--snapshot.views) enqueue(snapshot);
  };
}

export function hasHeavyOutputs(cell: JupyterCell) {
  return !!cell.outputs && snapshots.has(cell.outputs);
}

export function prepareOutputs(input: unknown[]) {
  if (!input.length || snapshots.has(input) || typeof WeakRef === "undefined") return input;
  const indices: number[] = [];
  input.forEach((value, index) => { if (candidate(value)) indices.push(index); });
  if (!indices.length) return input;
  const outputs = input.slice();
  const snapshot: Snapshot = {
    outputs: new WeakRef(outputs), indices, packed: new Map(), views: 0, readyAt: 0,
  };
  snapshots.set(outputs, snapshot);
  if (typeof CompressionStream === "undefined") indices.length = 0;
  enqueue(snapshot);
  return outputs;
}

export function prepareCell(cell: JupyterCell) {
  if (!cell.outputs?.length) return cell;
  const outputs = prepareOutputs(cell.outputs);
  return outputs === cell.outputs ? cell : { ...cell, outputs };
}

export function prepareNotebook(model: JupyterNotebookModel) {
  const cells = model.content.cells.map(prepareCell);
  return cells.every((cell, index) => cell === model.content.cells[index]) ? model :
    { ...model, content: { ...model.content, cells } };
}

// Autosave should not inflate an entire notebook into JS objects on the UI
// thread. Append the original JSON bytes to a Blob, one output at a time.
async function compressedWrite(model: JupyterNotebookModel) {
  const { cells, ...header } = model.content;
  const parts: BlobPart[] = [
    '{"path":', JSON.stringify(model.path), ',"expectedLastModified":', JSON.stringify(model.last_modified),
    ',"content":', JSON.stringify(header).slice(0, -1), ',"cells":[',
  ];
  for (const [index, cell] of cells.entries()) {
    if (index) parts.push(",");
    const { outputs, ...fields } = cell;
    const packed = outputs && snapshots.get(outputs)?.packed;
    if (!outputs || !packed?.size) {
      parts.push(JSON.stringify(cell));
      continue;
    }
    parts.push(JSON.stringify(fields).slice(0, -1), ',"outputs":[');
    for (let i = 0; i < outputs.length; i++) {
      if (i) parts.push(",");
      const bytes = packed.get(i);
      if (bytes) {
        const stream = new Response(bytes).body!.pipeThrough(new DecompressionStream("gzip"));
        parts.push(await new Response(stream).blob());
      } else {
        parts.push(JSON.stringify(outputs[i]));
      }
    }
    parts.push("]}");
  }
  parts.push("]}}");
  return new Blob(parts, { type: "application/json" });
}

export function notebookWriteBody(model: JupyterNotebookModel) {
  if (typeof DecompressionStream !== "undefined" &&
      model.content.cells.some(cell => cell.outputs && snapshots.get(cell.outputs)?.packed.size))
    return compressedWrite(model);
  return JSON.stringify({
    path: model.path, content: model.content, expectedLastModified: model.last_modified,
  });
}
