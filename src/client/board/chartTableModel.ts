import type { ChartSpec, Column } from "../../shared/types";
import type { TableColor, TableViewData } from "../../shared/tableTypes";
import { formatTableCell, prepareTableData } from "../../shared/tableModel";
import {
  chartNumber,
  chartSeries,
  defaultChart,
  isNumericColumn,
} from "./model";
import { metricAxis } from "../../shared/chart-appearance";
import {
  configuredChartFormat,
  formatAxisNumber,
  hasAxisFormat,
  inheritedAxisStyle,
  withAxisUnit,
} from "./chart-number";

export const chartTableData = prepareTableData;

const tableColors: Record<TableColor, string> = {
  green: "#91cbb3",
  yellow: "#e7bd7e",
  red: "#ef9c9c",
  blue: "#91b5ff",
  purple: "#c5a4eb",
};

/** A saved chart must never adopt the first visible metric without consent. */
export function missingChartFields(columns: Column[], spec: ChartSpec) {
  const visible = new Set(columns.map((column) => column.id));
  const required = [
    spec.x,
    ...(spec.kind === "histogram" || spec.countRows ? [] : spec.y),
  ];
  if (spec.series) required.push(spec.series);
  return [...new Set(required.filter((id) => !visible.has(id)))];
}

export function chartBindingError(
  columns: Column[],
  spec?: ChartSpec,
  source?: readonly Pick<Column, "id" | "name">[],
) {
  if (!spec) return;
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
    spec.y.length &&
    columns.some((c) => spec.y.includes(c.id) && !isNumericColumn(c))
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
  const exists = (id: string) => columns.some((column) => column.id === id);
  if (
    defaults.countRows &&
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

export function tableChartSeries(table: TableViewData, spec: ChartSpec) {
  const options = new Map(
    table.columns.map((column) => [column.id, column.options]),
  );
  const inherited = {
    x: inheritedAxisStyle(spec, "x", table.columns),
    left: inheritedAxisStyle(spec, "left", table.columns),
    right: inheritedAxisStyle(spec, "right", table.columns),
  };
  return chartSeries(table.columns, table.rows, spec, (value, column, role) => {
    const settings = options.get(column.id) ?? {};
    const axis = role === "scatterX" ? "x" : metricAxis(spec, column.id);
    const metric = role === "metric" || role === "scatterX";
    const style = metric ? inherited[axis]?.options : undefined;
    const display = formatTableCell(value, column, {
      ...settings,
      format: settings.format ?? "auto",
      decimals: style?.decimals ?? settings.decimals,
    });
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
    return {
      text: chartFormat
        ? formatAxisNumber(chartNumber(value, column)!, spec, axis)
        : style && value !== null && !mapped
          ? withAxisUnit(display.text, spec, axis)
          : display.text,
      color:
        display.color && settings.display && settings.display !== "auto"
          ? tableColors[display.color]
          : undefined,
    };
  });
}
