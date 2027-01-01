import {
  ArrowDown, ArrowLineLeft, ArrowLineRight, ArrowUp, Minus, TrendDown, TrendUp, X,
} from "@phosphor-icons/react";
import type {
  ChartSpec,
  Column,
} from "../../shared/types";
import {
  chartSeriesColor,
  chartSeriesColorKey,
  composedMetricStyle,
  metricAxis,
  CHART_SERIES_COLOR_LIMIT,
  CHART_SERIES_COLOR_KEY_LIMIT,
} from "../../shared/chart-appearance";
import { useAppearance } from "../appearance";
import { Select } from "../components/Select";
import ChartChoices from "./ChartChoices";
import InspectorSection from "./InspectorSection";
import SurfaceColorPicker from "./SurfaceColorPicker";
import ChartPaletteColorPicker from "./ChartPaletteColorPicker";
import { focusMetricAxis } from "./ChartYColumnPicker";
import { metricSource } from "../../shared/chart-aggregates";
import { MetricNameField, MetricSourceField } from "./ChartMetricControls";
import { ChartTypePreview } from "./ChartTypePicker";
import { NumberField, SurfaceIcon, SurfacePaddingField } from "./ShapeSettings";
import { resolveChartSurface, type SeriesInk } from "./chart-surface";
import { useRoleColors } from "../colors/role-colors";
import { resolveChartColors } from "../../shared/board-role-colors";

type Props = {
  spec: ChartSpec;
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
};

export function chartColumnOptions(columns: Column[]) {
  // Select mounts large grouped lists only while the menu is open.
  const group = columns.length > 40 ? "Столбцы" : undefined;
  return columns.map(({ id, name }) => ({ value: id, label: name, group }));
}

export function ChartLabelSource({
  spec,
  columns,
  disabled,
  onChange,
}: Props & { columns: Column[] }) {
  const column = columns.find(({ id }) => id === spec.labelColumn);
  const unavailable = spec.labelColumn !== undefined && !column;
  const kpi = spec.kind === "sparkline" && spec.kpi?.enabled;
  // Keep a missing binding repairable even when the KPI hides the labels.
  if (kpi && !unavailable) return null;
  const fallback =
    spec.kind === "gantt" ? "Прогресс или даты" : "Значение метрики";
  return (
    <InspectorSection
      name="Подписи"
      value={unavailable ? "Столбец недоступен" : column?.name ?? fallback}
      defaultOpen
    >
      <label className="board-chart-field">
        Столбец
        <Select
          aria-label="Столбец для подписей данных"
          disabled={disabled}
          value={spec.labelColumn ?? ""}
          placeholder="Столбец недоступен"
          onValueChange={(value) => {
            // A custom source should be visible immediately without turning
            // selective labels into labels on every point.
            const enableLabels =
              value && !kpi && !spec.showLabels &&
              !spec.markRules?.some(({ style }) => style.showLabel) &&
              !Object.values(spec.seriesStyles ?? {}).some((style) => style.showLabel);
            onChange({
              labelColumn: value || undefined,
              ...(enableLabels && { showLabels: true }),
            });
          }}
          options={[
            { value: "", label: fallback },
            ...chartColumnOptions(columns),
          ]}
        />
      </label>
    </InspectorSection>
  );
}

export function CalendarFields({
  spec,
  columns,
  metrics,
  disabled,
  onChange,
}: Props & { columns: Column[]; metrics: Column[] }) {
  const metric = spec.y.length === 1 ? spec.y[0] : undefined;
  return (
    <>
      <label className="board-chart-field">
        Дата
        <Select
          aria-label="Дата календаря"
          disabled={disabled || !columns.length}
          value={spec.x}
          options={chartColumnOptions(columns)}
          onValueChange={(x) => onChange({ x })}
        />
      </label>
      <label className="board-chart-field">
        Значение
        <Select
          aria-label="Значение календаря"
          disabled={disabled}
          placeholder="Выберите столбец"
          value={spec.countRows ? "count" : metric ? `metric:${metric}` : ""}
          options={[
            { value: "count", label: "Количество строк" },
            ...metrics.map(({ id, name }) => ({
              value: `metric:${id}`,
              label: name,
            })),
          ]}
          onValueChange={(value) =>
            onChange(
              value === "count"
                ? { countRows: true, y: [] }
                : { countRows: undefined, y: [value.slice("metric:".length)] },
            )
          }
        />
      </label>
      {spec.series && (
        <button
          type="button"
          className="button"
          title={columns.find((c) => c.id === spec.series)?.name ?? spec.series}
          disabled={disabled}
          onClick={() => onChange({ series: undefined })}
        >
          Убрать разбивку
        </button>
      )}
    </>
  );
}

const seriesKinds = [
  { value: "bar", label: "Столбцы", icon: <ChartTypePreview kind="bar" /> },
  { value: "line", label: "Линия", icon: <ChartTypePreview kind="line" /> },
  { value: "area", label: "Область", icon: <ChartTypePreview kind="area" /> },
] as const;
const axisSides = [
  { value: "left", label: "Левая ось Y", icon: <ArrowLineLeft size={16} aria-hidden /> },
  { value: "right", label: "Правая ось Y", icon: <ArrowLineRight size={16} aria-hidden /> },
] as const;

export function MetricRows({
  spec,
  metrics,
  columns,
  allColumns,
  disabled,
  onChange,
}: Props & { metrics: Column[]; columns: Column[]; allColumns: Column[] }) {
  const composed = spec.kind === "composed";
  const options = chartColumnOptions(columns);
  const metricStyles = Object.fromEntries(
    spec.y.map((id) => [id, composedMetricStyle(spec, id)]),
  );
  const metricAxes = Object.fromEntries(
    spec.y.map((id) => [id, metricAxis(spec, id)]),
  );
  const styled = composed ? { ...spec, metricAxes, metricStyles } : spec;
  function move(index: number, offset: number) {
    const y = [...spec.y];
    const dest = index + offset;
    [y[index], y[dest]] = [y[dest], y[index]];
    onChange({ y, ...(composed && { metricStyles, metricAxes }) });
  }
  function remove(id: string) {
    const y = spec.y.filter((metric) => metric !== id);
    if (!composed) return onChange({ y });
    // Keep each remaining metric's style and axis even when its index changes.
    const styles = { ...metricStyles };
    const axes = { ...metricAxes };
    delete styles[id];
    delete axes[id];
    onChange({
      y,
      metricStyles: y.length ? styles : undefined,
      metricAxes: y.length ? axes : undefined,
    });
  }
  return (
    <div className="chart-metric-list">
      {metrics.map((metric, row) => {
        const { id } = metric;
        const index = spec.y.indexOf(id);
        const repeated = metricSource(spec, id) !== id || metrics.findIndex(m => m.name === metric.name) !== row;
        const name = repeated ? metric.name + " · " + (index + 1) : metric.name;
        const key = chartSeriesColorKey(id, undefined, undefined);
        const style = spec.seriesStyles?.[key];
        const full =
          !spec.seriesColors?.[key] &&
          Object.keys(spec.seriesColors ?? {}).length >=
            CHART_SERIES_COLOR_LIMIT;
        return (
          <div key={id} className="chart-metric-row">
            <div className="chart-metric-name">
              {!spec.series && (
                <ChartPaletteColorPicker
                  spec={spec}
                  label={"Цвет метрики · " + name}
                  value={chartSeriesColor(spec, { colorKey: key }, index)}
                  disabled={
                    disabled ||
                    key.length > CHART_SERIES_COLOR_KEY_LIMIT ||
                    (!style?.color && full)
                  }
                  onChange={(color) =>
                    onChange(
                      style?.color
                        ? {
                            seriesStyles: {
                              ...spec.seriesStyles,
                              [key]: { ...style, color },
                            },
                          }
                        : {
                            seriesColors: {
                              ...spec.seriesColors,
                              [key]: color,
                            },
                          },
                    )
                  }
                />
              )}
              <MetricNameField spec={spec} metric={metric} label={name} disabled={disabled} onChange={onChange} />
              {metrics.length > 1 &&
                ([-1, 1] as const).map((offset) => {
                  const Icon = offset < 0 ? ArrowUp : ArrowDown;
                  const label = (offset < 0 ? "Выше · " : "Ниже · ") + name;
                  return (
                    <button
                      type="button"
                      key={offset}
                      title={label}
                      aria-label={label}
                      disabled={
                        disabled ||
                        index + offset < 0 ||
                        index + offset >= spec.y.length
                      }
                      onClick={() => move(index, offset)}
                    >
                      <Icon aria-hidden="true" size={14} />
                    </button>
                  );
                })}
              <button
                type="button"
                className="chart-metric-remove"
                title="Удалить метрику"
                aria-label={"Удалить метрику · " + name}
                disabled={disabled}
                onClick={(event) => {
                  if (event.detail === 0) focusMetricAxis(event.currentTarget);
                  remove(id);
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <MetricSourceField spec={styled} metric={metric} columns={allColumns} options={options}
              label={name} disabled={disabled} onChange={onChange}>
              {composed && (
                <>
                  <ChartChoices
                    label={"Вид метрики · " + name}
                    disabled={disabled}
                    value={metricStyles[id]}
                    options={seriesKinds}
                    onChange={value => onChange({ metricStyles: { ...metricStyles, [id]: value } })}
                  />
                  <ChartChoices
                    label={"Ось метрики · " + name}
                    disabled={disabled}
                    value={metricAxes[id]}
                    options={axisSides}
                    onChange={value => onChange({ metricAxes: { ...metricAxes, [id]: value } })}
                  />
                </>
              )}
            </MetricSourceField>
          </div>
        );
      })}
    </div>
  );
}

type Surface = NonNullable<ChartSpec["surface"]>;
function contrastMessage(result: ReturnType<typeof resolveChartSurface>) {
  if (result.gradient)
    return "На градиенте часть графика может сливаться с фоном.";
  if (result.marks >= 3) return "Подписи плохо видны на этом фоне.";
  const name = result.weakestSeries ? ` «${result.weakestSeries}»` : "";
  if (result.axes < 4.5)
    return `Подписи и ряд${name} плохо видны на этом фоне.`;
  return `Ряд${name} сливается с фоном.`;
}

export function ChartSurfaceFields({
  spec,
  colors,
  background,
  gradientEnd,
  disabled,
  onChange,
}: Props & {
  colors: SeriesInk[];
  background?: string;
  gradientEnd?: string;
}) {
  const surface = spec.surface ?? { mode: "transparent" };
  const update = (patch: Partial<Surface>) =>
    onChange({ surface: { ...surface, ...patch } });
  const theme = useAppearance();
  const roles = useRoleColors();
  const result = resolveChartSurface(
    resolveChartColors(spec, roles),
    colors,
    background,
    gradientEnd,
    theme,
  );
  const automatic = surface.mode === "auto"
    ? result
    : resolveChartSurface(
        { ...spec, surface: { mode: "auto" } },
        colors,
        background,
        gradientEnd,
        theme,
      );
  const warn = result.gradient || result.quality < 1;
  const suggestAuto =
    warn && surface.mode !== "auto" && (result.gradient || automatic.quality >= 1);
  return (
    <div className="chart-surface-settings">
      <div className="chart-surface-color">
        Подложка
        <SurfaceColorPicker
          surface={surface}
          automatic={automatic.visible}
          disabled={disabled}
          onChange={update}
        />
      </div>
      {surface.mode !== "transparent" && (
        <div className="chart-surface-dimensions">
          <SurfacePaddingField
            icon={<SurfaceIcon field="padding" />}
            value={surface.padding ?? 8}
            disabled={disabled}
            onChange={(padding) => update({ padding })}
          />
          <NumberField
            label="Скругление углов подложки"
            ariaLabel="Скругление, пикс."
            icon={<SurfaceIcon field="radius" />}
            inlineUnit="px"
            min={0}
            max={64}
            value={surface.radius ?? 8}
            disabled={disabled}
            onChange={(radius) => update({ radius: Math.round(radius) })}
          />
        </div>
      )}
      {warn && (
        <div className="chart-contrast">
          <div role="status">
            {contrastMessage(result)}
            {!suggestAuto &&
              (result.marks < 3
                ? " Измените цвет или непрозрачность в разделе «Стили серий»."
                : " Выберите другой цвет подложки.")}
          </div>
          {suggestAuto && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => update({ mode: "auto" })}
            >
              Подобрать фон автоматически
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type KPI = NonNullable<ChartSpec["kpi"]>;
export function KpiFields({ spec, disabled, onChange }: Props) {
  const kpi = spec.kpi ?? { enabled: false };
  const update = (patch: Partial<KPI>) =>
    onChange({ kpi: { ...kpi, ...patch } });
  return (
    <>
      <label
        className="chart-switch"
        data-tooltip="Одна точка соответствует одной категории. Для сравнения по месяцам подготовьте месячные значения в SQL."
      >
        <input
          type="checkbox"
          checked={kpi.enabled}
          disabled={disabled}
          onChange={(event) => update({ enabled: event.target.checked })}
        />
        Карточка KPI
      </label>
      {kpi.enabled && (
        <>
          <label className="board-chart-field">
            Сравнение
            <Select
              disabled={disabled}
              aria-label="Сравнение KPI"
              value={kpi.comparison ?? "previous"}
              options={[
                { value: "previous", label: "С прошлой точкой" },
                { value: "first", label: "С первой точкой" },
                { value: "none", label: "Нет" },
              ]}
              onValueChange={(value) =>
                update({ comparison: value as KPI["comparison"] })
              }
            />
          </label>
          {kpi.comparison !== "none" && (
            <>
              <label className="board-chart-field">
                Изменение
                <Select
                  disabled={disabled}
                  aria-label="Изменение KPI"
                  value={kpi.delta ?? "relative"}
                  options={[
                    { value: "relative", label: "В процентах" },
                    { value: "absolute", label: "В единицах" },
                    { value: "both", label: "Оба значения" },
                  ]}
                  onValueChange={(value) =>
                    update({ delta: value as KPI["delta"] })
                  }
                />
              </label>
              <div className="board-chart-field">
                Лучше, когда
                <ChartChoices
                  disabled={disabled}
                  label="Хорошая динамика KPI"
                  value={kpi.direction ?? "up"}
                  options={[
                    { value: "up", label: "Растёт", icon: <TrendUp size={17} aria-hidden /> },
                    { value: "down", label: "Снижается", icon: <TrendDown size={17} aria-hidden /> },
                    { value: "neutral", label: "Без оценки", icon: <Minus size={17} aria-hidden /> },
                  ]}
                  onChange={direction => update({ direction })}
                />
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
