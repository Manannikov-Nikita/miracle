import type { Cell, Column } from "./types.js";
import type { BoardPadding } from "./board-padding.js";
import type { TextStyleSpec } from "./text-style.js";
import type { SortOrder, TableSortKey } from "./table-sort.js";

export const tableFontSize = { min: 8, max: 48, default: 12 } as const;

export const tableColumnWidths = {
  snapshot: { min: 80, max: 800 },
  visual: { min: 48, max: 2000 },
} as const;

export function normalizeTableColumnWidth(
  width: number,
  limits: { min: number; max: number },
): number | undefined {
  if (!Number.isFinite(width)) return undefined;
  return Math.min(limits.max, Math.max(limits.min, Math.round(width)));
}

export type TableColor = "green" | "yellow" | "red" | "blue" | "purple";
export const defaultTableColorScale = { min: "#e54d4d", max: "#16ae78" };
export type TableAggregate = "sum" | "avg" | "min" | "max" | "count";
export type TableFormat =
  | "auto"
  | "number"
  | "compact"
  | "percent"
  | "percent100"
  | "currency"
  | "date"
  | "datetime"
  | "duration"
  | "text";
export interface TableColumnOptions {
  label?: string;
  hidden?: boolean;
  width?: number;
  align?: "left" | "center" | "right";
  dataType?: "auto" | "date";
  format?: TableFormat;
  decimals?: number;
  currency?: "RUB" | "USD" | "EUR";
  prefix?: string;
  suffix?: string;
  nullText?: string;
  display?: "auto" | "color-text" | "color-background" | "color-scale" | "bar";
  colorScale?: { min: string; max: string };
  thresholds?: { value: string; color: TableColor }[];
  mappings?: { value: string | null; text: string; color?: TableColor }[];
  summary?: TableAggregate | "none";
}
export interface TableFilter {
  column: string;
  op:
    | "contains"
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "isNull"
    | "notNull";
  value?: string;
}
export type TableReshape =
  | { kind: "melt"; columns: string[]; keyName?: string; valueName?: string }
  | {
      kind: "pivot";
      rows: string[];
      column: string;
      value: string;
      /** Prefix generated headings with the value field. Omitted on older boards. */
      includeValueName?: boolean;
    };
/** A presentation slice is applied after filtering, reshaping and sorting. */
export interface SlideTableSpec {
  surface?: {
    mode: "auto" | "transparent" | "solid";
    color?: string;
    padding?: BoardPadding;
  };
  offset?: number;
  limit?: number;
}
export interface TableAppearance {
  headerBackground?: string;
  headerColor?: string;
  headerFontFamily?: TextStyleSpec["fontFamily"];
  headerFontSize?: number;
  headerAlign?: TextStyleSpec["textAlign"];
  rowBackground?: string;
  rowColor?: string;
  rowFontFamily?: TextStyleSpec["fontFamily"];
  rowFontSize?: number;
  rowAlign?: TextStyleSpec["textAlign"];
  striped?: boolean;
  alternateBackground?: string;
  verticalLines?: boolean;
  horizontalLines?: boolean;
}
export interface TableSpec {
  version: 1;
  sourceSchema: string;
  nesting?: {
    groupBy: string[];
    column: string;
    root: string | null;
    /** Read [...groupBy, column] as ordered dimensions with subtotal rows. */
    multilevel?: boolean;
  };
  appearance?: TableAppearance;
  columns?: Record<string, TableColumnOptions>;
  order?: string[];
  filters?: TableFilter[];
  sort?: SortOrder<TableSortKey>;
  pivot?: {
    row: string;
    column: string;
    value: string;
    aggregate: TableAggregate;
  };
  reshape?: TableReshape;
  density?: "compact" | "comfortable";
  frozenColumns?: number;
  wrap?: boolean;
}
export interface TableViewColumn extends Column {
  sourceId: string;
  options: TableColumnOptions;
}
export interface TableViewData {
  /** Original snapshot indexes, requested only for edits on a flat projection. */
  sourceRowIndexes?: number[];
  /** Direct edges in the filtered/sorted result, before paging. A child may itself be a root. */
  rowGroups?: { key: string; root: number; children: number[] }[];
  /** Chart responses keep the source schema, but rows carry only these columns. */
  indexes?: number[];
  groupCounts?: number[];
  columns: TableViewColumn[];
  rows: Cell[][];
  sourceRowCount: number;
  filteredRowCount: number;
  summaries: Record<string, Cell>;
  ranges: Record<string, { min: string; max: string }>;
}
