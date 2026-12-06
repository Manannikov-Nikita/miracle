import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { JupyterService } from "./jupyter-service.js";
import { problem } from "./project-store.js";

const connection = { connectionId: z.uuid() };
const directory = { ...connection, path: z.string().max(4096).default("") };
const notebook = {
  ...connection,
  path: z.string().min(1).max(4096).endsWith(".ipynb"),
};
const cellIndex = z.number().int().nonnegative();
const revision = { expectedLastModified: z.string().min(1).max(128) };
const mutation = { mutationId: z.string().min(1).max(160) };
const paging = {
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(100).optional(),
};
const kernel = { ...notebook, kernelName: z.string().min(1).max(255) };
export const jupyterActionSchemas = {
  connections: z.strictObject({ action: z.literal("connections") }),
  list: z.strictObject({ action: z.literal("list"), ...directory, ...paging }),
  read: z.strictObject({
    action: z.literal("read"),
    ...notebook,
    ...paging,
    cellIndex: cellIndex.optional(),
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
    cellIndex,
    source: z.string().max(1024 * 1024),
  }),
  run: z.strictObject({
    action: z.literal("run"),
    ...kernel,
    ...revision,
    ...mutation,
    cellIndex,
  }),
  complete: z.strictObject({
    action: z.literal("complete"),
    ...kernel,
    code: z.string().max(256 * 1024),
    cursorPos: z.number().int().nonnegative(),
  }),
  interrupt: z.strictObject({ action: z.literal("interrupt"), ...kernel }),
  close: z.strictObject({ action: z.literal("close"), ...kernel }),
  // Consumed by the board tool on the server. Raw output is never a chat response.
  output: z.strictObject({
    action: z.literal("output"),
    ...notebook,
    ...revision,
    cellIndex,
  }),
};
export const jupyterAgentActionSchema = z.discriminatedUnion("action", [
  jupyterActionSchemas.connections,
  jupyterActionSchemas.list,
  jupyterActionSchemas.read,
  jupyterActionSchemas.create,
  jupyterActionSchemas.edit,
  jupyterActionSchemas.run,
  jupyterActionSchemas.complete,
  jupyterActionSchemas.interrupt,
  jupyterActionSchemas.close,
  jupyterActionSchemas.output,
]);
export type JupyterAgentAction = z.infer<typeof jupyterAgentActionSchema>;
export interface JupyterAgentService {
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
const plain = (s: string | string[]) => (Array.isArray(s) ? s.join("") : s);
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
function cellSummary(
  doc: Notebook,
  index: number,
  detailed: boolean,
  sourceOffset = 0,
  sourceLimit = detailed ? 8192 : 380,
) {
  const cell = getCell(doc, index);
  const source = plain(cell.source);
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
function receipt(doc: Notebook, lastModified = doc.last_modified) {
  return {
    name: doc.name,
    path: doc.path,
    lastModified,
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
      case "interrupt": {
        const { id } = await runtime.agentKernel(
          connectionId,
          chat,
          action.kernelName,
          path,
          false,
        );
        await runtime.interrupt(connectionId, id, chat);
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
    if (action.action === "read") {
      if (
        action.cellIndex === undefined &&
        (action.sourceOffset !== undefined || action.sourceLimit !== undefined)
      )
        throw problem(400, "Для чтения фрагмента укажите индекс ячейки.");
      const offset = action.offset ?? 0;
      const cells =
        action.cellIndex === undefined
          ? doc.content.cells
              .slice(offset, offset + Math.min(action.limit ?? 20, 40))
              .map((_, i) => cellSummary(doc, offset + i, false))
          : [
              cellSummary(
                doc,
                action.cellIndex,
                true,
                action.sourceOffset,
                action.sourceLimit,
              ),
            ];
      return {
        ...receipt(doc),
        cells,
        ...(action.cellIndex === undefined &&
        offset + cells.length < doc.content.cells.length
          ? { nextOffset: offset + cells.length }
          : {}),
      };
    }
    assertRevision(doc, action.expectedLastModified);
    const index = action.cellIndex;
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
    if (action.action === "edit") {
      const existing = doc.content.cells[index];
      if (existing && plain(existing.source) === action.source)
        return { ...receipt(doc), cell: cellSummary(doc, index, true) };
      if (index === doc.content.cells.length)
        doc.content.cells.push({
          ...(doc.content.nbformat_minor >= 5 ? { id: randomUUID() } : {}),
          cell_type: "code",
          metadata: {},
          source: "",
          outputs: [],
          execution_count: null,
        });
      const cell = getCell(doc, index);
      cell.source = action.source;
      if (cell.cell_type === "code") {
        cell.outputs = [];
        cell.execution_count = null;
      }
    } else {
      const cell = getCell(doc, index);
      if (cell.cell_type !== "code")
        throw problem(400, "Выберите ячейку Python.");
      const code = plain(cell.source);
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
      cell.outputs = result.outputs;
      cell.execution_count = result.executionCount;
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
    const saved = await runtime.saveNotebook(
      connectionId,
      path,
      doc.content,
      action.expectedLastModified,
    );
    return {
      ...receipt(doc, saved.lastModified),
      cell: cellSummary(doc, index, true),
    };
  }

  return {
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
