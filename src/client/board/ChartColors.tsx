import { useEffect, useMemo, useState } from "react";
import {
  ArrowCounterClockwise,
  CaretDown,
  CaretRight,
} from "@phosphor-icons/react";
import type {
  Cell,
  ChartMarkStyle,
  ChartSpec,
  CustomChartPalette,
  ResultSet,
} from "../../shared/types";
import {
  CHART_PALETTES,
  CHART_SERIES_COLOR_LIMIT,
  CHART_SERIES_COLOR_KEY_LIMIT,
  chartMetricName,
  chartPalette,
  chartSeriesColor,
  chartSeriesColorKey,
  chartSeriesColorOverride,
  chartSeriesStyle,
} from "../../shared/chart-appearance";
import { acquireTableSnapshot } from "./tableSnapshot";
import { Select } from "../components/Select";
import { chartSeries } from "./model";
import ChartPaletteColorPicker from "./ChartPaletteColorPicker";
import { ColorPaletteContext } from "../colors/ColorSwatches";
import { useSavedPalettes } from "../colors/saved-palettes";

import { ChartSurfaceFields } from "./ChartInspectorFields";
import InspectorSection from "./InspectorSection";
import ChartMarkRules from "./ChartMarkRules";
import ChartMarkStyleFields, { setMarkProperty } from "./ChartMarkStyleFields";

const customPaletteValue = (id: string) => `custom:${id}`;

function PalettePreview({ palette }: { palette: CustomChartPalette }) {
  return (
    <span className="board-chart-palette-option" title={palette.name}>
      <span className="board-chart-palette-preview" aria-hidden="true">
        {palette.colors.map((color, index) => (
          <span key={index} style={{ backgroundColor: color }} />
        ))}
      </span>
      <span className="board-chart-palette-name">{palette.name}</span>
    </span>
  );
}

function withoutKey<T>(values: Record<string, T>, key: string) {
  const next = { ...values };
  delete next[key];
  return Object.keys(next).length ? next : undefined;
}

function SeriesColor({
  spec,
  name,
  color,
  custom,
  disabled,
  onChange,
  onReset,
  style,
  disabledStyle,
  changeStyle,
  clearStyle,
}: {
  spec: ChartSpec;
  name: string;
  color: string;
  custom: boolean;
  disabled: boolean;
  onChange: (color: string) => void;
  onReset: () => void;
  style: ChartMarkStyle;
  disabledStyle: boolean;
  changeStyle: (next: ChartMarkStyle) => void;
  clearStyle: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="chart-mark-series">
      <div className="board-chart-color-row">
        <button
          type="button"
          className="chart-mark-disclosure"
          title={name}
          aria-label={`Стиль · ${name}`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <CaretDown aria-hidden="true" />
          ) : (
            <CaretRight aria-hidden="true" />
          )}
          <span>{name}</span>
        </button>
        <ChartPaletteColorPicker
          spec={spec}
          label={`Цвет · ${name}`}
          value={color}
          disabled={disabled}
          onChange={onChange}
        />
        <button
          type="button"
          className="board-chart-color-reset"
          aria-label={`Сбросить цвет · ${name}`}
          title="Вернуть цвет по порядку палитры"
          disabled={disabled || !custom}
          onClick={onReset}
        >
          <ArrowCounterClockwise size={14} aria-hidden="true" />
        </button>
      </div>
      {expanded && (
        <div className="chart-mark-series-editor">
          <ChartMarkStyleFields
            style={style}
            context={name}
            disabled={disabledStyle}
            onChange={changeStyle}
            baseColor={color}
          />
          {(custom || Object.keys(style).length > 0) && (
            <button
              type="button"
              disabled={disabledStyle && disabled}
              aria-label={`Сбросить стиль · ${name}`}
              onClick={clearStyle}
            >
              Сбросить стиль серии
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ChartColors({
  result,
  spec,
  disabled,
  onChange,
  preparedSeries,
  preparing = false,
  surface,
}: {
  preparing?: boolean;
  surface?: { background?: string; gradientEnd?: string; active: boolean };
  result: { id?: string; columns: ResultSet["columns"] };
  spec: ChartSpec;
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
  preparedSeries?: ReturnType<typeof chartSeries>;
}) {
  const { palettes } = useSavedPalettes();
  const [open, setOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<{ id: string; rows: Cell[][] }>();
  const [error, setError] = useState<{ id: string; message: string }>();
  const [retry, setRetry] = useState(0);
  const [filter, setFilter] = useState("");
  const [limit, setLimit] = useState(30);
  const needsRows =
    preparedSeries === undefined &&
    (open || rulesOpen || surface?.active) &&
    Boolean(spec.series);
  useEffect(() => {
    if (!needsRows || !result.id || snapshot?.id === result.id) return;
    const resultId = result.id;
    const read = acquireTableSnapshot(resultId, "chart");
    let active = true;
    setError(undefined);
    read.promise
      .then(({ rows }) => {
        if (active) setSnapshot({ id: resultId, rows });
      })
      .catch((cause: unknown) => {
        if (active)
          setError({
            id: resultId,
            message: cause instanceof Error ? cause.message : String(cause),
          });
      });
    return () => {
      active = false;
      read.release();
    };
  }, [needsRows, result.id, snapshot?.id, retry]);
  const prepared = useMemo(() => {
    if (preparedSeries !== undefined) return { series: preparedSeries };
    if (!spec.series)
      return {
        series: (spec.kind === "histogram" ? [spec.x] : spec.y).flatMap(
          (id) => {
            const column = result.columns.find((column) => column.id === id);
            return column
              ? [
                  {
                    name: chartMetricName(spec, id) ?? column.name,
                    colorKey: chartSeriesColorKey(id, undefined, undefined),
                  },
                ]
              : [];
          },
        ),
      };
    if (!snapshot || snapshot.id !== result.id) return { series: [] };
    try {
      return { series: chartSeries(result.columns, snapshot.rows, spec) };
    } catch (cause) {
      return { series: [], error: (cause as Error).message };
    }
  }, [result.id, result.columns, snapshot, spec, preparedSeries]);
  const series = prepared.series
    .filter(
      (item): item is typeof item & { colorKey: string } =>
        typeof item.colorKey === "string",
    )
    .map((item, index) => ({
      ...item,
      color: chartSeriesColor(spec, item, index),
    }));
  const filtered = series.filter((item) =>
    item.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
  );
  const colors = spec.seriesColors ?? {};
  const styles = spec.seriesStyles ?? {};
  const atStyleLimit = Object.keys(styles).length >= CHART_SERIES_COLOR_LIMIT;
  const hasAssignments = series.some((item) =>
    chartSeriesColorOverride(spec, item),
  );
  const stylePatch = (key: string, next: ChartMarkStyle) =>
    Object.keys(next).length
      ? { ...styles, [key]: next }
      : withoutKey(styles, key);
  // A palette selection starts a new color order. Preserve patterns, borders,
  // opacity, labels and conditional rules, even for currently hidden groups.
  const resetColors = (patch: Partial<ChartSpec> = {}) => {
    const next = Object.fromEntries(
      Object.entries(styles).flatMap(([key, style]) => {
        const remaining = setMarkProperty(style, "color", undefined);
        return Object.keys(remaining).length ? [[key, remaining]] : [];
      }),
    );
    onChange({
      ...patch,
      seriesColors: undefined,
      seriesStyles: Object.keys(next).length ? next : undefined,
    });
  };
  const message =
    (preparedSeries === undefined &&
    spec.series &&
    error &&
    error.id === result.id
      ? error.message
      : undefined) ?? prepared.error;
  const loading =
    preparing ||
    (preparedSeries === undefined &&
      Boolean(spec.series) &&
      snapshot?.id !== result.id &&
      !message);
  const seriesStatus = message ? (
    <div className="board-chart-colors-error" role="status">
      <p title={message}>Не удалось загрузить серии.</p>
      {!prepared.error && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => setRetry((value) => value + 1)}
        >
          Повторить
        </button>
      )}
      {prepared.error && <p>{prepared.error}</p>}
    </div>
  ) : loading ? (
    <p role="status">Загрузка серий…</p>
  ) : null;
  const palette = chartPalette(spec);
  const savedPalette = spec.customPalette;
  const availablePalettes = palettes.filter((item) => item.colors.length);
  const libraryVersion = savedPalette
    ? availablePalettes.find((item) => item.id === savedPalette.id)
    : undefined;
  const paletteChanged =
    savedPalette &&
    libraryVersion &&
    (libraryVersion.name !== savedPalette.name ||
      libraryVersion.colors.length !== savedPalette.colors.length ||
      libraryVersion.colors.some(
        (color, i) => color !== savedPalette.colors[i].toLowerCase(),
      ));
  const paletteOptions = new Map<string, CustomChartPalette>(
    CHART_PALETTES.map(({ id }) => [
      id,
      chartPalette({ ...spec, palette: id, customPalette: undefined }),
    ]),
  );
  for (const item of availablePalettes)
    paletteOptions.set(customPaletteValue(item.id), item);
  if (savedPalette)
    paletteOptions.set(customPaletteValue(savedPalette.id), savedPalette);
  const applyPalette = (item: CustomChartPalette) =>
    resetColors({
      palette: undefined,
      customPalette: { ...item, colors: [...item.colors] },
    });
  const controls = (
    <div className="board-chart-colors">
      <InspectorSection name="Фон и палитра" value={palette.name} defaultOpen>
        {surface && (
          <ChartSurfaceFields
            spec={spec}
            disabled={disabled}
            onChange={onChange}
            background={surface.background}
            gradientEnd={surface.gradientEnd}
            colors={series.map((s) => ({
              name: s.name,
              color: s.color,
              opacity: styles[s.colorKey]?.opacity,
            }))}
          />
        )}
        <label className="board-chart-field" title={palette.name}>
          Палитра
          <Select
            aria-label="Палитра"
            className="board-chart-palette-select"
            align="end"
            disabled={disabled}
            value={
              savedPalette
                ? customPaletteValue(savedPalette.id)
                : (spec.palette ?? "default")
            }
            onValueChange={(value) => {
              const builtIn = CHART_PALETTES.find((item) => item.id === value);
              if (builtIn) {
                resetColors({ palette: builtIn.id, customPalette: undefined });
                return;
              }
              const item = availablePalettes.find(
                (item) => customPaletteValue(item.id) === value,
              );
              if (item) applyPalette(item);
            }}
            options={Array.from(paletteOptions, ([value, item]) => ({
              value,
              label: item.name,
              content: <PalettePreview palette={item} />,
            }))}
          />
        </label>
        {paletteChanged && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => applyPalette(libraryVersion)}
          >
            Применить изменения палитры
          </button>
        )}
      </InspectorSection>
      <details
        className="board-inspector-section board-chart-series-colors"
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>
          <CaretRight size={12} aria-hidden="true" />
          <span>Стили серий</span>
        </summary>
        {open && (
          <div className="board-chart-series-fields">
            {seriesStatus ?? (
              <>
                {(series.length > 30 || filter) && (
                  <input
                    aria-label="Найти серию"
                    placeholder="Найти серию…"
                    value={filter}
                    disabled={disabled}
                    onChange={(event) => {
                      setFilter(event.target.value);
                      setLimit(30);
                    }}
                  />
                )}
                <div className="board-chart-series-list">
                  {filtered.slice(0, limit).map((item) => {
                    const key = item.colorKey;
                    const style = chartSeriesStyle(spec, item) ?? {};
                    const invalidKey =
                      key.length > CHART_SERIES_COLOR_KEY_LIMIT;
                    const disabledStyle =
                      disabled ||
                      invalidKey ||
                      (atStyleLimit && !Object.hasOwn(styles, key));
                    // Old boards can store a color in seriesColors. The single color control
                    // edits the effective property, and resetting it clears either representation.
                    const useStyleColor =
                      styles[key]?.color !== undefined ||
                      !Object.hasOwn(colors, key);
                    return (
                      <SeriesColor
                        key={key}
                        spec={spec}
                        name={item.name}
                        color={item.color}
                        style={style}
                        custom={!!chartSeriesColorOverride(spec, item)}
                        disabled={
                          disabled ||
                          invalidKey ||
                          (useStyleColor && disabledStyle)
                        }
                        disabledStyle={disabledStyle}
                        changeStyle={(next) =>
                          onChange({ seriesStyles: stylePatch(key, next) })
                        }
                        onChange={(color) =>
                          onChange(
                            useStyleColor
                              ? {
                                  seriesStyles: stylePatch(key, {
                                    ...style,
                                    color,
                                  }),
                                }
                              : { seriesColors: { ...colors, [key]: color } },
                          )
                        }
                        onReset={() =>
                          onChange({
                            seriesColors: withoutKey(colors, key),
                            seriesStyles: stylePatch(
                              key,
                              setMarkProperty(style, "color", undefined),
                            ),
                          })
                        }
                        clearStyle={() =>
                          onChange({
                            seriesColors: withoutKey(colors, key),
                            seriesStyles: withoutKey(styles, key),
                          })
                        }
                      />
                    );
                  })}
                </div>
                {series.some(
                  (item) => item.colorKey.length > CHART_SERIES_COLOR_KEY_LIMIT,
                ) && (
                  <p>
                    Сократите длинные названия групп в SQL, чтобы задать им
                    отдельный цвет.
                  </p>
                )}
                {!filtered.length && (
                  <p>
                    {series.length
                      ? "Серии не найдены."
                      : spec.countRows ||
                          (spec.kind === "histogram" ? spec.x : spec.y.length)
                        ? "В снимке нет серий."
                        : "Выберите числовой столбец."}
                  </p>
                )}
                {filtered.length > limit && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => setLimit((value) => value + 30)}
                  >
                    Показать ещё
                  </button>
                )}
              </>
            )}
            {atStyleLimit && <p>Достигнут предел в 5 000 стилей серий.</p>}
            {hasAssignments && (
              <button
                type="button"
                className="board-chart-colors-clear"
                disabled={disabled}
                onClick={() => resetColors()}
              >
                Вернуть порядок цветов палитры
              </button>
            )}
          </div>
        )}
      </details>
      <details
        className="board-inspector-section board-chart-series-colors"
        onToggle={(event) => setRulesOpen(event.currentTarget.open)}
      >
        <summary>
          <CaretRight size={12} aria-hidden="true" />
          <span>Условное оформление</span>
        </summary>
        {rulesOpen && (
          <div className="board-chart-series-fields">
            {seriesStatus}
            <ChartMarkRules
              spec={spec}
              columns={
                spec.countRows
                  ? result.columns.filter(
                      (column) =>
                        column.id === spec.x || column.id === spec.series,
                    )
                  : result.columns
              }
              series={series.filter(
                (s) => s.colorKey.length <= CHART_SERIES_COLOR_KEY_LIMIT,
              )}
              disabled={disabled}
              onDefaultLabelsChange={(showLabels) => onChange({ showLabels })}
              onChange={(markRules) => onChange({ markRules })}
            />
          </div>
        )}
      </details>
    </div>
  );
  return <ColorPaletteContext value={palette}>{controls}</ColorPaletteContext>;
}
