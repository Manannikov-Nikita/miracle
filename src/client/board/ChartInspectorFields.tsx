import { ArrowDown, ArrowUp, X } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type {
  ChartSpec,
  ChartMetricStyle,
  ChartAxisSide,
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
import SurfaceColorPicker from "./SurfaceColorPicker";
import ChartPaletteColorPicker from "./ChartPaletteColorPicker";
import { focusMetricAxis } from "./ChartYColumnPicker";
import { chartFormula, metricSource } from "../../shared/chart-aggregates";
import { selectMetricColumn } from "./chart-metrics";
import { NumberField, SurfaceIcon, SurfacePaddingField } from "./ShapeSettings";
import { resolveChartSurface, type SeriesInk } from "./chart-surface";
import { useRoleColors } from "../colors/role-colors";
import { resolveChartColors } from "../../shared/board-role-colors";

type Props = {
  spec: ChartSpec;
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
};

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
          options={columns.map(({ id, name }) => ({ value: id, label: name }))}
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
      <p>
        {spec.countRows
          ? "В каждой ячейке календаря — число строк за день."
          : "Выберите агрегатную функцию, если на один день приходится несколько значений."}{" "}
        Даты со временем учитываются по UTC.
      </p>
    </>
  );
}

export function MetricRows({
  spec,
  metrics,
  columns,
  renderAggregate,
  disabled,
  onChange,
}: Props & { metrics: Column[]; columns: Column[]; renderAggregate: (metric: Column) => ReactNode }) {
  const composed = spec.kind === "composed";
  const options = columns.map(column => ({
    value: column.id, label: column.name,
    // Let Select lazily mount wide schemas only for the open row.
    group: columns.length > 40 ? "Столбцы" : undefined,
  }));
  const metricStyles = Object.fromEntries(
    spec.y.map((id) => [id, composedMetricStyle(spec, id)]),
  );
  const metricAxes = Object.fromEntries(
    spec.y.map((id) => [id, metricAxis(spec, id)]),
  );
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
      {metrics.map(metric => {
        const { id } = metric;
        const index = spec.y.indexOf(id);
        const source = metricSource(spec, id);
        const name = source === id ? metric.name : metric.name + " · " + (index + 1);
        const formula = chartFormula(spec, id);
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
              {formula ? <span title={name}>{name}</span> : (
                <Select
                  className="chart-metric-column"
                  aria-label={"Столбец метрики · " + name}
                  disabled={disabled}
                  value={source}
                  placeholder={metric.name}
                  options={options}
                  onValueChange={column => onChange(selectMetricColumn(
                    composed ? { ...spec, metricAxes, metricStyles } : spec, column, id,
                  ))}
                />
              )}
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
            {formula && renderAggregate(metric)}
            <div className="chart-metric-fields">
              {!formula && renderAggregate(metric)}
              {composed && (
                <>
                  <Select
                    aria-label={"Вид метрики · " + name}
                    disabled={disabled}
                    value={metricStyles[id]}
                    options={[
                      { value: "bar", label: "Столбцы" },
                      { value: "line", label: "Линия" },
                      { value: "area", label: "Область" },
                    ]}
                    onValueChange={(value) =>
                      onChange({
                        metricStyles: {
                          ...metricStyles,
                          [id]: value as ChartMetricStyle,
                        },
                      })
                    }
                  />
                  <Select
                    aria-label={"Ось метрики · " + name}
                    disabled={disabled}
                    value={metricAxes[id]}
                    options={[
                      { value: "left", label: "Слева" },
                      { value: "right", label: "Справа" },
                    ]}
                    onValueChange={(value) =>
                      onChange({
                        metricAxes: {
                          ...metricAxes,
                          [id]: value as ChartAxisSide,
                        },
                      })
                    }
                  />
                </>
              )}
            </div>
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
      <label>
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
                { value: "previous", label: "С предыдущей точкой" },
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
              <label className="board-chart-field">
                Лучше, когда
                <Select
                  disabled={disabled}
                  aria-label="Хорошая динамика KPI"
                  value={kpi.direction ?? "up"}
                  options={[
                    { value: "up", label: "Растёт" },
                    { value: "down", label: "Снижается" },
                    { value: "neutral", label: "Без оценки" },
                  ]}
                  onValueChange={(value) =>
                    update({ direction: value as KPI["direction"] })
                  }
                />
              </label>
            </>
          )}
          <p>
            Одна точка соответствует одной категории. Для сравнения по месяцам
            подготовьте месячные значения в SQL.
          </p>
        </>
      )}
    </>
  );
}
