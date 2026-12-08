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
import { jupyterExecutionFailed } from "../shared/jupyter.js";
import type { JupyterService } from "./jupyter-service.js";
import { problem } from "./project-store.js";
import type { NotebookCellTarget } from "../shared/agent-work.js";

const connection = { connectionId: z.uuid() };
const directory = { ...connection, path: z.string().max(4096).default("") };
const notebook = {
  ...connection,
  path: z.string().min(1).max(4096).endsWith(".ipynb"),
};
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
  }),
  edit: z.strictObject({
    action: z.literal("edit"),
    ...notebook,
    ...revision,
    ...mutation,
    ...notebookCellSelector,
    source: z.string().max(1024 * 1024),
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
  jupyterActionSchemas.edit,
  jupyterActionSchemas.manage,
  jupyterActionSchemas.run,
  jupyterActionSchemas.complete,
  jupyterActionSchemas.interrupt,
  jupyterActionSchemas.restart,
  jupyterActionSchemas.close,
  jupyterActionSchemas.output,
]);
export type JupyterAgentAction = z.infer<typeof jupyterAgentActionSchema>;
export interface JupyterAgentService {
  validateCellTargets(targets: NotebookCellTarget[]): Promise<void>;
  agentAction(
    chatId: string,
    input: unknown,
    signal?: AbortSignal,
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
function outputSummary(output: unknown) {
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
    mimeTypes: Object.keys(data)
      .slice(0, 12)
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
      ? { outputs: (cell.outputs ?? []).slice(0, 8).map(outputSummary) }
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
    );
}
function ensureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw problem(409, "Действие с ноутбуком отменено.");
}

export function createJupyterAgentService(
  runtime: JupyterService,
): JupyterAgentService {
  async function perform(
    chat: string,
    action: JupyterAgentAction,
    signal?: AbortSignal,
  ) {
    ensureActive(signal);
    if (action.action === "connections")
      return { connections: runtime.listConnections() };
    const { connectionId, path } = action;
    switch (action.action) {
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
          notebookModel.parse(await runtime.createNotebook(connectionId, path)),
        );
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
    const doc = notebookModel.parse(
      await runtime.getContents(connectionId, path),
    );
    ensureActive(signal);
    if (doc.path !== path) throw problem(409, "Путь открытого ноутбука изменился.");
    if (action.action !== "read") assertRevision(doc, action.expectedLastModified);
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
        outputs: cell.outputs,
      };
    }
    if (doc.writable === false) throw problem(403, "Ноутбук открыт только для чтения.");
    const currentCell = doc.content.cells[index];
    const previousKernelspec = doc.content.metadata.kernelspec;
    const changesStructure = action.action === "manage" && action.operation.kind !== "changeType";
    const id = currentCell && !changesStructure ? notebookCellId(currentCell, index, doc.last_modified) : undefined;
    runtime.claimNotebook(connectionId, path, id);
    let resultIndex: number | null = index;
    let status: "ok" | "error" | undefined;
    if (action.action === "manage") {
      const op = action.operation;
      if (
        (op.kind === "move" && op.toIndex === index) ||
        (op.kind === "changeType" &&
          doc.content.cells[index]?.cell_type === op.cellType)
      )
        return { ...receipt(doc), cell: cellSummary(doc, index, true) };
      resultIndex = manageCells(doc, index, op);
    } else if (action.action === "edit") {
      const existing = doc.content.cells[index];
      if (existing && sourceText(existing.source) === action.source)
        return { ...receipt(doc), cell: cellSummary(doc, index, true) };
      if (index === doc.content.cells.length)
        doc.content.cells.push(newCell(doc.content.nbformat_minor));
      getCell(doc, index).source = action.source;
    } else {
      const cell = getCell(doc, index);
      if (cell.cell_type !== "code")
        throw problem(400, "Выберите ячейку Python.");
      const code = sourceText(cell.source);
      if (code.length > 1024 * 1024)
        throw problem(413, "Код ячейки превышает допустимый размер.");
      const { id } = await runtime.agentKernel(
        connectionId,
        chat,
        action.kernelName,
        path,
      );
      const result = await runtime.execute(
        connectionId,
        id,
        code,
        chat,
        signal,
      );
      status = jupyterExecutionFailed(result) ? "error" : "ok";
      doc.content.cells[index] = {
        ...cell, outputs: result.outputs, execution_count: result.executionCount,
      };
      const spec = runtime
        .listConnections()
        .find((c) => c.id === connectionId)
        ?.kernels.find((k) => k.name === action.kernelName);
      if (spec)
        doc.content.metadata.kernelspec = {
          name: spec.name,
          display_name: spec.displayName,
          language: "python",
        };
    }
    ensureActive(signal);
    const save = (model: Notebook) =>
      runtime.saveNotebook(connectionId, path, model.content, model.last_modified);
    let updated = doc;
    let saved;
    try {
      saved = await save(doc);
    } catch (error) {
      // Other cells can be edited while Python is busy. Keep the completed
      // output if the addressed cell is still exactly the one that was run.
      if (action.action !== "run" || !id || id.startsWith("legacy:") ||
          !(error instanceof Error && "code" in error && error.code === "REVISION_CONFLICT")) throw error;
      const latest = notebookModel.parse(await runtime.getContents(connectionId, path));
      ensureActive(signal);
      if (latest.path !== path || latest.writable === false) throw error;
      const next = selectedCellIndex(latest, { cellId: id });
      if (next === undefined || !notebookCellsEqual(currentCell, latest.content.cells[next])) throw error;
      const executed = doc.content.cells[index];
      latest.content.cells[next] = {
        ...latest.content.cells[next], outputs: executed.outputs, execution_count: executed.execution_count,
      };
      if (jsonValuesEqual(previousKernelspec, latest.content.metadata.kernelspec) &&
          doc.content.metadata.kernelspec !== undefined)
        latest.content.metadata.kernelspec = doc.content.metadata.kernelspec;
      saved = await save(latest);
      updated = latest;
      resultIndex = next;
    }
    updated.last_modified = saved.lastModified;
    return {
      ...receipt(updated),
      ...(status && { status }),
      cell: resultIndex === null ? null : cellSummary(updated, resultIndex, true),
    };
  }

  return {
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
        const doc = notebookModel.parse(await runtime.getContents(connectionId, path));
        if (doc.path !== path) throw problem(404, "Ноутбук не найден.", "ENTITY_NOT_FOUND");
        locateCells(doc, new Set(group.map(({ id }) => id)));
      }
    },
    async agentAction(chatId, input, signal) {
      const action = jupyterAgentActionSchema.parse(input);
      if (!("mutationId" in action)) return perform(chatId, action, signal);
      return runtime.mutateOnce(
        action.connectionId,
        chatId,
        action.mutationId,
        JSON.stringify(action),
        () => perform(chatId, action, signal),
      );
    },
    closeChat(chatId) {
      return runtime.closeChat(chatId);
    },
  };
}
