import { z } from "zod";
import {
  applyVisualTableLayout,
  resolveBoardSqlTable,
  savedBoardSqlTable,
  storedVisualTableLayout,
  visualTableLayout,
  visualTableResultColumns,
} from "../shared/board-table-layout.js";
import { tableSpecSchema } from "../shared/table-schema.js";
import { createTableSpec, snapshotTableSpec } from "../shared/tableModel.js";
import {
  tableColumnWidths,
  type TableColumnOptions,
  type TableSpec,
} from "../shared/tableTypes.js";
import type { BoardNodeData, ResultSet } from "../shared/types.js";
import {
  canEditVisualTableCell,
  visualTableSpecSchema,
  VISUAL_TABLE_LIMITS as limits,
  type VisualTableSpec,
} from "../shared/visual-table.js";
import type { AgentToolServices } from "./agents/manager.js";
import { toolInputSchema } from "./agents/tool-schema.js";
import { previewTableData } from "./board-table-preview.js";
import { problem } from "./project-store.js";
import type { WorkspaceOperations } from "./workspace-operations.js";

const key = z.string().min(1).max(200);
const scalar = z.union([
  z.string().max(limits.cellLength),
  z.number(),
  z.boolean(),
  z.null(),
]);
const formula = z.string().max(limits.formulaLength);
const width = z
  .number()
  .int()
  .min(tableColumnWidths.visual.min)
  .max(tableColumnWidths.visual.max);
const layout = tableSpecSchema.shape;
const columnEdit = layout.columns.unwrap().valueType.strict().extend({
  id: key,
  width: width.optional(),
  formula: formula.nullish(),
});
const tablePatch = z.strictObject({
  id: z.uuid(),
  nodeId: key,
  baseRevision: z.number().int().nonnegative(),
  mutationId: z.uuid(),
  appearance: layout.appearance
    .nullable()
    .describe(
      "Merge provided appearance fields. null resets all table appearance.",
    ),
  tableFillHeight: z.boolean().optional(),
  density: layout.density,
  wrap: layout.wrap,
  frozenColumns: layout.frozenColumns,
  order: layout.order,
  filters: layout.filters,
  sort: layout.sort.nullable(),
  pivot: layout.pivot.nullable(),
  reshape: layout.reshape.nullable(),
  columns: z
    .array(columnEdit)
    .min(1)
    .max(limits.columns)
    .optional()
    .describe(
      "Merge by existing source column id. Set formula:null to clear a formula.",
    ),
  newColumns: z
    .array(
      z.strictObject({
        id: key,
        name: key,
        type: z.enum(["number", "text", "boolean"]),
        formula: formula.optional(),
        width: width.optional(),
      }),
    )
    .min(1)
    .max(limits.columns)
    .optional(),
  appendRows: z
    .array(z.strictObject({ id: key, values: z.record(key, scalar) }))
    .min(1)
    .max(limits.manualRows)
    .optional(),
  cells: z
    .array(
      z.union([
        z.strictObject({ rowId: key, columnId: key, value: scalar }),
        z.strictObject({ rowId: key, columnId: key, reset: z.literal(true) }),
      ]),
    )
    .min(1)
    .max(500)
    .optional()
    .describe(
      "Local overrides. For SQL use resultSetId:originalZeroBasedIndex. reset restores the calculated or original value.",
    ),
});
type Patch = z.infer<typeof tablePatch>;
export const tablePatchInputSchema = toolInputSchema(tablePatch);

const invalid = (message: string) =>
  problem(422, message, "BOARD_TABLE_INVALID");
function updateGrid(grid: VisualTableSpec, args: Patch) {
  const columns = [...grid.columns, ...(args.newColumns ?? [])];
  const formulas = new Map(
    args.columns
      ?.filter((c) => c.formula !== undefined)
      .map((c) => [c.id, c.formula]),
  );
  let next = visualTableSpecSchema.parse({
    ...grid,
    columns: columns.map((column) => {
      if (!formulas.has(column.id)) return column;
      if ("sourceColumnId" in column && column.sourceColumnId)
        throw invalid("Для формулы добавьте отдельный столбец.");
      return { ...column, formula: formulas.get(column.id) ?? undefined };
    }),
    ...(args.appendRows && {
      rows: [...(grid.rows ?? []), ...args.appendRows],
    }),
  });
  if (args.cells) {
    const cellKey = (cell: { rowId: string; columnId: string }) =>
      JSON.stringify([cell.rowId, cell.columnId]);
    const edits = new Map(next.edits.map((edit) => [cellKey(edit), edit]));
    for (const cell of args.cells) {
      if (!canEditVisualTableCell(next, cell.rowId, cell.columnId))
        throw invalid("Строка или столбец не найдены.");
      if ("reset" in cell) edits.delete(cellKey(cell));
      else edits.set(cellKey(cell), cell);
    }
    next = visualTableSpecSchema.parse({ ...next, edits: [...edits.values()] });
  }
  return next;
}

function tableChanges(
  data: BoardNodeData,
  result: ResultSet | undefined,
  args: Patch,
  slide: boolean,
) {
  let grid =
    data.view === "custom"
      ? undefined
      : savedBoardSqlTable(data, result, data.kind === "result" && slide);
  const editRows = Boolean(
    args.cells ||
    args.appendRows ||
    args.newColumns ||
    args.columns?.some((c) => c.formula !== undefined),
  );
  if (editRows && !grid) {
    if (data.view === "custom")
      throw invalid(
        "Для формул переключите блок в таблицу или обычный график.",
      );
    // Converting an old snapshot with an inactive sheet would discard it.
    if (result && !data.visualTable)
      grid = resolveBoardSqlTable(
        result,
        undefined,
        data.table,
        data.visibleColumns,
      );
    if (!grid)
      throw invalid("Снимок недоступен для редактирования строк или формул.");
  }
  if (grid && editRows) grid = updateGrid(grid, args);
  const source = grid
    ? visualTableResultColumns(grid, result?.columns)
    : result?.columns;
  if (!source) throw invalid("Источник таблицы не найден.");
  const before = grid
    ? visualTableLayout(grid, data.table, result?.columns, data.visibleColumns)
    : data.table
      ? snapshotTableSpec(source, data.table)
      : createTableSpec(source, data.visibleColumns);
  const after: TableSpec = { ...before };
  if (args.appearance !== undefined)
    after.appearance =
      args.appearance === null
        ? undefined
        : { ...before.appearance, ...args.appearance };
  if (args.density !== undefined) after.density = args.density;
  if (args.frozenColumns !== undefined)
    after.frozenColumns = args.frozenColumns;
  if (args.wrap !== undefined) after.wrap = args.wrap;
  if (args.filters !== undefined) after.filters = args.filters;
  if (args.sort !== undefined) after.sort = args.sort ?? undefined;
  if (args.pivot !== undefined) after.pivot = args.pivot ?? undefined;
  if (args.reshape !== undefined) after.reshape = args.reshape ?? undefined;
  if (args.order) {
    if (
      new Set(args.order).size !== args.order.length ||
      (!after.pivot &&
        !after.reshape &&
        args.order.some((id) => !source.some((c) => c.id === id)))
    )
      throw invalid("Проверьте порядок и идентификаторы столбцов.");
    after.order = args.order;
  }
  if (args.columns) {
    const columns: Record<string, TableColumnOptions> = Object.assign(
      Object.create(null),
      before.columns,
    );
    for (const { id, formula: _formula, ...patch } of args.columns) {
      if (!source.some((c) => c.id === id))
        throw invalid("Укажите ID исходного столбца.");
      columns[id] = { ...columns[id], ...patch };
    }
    after.columns = columns;
  }
  if (grid) grid = applyVisualTableLayout(grid, before, after, result?.columns);
  const table = tableSpecSchema.parse(
    grid ? storedVisualTableLayout(grid, after) : after,
  );
  return {
    table,
    ...(grid && { visualTable: grid, visualTableEnabled: true }),
    ...(args.tableFillHeight !== undefined && {
      tableFillHeight: args.tableFillHeight,
    }),
  };
}

export async function patchBoardTable(
  ops: WorkspaceOperations,
  services: Pick<AgentToolServices, "result" | "rows">,
  input: unknown,
) {
  const args = tablePatch.parse(input);
  const { id, nodeId, baseRevision, mutationId, ...changes } = args;
  if (!Object.keys(changes).length) throw invalid("Укажите изменения таблицы.");
  const scope = "board-table:" + id;
  const conflict = (): never => {
    throw problem(
      409,
      "Доска изменилась. Прочитайте её заново.",
      "REVISION_CONFLICT",
    );
  };
  const board = ops.board(id);
  // A retry after a successful write has a stale base. Replay the receipt
  // before evaluating expressions or consulting a possibly changed source.
  if (board.revision !== baseRevision)
    return ops.store.once(scope, mutationId, args, conflict);
  const node = board.document.nodes.find((item) => item.id === nodeId);
  if (!node) throw problem(404, "Блок не найден.", "BOARD_ITEM_NOT_FOUND");
  if (node.data.kind !== "table" && node.data.kind !== "result")
    throw invalid("Выберите блок с таблицей или графиком.");
  ops.store.work.check([{ kind: "board-node", boardId: id, id: nodeId }]);
  const result =
    node.data.kind === "result" && node.data.resultSetId
      ? await services.result(node.data.resultSetId)
      : undefined;
  const slide = node.slideId !== undefined;
  const patch = tableChanges(node.data, result, args, slide);
  // Check formulas and transformation conflicts before committing. Do not
  // hold an SQLite write transaction across DuckDB or a result read.
  const preview = await previewTableData(
    services,
    { ...node.data, ...patch },
    {
      id,
      nodeId,
      revision: baseRevision,
      slide,
      format: "rows",
      offset: 0,
      limit: 1,
      columnOffset: 0,
      columnLimit: 1,
    },
  );
  return ops.store.once(scope, mutationId, args, () => {
    if (ops.board(id).revision !== baseRevision) conflict();
    const saved = ops.patchBoard(id, {
      baseRevision,
      mutationId,
      operations: [{ type: "update_node", id: nodeId, patch: { data: patch } }],
    });
    return {
      id,
      nodeId,
      revision: saved.revision,
      rowCount: "total" in preview ? preview.total : undefined,
    };
  });
}
