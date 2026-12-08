import type { JupyterExecution, JupyterNotebookModel } from "../src/shared/jupyter";
import { notebookCellId, sourceText } from "../src/shared/notebook-cells";

/** Stateful Contents storage for notebook component tests. Addressed executes
 * commit their outputs on the fake server, as the real endpoint does. */
export function storedExecutions(request: (url: string, init?: RequestInit) => Promise<any>) {
  const files = new Map<string, JupyterNotebookModel>();
  const generations = new Map<string, number>();
  let version = 0;
  return async (url: string, init?: RequestInit) => {
    const kernel = url.slice(0, url.lastIndexOf("/"));
    const generation = generations.get(kernel) ?? 0;
    const data = await request(url, init);
    if (url.endsWith("/restart")) generations.set(kernel, generation + 1);
    const body = init?.body && JSON.parse(String(init.body));
    if (data?.type === "notebook" && data.content)
      files.set(data.path, structuredClone(data));
    if (body && url.endsWith("/contents") && init?.method === "PUT" && files.has(body.path) && data?.lastModified) {
      const file = files.get(body.path)!;
      file.content = body.content;
      file.last_modified = data.lastModified;
    }
    if (!url.endsWith("/execute") || !body?.path || !Array.isArray(data?.outputs) || data.persisted !== undefined ||
        generation !== (generations.get(kernel) ?? 0))
      return data;
    const file = files.get(body.path);
    if (!file) throw new Error("Unopened notebook path " + body.path);
    const index = file.content.cells.findIndex((cell, i) => notebookCellId(cell, i, file.last_modified) === body.cellId);
    if (index < 0) throw new Error("Unknown notebook cell " + body.cellId);
    const cell = file.content.cells[index], previousLastModified = file.last_modified;
    if (file.writable !== false) {
      file.content.cells[index] = { ...cell, outputs: data.outputs, execution_count: data.executionCount };
      file.last_modified = "execution-" + ++version;
    }
    return {
      ...data as JupyterExecution, previousCellId: body.cellId,
      cellId: notebookCellId(cell, index, file.last_modified), source: sourceText(cell.source),
      persisted: file.writable !== false, previousLastModified, lastModified: file.last_modified,
    };
  };
}
