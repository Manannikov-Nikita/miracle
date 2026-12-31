import { axisNumberFormat, metricAxis } from "../../shared/chart-appearance";
import { formatTableCell } from "../../shared/tableModel";
import type {
  ChartNumberFormat,
  ChartNumericAxis,
  ChartSpec,
  Column,
  TableColumnOptions,
} from "../../shared/types";

const auto = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 6 });
const integer = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const compactFraction = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 4,
  useGrouping: false,
});
const units = ["", "k", "M", "G", "T", "P", "E", "Z", "Y"];

export function formatChartNumber(
  value: number,
  format: ChartSpec["numberFormat"] = "compact",
) {
  if (format === "compact") {
    if (value === 0) return "0";
    if (!Number.isFinite(value)) return String(value);
    const magnitude = Math.abs(value);
    // Keep small nonzero values visible instead of rounding them to zero.
    if (magnitude < 1) return compactFraction.format(value);
    let unit = Math.min(
      Math.floor(Math.log10(magnitude) / 3),
      units.length - 1,
    );
    let rounded = Math.round((magnitude / 1000 ** unit) * 10) / 10;
    // Promote after rounding as well: 999.95k is 1M, never 1000k.
    if (rounded >= 1000 && unit < units.length - 1) {
      rounded /= 1000;
      unit += 1;
    }
    return `${value < 0 ? "-" : ""}${rounded}${units[unit]}`;
  }
  if (format === "percent") return `${decimal.format(value * 100)}%`;
  if (format === "percent100") return `${decimal.format(value)}%`;
  return (
    format === "integer" ? integer : format === "decimal" ? decimal : auto
  ).format(value);
}

type AxisColumn = Column & { options?: TableColumnOptions };

export function configuredChartFormat(
  spec: ChartSpec,
  axis: ChartNumericAxis,
): ChartNumberFormat {
  const override = spec.axisSettings?.[axis]?.numberFormat;
  if (override) return override;
  if (axis === "frequency")
    return !spec.numberFormat || spec.numberFormat === "compact"
      ? "compact"
      : "integer";
  if (axis === "x") return spec.numberFormat ?? "compact";
  return axisNumberFormat(spec, axis);
}

export function hasAxisFormat(spec: ChartSpec, axis: ChartNumericAxis) {
  const cfg = spec.axisSettings?.[axis];
  return !!(
    cfg?.numberFormat ||
    cfg?.scale ||
    cfg?.unit ||
    cfg?.decimals !== undefined
  );
}

/** Formatting cannot make 0.12 and 12 comparable on one numeric scale. */
export function chartPercentWarning(
  spec: ChartSpec,
  columns: readonly AxisColumn[],
): string | undefined {
  if (
    spec.countRows ||
    spec.y.length < 2 ||
    spec.kind === "histogram" ||
    spec.kind === "gantt" ||
    spec.kind === "sparkline" ||
    (spec.stacked &&
      spec.series &&
      spec.stackMode === "percent" &&
      ["bar", "line", "area"].includes(spec.kind))
  )
    return;
  for (const axis of ["left", "right"] as const) {
    const metrics = columns.filter(
      (c) => spec.y.includes(c.id) && metricAxis(spec, c.id) === axis,
    );
    if (metrics.length < 2) continue;
    const fraction = metrics.find((c) => c.options?.format === "percent");
    const points = metrics.find((c) => c.options?.format === "percent100");
    const short = (name: string) =>
      name.length > 32 ? name.slice(0, 31) + "…" : name;
    if (fraction && points)
      return `«${short(fraction.name)}» и «${short(points.name)}» хранят 12% как 0,12 и 12. Приведите значения к одной шкале или разделите оси.`;
    const format = resolvedChartFormat(spec, axis, columns);
    if (
      !spec.axisSettings?.[axis]?.numberFormat &&
      ((fraction && format === "percent100") ||
        (points && format === "percent"))
    )
      return "Масштаб процентов на общей оси расходится с форматом таблицы. Проверьте единицы метрик.";
  }
}

// Preserve existing table formats on a shared axis only when its metrics agree.
// Never apply an individual cell's replacement text or threshold to a tick.
export function inheritedAxisStyle(
  spec: ChartSpec,
  axis: ChartNumericAxis,
  columns?: readonly AxisColumn[],
) {
  const manual = spec.axisSettings?.[axis];
  if (
    !columns ||
    axis === "frequency" ||
    spec.countRows ||
    manual?.numberFormat
  )
    return;
  const ids =
    axis === "x"
      ? [spec.x]
      : spec.y.filter((id) => metricAxis(spec, id) === axis);
  const first = columns.find((c) => c.id === ids[0]);
  const opts = first?.options;
  if (
    !first ||
    !opts ||
    !((opts.format && opts.format !== "auto") || opts.prefix || opts.suffix)
  )
    return;
  const { format, currency } = opts;
  let { decimals, prefix, suffix } = opts;
  const percentage = format === "percent" || format === "percent100";
  // An extra unit or precision must not change the stored percentage base.
  if (!percentage && (manual?.scale || manual?.unit)) return;
  for (const id of ids.slice(1)) {
    const other = columns.find((c) => c.id === id)?.options;
    if (percentage && other?.format === format) {
      if (other.decimals !== decimals) decimals = undefined;
      if (other.prefix !== prefix) prefix = undefined;
      if (other.suffix !== suffix) suffix = undefined;
      continue;
    }
    if (
      !other ||
      other.format !== format ||
      other.decimals !== decimals ||
      other.currency !== currency ||
      other.prefix !== prefix ||
      other.suffix !== suffix
    )
      return;
  }
  return {
    column: first,
    options: {
      format: format ?? "auto",
      decimals: manual?.decimals ?? decimals,
      currency,
      prefix,
      suffix,
    },
  };
}

export function resolvedChartFormat(
  spec: ChartSpec,
  axis: ChartNumericAxis,
  columns?: readonly AxisColumn[],
): ChartNumberFormat {
  const format = inheritedAxisStyle(spec, axis, columns)?.options.format;
  if (format === "percent" || format === "percent100" || format === "compact")
    return format;
  if (format) return "auto";
  return configuredChartFormat(spec, axis);
}

const fixedDecimals = Array.from(
  { length: 9 },
  (_, decimals) =>
    new Intl.NumberFormat("ru-RU", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }),
);
const scales = {
  none: [1, ""],
  thousand: [1e3, "тыс."],
  million: [1e6, "млн"],
  billion: [1e9, "млрд"],
} as const;

export function withAxisUnit(
  text: string,
  spec: ChartSpec,
  axis: ChartNumericAxis,
) {
  const unit = spec.axisSettings?.[axis]?.unit?.trim();
  return unit ? text + " " + unit : text;
}

/** One policy for axes, labels, tooltips, totals and the inspector preview. */
export function formatAxisNumber(
  value: number,
  spec: ChartSpec,
  axis: ChartNumericAxis = "left",
  columns?: readonly AxisColumn[],
) {
  const inherited = inheritedAxisStyle(spec, axis, columns);
  if (inherited)
    return withAxisUnit(
      formatTableCell(value, inherited.column, inherited.options).text,
      spec,
      axis,
    );
  const format = configuredChartFormat(spec, axis);
  const options = spec.axisSettings?.[axis];
  const percent = format === "percent" || format === "percent100";
  const [divisor, suffix] =
    scales[percent ? "none" : (options?.scale ?? "none")];
  const precision = options?.decimals;
  let text: string;
  if (precision !== undefined && format === "compact" && !options?.scale) {
    let order = Math.min(
      units.length - 1,
      Math.floor(Math.log10(Math.max(1, Math.abs(value))) / 3),
    );
    if (
      order < units.length - 1 &&
      Number((Math.abs(value) / 1000 ** order).toFixed(precision)) >= 1000
    )
      order++;
    text =
      fixedDecimals[precision].format(value / 1000 ** order) + units[order];
  } else if (precision !== undefined) {
    const amount = format === "percent" ? value * 100 : value / divisor;
    text = fixedDecimals[precision].format(amount) + (percent ? "%" : "");
  } else {
    // A fixed unit must not receive an additional automatic k/M/G prefix.
    text = formatChartNumber(
      value / divisor,
      options?.scale && format === "compact"
        ? divisor === 1
          ? "auto"
          : "decimal"
        : format,
    );
  }
  return withAxisUnit(suffix ? text + " " + suffix : text, spec, axis);
}
