import { Decimal } from "decimal.js";
import type { StoredNotebookOutput } from "./notebook-output.js";
import {
  VISUAL_TABLE_LIMITS as limits,
  visualTableBoolean,
  visualTableSpecSchema,
  type VisualTableColumn,
  type VisualTableScalar,
  type VisualTableSpec,
} from "./visual-table.js";

type Table = Extract<StoredNotebookOutput, { type: "table" }>;
type Cell = Table["rows"][number][number];
type Grid = (Cell | undefined)[][];
const rowLimit = () =>
  new Error(
    "В таблицу на доске можно перенести до " +
      limits.manualRows +
      " строк. Выведите нужную часть DataFrame.",
  );
const columnLimit = () =>
  new Error(
    "В таблицу на доске можно перенести до " +
      limits.columns +
      " столбцов, включая индекс.",
  );

// Expand only occupied display rows, and check column limits before allocating
// slots. HTML rowSpan/colSpan can be much larger than the original DataFrame.
function rectangularRows(input: Table["rows"]): Grid {
  const grid: Grid = input.map(() => []);
  input.forEach((row, r) => {
    let x = 0;
    for (const cell of row) {
      while (grid[r][x]) x++;
      const end = x + (cell.colSpan ?? 1);
      if (end > limits.columns) throw columnLimit();
      for (let y = r; y < Math.min(grid.length, r + (cell.rowSpan ?? 1)); y++) {
        for (let i = x; i < end; i++) grid[y][i] = cell;
      }
      x = end;
    }
  });
  return grid;
}
const missing = (s: string) => ["", "NaN", "None", "<NA>", "NaT"].includes(s);
const numberPattern = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i;
function columnType(values: (string | undefined)[]): VisualTableColumn["type"] {
  const present = values.filter(
    (s): s is string => s !== undefined && !missing(s),
  );
  if (!present.length) return "text";
  if (present.every((s) => s === "True" || s === "False")) return "boolean";
  let integers = 1,
    scale = 0;
  for (const s of present) {
    if (!numberPattern.test(s)) return "text";
    const value = new Decimal(s);
    integers = Math.max(integers, value.e + 1);
    scale = Math.max(scale, value.decimalPlaces());
    if (!value.isFinite() || integers + scale > 38) return "text";
  }
  return "number";
}
function scalar(
  s: string | undefined,
  type: VisualTableColumn["type"],
): VisualTableScalar {
  if (s === undefined) return null;
  if (type === "text") return s;
  if (missing(s)) return null;
  if (type === "boolean") {
    const parsed = visualTableBoolean(s);
    if (parsed === undefined)
      throw new Error(
        "Для логического столбца нужны значения 0 / 1 или True / False.",
      );
    return parsed;
  }
  const n = Number(s);
  // Preserve exact large integers and high precision decimals. The native
  // visual-table engine accepts decimal strings in numeric columns.
  return (!Number.isInteger(n) || Number.isSafeInteger(n)) &&
    new Decimal(s).eq(String(n))
    ? n
    : s;
}
const dots = (s?: string) => s === "..." || s === "…";
// Pandas optionally emits the Table Schema data resource alongside its HTML.
// Honor declared types (including numeric-looking strings) when available.
export function pandasDataResource(resource: unknown): Table | undefined {
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === "object" && !Array.isArray(v);
  if (
    !object(resource) ||
    !object(resource.schema) ||
    !Array.isArray(resource.schema.fields) ||
    !Array.isArray(resource.data)
  )
    return;
  const { fields } = resource.schema;
  if (
    !fields.length ||
    fields.length > limits.columns ||
    resource.data.length > limits.manualRows
  )
    return;
  const names: string[] = [],
    types: VisualTableColumn["type"][] = [];
  for (const field of fields) {
    if (
      !object(field) ||
      (typeof field.name !== "string" && typeof field.name !== "number")
    )
      return;
    names.push(String(field.name));
    types.push(
      field.type === "number" || field.type === "integer"
        ? "number"
        : field.type === "boolean"
          ? "boolean"
          : "text",
    );
  }
  if (new Set(names).size !== names.length) return;
  const keys = resource.schema.primaryKey;
  const primary = new Set(
    Array.isArray(keys)
      ? keys.map(String)
      : typeof keys === "string"
        ? [keys]
        : [],
  );
  const rows: Table["rows"] = [names.map((text) => ({ text, heading: true }))];
  for (const record of resource.data) {
    if (!object(record)) return;
    const row: Cell[] = [];
    for (const [i, name] of names.entries()) {
      if (!Object.hasOwn(record, name)) return;
      const type = types[i];
      const v =
        type === "boolean" ? visualTableBoolean(record[name]) : record[name];
      if (
        v !== null &&
        (type === "number"
          ? typeof v !== "number" ||
            !Number.isFinite(v) ||
            (Number.isInteger(v) && !Number.isSafeInteger(v))
          : type === "boolean"
            ? typeof v !== "boolean"
            : typeof v !== "string")
      )
        return;
      row.push({
        text:
          v === null
            ? ""
            : v === true
              ? "True"
              : v === false
                ? "False"
                : String(v),
        ...(v === null && { missing: true }),
        ...(primary.has(name) && { heading: true }),
      });
    }
    rows.push(row);
  }
  return { type: "table", rows, headerRowCount: 1, columnTypes: types };
}

export function notebookHeaderRowCount(table: Table) {
  if (table.headerRowCount !== undefined) return table.headerRowCount;
  const firstData = table.rows.findIndex((row) =>
    row.some((cell) => !cell.heading),
  );
  return firstData < 0 ? table.rows.length : firstData;
}

export function notebookVisualTable(table: Table): VisualTableSpec {
  const headings = notebookHeaderRowCount(table);
  const dimensions = table.caption?.match(
    /^(\d+) rows?\s*[×x]\s*(\d+) columns?$/i,
  );
  if (
    headings > table.rows.length ||
    table.rows.length > limits.manualRows + limits.columns + 1 ||
    table.rows.length - headings > limits.manualRows + 1
  )
    throw rowLimit();
  const grid = rectangularRows(table.rows);
  const headers = grid.slice(0, headings);
  let rows = grid.slice(headings);
  const width = grid.reduce((m, r) => Math.max(m, r.length), 0);
  if (!width) throw new Error("У таблицы нет столбцов.");
  // Pandas inserts marker cells in truncated HTML. Remove these placeholders
  // only with its dimensional footer corroborating the omitted rows/columns.
  if (dimensions && Number(dimensions[1]) > rows.length)
    rows = rows.filter(
      (row) => !row.length || !row.every((c) => dots(c?.text)),
    );
  if (rows.length > limits.manualRows) throw rowLimit();
  const names = new Set<string>();
  const columns: VisualTableColumn[] = [];
  const body = rows.map((_, r) => ({
    id: "row-" + (r + 1),
    values: {} as Record<string, VisualTableScalar>,
  }));
  for (let i = 0; i < width; i++) {
    const headerCells = headers.map((row) => row[i]);
    const parts = headerCells.flatMap((cell, j) =>
      cell?.text && (j === 0 || cell !== headerCells[j - 1]) ? [cell.text] : [],
    );
    const values = rows.map((row) => row[i]?.text);
    if (
      dimensions &&
      Number(dimensions[2]) >= width &&
      parts.some(dots) &&
      values.length &&
      values.every(dots)
    )
      continue;
    const isIndex = rows.length
      ? rows.every((row) => row[i]?.heading)
      : i === 0 && headers.length > 0;
    const base =
      parts.join(" / ") || (isIndex ? "Индекс" : "Столбец " + (i + 1));
    if (base.length > 200)
      throw new Error(
        "Название столбца превышает 200 символов. Сократите заголовок DataFrame.",
      );
    let name = base;
    for (let n = 2; names.has(name.toLocaleLowerCase()); n++) {
      const suffix = " (" + n + ")";
      name = base.slice(0, 200 - suffix.length) + suffix;
    }
    names.add(name.toLocaleLowerCase());
    const id = "c" + (i + 1),
      hint = table.columnTypes?.[i];
    const type =
      hint === "text" || hint === "boolean"
        ? hint
        : hint === "number" &&
            values.every((v) => v === undefined || missing(v))
          ? "number"
          : columnType(values);
    columns.push({ id, name, type });
    values.forEach((value, r) => {
      body[r].values[id] = rows[r][i]?.missing ? null : scalar(value, type);
    });
  }
  const spec: VisualTableSpec = { version: 1, columns, rows: body, edits: [] };
  if (!visualTableSpecSchema.safeParse(spec).success)
    throw new Error(
      "Данные превышают ограничения таблицы Miracle: до 10 000 символов в ячейке и до 1 МиБ на таблицу.",
    );
  return spec;
}
