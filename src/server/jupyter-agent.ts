import {
  asCellType,
  mergedCell,
  newCell,
  notebookCellId,
  notebookCellsEqual,
  sourceText,
  splitNotebookCell,
} from "../shared/notebook-cells.js";
import { z } from "zod";
import { jsonValuesEqual } from "../shared/json-values.js";
import { jupyterExecutionFailed, type JupyterCellExecution, type AgentCellExecutionState } from "../shared/jupyter.js";
import { executionCellId, recordNotebookCellsInPlace } from "./jupyter-cell-revisions.js";
import type { JupyterService } from "./jupyter-service.js";
import type { BrowserCellProgress } from "./jupyter-browser-executions.js";
import { problem } from "./project-store.js";
import type { NotebookCellTarget } from "../shared/agent-work.js";

const connection = { connectionId: z.uuid() };
const directory = { ...connection, path: z.string().max(4096).default("") };
const notebook = {
  ...connection,
  path: z.string().min(1).max(4096).endsWith(".ipynb"),
};
const notebookName = z.string().trim().min(1).max(255)
  .transform((name) => name.endsWith(".ipynb") ? name : `${name}.ipynb`)
  .describe("Notebook filename in the same directory. The .ipynb extension is optional.");
const cellIndex = z.number().int().nonnegative();
export const notebookCellSelector = {
  cellId: z.string().min(1).max(200).optional().describe("Exact cellId from the notebook or a chat reference"),
  cellIndex: cellIndex.optional(),
};
const revision = { expectedLastModified: z.string().min(1).max(128) };
const mutation = { mutationId: z.string().min(1).max(160) };
const paging = {
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).optional(),
};
const cellType = z.enum(["code", "markdown"]);
const structureOperation = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("insert"),
    cellType: cellType.default("code"),
    source: z
      .string()
      .max(1024 * 1024)
      .default(""),
  }),
  z.strictObject({ kind: z.literal("delete") }),
  z.strictObject({
    kind: z.literal("move"),
    toIndex: cellIndex.describe("Final cell index, from 0 to cellCount - 1"),
  }),
  z.strictObject({
    kind: z.literal("copy"),
    toIndex: cellIndex.describe(
      "Insertion index, from 0 to cellCount inclusive",
    ),
  }),
  z.strictObject({ kind: z.literal("changeType"), cellType }),
  z.strictObject({
    kind: z.literal("split"),
    cursorPos: cellIndex.describe("UTF-16 offset in the source"),
  }),
  z.strictObject({ kind: z.literal("mergeBelow") }),
]);
const kernel = { ...notebook, kernelName: z.string().min(1).max(255) };
export const jupyterActionSchemas = {
  connections: z.strictObject({ action: z.literal("connections") }),
  list: z.strictObject({ action: z.literal("list"), ...directory, ...paging }),
  read: z.strictObject({
    action: z.literal("read"),
    ...notebook,
    ...paging,
    ...notebookCellSelector,
    sourceOffset: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("For one cell, UTF-16 offset returned as nextSourceOffset"),
    sourceLimit: z
      .number()
      .int()
      .min(1)
      .max(8192)
      .optional()
      .describe(
        "Maximum UTF-16 units of cell source per page, preserving Unicode characters",
      ),
  }),
  create: z.strictObject({
    action: z.literal("create"),
    ...directory,
    ...mutation,
    name: notebookName.optional(),
  }),
  rename: z.strictObject({
    action: z.literal("rename"),
    ...notebook,
    ...revision,
    ...mutation,
    name: notebookName,
  }),
  edit: z.strictObject({
    action: z.literal("edit"),
    ...notebook,
    ...revision,
    ...mutation,
    ...notebookCellSelector,
    source: z.string().max(1024 * 1024),
  }),
  append: z.strictObject({
    action: z.literal("append"),
    ...notebook,
    ...revision,
    ...mutation,
    cells: z.array(z.strictObject({ cellType, source: z.string().max(1024 * 1024) })).min(1).max(64),
  }),
  export_result: z.strictObject({
    action: z.literal("export_result"),
    ...notebook,
    ...mutation,
    resultSetId: z.uuid(),
  }),
  manage: z.strictObject({
    action: z.literal("manage"),
    ...notebook,
    ...revision,
    ...mutation,
    ...notebookCellSelector,
    operation: structureOperation,
  }),
  run: z.strictObject({
    action: z.literal("run"),
    ...kernel,
    ...revision,
    ...mutation,
    ...notebookCellSelector,
  }),
  run_notebook: z.strictObject({
    action: z.literal("run_notebook"),
    ...kernel,
    ...revision,
    ...mutation,
  }),
  execution_status: z.strictObject({
    action: z.literal("execution_status"), ...notebook, ...mutation,
    waitMs: z.int().min(0).max(10_000).default(0),
  }),
  complete: z.strictObject({
    action: z.literal("complete"),
    ...kernel,
    code: z.string().max(256 * 1024),
    cursorPos: z.number().int().nonnegative(),
  }),
  interrupt: z.strictObject({ action: z.literal("interrupt"), ...kernel }),
  restart: z.strictObject({
    action: z.literal("restart"),
    ...kernel,
    ...mutation,
  }),
  close: z.strictObject({ action: z.literal("close"), ...kernel }),
  // Consumed by the board tool on the server. Raw output is never a chat response.
  output: z.strictObject({
    action: z.literal("output"),
    ...notebook,
    ...revision,
    ...notebookCellSelector,
  }),
};
export const jupyterAgentActionSchema = z.discriminatedUnion("action", [
  jupyterActionSchemas.connections,
  jupyterActionSchemas.list,
  jupyterActionSchemas.read,
  jupyterActionSchemas.create,
  jupyterActionSchemas.rename,
  jupyterActionSchemas.edit,
  jupyterActionSchemas.append,
  jupyterActionSchemas.export_result,
  jupyterActionSchemas.manage,
  jupyterActionSchemas.run,
  jupyterActionSchemas.run_notebook,
  jupyterActionSchemas.execution_status,
  jupyterActionSchemas.complete,
  jupyterActionSchemas.interrupt,
  jupyterActionSchemas.restart,
  jupyterActionSchemas.close,
  jupyterActionSchemas.output,
]);
export type JupyterAgentAction = z.infer<typeof jupyterAgentActionSchema>;
// Supplied by Miracle after validating the result ID, never by MCP input.
export type JupyterSnapshotLoader = (host: string) => Promise<{
  content: string; rowCount: number; partial: boolean | null;
}>;
export interface JupyterAgentService {
  profileScopeForConnection(id: string): string | undefined;
  validateCellTargets(targets: NotebookCellTarget[]): Promise<void>;
  agentAction(
    chatId: string,
    input: unknown,
    signal?: AbortSignal,
    loadSnapshot?: JupyterSnapshotLoader,
  ): Promise<unknown>;
  closeChat(chatId: string): Promise<void>;
}

const text = z.union([z.string(), z.array(z.string())]);
const object = z.record(z.string(), z.unknown());
const notebookModel = z.object({
  writable: z.boolean().optional(),
  type: z.literal("notebook"),
  path: z.string().max(4096),
  name: z.string().max(1000),
  last_modified: z.string().max(128),
  content: z
    .object({
      nbformat: z.literal(4),
      nbformat_minor: z.number().int(),
      metadata: object,
      cells: z.array(
        z
          .object({
            id: z.string().optional(),
            cell_type: z.string(),
            source: text,
            metadata: object,
            execution_count: z.number().nullable().optional(),
            outputs: z.array(z.unknown()).optional(),
          })
          .passthrough(),
      ),
    })
    .passthrough(),
});
type Notebook = z.infer<typeof notebookModel>;
const entry = z.object({
  type: z.enum(["notebook", "directory", "file"]),
  path: z.string().max(4096),
  name: z.string().max(1000),
});
const directoryModel = z.object({
  type: z.literal("directory"),
  content: z.array(entry),
});
const clipped = (s: string, n: number) =>
  s.length > n ? s.slice(0, n) + "…" : s;
function outputSummary(output: unknown, mimeLimit = 12) {
  if (!output || typeof output !== "object") return {};
  const o = output as Record<string, unknown>;
  const data =
    o.data && typeof o.data === "object"
      ? (o.data as Record<string, unknown>)
      : {};
  const value = o.text ?? o.evalue ?? data["text/plain"];
  const preview =
    typeof value === "string"
      ? value
      : Array.isArray(value)
        ? value.filter((s) => typeof s === "string").join("")
        : "";
  return {
    type:
      typeof o.output_type === "string"
        ? clipped(o.output_type, 64)
        : undefined,
    ...(typeof o.ename === "string" && { errorName: clipped(o.ename, 100) }),
    mimeTypes: Object.keys(data)
      .slice(0, mimeLimit)
      .map((m) => clipped(m, 128)),
    preview: clipped(preview, 400),
  };
}
function getCell(doc: Notebook, index: number) {
  const cell = doc.content.cells[index];
  if (!cell) throw problem(404, "Ячейка не найдена.");
  return cell;
}
function locateCells(doc: Notebook, requested: Set<string>) {
  const cells = doc.content.cells;
  const positions = new Map<string, number>();
  for (let index = 0; index < cells.length; index++) {
    const id = notebookCellId(cells[index], index, doc.last_modified);
    if (!requested.has(id)) continue;
    if (positions.has(id)) throw problem(409, "В ноутбуке повторяется идентификатор ячейки.");
    positions.set(id, index);
  }
  if (positions.size !== requested.size)
    throw problem(404, "Указанная ячейка отсутствует в этой версии ноутбука.", "ENTITY_NOT_FOUND");
  return positions;
}
function selectedCellIndex(doc: Notebook, selector: { cellId?: string; cellIndex?: number }) {
  const { cellId, cellIndex } = selector;
  if (cellId === undefined) return cellIndex;
  const match = locateCells(doc, new Set([cellId])).get(cellId)!;
  if (cellIndex !== undefined && cellIndex !== match)
    throw problem(409, "Позиция указанной ячейки изменилась. Прочитайте ячейку по идентификатору.");
  return match;
}
function manageCells(
  doc: Notebook,
  index: number,
  op: z.infer<typeof structureOperation>,
) {
  const { cells, nbformat_minor: minor } = doc.content;
  function insertionIndex(position: number) {
    if (position > cells.length)
      throw problem(400, "Позиция вставки за пределами ноутбука.");
    return position;
  }
  if (op.kind === "insert") {
    const target = insertionIndex(index);
    const fresh = asCellType(newCell(minor), op.cellType);
    cells.splice(target, 0, { ...fresh, source: op.source });
    return target;
  }
  const cell = getCell(doc, index);
  switch (op.kind) {
    case "delete":
      cells.splice(index, 1);
      return null;
    case "copy":
      cells.splice(insertionIndex(op.toIndex), 0, newCell(minor, cell));
      return op.toIndex;
    case "move":
      getCell(doc, op.toIndex);
      cells.splice(index, 1);
      cells.splice(op.toIndex, 0, cell);
      return op.toIndex;
    case "changeType":
      cells[index] = asCellType(cell, op.cellType);
      return index;
    case "split": {
      const pair = splitNotebookCell(cell, minor, op.cursorPos);
      if (!pair) throw problem(400, "Недопустимая позиция разделения ячейки.");
      cells.splice(index, 1, ...pair);
      return index;
    }
    case "mergeBelow": {
      const merged = mergedCell(cell, getCell(doc, index + 1));
      if (!merged)
        throw problem(
          409,
          "В ячейках находятся разные вложения с одинаковым именем.",
        );
      cells.splice(index, 2, merged);
      return index;
    }
  }
}

function cellSummary(
  doc: Notebook,
  index: number,
  detailed: boolean,
  sourceOffset = 0,
  sourceLimit = detailed ? 8192 : 380,
) {
  const cell = getCell(doc, index);
  const source = sourceText(cell.source);
  // Return exact, composable chunks, including a complete pair on a page boundary.
  if (
    sourceOffset > source.length ||
    (sourceOffset > 0 && (source.codePointAt(sourceOffset - 1) ?? 0) > 0xffff)
  )
    throw problem(400, "Недопустимое смещение в исходном коде ячейки.");
  let end = Math.min(sourceOffset + sourceLimit, source.length);
  if ((source.codePointAt(end - 1) ?? 0) > 0xffff) end++;
  return {
    cellIndex: index,
    cellId: notebookCellId(cell, index, doc.last_modified),
    cellType: clipped(cell.cell_type, 64),
    source: source.slice(sourceOffset, end),
    sourceLength: source.length,
    sourceOffset,
    ...(end < source.length ? { nextSourceOffset: end } : {}),
    executionCount: cell.execution_count,
    outputCount: cell.outputs?.length ?? 0,
    ...(detailed
      ? {
          outputs: (cell.outputs ?? [])
            .slice(0, 8)
            .map((output) => outputSummary(output)),
        }
      : {}),
  };
}
function receipt(doc: Notebook) {
  return {
    name: doc.name,
    path: doc.path,
    lastModified: doc.last_modified,
    cellCount: doc.content.cells.length,
  };
}
function assertRevision(doc: Notebook, expected: string) {
  if (doc.last_modified !== expected)
    throw problem(
      409,
      "Ноутбук изменён на сервере. Прочитайте его перед повторной операцией.",
      "REVISION_CONFLICT",
    );
}
function ensureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw problem(409, "Действие с ноутбуком отменено.");
}

async function readNotebook(runtime: JupyterService, connectionId: string, path: string, signal?: AbortSignal) {
  const doc = notebookModel.parse(await runtime.getContents(connectionId, path));
  ensureActive(signal);
  if (doc.path !== path) throw problem(409, "Путь открытого ноутбука изменился.");
  return doc;
}

const batchMetadata = z.object({
  path: z.string(), last_modified: z.string(), writable: z.boolean().optional(),
  content: z.unknown().optional(),
});

type AgentCellRun = {
  state: AgentCellExecutionState;
  chatId: string;
  kernelName: string;
  expectedLastModified: string;
  cellIndex?: number;
  batch?: { admitted: AbortSignal; checkInterrupted: () => void; document: Notebook };
};

function admissionPhase(runtime: JupyterService, state: AgentCellExecutionState, phase: "preparing" | "waiting") {
  if (state.phase === phase) return;
  state.status = phase === "waiting" ? "queued" : "running";
  state.phase = phase;
  runtime.notifyAgentExecution(state);
}

async function claimExecution(runtime: JupyterService, state: AgentCellExecutionState, signal?: AbortSignal) {
  await runtime.claimNotebook(state.connectionId, state.path, state.cellId, signal,
    () => admissionPhase(runtime, state, "waiting"));
  admissionPhase(runtime, state, "preparing");
}

function executeNotebookCell(
  runtime: JupyterService, connectionId: string, path: string, cellId: string, kernelId: string,
  agent: AgentCellRun | undefined, signal?: AbortSignal, report?: BrowserCellProgress,
) {
  const execute = async (admitted: AbortSignal) => {
    const fileScope = runtime.notebookFileScope(connectionId);
    let doc: Notebook;
    if (agent?.batch) {
      // The batch already owns this notebook. Confirm the remote revision
      // before executing each next cell without downloading every prior output.
      const metadata = await runtime.getContents(connectionId, path, false);
      const current = batchMetadata.parse(metadata);
      ensureActive(admitted);
      if (current.path !== path || current.last_modified !== agent.expectedLastModified)
        throw problem(409, "Ноутбук изменён на сервере. Обновите его перед продолжением.", "REVISION_CONFLICT");
      if (current.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
      doc = current.content != null ? notebookModel.parse(metadata)
        : current.writable === undefined ? await readNotebook(runtime, connectionId, path, admitted)
        : agent.batch.document;
    } else {
      doc = await readNotebook(runtime, connectionId, path, admitted);
    }
    if (agent) {
      assertRevision(doc, agent.expectedLastModified);
      if (doc.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
    }
    const target = agent ? cellId : executionCellId(runtime, connectionId, path, cellId, doc.last_modified);
    let index = selectedCellIndex(doc, { cellId: target, cellIndex: agent?.cellIndex })!;
    const cell = getCell(doc, index);
    if (cell.cell_type !== "code") throw problem(400, "Выберите ячейку Python.");
    const source = sourceText(cell.source);
    if (source.length > 1024 * 1024) throw problem(413, "Код ячейки превышает допустимый размер.");
    agent?.batch?.checkInterrupted();
    report?.("running");
    const state = agent?.state;
    if (state) {
      Object.assign(state, { status: "running", phase: "connecting", lastActivityAt: Date.now() });
      runtime.notifyAgentExecution(state);
    }
    const result = await runtime.execute(connectionId, kernelId, source, agent?.chatId, admitted, state
      ? (lastKernelMessage) => Object.assign(state, { phase: "executing", lastKernelMessage, lastActivityAt: Date.now() })
      : undefined);
    if (state) Object.assign(state, { phase: "saving", lastActivityAt: Date.now() });
    ensureActive(admitted);
    const initialSpec = doc.content.metadata.kernelspec;
    const spec = agent && runtime.listConnections().find((conn) => conn.id === connectionId)
      ?.kernels.find((kernel) => kernel.name === agent.kernelName);
    for (;;) {
      const previousLastModified = doc.last_modified;
      const previousCellId = notebookCellId(doc.content.cells[index], index, previousLastModified);
      const persisted = doc.writable !== false;
      if (persisted) {
        doc.content.cells[index] = {
          ...doc.content.cells[index], outputs: result.outputs, execution_count: result.executionCount,
        };
        if (spec && jsonValuesEqual(initialSpec, doc.content.metadata.kernelspec)) {
          doc.content.metadata.kernelspec = { name: spec.name, display_name: spec.displayName, language: "python" };
        }
        try {
          const saved = await runtime.saveNotebook(
            connectionId,
            path,
            doc.content,
            previousLastModified,
            true,
            admitted,
          );
          recordNotebookCellsInPlace(
            runtime,
            fileScope,
            path,
            previousLastModified,
            saved.lastModified,
            doc.content.cells.length,
          );
          doc.last_modified = saved.lastModified;
        } catch (error) {
          // A whole-notebook run must never incorporate someone else's edits to later code.
          if (
            agent?.batch ||
            !(
              error instanceof Error &&
              "code" in error &&
              error.code === "REVISION_CONFLICT"
            )
          )
            throw error;
          // Merge only the completed cell's output. No retry may re-execute Python.
          const latest = await readNotebook(
            runtime,
            connectionId,
            path,
            admitted,
          );
          if (
            latest.writable === false ||
            latest.last_modified === previousLastModified
          )
            throw error;
          const resolved = executionCellId(
            runtime,
            connectionId,
            path,
            previousCellId,
            latest.last_modified,
          );
          if (resolved.startsWith("legacy:") && resolved === previousCellId)
            throw error;
          const latestIndex = selectedCellIndex(latest, { cellId: resolved })!;
          if (!notebookCellsEqual(cell, getCell(latest, latestIndex)))
            throw error;
          doc = latest;
          index = latestIndex;
          continue;
        }
      }
      const execution: JupyterCellExecution = {
        ...result, source, previousCellId, cellId: notebookCellId(doc.content.cells[index], index, doc.last_modified),
        previousLastModified, lastModified: doc.last_modified, persisted,
      };
      return { execution, doc, index };
    }
  };
  // A batch already owns the notebook and kernel. Re-queuing here would deadlock.
  return agent?.batch ? execute(agent.batch.admitted)
    : runtime.duringNotebookExecution(connectionId, path, cellId, kernelId, signal, execute,
      () => agent ? admissionPhase(runtime, agent.state, "waiting") : report?.("queued"));
}

async function runNotebook(
  runtime: JupyterService, chatId: string,
  action: Extract<JupyterAgentAction, { action: "run_notebook" }>,
  state: AgentCellExecutionState, signal?: AbortSignal,
) {
  const { connectionId, path, kernelName } = action;
  await claimExecution(runtime, state, signal);
  let doc = await readNotebook(runtime, connectionId, path, signal);
  assertRevision(doc, action.expectedLastModified);
  if (doc.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
  const indices = doc.content.cells.flatMap((cell, index) =>
    cell.cell_type === "code" && sourceText(cell.source).trim() ? [index] : []);
  if (!indices.length) throw problem(400, "В ноутбуке нет непустых ячеек Python.");
  state.totalCodeCells = indices.length;
  state.completedCodeCells = 0;
  state.cellIndex = indices[0];
  state.cellId = notebookCellId(getCell(doc, indices[0]), indices[0], doc.last_modified);
  runtime.notifyAgentExecution(state);
  const kernel = await runtime.agentKernel(connectionId, chatId, kernelName, path);
  const checkInterrupted = runtime.watchKernelInterrupt(connectionId, kernel.id, chatId);
  return runtime.duringNotebookExecution(connectionId, path, undefined, kernel.id, signal, async (admitted) => {
    const recent: number[] = [];
    let failedCellIndex: number | undefined;
    for (const cellIndex of indices) {
      ensureActive(admitted);
      const cellId = notebookCellId(getCell(doc, cellIndex), cellIndex, doc.last_modified);
      Object.assign(state, { cellIndex, cellId, lastKernelMessage: undefined, lastActivityAt: Date.now() });
      if (cellIndex !== indices[0]) runtime.notifyAgentExecution(state);
      const result = await executeNotebookCell(runtime, connectionId, path, cellId, kernel.id, {
        state, chatId, kernelName, expectedLastModified: doc.last_modified, cellIndex,
        batch: { admitted, checkInterrupted, document: doc },
      });
      doc = result.doc;
      state.completedCodeCells = (state.completedCodeCells ?? 0) + 1;
      recent.push(cellIndex);
      if (recent.length > 8) recent.shift();
      if (jupyterExecutionFailed(result.execution)) {
        failedCellIndex = cellIndex;
        break;
      }
    }
    // Generate all IDs at the final revision, including positional IDs from nbformat 4.0–4.4.
    const cells = recent.map((cellIndex) => {
      const cell = getCell(doc, cellIndex);
      const outputs = cell.outputs ?? [];
      const last = outputs.find((output) => output && typeof output === "object" &&
        "output_type" in output && output.output_type === "error") ?? outputs.at(-1);
      return {
        cellIndex, cellId: notebookCellId(cell, cellIndex, doc.last_modified),
        executionCount: cell.execution_count, outputCount: outputs.length,
        ...(last && typeof last === "object" ? { output: outputSummary(last, 3) } : {}),
      };
    });
    return {
      ...receipt(doc), status: failedCellIndex === undefined ? "ok" : "error",
      totalCodeCells: indices.length, completedCodeCells: state.completedCodeCells,
      failedCellIndex, cells,
    };
  }, () => admissionPhase(runtime, state, "waiting"));
}

export async function runBrowserNotebookCell(
  runtime: JupyterService, connectionId: string, kernelId: string,
  input: { path: string; cellId: string; mutationId: string }, signal?: AbortSignal, report?: BrowserCellProgress,
): Promise<JupyterCellExecution> {
  const { execution } = await executeNotebookCell(runtime, connectionId, input.path, input.cellId, kernelId, undefined, signal, report);
  return execution;
}

export function createJupyterAgentService(
  runtime: JupyterService,
): JupyterAgentService {
  async function perform(
    chat: string,
    action: JupyterAgentAction,
    signal?: AbortSignal,
    state?: AgentCellExecutionState,
    loadSnapshot?: JupyterSnapshotLoader,
  ) {
    ensureActive(signal);
    if (action.action === "connections")
      return { connections: runtime.listConnections() };
    const { connectionId, path } = action;
    switch (action.action) {
      case "run_notebook":
        return runNotebook(runtime, chat, action, state!, signal);
      case "export_result": {
        if (!loadSnapshot) throw problem(403, "Нет доступа к снимку SQL.");
        const connection = runtime.listConnections().find(({ id }) => id === connectionId);
        if (!connection) throw problem(404, "Подключитесь к Jupyter заново.");
        const host = "sshHost" in connection ? connection.sshHost : connection.host;
        if (!host) throw problem(404, "Подключитесь к Jupyter заново.");
        const snapshot = await loadSnapshot(host);
        const saved = await runtime.createSnapshotFile(connectionId, path, snapshot.content, signal);
        return {
          ...saved, resultSetId: action.resultSetId, rowCount: snapshot.rowCount, partial: snapshot.partial,
          loadWith: `import json\nwith open("${saved.name}", encoding="utf-8") as f:\n    snapshot = json.load(f)\n# snapshot["columns"] holds names, snapshot["rows"] holds arrays`,
        };
      }
      case "execution_status":
        return runtime.agentExecutionStatus(connectionId, chat, path, action.mutationId, action.waitMs);
      case "list": {
        const response = directoryModel.safeParse(
          await runtime.getContents(connectionId, path),
        );
        if (!response.success) throw problem(400, "Выберите каталог Jupyter.");
        const { content } = response.data,
          offset = action.offset ?? 0;
        return {
          path,
          total: content.length,
          entries: content.slice(offset, offset + (action.limit ?? 40)),
        };
      }
      case "create":
        return receipt(
          notebookModel.parse(await runtime.createNotebook(connectionId, path, action.name, signal)),
        );
      case "rename":
        return runtime.renameNotebook(connectionId, path, action.name, action.expectedLastModified, signal);
      case "complete": {
        const { id } = await runtime.agentKernel(
          connectionId,
          chat,
          action.kernelName,
          path,
        );
        return runtime.complete(
          connectionId,
          id,
          action.code,
          action.cursorPos,
          signal,
          chat,
        );
      }
      case "interrupt":
      case "restart": {
        const { id } = await runtime.agentKernel(
          connectionId,
          chat,
          action.kernelName,
          path,
          false,
        );
        if (action.action === "restart")
          await runtime.restartKernel(connectionId, id, chat);
        else await runtime.interrupt(connectionId, id, chat);
        return { ok: true };
      }
      case "close":
        await runtime.closeAgentKernel(
          connectionId,
          chat,
          action.kernelName,
          path,
        );
        return { ok: true };
    }
    if (action.action === "run") {
      const current = await readNotebook(runtime, connectionId, path, signal);
      assertRevision(current, action.expectedLastModified);
      if (current.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
      const position = selectedCellIndex(current, action);
      if (position === undefined) throw problem(400, "Укажите cellId или cellIndex.");
      const cellId = notebookCellId(getCell(current, position), position, current.last_modified);
      Object.assign(state!, { cellId, cellIndex: position });
      runtime.notifyAgentExecution(state!);
      await claimExecution(runtime, state!, signal);
      const kernel = await runtime.agentKernel(connectionId, chat, action.kernelName, path);
      const { execution, doc, index } = await executeNotebookCell(runtime, connectionId, path, cellId, kernel.id, {
        state: state!, chatId: chat, kernelName: action.kernelName, expectedLastModified: action.expectedLastModified, cellIndex: action.cellIndex,
      }, signal);
      return { ...receipt(doc), status: jupyterExecutionFailed(execution) ? "error" : "ok", cell: cellSummary(doc, index, true) };
    }
    const doc = await readNotebook(runtime, connectionId, path, signal);
    if (action.action !== "read") assertRevision(doc, action.expectedLastModified);
    if (action.action === "append") {
      if (doc.writable === false)
        throw problem(403, "Ноутбук открыт только для чтения.");
      await runtime.claimNotebook(connectionId, path, undefined, signal);
      ensureActive(signal);
      const start = doc.content.cells.length;
      for (const { cellType, source } of action.cells)
        doc.content.cells.push({
          ...asCellType(newCell(doc.content.nbformat_minor), cellType),
          source,
        });
      const scope = runtime.notebookFileScope(connectionId);
      const saved = await runtime.saveNotebook(
        connectionId,
        path,
        doc.content,
        doc.last_modified,
        true,
        signal,
      );
      recordNotebookCellsInPlace(
        runtime,
        scope,
        path,
        doc.last_modified,
        saved.lastModified,
        start,
      );
      doc.last_modified = saved.lastModified;
      return {
        ...receipt(doc),
        cells: action.cells.map(({ cellType }, i) => ({
          cellIndex: start + i,
          cellType,
          cellId: notebookCellId(
            doc.content.cells[start + i],
            start + i,
            saved.lastModified,
          ),
        })),
      };
    }
    const index = selectedCellIndex(doc, action);
    if (action.action === "read") {
      if (
        index === undefined &&
        (action.sourceOffset !== undefined || action.sourceLimit !== undefined)
      )
        throw problem(400, "Для чтения фрагмента укажите ячейку.");
      const offset = action.offset ?? 0;
      const cells =
        index === undefined
          ? doc.content.cells
              .slice(offset, offset + Math.min(action.limit ?? 20, 40))
              .map((_, i) => cellSummary(doc, offset + i, false))
          : [
              cellSummary(
                doc,
                index,
                true,
                action.sourceOffset,
                action.sourceLimit,
              ),
            ];
      return {
        ...receipt(doc),
        cells,
        ...(index === undefined &&
        offset + cells.length < doc.content.cells.length
          ? { nextOffset: offset + cells.length }
          : {}),
      };
    }
    if (index === undefined) throw problem(400, "Укажите cellId или cellIndex.");
    if (action.action === "output") {
      const cell = getCell(doc, index);
      if (!cell.outputs?.length) throw problem(400, "У ячейки нет результата.");
      return {
        name: doc.name,
        path: doc.path,
        last_modified: doc.last_modified,
        cellIndex: index,
        cellId: notebookCellId(cell, index, doc.last_modified),
        outputs: cell.outputs,
      };
    }
    if (doc.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
    const currentCell = doc.content.cells[index];
    const previousCount = doc.content.cells.length;
    const changesStructure = action.action === "manage" && action.operation.kind !== "changeType";
    const id = currentCell && !changesStructure ? notebookCellId(currentCell, index, doc.last_modified) : undefined;
    await runtime.claimNotebook(connectionId, path, id, signal);
    ensureActive(signal);
    async function unchangedCell() {
      // Regular writes check the base revision in saveNotebook. A no-op can
      // also have waited behind a queued run, so verify its receipt's revision.
      const current = await readNotebook(runtime, connectionId, path, signal);
      assertRevision(current, doc.last_modified);
      return { ...receipt(current), cell: cellSummary(current, index!, true) };
    }
    let resultIndex: number | null = index;
    if (action.action === "manage") {
      const op = action.operation;
      if (
        (op.kind === "move" && op.toIndex === index) ||
        (op.kind === "changeType" &&
          doc.content.cells[index]?.cell_type === op.cellType)
      )
        return unchangedCell();
      resultIndex = manageCells(doc, index, op);
    } else if (action.action === "edit") {
      const existing = doc.content.cells[index];
      if (existing && sourceText(existing.source) === action.source)
        return unchangedCell();
      if (index === doc.content.cells.length)
        doc.content.cells.push(newCell(doc.content.nbformat_minor));
      getCell(doc, index).source = action.source;
    }
    const fileScope = runtime.notebookFileScope(connectionId);
    const saved = await runtime.saveNotebook(connectionId, path, doc.content, doc.last_modified, true, signal);
    if (!changesStructure) {
      recordNotebookCellsInPlace(runtime, fileScope, path, doc.last_modified, saved.lastModified, previousCount);
    }
    doc.last_modified = saved.lastModified;
    return {
      ...receipt(doc),
      cell: resultIndex === null ? null : cellSummary(doc, resultIndex, true),
    };
  }

  return {
    profileScopeForConnection: (id) => runtime.profileScopeForConnection(id),
    async validateCellTargets(targets) {
      const groups = new Map<string, NotebookCellTarget[]>();
      for (const target of targets) {
        const key = JSON.stringify([target.connectionId, target.path]);
        const group = groups.get(key);
        if (group) group.push(target);
        else groups.set(key, [target]);
      }
      for (const group of groups.values()) {
        const { connectionId, path } = group[0];
        const doc = notebookModel.parse(
          await runtime.getContents(connectionId, path),
        );
        if (doc.path !== path)
          throw problem(404, "Ноутбук не найден.", "ENTITY_NOT_FOUND");
        locateCells(doc, new Set(group.map(({ id }) => id)));
      }
    },
    async agentAction(chatId, input, signal, loadSnapshot) {
      const action = jupyterAgentActionSchema.parse(input);
      if (action.action === "execution_status" || !("mutationId" in action))
        return perform(chatId, action, signal);
      const state: AgentCellExecutionState | undefined =
        action.action === "run" || action.action === "run_notebook"
          ? {
              connectionId: action.connectionId,
              path: action.path,
              mutationId: action.mutationId,
              ...(action.action === "run" && {
                cellIndex: action.cellIndex,
                cellId: action.cellId,
              }),
              status: "running",
              phase: "preparing",
              startedAt: Date.now(),
              lastActivityAt: Date.now(),
            }
          : undefined;
      return runtime.mutateOnce(
        action.connectionId,
        chatId,
        action.mutationId,
        JSON.stringify(action),
        () => perform(chatId, action, signal, state, loadSnapshot),
        state,
      );
    },
    closeChat(chatId) {
      return runtime.closeChat(chatId);
    },
  };
}
