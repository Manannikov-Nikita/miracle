import { reconcileFrameNodes } from "../../shared/board-frames";
import { isDateColumn, isNumericColumn } from "../../shared/column-types";
import { compareDateValues } from "../../shared/date-values";
import { calendarDayReader } from "../../shared/chart-calendar";
import { applyChartMarkRules, type ChartSourceRows } from "./chart-mark-rules";
import { DEFAULT_RESULT_SIZE } from "../../shared/chart-size";
import { decimal } from "../../shared/tableModel";
import {
  autoHistogramBins,
  histogramBins,
  histogramBinIndex,
  type HistogramBin,
} from "./histogram-bins";
export type { HistogramBin } from "./histogram-bins";
import type { TableColumnOptions } from "../../shared/tableTypes";
export { isNumericColumn } from "../../shared/column-types";
import type {
  BoardDocument,
  BoardNode,
  Cell,
  ChartMarkStyle,
  ChartSpec,
  Column,
  ResultSet,
} from "../../shared/types";
import {
  chartSeriesColorKey,
  isCalendarHeatmap,
  HISTOGRAM_BIN_LIMIT,
  CHART_POINT_LIMIT,
  supportsChartStacking,
} from "../../shared/chart-appearance";

export const emptyDocument = (): BoardDocument => ({
  schemaVersion: 1,
  nodes: [],
  edges: [],
});
export function createResultNode(
  result: ResultSet,
  position = { x: 80, y: 80 },
): BoardNode {
  return {
    id: crypto.randomUUID(),
    type: "artifact",
    position,
    ...DEFAULT_RESULT_SIZE,
    data: {
      title: "",
      kind: "result",
      resultSetId: result.id,
      source: { ...result.source },
      view: "table",
    },
  };
}
export function removeNode(document: BoardDocument, id: string): BoardDocument {
  return {
    ...document,
    nodes: reconcileFrameNodes(
      document.nodes,
      document.nodes.filter((n) => n.id !== id),
    ),
    edges: document.edges.filter((e) => e.source !== id && e.target !== id),
  };
}
export function chartNumber(value: Cell, column: Column): number | null {
  if (!isNumericColumn(column))
    throw new Error(
      `«${column.name}»: выберите числовой столбец (${column.type}).`,
    );
  if (value === null) return null;
  if (typeof value !== "number" && typeof value !== "string")
    throw new Error(`«${column.name}»: значение не является числом.`);
  const raw = String(value).trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw))
    throw new Error(`«${column.name}»: недопустимое число.`);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed))
    throw new Error(`«${column.name}»: число вне диапазона графика.`);
  if (Number.isInteger(parsed) && !Number.isSafeInteger(parsed))
    throw new Error(
      `«${column.name}»: число превышает безопасную точность. Округлите его явно в SQL.`,
    );
  // Charts use IEEE doubles. Refuse values that would quietly lose meaningful decimal digits.
  const significant = raw
    .split(/[eE]/)[0]
    .replace(/^[+-]/, "")
    .replace(".", "")
    .replace(/^0+/, "")
    .replace(/0+$/, "").length;
  if (typeof value === "string" && significant > 15)
    throw new Error(
      `«${column.name}»: более 15 значащих цифр. Округлите значение явно в SQL.`,
    );
  if (parsed === 0 && /[1-9]/.test(raw.split(/[eE]/)[0]))
    throw new Error(`«${column.name}»: значение слишком мало для графика.`);
  return parsed;
}
export function defaultChart(columns: Column[]): ChartSpec {
  const numeric = columns.filter(isNumericColumn);
  const identifier = (column: Column) => /(?:^|_)id$/i.test(column.name);
  const category =
    (numeric.length
      ? columns.find((c) => !isNumericColumn(c) && !identifier(c))
      : columns.find(
          (column) =>
            /^(?:(?:Nullable|LowCardinality)\(\s*)*(?:String|FixedString|Enum\d*|VARCHAR|CHAR|TEXT)\b/i.test(
              column.type,
            ) && !identifier(column),
        )) ??
    columns.find((c) => !isNumericColumn(c)) ??
    columns.find(identifier) ??
    columns[0];
  const metrics = numeric.filter((c) => c.id !== category?.id);
  const metric = metrics.find((c) => !identifier(c)) ?? metrics[0];
  return {
    kind: numeric.length && !metric ? "histogram" : "bar",
    x: category?.id ?? "",
    y: metric ? [metric.id] : [],
    ...(!numeric.length && columns.length > 0 && { countRows: true }),
    legend: true,
    numberFormat: "compact",
    sort: "none",
    surface: { mode: "transparent" },
  };
}
export interface ChartPointDisplay {
  x: string;
  value: string;
  /** Optional inspection text when the plotted value is a share. */
  tooltip?: string;
  color?: string;
}
export interface ChartSeriesItem {
  summedDuplicates?: boolean;
  seriesStyle?: ChartMarkStyle;
  /** Only matching marks have an entry, with series defaults already merged. */
  pointStyles?: (ChartMarkStyle | undefined)[];
  metricId?: string;
  colorKey?: string;
  xCategories?: string[];
  /** Shared interval edges for all frequency series; data[i] is [lower, count]. */
  histogramBins?: HistogramBin[];
  name: string;
  /** Short legend and tooltip text. An empty string leaves only the value. */
  caption?: string;
  data: [string | number | null, number | null][];
  displayData?: ChartPointDisplay[];
  categoryLabels?: Record<string, string>;
}
export type ChartCellFormatter = (
  value: Cell,
  column: Column,
  role: "category" | "metric" | "series" | "scatterX",
  numericValue?: number | null,
) => { text: string; color?: string };

interface StackedBarPoint {
  index: number;
  // Undefined denotes a single source row; a repeated group can still be all NULL.
  sum?: ReturnType<typeof decimal>;
}

/** Only disclose aggregation. Repeated raw observations have their own plot marks. */
export function chartDuplicateWarning(
  series: ChartSeriesItem[],
  spec: ChartSpec,
): string | undefined {
  if (spec.kind === "bar" && spec.stacked && spec.series) {
    if (series.some((item) => item.summedDuplicates))
      return spec.stackMode === "percent"
        ? "Строки одной категории и группы суммируются перед расчётом долей."
        : "В одной категории и группе есть несколько строк. В сегменте показана их сумма.";
  }
}

function hasCategoryKeyCollisions(rows: Cell[][], index: number) {
  const types = new Map<string, string>();
  for (const row of rows) {
    const raw = row[index];
    if (raw !== null && typeof raw === "object") continue;
    const label = String(raw ?? "NULL");
    const type = typeof raw;
    const previous = types.get(label);
    if (previous !== undefined && previous !== type) return true;
    types.set(label, type);
  }
  return false;
}

function histogramSeries(
  columns: Column[],
  rows: Cell[][],
  spec: ChartSpec,
  formatCell?: ChartCellFormatter,
): ChartSeriesItem[] {
  const xi = columns.findIndex((c) => c.id === spec.x);
  const si = spec.series ? columns.findIndex((c) => c.id === spec.series) : -1;
  if (xi < 0 || !isNumericColumn(columns[xi]))
    throw new Error("Выберите числовой столбец X для гистограммы.");
  if (spec.series && si < 0)
    throw new Error("Выберите существующий столбец для разбивки.");
  const requested = spec.binCount;
  if (
    requested !== undefined &&
    (!Number.isInteger(requested) ||
      requested < 1 ||
      requested > HISTOGRAM_BIN_LIMIT)
  )
    throw new Error(
      `Число интервалов должно быть целым от 1 до ${HISTOGRAM_BIN_LIMIT}.`,
    );

  const groupValues = new Map<Cell | undefined, number[]>();
  const limitError =
    "Гистограмма ограничена 5 000 значений частоты. Уменьшите число интервалов или групп разбивки.";
  let count = 0,
    min = Infinity,
    max = -Infinity;
  for (const row of rows) {
    const value = chartNumber(row[xi] ?? null, columns[xi]);
    if (value === null) continue;
    const group = si < 0 ? undefined : (row[si] ?? null);
    if (group !== null && typeof group === "object")
      throw new Error("Разбивка не поддерживает массивы и объекты.");
    let values = groupValues.get(group);
    if (!values) {
      if (groupValues.size >= CHART_POINT_LIMIT) throw new Error(limitError);
      values = [];
      groupValues.set(group, values);
    }
    values.push(value);
    count++;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  if (!count) return [];
  const bins =
    requested === undefined
      ? autoHistogramBins(
          min,
          max,
          count,
          Math.min(
            HISTOGRAM_BIN_LIMIT,
            Math.floor(CHART_POINT_LIMIT / groupValues.size),
          ),
        )
      : histogramBins(min, max, requested);
  if (groupValues.size * bins.length > CHART_POINT_LIMIT)
    throw new Error(limitError);
  const result: ChartSeriesItem[] = [];
  for (const [group, values] of groupValues) {
    const data: [number, number][] = bins.map((bin) => [bin.lower, 0]);
    for (const value of values) data[histogramBinIndex(bins, value)][1]++;
    let name = columns[xi].name;
    if (group !== undefined)
      name = formatCell
        ? formatCell(group, columns[si], "series").text
        : group === null
          ? "∅ NULL"
          : String(group);
    result.push({
      metricId: spec.x,
      colorKey: chartSeriesColorKey(spec.x, spec.series, group),
      name,
      caption: spec.series ? name || "Без значения" : "",
      histogramBins: bins,
      data,
    });
  }
  return result;
}

// Count configured metrics once, before splitting rows into groups or hiding
// series in the legend. Keep the full name for the inspector and axis labels.
function seriesNames(spec: ChartSpec) {
  const multipleMetrics = new Set(spec.y).size > 1;
  return (metric: Column, group: string) => {
    const name = group ? `${metric.name} · ${group}` : metric.name;
    // The Y-axis titles use the metric names. Keep them in the legend
    // whenever the user needs to distinguish metrics, including across axes.
    if (multipleMetrics) return { name };
    const label = group.trim() ? group : "Без значения";
    return { name, caption: spec.series ? label : "" };
  };
}

export function chartSeries(
  columns: (Column & { options?: Pick<TableColumnOptions, "dataType"> })[],
  rows: Cell[][],
  spec: ChartSpec,
  formatCell?: ChartCellFormatter,
  groupCounts?: readonly number[],
): ChartSeriesItem[] {
  const calendarDay = isCalendarHeatmap(spec) ? calendarDayReader() : undefined;
  if (calendarDay) {
    if (spec.series || (!spec.countRows && spec.y.length !== 1))
      throw new Error(
        "Для календаря выберите одну метрику или подсчёт строк и отключите разбивку.",
      );
    spec = { ...spec, sort: "asc" };
  }
  if (spec.countRows && spec.kind !== "histogram" && spec.kind !== "scatter") {
    const dimensions = columns.filter(
      (c) => c.id === spec.x || c.id === spec.series,
    );
    const indexes = dimensions.map((c) => columns.indexOf(c));
    const grouped = new Map<string, { values: Cell[]; count: number }>();
    let metricId = "chart:count";
    while (columns.some((c) => c.id === metricId)) metricId += ":";
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const values = indexes.map((i) => {
        const value = row[i] ?? null;
        if (calendarDay) return calendarDay(value);
        return value !== null && typeof value === "object"
          ? JSON.stringify(value)
          : value;
      });
      const key = JSON.stringify(values);
      const previous = grouped.get(key);
      const count = groupCounts?.[index] ?? 1;
      if (previous) previous.count += count;
      else grouped.set(key, { values, count });
    }
    return chartSeries(
      [
        ...dimensions,
        { id: metricId, name: "Количество строк", type: "UInt64" },
      ],
      Array.from(grouped.values(), ({ values, count }) => [...values, count]),
      { ...spec, countRows: false, y: [metricId] },
      formatCell,
    );
  }
  if (spec.kind === "histogram")
    return applyChartMarkRules(
      histogramSeries(columns, rows, spec, formatCell),
      spec,
      columns,
    );
  const categoryAxis =
    spec.kind === "bar" && spec.orientation === "horizontal" ? "Y" : "X";
  const xi = columns.findIndex((c) => c.id === spec.x);
  const ys = spec.y.map((id) => columns.findIndex((c) => c.id === id));
  const si = spec.series ? columns.findIndex((c) => c.id === spec.series) : -1;
  if (xi < 0 || !ys.length || ys.some((i) => i < 0) || (spec.series && si < 0))
    throw new Error("Выберите существующие столбцы X и Y.");
  if (rows.length * ys.length > CHART_POINT_LIMIT)
    throw new Error(
      "График ограничен 5 000 точками во всём сохранённом результате. Агрегируйте данные в SQL.",
    );
  const groups = new Map<string, ChartSeriesItem>();
  const source: ChartSourceRows | undefined = spec.markRules?.some(
    ({ when }) =>
      when.field === "x" || when.field === "date" || when.field === "column",
  )
    ? new WeakMap()
    : undefined;
  const stacked =
    supportsChartStacking(spec.kind) && spec.stacked && Boolean(spec.series);
  const stackedBar = stacked && spec.kind === "bar";
  // Keep the existing keys unless different raw types share a caption.
  const categoryAliases =
    stackedBar && hasCategoryKeyCollisions(rows, xi)
      ? new Map<string, string>()
      : undefined;
  const categoryLabels: Record<string, string> | undefined =
    formatCell || categoryAliases ? Object.create(null) : undefined;
  const stackedBarPoints = stackedBar
    ? new Map<ChartSeriesItem, Map<string | number | null, StackedBarPoint>>()
    : undefined;
  const sourceColumns = stackedBar
    ? columns.flatMap((column, i) =>
        i === xi ||
        spec.markRules?.some(
          ({ when }) => when.field === "column" && when.columnId === column.id,
        )
          ? [i]
          : [],
      )
    : [];
  const heatmap = spec.kind === "heatmap";
  const dateCategory =
    spec.kind !== "scatter" &&
    isDateColumn(columns[xi], columns[xi].options?.dataType);
  const compareCategories = (
    a: string | number | null,
    b: string | number | null,
  ) => {
    if (calendarDay) return String(a).localeCompare(String(b));
    const left = categoryAliases?.get(String(a)) ?? a;
    const right = categoryAliases?.get(String(b)) ?? b;
    return dateCategory
      ? compareDateValues(left, right, spec.sort === "desc" ? "desc" : "asc")
      : (typeof left === "number" && typeof right === "number"
          ? left - right
          : String(left).localeCompare(String(right), undefined, {
              numeric: true,
            })) * (spec.sort === "desc" ? -1 : 1);
  };
  const needsSharedCategories = spec.kind !== "scatter";
  const seenCategories = new Map<string, Set<string | number | null>>();
  const xCategories = new Set<string>();
  const metricIndexes = stackedBar ? [...new Set(ys)] : ys;
  const names = seriesNames(spec);
  // Repeated categories share formatting. Key by the raw value so that
  // strings, numbers, and nulls with the same caption stay distinct.
  const captions = formatCell && needsSharedCategories ? new Map<Cell, string>() : undefined;
  for (const row of rows) {
    const rawX = row[xi];
    const day = calendarDay?.(rawX);
    if (rawX !== null && !["string", "number", "boolean"].includes(typeof rawX))
      throw new Error(`Ось ${categoryAxis} не поддерживает массивы и объекты.`);
    const rawLabel = day ?? String(rawX ?? "NULL");
    const x =
      spec.kind === "scatter"
        ? chartNumber(rawX, columns[xi])
        : categoryAliases
          ? JSON.stringify([typeof rawX, rawLabel])
          : rawLabel;
    categoryAliases?.set(String(x), rawLabel);
    let displayX = captions?.get(rawX);
    if (formatCell && displayX === undefined) {
      displayX = formatCell(
        rawX,
        columns[xi],
        spec.kind === "scatter" ? "scatterX" : "category",
        typeof x === "number" ? x : undefined,
      ).text;
      if (captions && captions.size < 512) captions.set(rawX, displayX);
    }
    if (categoryLabels) categoryLabels[String(x)] = displayX ?? rawLabel;
    if (needsSharedCategories) xCategories.add(String(x));
    for (const yi of metricIndexes) {
      const rawGroup = si < 0 ? undefined : row[si];
      if (
        rawGroup !== undefined &&
        rawGroup !== null &&
        typeof rawGroup === "object"
      )
        throw new Error("Разбивка не поддерживает массивы и объекты.");
      const key = `${columns[yi].id}\u0000${JSON.stringify(rawGroup)}`;
      if ((stacked && !stackedBar) || heatmap) {
        const categories = seenCategories.get(key) ?? new Set();
        if (categories.has(x)) {
          if (calendarDay)
            throw new Error(
              `За ${rawLabel} есть несколько значений. Сгруппируйте данные по дням UTC перед построением календаря.`,
            );
          throw new Error(
            heatmap
              ? "Ячейке тепловой карты соответствует несколько значений. Добавьте разбивку или сгруппируйте значения в SQL (GROUP BY)."
              : `Для накопления нужна одна строка на сочетание ${categoryAxis} и разбивки. Сгруппируйте значения в SQL (GROUP BY).`,
          );
        }
        categories.add(x);
        seenCategories.set(key, categories);
      }
      let series = groups.get(key);
      if (!series) {
        const group =
          rawGroup === undefined
            ? ""
            : formatCell
              ? formatCell(rawGroup, columns[si], "series").text
              : rawGroup === null
                ? "∅ NULL"
                : String(rawGroup);
        series = {
          metricId: columns[yi].id,
          colorKey: chartSeriesColorKey(columns[yi].id, spec.series, rawGroup),
          ...names(columns[yi], group),
          data: [],
          ...(categoryLabels ? { categoryLabels } : {}),
          ...(formatCell ? { displayData: [] } : {}),
        };
        groups.set(key, series);
        stackedBarPoints?.set(series, new Map());
      }
      const points = stackedBarPoints?.get(series);
      const previous = points?.get(x);
      const value = chartNumber(row[yi], columns[yi]);
      if (previous) {
        series.summedDuplicates = true;
        const point = series.data[previous.index];
        if (source && sourceColumns.length > 1) {
          let common = source.get(point)!;
          // Retain original values only where the rows in the segment agree.
          if (previous.sum === undefined) {
            const first = common;
            common = [];
            for (const index of sourceColumns) common[index] = first[index];
            source.set(point, common);
          }
          for (const index of sourceColumns)
            if (common[index] !== row[index]) delete common[index];
        }
        const sum =
          previous.sum === undefined ? decimal(point[1]) : previous.sum;
        const number = decimal(value);
        previous.sum = number === null ? sum : (sum?.plus(number) ?? number);
        continue;
      }
      const datum: ChartSeriesItem["data"][number] = [x, value];
      points?.set(x, { index: series.data.length });
      series.data.push(datum);
      source?.set(datum, row);
      if (formatCell) {
        const display = formatCell(row[yi], columns[yi], "metric", value);
        series.displayData!.push({
          x: displayX!,
          value: display.text,
          color: display.color,
        });
      }
    }
  }
  const result = [...groups.values()];
  if (stackedBarPoints) {
    for (const series of result) {
      const metric = columns.find(({ id }) => id === series.metricId)!;
      for (const { index, sum } of stackedBarPoints.get(series)!.values()) {
        if (sum === undefined) continue;
        const value = chartNumber(sum?.toNumber() ?? null, metric);
        series.data[index][1] = value;
        if (formatCell && series.displayData) {
          const display = formatCell(value, metric, "metric", value);
          series.displayData[index].value = display.text;
          series.displayData[index].color = display.color;
        }
      }
    }
  }
  if (spec.sort && spec.sort !== "none")
    for (const series of result) {
      const ordered = series.data
        .map((point, index) => ({
          point,
          display: series.displayData?.[index],
        }))
        .sort(({ point: a }, { point: b }) => compareCategories(a[0], b[0]));
      series.data = ordered.map(({ point }) => point);
      if (series.displayData)
        series.displayData = ordered.map(({ display }) => display!);
    }
  if (needsSharedCategories) {
    // A sparse first series may not contain the globally first category.
    // Keep one shared union in source order, or sort the whole union together.
    const categories = [...xCategories];
    if (
      (heatmap || (stacked && spec.kind !== "bar")) &&
      result.length * categories.length > CHART_POINT_LIMIT
    )
      throw new Error(
        "График ограничен 5 000 точками с учётом пропусков. Агрегируйте данные в SQL.",
      );
    if (spec.sort && spec.sort !== "none") categories.sort(compareCategories);
    for (const series of result) {
      series.xCategories = categories;
      if (stacked && spec.kind !== "bar") {
        // Line/area paths must follow the shared axis order. Explicit nulls
        // also prevent a lower band from bridging a missing breakdown value.
        const byCategory = new Map(
          series.data.map((point) => [point[0], point]),
        );
        if (formatCell && series.displayData) {
          const displayByCategory = new Map(
            series.data.map(([x], index) => [x, series.displayData![index]]),
          );
          const metric = columns.find(
            (column) => column.id === series.metricId,
          )!;
          series.displayData = categories.map(
            (x) =>
              displayByCategory.get(x) ?? {
                x: categoryLabels?.[x] ?? x,
                value: formatCell(null, metric, "metric").text,
              },
          );
        }
        series.data = categories.map((x) => byCategory.get(x) ?? [x, null]);
      }
    }
  }
  return applyChartMarkRules(result, spec, columns, source);
}
export function cellText(value: Cell | undefined) {
  return value === null || value === undefined
    ? "NULL"
    : typeof value === "object"
      ? JSON.stringify(value)
      : String(value);
}
