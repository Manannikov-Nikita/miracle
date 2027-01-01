import type { ChartSpec, Column } from "../../shared/types";
import { jsonValuesEqual } from "../../shared/json-values";
import { chartFormula, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { resolveTableColor, type TableViewData } from "../../shared/tableTypes";
import {
  decimal,
  formatTableCell,
  prepareTableData,
} from "../../shared/tableModel";
import {
  chartNumber,
  chartSeries,
  defaultChart,
  isNumericColumn,
} from "./model";
import { isCalendarHeatmap, metricAxis } from "../../shared/chart-appearance";
import { ganttBindings } from "./gantt-bindings";
import {
  configuredChartFormat,
  formatAxisNumber,
  hasAxisFormat,
  inheritedAxisStyle,
  withAxisUnit,
} from "./chart-number";

export const chartTableData = prepareTableData;

/** A saved chart must never adopt the first visible metric without consent. */
export function missingChartFields(columns: Column[], spec: ChartSpec) {
  const visible = new Set(columns.map((column) => column.id));
  const required = [
    spec.x,
    ...(spec.kind === "histogram" || (spec.countRows && spec.kind !== "gantt")
      ? [] : spec.y.filter(id => !chartFormula(spec, id)).map(id => metricSource(spec, id))),
  ];
  if (spec.series) required.push(spec.series);
  if (spec.labelColumn && !chartFormula(spec, spec.labelColumn)) required.push(metricSource(spec, spec.labelColumn));
  if (spec.kind === "gantt" && spec.ganttProgress) required.push(spec.ganttProgress);
  return [...new Set(required.filter((id) => !visible.has(id)))];
}

export function chartBindingError(
  columns: Column[],
  spec?: ChartSpec,
  source?: readonly Pick<Column, "id" | "name">[],
) {
  if (!spec) return;
  if (spec.kind === "gantt" && spec.y.length !== 2)
    return "Для диаграммы Ганта выберите начало и окончание задачи.";
  const missing = missingChartFields(columns, spec);
  if (missing.length) {
    return (
      "Поля скрыты или недоступны: " +
      missing
        .map(
          (id) =>
            "«" + (source?.find((field) => field.id === id)?.name ?? id) + "»",
        )
        .join(", ") +
      ". Верните их в таблице или замените в настройках графика."
    );
  }
  if (
    (spec.kind === "histogram" || spec.kind === "scatter") &&
    !columns.some((c) => c.id === spec.x && isNumericColumn(c))
  ) {
    return "Для оси X нужен числовой столбец. Выберите его в свойствах блока в разделе «Данные».";
  }
  if (
    !spec.countRows &&
    spec.kind !== "histogram" &&
    spec.kind !== "gantt" &&
    spec.y.length &&
    spec.y.some(id => !chartFormula(spec, id) && metricAggregate(spec, id) !== "count" &&
      columns.some(c => c.id === metricSource(spec, id) && !isNumericColumn(c)))
  ) {
    return "Для метрики нужен числовой столбец. Проверьте тип данных или замените поле в свойствах блока.";
  }
}

/** Suggested repairs for explicit confirmation in the editor. */
export function normalizeChartSpec(
  columns: Column[],
  saved?: ChartSpec,
): ChartSpec {
  const defaults = defaultChart(columns);
  if (!saved) return defaults;
  const original = saved;
  const exists = (id: string) => !!chartFormula(original, id) ||
    columns.some(column => column.id === metricSource(original, id));
  if (saved.labelColumn && !exists(saved.labelColumn)) saved = { ...saved, labelColumn: undefined };
  if (saved.kind === "gantt") {
    const suggested = ganttBindings(columns);
    return {
      ...saved,
      countRows: undefined,
      x: exists(saved.x) ? saved.x : suggested.x,
      y: suggested.y.length
        ? suggested.y.map((fallback, i) => exists(original.y[i]) ? original.y[i] : fallback)
        : saved.y.slice(0, 2).filter(exists),
      ganttProgress: saved.ganttProgress && exists(saved.ganttProgress) ? saved.ganttProgress : undefined,
      series: saved.series && exists(saved.series) ? saved.series : undefined,
    };
  }
  if (
    defaults.countRows &&
    !saved.y.some(id => chartFormula(original, id) || metricAggregate(original, id) === "count") &&
    saved.kind !== "histogram" &&
    saved.kind !== "scatter"
  )
    return {
      ...saved,
      countRows: true,
      x: exists(saved.x) ? saved.x : defaults.x,
      y: [],
      series: saved.series && exists(saved.series) ? saved.series : undefined,
    };
  if (saved.kind === "histogram") {
    const column =
      columns.find((c) => c.id === saved.x && isNumericColumn(c)) ??
      columns.find(isNumericColumn);
    return {
      ...saved,
      x: column?.id ?? "",
      y: [],
      series: saved.series && exists(saved.series) ? saved.series : undefined,
    };
  }
  const y = saved.y.filter(exists);
  return {
    ...saved,
    x: exists(saved.x)
      ? saved.x
      : saved.kind === "scatter"
        ? (columns.find(isNumericColumn)?.id ?? defaults.x)
        : defaults.x,
    y: saved.y.length && !y.length ? defaults.y : y,
    series: saved.series && exists(saved.series) ? saved.series : undefined,
  };
}

// The plot, its inspector and linked copies can share the same immutable
// response. Keep only the last configuration per live response, never a
// history of settings edited in the inspector.
const lastSeries = new WeakMap<
  TableViewData,
  { spec: ChartSpec; series: ReturnType<typeof chartSeries> }
>();

export function snapshotChartSeries(table: TableViewData, spec: ChartSpec) {
  if (!spec.analysis) return tableChartSeries(table, spec);
  const cached = lastSeries.get(table);
  if (cached && jsonValuesEqual(cached.spec, spec)) return cached.series;
  const series = tableChartSeries(table, spec);
  lastSeries.set(table, { spec, series });
  return series;
}

export function tableChartSeries(
  table: TableViewData,
  spec: ChartSpec,
): ReturnType<typeof chartSeries> {
  const indexes = table.indexes;
  if (indexes) {
    table = {
      ...table,
      indexes: undefined,
      columns: indexes.map((i) => table.columns[i]),
    };
  }
  // Calendar days may contain multiple timestamp groups. Sum their original
  // row counts after normalizing the timestamps, not as separate daily marks.
  if (table.groupCounts && spec.countRows && spec.kind !== "gantt" && !isCalendarHeatmap(spec)) {
    let metricId = "chart:count";
    while (table.columns.some((c) => c.id === metricId)) metricId += ":";
    const counts = table.groupCounts;
    return tableChartSeries(
      {
        ...table,
        groupCounts: undefined,
        columns: [
          ...table.columns,
          {
            id: metricId,
            name: "Количество строк",
            type: "UInt64",
            sourceId: metricId,
            options: {},
          },
        ],
        rows: table.rows.map((r, i) => [...r, counts[i]]),
      },
      { ...spec, countRows: false, y: [metricId] },
    );
  }
  const options = new Map(
    table.columns.map((column) => [column.id, column.options]),
  );
  const inherited = {
    x: inheritedAxisStyle(spec, "x", table.columns),
    left: inheritedAxisStyle(spec, "left", table.columns),
    right: inheritedAxisStyle(spec, "right", table.columns),
  };
  // Decimal averages can have repeating fractions. Round only derived
  // fractions for the chart's precision, preserving exact data and integers.
  const metricIndexes = table.columns.flatMap((c, i) => {
    const method = metricAggregate(spec, c.id);
    return method === "avg" || method === "median" || chartFormula(spec, c.id) ? [i] : [];
  });
  const rows = metricIndexes.length
    ? table.rows.map((row) => {
        let display = row;
        for (const index of metricIndexes) {
          const number = decimal(row[index]);
          if (
            !number ||
            number.isInteger() ||
            number.sd() <= 15 ||
            number.abs().gte("1e15")
          )
            continue;
          if (display === row) display = row.slice();
          display[index] = number.toSignificantDigits(15).toString();
        }
        return display;
      })
    : table.rows;
  return chartSeries(
    table.columns,
    rows,
    spec,
    (value, column, role, numericValue) => {
      const settings = options.get(column.id) ?? {};
      const axis = role === "scatterX" ? "x" : metricAxis(spec, column.id);
      const metric = role === "metric" || role === "scatterX";
      const style = metric ? inherited[axis]?.options : undefined;
      const mapped = settings.mappings?.some(
        (mapping) => mapping.value === (value === null ? null : String(value)),
      );
      const explicitText =
        style ||
        (!hasAxisFormat(spec, axis) &&
          ((settings.format && settings.format !== "auto") ||
            settings.prefix ||
            settings.suffix ||
            configuredChartFormat(spec, axis) === "auto")) ||
        mapped;
      const chartFormat = metric && value !== null && !explicitText;
      const showColor = settings.display && settings.display !== "auto";
      const formatted = chartFormat
        ? formatAxisNumber(
            numericValue ?? chartNumber(value, column)!,
            spec,
            axis,
          )
        : undefined;
      if (formatted !== undefined && !showColor) return { text: formatted };
      const display = formatTableCell(value, column, {
        ...settings,
        format: settings.format ?? "auto",
        decimals: style?.decimals ?? settings.decimals,
      });
      return {
        text:
          formatted ??
          (style && value !== null && !mapped
            ? withAxisUnit(display.text, spec, axis)
            : display.text),
        color: showColor ? resolveTableColor(display.color) : undefined,
      };
    },
    table.groupCounts,
  );
}
