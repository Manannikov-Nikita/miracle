import { z } from "zod";
import type { ResultSet } from "../../shared/types.js";
import { problem } from "../project-store.js";

export const maxPreviewRows = 64;
const index = z.number().int().nonnegative().safe();
const fragment = z.object({
  offset: index.default(0),
  limit: z.number().int().min(2).max(2048).default(1024),
});
export const resultReadInput = z
  .object({
    id: z.uuid(),
    mode: z.enum(["preview", "detail"]).default("preview"),
    offset: index.default(0),
    snapshotRowCount: index
      .optional()
      .describe(
        "Pass the first page's total to pin an append-only batch prefix across pages.",
      ),
    limit: z.number().int().min(1).max(500).default(5),
    columnOffset: index.default(0),
    columnLimit: z.number().int().min(1).max(128).default(32),
    cell: fragment.extend({ row: index, column: index }).optional(),
    column: fragment.extend({ index }).optional(),
  })
  .refine(
    (a) => !a.cell || !a.column,
    "Select a cell or a column, one at a time.",
  );

type Snapshot = ResultSet & { partial?: boolean | null };
interface Reader {
  result: (id: string) => Promise<Snapshot>;
  rows: (id: string, offset: number, limit: number) => Promise<unknown[]>;
}

function prefix(value: string, limit: number) {
  const part = value.slice(0, limit);
  return /[\uD800-\uDBFF]$/u.test(part) && part.length < value.length
    ? part.slice(0, -1)
    : part;
}

// Bytes contributed by a JSON token inside the MCP text string (exclude the two outer quotes).
const encodedBytes = (json: string) =>
  Buffer.byteLength(JSON.stringify(json)) - 2;
const tokenBytes = (value: unknown) => encodedBytes(JSON.stringify(value));

function exactFragment(value: unknown, offset: number, limit: number) {
  const json = JSON.stringify(value);
  if (
    offset > json.length ||
    (offset > 0 && /^[\uDC00-\uDFFF]/u.test(json.slice(offset, offset + 1)))
  )
    throw problem(400, "Invalid JSON fragment offset", "INVALID_RESULT_OFFSET");
  const piece = prefix(json.slice(offset), limit);
  return {
    json: piece,
    offset,
    totalLength: json.length,
    nextOffset:
      offset + piece.length < json.length ? offset + piece.length : null,
  };
}

function prepareCell(value: unknown, maxChars: number) {
  const nested = value !== null && typeof value === "object";
  const text = nested
    ? JSON.stringify(value)
    : typeof value === "string"
      ? value
      : undefined;
  const length = text?.length ?? 0;
  // Keep only a short prefix of a large serialized object. Each nested value is encoded once.
  const bytes =
    length > maxChars ? 0 : nested ? encodedBytes(text!) : tokenBytes(value);
  return { value, text: text?.slice(0, maxChars + 1), length, bytes };
}

export async function readResultPage(services: Reader, input: unknown) {
  const args = resultReadInput.parse(input);
  const meta = await services.result(args.id);
  const total = args.snapshotRowCount ?? meta.rowCount;
  if (total > meta.rowCount)
    throw problem(
      400,
      "Requested prefix exceeds the stored row count",
      "INVALID_RESULT_OFFSET",
    );
  if (args.column || args.cell) {
    const column = args.cell?.column ?? args.column!.index;
    if (column >= meta.columns.length)
      throw problem(400, "Column outside this result", "INVALID_RESULT_COLUMN");
    if (args.cell) {
      if (args.cell.row >= total)
        throw problem(400, "Row outside this result", "INVALID_RESULT_ROW");
      const row = (await services.rows(args.id, args.cell.row, 1))[0];
      if (!Array.isArray(row))
        throw problem(400, "Row outside this result", "INVALID_RESULT_ROW");
      return {
        id: args.id,
        row: args.cell.row,
        column,
        ...exactFragment(
          row[column] ?? null,
          args.cell.offset,
          args.cell.limit,
        ),
      };
    }
    return {
      id: args.id,
      column,
      ...exactFragment(
        meta.columns[column],
        args.column!.offset,
        args.column!.limit,
      ),
    };
  }

  const { offset, columnOffset } = args;
  const detail = args.mode === "detail";
  if (columnOffset > 0 && columnOffset >= meta.columns.length)
    throw problem(400, "Column outside this result", "INVALID_RESULT_COLUMN");
  // Fixed vertical stride leaves room for at least one column even if every value needs an exact-cell pointer.
  // Never pick the number of rows based on the contents of the current horizontal projection.
  const requested = Math.max(
    0,
    Math.min(args.limit, detail ? 500 : maxPreviewRows, total - offset),
  );
  const rawRows = requested
    ? (await services.rows(args.id, offset, requested)).slice(0, requested)
    : [];
  if (requested && !rawRows.length)
    throw problem(
      409,
      "Stored rows are no longer available",
      "RESULT_ROWS_UNAVAILABLE",
    );
  return boundedRowPreview(
    {
      id: meta.id,
      rowCount: meta.rowCount,
      byteCount: meta.byteCount,
      createdAt: meta.createdAt,
      partial: total < meta.rowCount ? true : (meta.partial ?? null),
      source: {
        connectionId: meta.source.connectionId,
        sqlLength: meta.source.sql.length,
      },
    },
    meta.columns,
    rawRows,
    total,
    args,
  );
}

/** Project an immutable row slice into a bounded MCP response. Board previews
 * use the same truncation, stable vertical strides and byte budget as SQL. */
export function boundedRowPreview<T extends object>(
  metadata: T,
  columns: ResultSet["columns"],
  rawRows: unknown[],
  total: number,
  {
    offset,
    columnOffset,
    columnLimit,
    mode,
  }: Pick<
    z.infer<typeof resultReadInput>,
    "offset" | "columnOffset" | "columnLimit" | "mode"
  >,
) {
  if (columnOffset > 0 && columnOffset >= columns.length)
    throw problem(400, "Column outside this result", "INVALID_RESULT_COLUMN");
  const budget = mode === "detail" ? 64 * 1024 : 8 * 1024;
  const cellLimit = mode === "detail" ? 2048 : 256;
  const end = offset + rawRows.length;
  const page = {
    result: { ...metadata, columns: [] as ResultSet["columns"] },
    rows: rawRows.map((): unknown[] => []),
    offset,
    total,
    nextOffset: end < total ? end : null,
    columnOffset,
    totalColumns: columns.length,
    nextColumnOffset: null as number | null,
    truncatedCells: [] as number[][],
    truncatedColumns: [] as number[],
  };
  // Allow for the JSON-RPC envelope and for a numeric nextColumnOffset replacing null.
  let used = tokenBytes(page) + 160;
  const tooLarge = () =>
    problem(
      413,
      "Result metadata exceeds the preview budget",
      "RESULT_PREVIEW_TOO_LARGE",
    );
  if (used > budget) throw tooLarge();
  const maxColumn = Math.min(columns.length, columnOffset + columnLimit);
  for (let c = columnOffset; c < maxColumn; c++) {
    const original = columns[c];
    const column = {
      // An editable table key can be 200 code units. A shorter prefix could
      // identify a different column when copied into a style or cell patch.
      id: prefix(original.id, 200),
      name: prefix(original.name, 128),
      type: prefix(original.type, 128),
    };
    const shortColumn =
      column.id !== original.id ||
      column.name !== original.name ||
      column.type !== original.type;
    const columnBytes =
      tokenBytes(column) + 1 + (shortColumn ? tokenBytes(c) + 1 : 0);
    const prepared = rawRows.map((row) =>
      prepareCell(Array.isArray(row) ? (row[c] ?? null) : null, cellLimit),
    );
    // The first column must make progress. Subsequent columns start a fresh page if the normal preview won't fit.
    for (let chars = cellLimit; ; chars = Math.floor(chars / 2)) {
      let bytes = columnBytes;
      const truncated: number[][] = [];
      const values = prepared.map((cell, r) => {
        if (cell.length <= chars) {
          bytes += cell.bytes + 1;
          return cell.value;
        }
        const value = prefix(cell.text!, chars);
        const coordinate = [offset + r, c];
        truncated.push(coordinate);
        bytes += tokenBytes(value) + tokenBytes(coordinate) + 2;
        return value;
      });
      if (used + bytes <= budget) {
        used += bytes;
        page.result.columns.push(column);
        if (shortColumn) page.truncatedColumns.push(c);
        page.truncatedCells.push(...truncated);
        values.forEach((value, row) => page.rows[row].push(value));
        page.nextColumnOffset = c + 1 < columns.length ? c + 1 : null;
        break;
      }
      if (c > columnOffset) return page;
      if (chars === 0) throw tooLarge();
    }
  }
  return page;
}
