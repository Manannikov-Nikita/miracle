import { z } from "zod";
import { slideTableSchema } from "../shared/board-schema.js";
import { linkedGridLayout, resolveChart } from "../shared/linked-charts.js";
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
import type {
  BoardArtifactEdit,
  BoardNodeData,
  ResultSet,
} from "../shared/types.js";
import {
  canEditVisualTableCell,
  rebindVisualTableColumns,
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
const columnType = z.enum(["number", "text", "boolean"]);
const width = z
  .number()
  .int()
  .min(tableColumnWidths.visual.min)
  .max(tableColumnWidths.visual.max);
const layout = tableSpecSchema.shape;
const options = layout.columns.unwrap().valueType;
const columnEdit = options.strict().extend({
  id: key,
  width: width.nullish(),
  align: options.shape.align.nullable(),
  decimals: options.shape.decimals.nullable(),
  nullText: options.shape.nullText.nullable(),
  colorScale: options.shape.colorScale.nullable(),
  type: columnType.optional(),
  formula: formula.nullish(),
});
const tablePatch = z.strictObject({
  id: z.uuid(),
  nodeId: key,
  baseRevision: z.number().int().nonnegative(),
  mutationId: z.uuid(),
  appearance: layout.appearance
    .nullable()
    .describe("Merge. null resets."),
  tableFillHeight: z.boolean().optional(),
  slideTable: slideTableSchema
    .nullish()
    .describe("Slide only. Replace. null resets."),
  density: layout.density,
  wrap: layout.wrap,
  frozenColumns: layout.frozenColumns,
  order: layout.order,
  filters: layout.filters,
  sort: layout.sort.nullable(),
  nesting: layout.nesting.nullable(),
  pivot: layout.pivot.nullable(),
  reshape: layout.reshape.nullable(),
  columns: z
    .array(columnEdit)
    .min(1)
    .max(limits.columns)
    .optional()
    .describe(
      "Merge by id. type/formula only for non-source columns. null clears.",
    ),
  newColumns: z
    .array(
      z.strictObject({
        id: key,
        name: z.string().trim().min(1).max(200),
        type: columnType,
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
    .describe("Overrides. SQL rowId = resultSetId:originalZeroBasedIndex."),
});
type Patch = z.infer<typeof tablePatch>;

// Keep repeated constraints in named definitions so discovery fits in 8 KiB.
const appearance = layout.appearance.unwrap().shape;
export const tablePatchInputSchema = toolInputSchema(tablePatch, {
  compactEnums: true,
  metadata: z
    .registry<z.core.JSONSchemaMeta>()
    .add(appearance.headerFontFamily.unwrap(), { id: "font" })
    .add(appearance.headerColor.unwrap(), { id: "hex" })
    .add(layout.order.unwrap().element, { id: "field" })
    .add(key, { id: "key" })
    .add(scalar, { id: "cell" }),
});

const invalid = (message: string) =>
  problem(422, message, "BOARD_TABLE_INVALID");
function updateGrid(grid: VisualTableSpec, args: Patch) {
  const updates = new Map<string, z.infer<typeof columnEdit>>();
  for (const edit of args.columns ?? [])
    updates.set(edit.id, { ...updates.get(edit.id), ...edit });
  const columns = rebindVisualTableColumns(grid.columns, [
    ...grid.columns,
    ...(args.newColumns ?? []),
  ]);
  const next: VisualTableSpec = {
    ...grid,
    columns: columns.map((column) => {
      const { type, formula } = updates.get(column.id) ?? {};
      if (type === undefined && formula === undefined) return column;
      if (column.sourceColumnId)
        throw invalid(
          "Для другого типа или формулы добавьте отдельный столбец.",
        );
      const updated = { ...column };
      if (type !== undefined) {
        updated.type = type;
        if (
          type !== "number" &&
          (column.summary === "sum" || column.summary === "avg")
        )
          delete updated.summary;
      }
      if (formula !== undefined) updated.formula = formula ?? undefined;
      return updated;
    }),
    ...(args.appendRows && {
      rows: [...(grid.rows ?? []), ...args.appendRows],
      ...(grid.rowOrder && {
        rowOrder: [...grid.rowOrder, ...args.appendRows.map(({ id }) => id)],
      }),
    }),
  };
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
    next.edits = [...edits.values()];
  }
  // A type change can replace or reset incompatible overrides in the same patch.
  return visualTableSpecSchema.parse(next);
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
    args.columns?.some((c) => c.formula !== undefined || c.type !== undefined),
  );
  if (editRows && data.linkedTableId)
    throw invalid("Измените строки, формулы или типы столбцов в исходной таблице.");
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
  if (args.nesting !== undefined) {
    if (args.nesting) {
      const ids = new Set(source.map((column) => column.id));
      const levels = [...args.nesting.groupBy, args.nesting.column];
      if (levels.some((id) => !ids.has(id)))
        throw invalid("Для вложенных строк укажите ID исходных столбцов.");
    }
    after.nesting = args.nesting ?? undefined;
  }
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
    for (const {
      id,
      formula: _formula,
      type: _type,
      ...patch
    } of args.columns) {
      if (!source.some((c) => c.id === id))
        throw invalid("Укажите ID исходного столбца.");
      columns[id] = Object.fromEntries(
        Object.entries({ ...columns[id], ...patch }).filter(
          ([, value]) => value !== null,
        ),
      );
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
  const slide = node.slideId !== undefined;
  if (!slide && args.slideTable !== undefined)
    throw invalid("Подложка и диапазон строк доступны только в презентации.");
  ops.store.work.check([{ kind: "board-node", boardId: id, id: nodeId }]);
  const patch: BoardArtifactEdit = {};
  if (args.slideTable !== undefined)
    patch.slideTable = args.slideTable ?? undefined;
  let rowCount: number | undefined;
  // A slide-only edit leaves the sheet and its saved snapshot untouched.
  if (Object.keys(changes).some((key) => key !== "slideTable")) {
    const { data } = resolveChart(node, board.document.nodes.find(n => n.id === node.data.linkedTableId));
    const result =
      data.kind === "result" && data.resultSetId
        ? await services.result(data.resultSetId)
        : undefined;
    const next = tableChanges(data, result, args, slide);
    if (data.linkedTableId) {
      patch.linkedView = {
        table: next.table,
        grid: data.visualTable && next.visualTable
          ? linkedGridLayout(data.visualTable, next.visualTable, data.linkedView?.grid)
          : undefined,
      };
      if (next.tableFillHeight !== undefined) patch.tableFillHeight = next.tableFillHeight;
    } else Object.assign(patch, next);
    // Check formulas and transformation conflicts before committing. Do not
    // hold an SQLite write transaction across DuckDB or a result read.
    const preview = await previewTableData(
      services,
      { ...data, ...next },
      {
        id,
        nodeId,
        revision: baseRevision,
        slide,
        validateAll: true,
        format: "rows",
        offset: 0,
        limit: 1,
        columnOffset: 0,
        columnLimit: 1,
      },
    );
    if ("total" in preview) rowCount = preview.total;
  }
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
      rowCount,
    };
  });
}
