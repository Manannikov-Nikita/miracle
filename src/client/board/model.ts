import { reconcileFrameNodes } from "../../shared/board-frames";
import { isDateColumn, isNumericColumn } from "../../shared/column-types";
import { compareDateValues } from "../../shared/date-values";
import { calendarDayReader } from "../../shared/chart-calendar";
import { chartAggregateLabels, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { ganttInterval, type GanttInterval } from "../../shared/chart-gantt";
import { applyChartMarkRules, type ChartSourceRows } from "./chart-mark-rules";
import { DEFAULT_RESULT_SIZE } from "../../shared/chart-size";
import { decimal } from "../../shared/tableModel";
import { jsonValuesEqual } from "../../shared/json-values";
import { formatAxisNumber } from "./chart-number";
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
  chartMetricName,
  chartSeriesColorKey,
  isCalendarHeatmap,
  metricAxis,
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
  /** Override the visible mark label only. An explicit empty string hides it. */
  label?: string;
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
  /** One task per data point. Order is shared across all breakdowns. */
  gantt?: (GanttInterval & {
    task: string;
    startLabel: string;
    endLabel: string;
    order: number;
    label?: string;
  })[];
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
  role: "category" | "metric" | "series" | "scatterX" | "label",
  numericValue?: number | null,
) => { text: string; color?: string };

interface StackedBarPoint {
  index: number;
  label?: Cell;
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

function pointLabel(value: Cell | undefined, column: Column, formatCell?: ChartCellFormatter) {
  if (value == null) return "";
  return formatCell ? formatCell(value, column, "label").text : cellText(value);
}

function ganttSeries(
  columns: Column[],
  rows: Cell[][],
  spec: ChartSpec,
  labelIndex: number,
  formatCell?: ChartCellFormatter,
): ChartSeriesItem[] {
  const index = (id?: string) => columns.findIndex(column => column.id === id);
  const task = index(spec.x), start = index(spec.y[0]), end = index(spec.y[1]);
  const group = index(spec.series), progress = index(spec.ganttProgress);
  if (task < 0 || start < 0 || end < 0 || spec.y.length !== 2)
    throw new Error("Для диаграммы Ганта выберите задачу, начало и окончание.");
  if (spec.series && group < 0) throw new Error("Выберите существующий столбец для разбивки.");
  if (spec.ganttProgress && progress < 0) throw new Error("Выберите существующий столбец для прогресса.");

  const groups = new Map<string, ChartSeriesItem>();
  const entries: { row: Cell[]; interval: GanttInterval; series: ChartSeriesItem }[] = [];
  for (const row of rows) {
    const interval = ganttInterval(row[start], row[end], progress < 0 ? undefined : row[progress]);
    if (!interval) continue;
    if (entries.length >= CHART_POINT_LIMIT)
      throw new Error("Диаграмма Ганта ограничена 5 000 задачами. Сузьте фильтр.");
    const raw = group < 0 ? undefined : row[group];
    if (raw != null && typeof raw === "object")
      throw new Error("Разбивка не поддерживает массивы и объекты.");
    if (row[task] != null && typeof row[task] === "object")
      throw new Error("В названии задачи нельзя использовать массивы и объекты.");
    const colorKey = chartSeriesColorKey(spec.y[0], spec.series, raw);
    let series = groups.get(colorKey);
    if (!series) {
      const caption = raw === undefined ? "" : formatCell?.(raw, columns[group], "series").text ??
        (raw === null ? "∅ NULL" : String(raw));
      series = {
        metricId: spec.y[0],
        colorKey,
        name: caption || columns[task].name,
        caption: spec.series ? caption || "Без значения" : "",
        data: [],
        gantt: [],
      };
      groups.set(colorKey, series);
    }
    entries.push({ row, interval, series });
  }
  // Sort globally, preserving ties and the palette order of the original groups.
  if (spec.sort && spec.sort !== "none") {
    const direction = spec.sort === "asc" ? 1 : -1;
    entries.sort((a, b) => direction * (a.interval.start - b.interval.start));
  }
  const source: ChartSourceRows | undefined = spec.markRules?.length ? new WeakMap() : undefined;
  const caption = (row: Cell[], i: number) =>
    formatCell?.(row[i], columns[i], "category").text ?? cellText(row[i]);
  entries.forEach(({ row, interval, series }, order) => {
    const name = caption(row, task);
    const point: [string, number] = [name, interval.end - interval.start];
    source?.set(point, row);
    series.data.push(point);
    series.gantt!.push({
      ...interval,
      task: name,
      order,
      startLabel: caption(row, start),
      endLabel: caption(row, end),
      ...(labelIndex >= 0 && { label: pointLabel(row[labelIndex], columns[labelIndex], formatCell) }),
    });
  });
  return applyChartMarkRules([...groups.values()], spec, columns, source);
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

  const li = columns.findIndex(c => c.id === spec.labelColumn);
  const groupValues = new Map<Cell | undefined, { values: number[]; labels?: Cell[] }>();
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
    let bucket = groupValues.get(group);
    if (!bucket) {
      if (groupValues.size >= CHART_POINT_LIMIT) throw new Error(limitError);
      bucket = { values: [], labels: li < 0 ? undefined : [] };
      groupValues.set(group, bucket);
    }
    bucket.values.push(value);
    bucket.labels?.push(row[li] ?? null);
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
  for (const [group, { values, labels }] of groupValues) {
    const data: [number, number][] = bins.map((bin) => [bin.lower, 0]);
    const captions: Cell[] = [];
    for (const [i, value] of values.entries()) {
      const bin = histogramBinIndex(bins, value);
      if (labels) {
        if (!data[bin][1]) captions[bin] = labels[i];
        else if (!jsonValuesEqual(captions[bin], labels[i])) captions[bin] = null;
      }
      data[bin][1]++;
    }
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
      ...(labels && {
        displayData: data.map(([x, count], i) => ({
          x: String(x),
          value: formatAxisNumber(count, spec, "frequency"),
          label: pointLabel(captions[i], columns[li], formatCell),
        })),
      }),
    });
  }
  return result;
}

// Count configured metrics once, before splitting rows into groups or hiding
// series in the legend. Keep the full name for the inspector and axis labels.
function seriesNames(spec: ChartSpec) {
  const multipleMetrics = new Set(spec.y).size > 1;
  const compared = new Map<string, string>();
  if (spec.analysis?.metricSources) {
    for (const id of spec.y) {
      const source = metricSource(spec, id);
      const method = source !== id && metricAggregate(spec, source);
      if (method && method !== metricAggregate(spec, id)) compared.set(source, chartAggregateLabels[method]);
    }
  }
  return (metric: Column, group: string) => {
    const alias = chartMetricName(spec, metric.id);
    const label = group.trim() ? group : "Без значения";
    if (alias) {
      if (isCalendarHeatmap(spec)) return { name: alias, caption: "" };
      return { name: spec.series ? `${alias} · ${label}` : alias };
    }
    const method = compared.get(metric.id);
    const labelName = method ? `${method} · ${metric.name}` : metric.name;
    const name = group ? `${labelName} · ${group}` : labelName;
    // The Y-axis titles use the metric names. Keep them in the legend
    // whenever the user needs to distinguish metrics, including across axes.
    if (multipleMetrics) return { name };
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
  const li = columns.findIndex(column => column.id === spec.labelColumn);
  if (spec.labelColumn && li < 0) throw new Error("Выберите существующий столбец для подписей данных.");
  if (spec.kind === "gantt") return ganttSeries(columns, rows, spec, li, formatCell);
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
    const extraLabel = li >= 0 && !indexes.includes(li);
    const grouped = new Map<string, { values: Cell[]; count: number }>();
    let metricId = "chart:count";
    while (columns.some((c) => c.id === metricId)) metricId += ":";
    for (let index = 0; index < rows.length; index++) {
      const row = rows[index];
      const values: Cell[] = indexes.map((i) => {
        const value = row[i] ?? null;
        if (calendarDay) return calendarDay(value);
        return value !== null && typeof value === "object"
          ? JSON.stringify(value)
          : value;
      });
      const key = JSON.stringify(values);
      const previous = grouped.get(key);
      const count = groupCounts?.[index] ?? 1;
      if (previous) {
        previous.count += count;
        if (extraLabel && !jsonValuesEqual(previous.values[indexes.length], row[li])) previous.values[indexes.length] = null;
      } else {
        if (extraLabel) values.push(row[li] ?? null);
        grouped.set(key, { values, count });
      }
    }
    return chartSeries(
      [
        ...dimensions,
        ...(extraLabel ? [columns[li]] : []),
        { id: metricId, name: "Количество строк", type: "UInt64" },
      ],
      Array.from(grouped.values(), ({ values, count }) => [...values, count]),
      { ...spec, countRows: false, metricNames: undefined, y: [metricId] },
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
          ...(formatCell || li >= 0 ? { displayData: [] } : {}),
        };
        groups.set(key, series);
        stackedBarPoints?.set(series, new Map());
      }
      const points = stackedBarPoints?.get(series);
      const previous = points?.get(x);
      const value = chartNumber(row[yi], columns[yi]);
      if (previous) {
        series.summedDuplicates = true;
        // A single stacked segment can represent multiple source rows.
        if (li >= 0 && !jsonValuesEqual(previous.label, row[li])) series.displayData![previous.index].label = "";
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
      points?.set(x, { index: series.data.length, label: li >= 0 ? row[li] : undefined });
      series.data.push(datum);
      source?.set(datum, row);
      if (series.displayData) {
        const display = formatCell?.(row[yi], columns[yi], "metric", value);
        series.displayData.push({
          x: displayX ?? rawLabel,
          value: display?.text ?? (value === null ? "—" : formatAxisNumber(value, spec, metricAxis(spec, columns[yi].id))),
          color: display?.color,
          ...(li >= 0 && { label: pointLabel(row[li], columns[li], formatCell) }),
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
        if (series.displayData) {
          const display = formatCell?.(value, metric, "metric", value);
          series.displayData[index].value = display?.text ?? (value === null ? "—" : formatAxisNumber(value, spec, metricAxis(spec, metric.id)));
          series.displayData[index].color = display?.color;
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
        if (series.displayData) {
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
                value: formatCell?.(null, metric, "metric").text ?? cellText(null),
                ...(li >= 0 && { label: "" }),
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
