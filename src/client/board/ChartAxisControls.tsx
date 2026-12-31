import { useState } from "react";
import {
  CHART_LABEL_ANGLES,
  CHART_LABEL_STEPS,
  isCalendarHeatmap,
} from "../../shared/chart-appearance";
import { CHART_DATE_FORMATS, formatChartDate } from "../../shared/chart-date";
import type {
  ChartAxisSettings,
  ChartNumberFormat,
  ChartNumericAxis,
  ChartSpec,
  Column,
} from "../../shared/types";
import { Select } from "../components/Select";
import { isPercentStack } from "./chart-kit/cartesian-stacks";
import {
  configuredChartFormat,
  formatAxisNumber,
  inheritedAxisStyle,
  resolvedChartFormat,
} from "./chart-number";
import "./chart-axis-controls.css";

type Props = {
  spec: ChartSpec;
  axis: ChartNumericAxis;
  columns?: Column[];
  disabled?: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
};

const dateFormats = [
  { value: "", label: "Авто" },
  ...CHART_DATE_FORMATS.map((value) => ({
    value,
    label: formatChartDate("2026-07-23 14:30:00", value),
  })),
];

export function ChartTickControls({
  spec,
  axis,
  disabled,
  onChange,
}: Pick<Props, "spec" | "disabled" | "onChange"> & { axis: "X" | "Y" }) {
  const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
  const category =
    spec.kind !== "scatter" &&
    spec.kind !== "histogram" &&
    axis === (horizontal ? "Y" : "X");
  if ((axis === "X" ? spec.showXAxis : spec.showYAxis) === false) return null;
  return (
    <>
      {category && (
        <label className="board-chart-field">
          Формат даты
          <Select
            aria-label={"Формат даты · ось " + axis}
            disabled={disabled}
            value={spec.categoryDateFormat ?? ""}
            options={dateFormats}
            onValueChange={(value) =>
              onChange({
                categoryDateFormat: CHART_DATE_FORMATS.find(
                  (format) => format === value,
                ),
              })
            }
          />
        </label>
      )}
      {axis === "X" && spec.kind !== "gantt" && (
        <>
          <label className="board-chart-field">
            Поворот
            <Select
              aria-label="Поворот подписей оси X"
              disabled={disabled}
              value={String(spec.xLabelAngle ?? 0)}
              options={CHART_LABEL_ANGLES.map((angle) => ({
                value: String(angle),
                label: angle + "°",
              }))}
              onValueChange={(value) =>
                onChange({
                  xLabelAngle: CHART_LABEL_ANGLES.find(
                    (angle) => angle !== 0 && String(angle) === value,
                  ),
                })
              }
            />
          </label>
          <label className="board-chart-field">
            Подписи
            <Select
              aria-label="Частота подписей оси X"
              disabled={disabled}
              value={String(spec.xLabelStep ?? "")}
              options={[
                { value: "", label: "Авто" },
                ...CHART_LABEL_STEPS.map((step) => ({
                  value: String(step),
                  label: step === 1 ? "Все" : "Каждая " + step + "-я",
                })),
              ]}
              onValueChange={(value) =>
                onChange({
                  xLabelStep: CHART_LABEL_STEPS.find(
                    (step) => String(step) === value,
                  ),
                })
              }
            />
          </label>
        </>
      )}
    </>
  );
}

const bounds = [
  ["min", "Минимум"],
  ["max", "Максимум"],
  ["step", "Шаг"],
] as const;

function AxisBounds({
  settings,
  name,
  disabled,
  update,
  frequency,
}: {
  settings: ChartAxisSettings;
  name: string;
  disabled: boolean;
  update: (next: ChartAxisSettings) => void;
  frequency: boolean;
}) {
  const [draft, setDraft] = useState<
    Partial<Record<"min" | "max" | "step", string>>
  >({});
  const value = (key: keyof typeof draft) =>
    draft[key] ?? String(settings[key] ?? "");
  function parse(key: keyof typeof draft) {
    const raw = value(key).trim().replace(",", ".");
    if (!raw) return undefined;
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)
      ? Number(raw)
      : NaN;
  }
  const min = parse("min"),
    max = parse("max"),
    step = parse("step");
  const error = [min, max, step].some(
    (v) => v !== undefined && !Number.isFinite(v),
  )
    ? "Введите число или очистите поле."
    : min !== undefined && max !== undefined && min >= max
      ? "Минимум должен быть меньше максимума."
      : step !== undefined && step <= 0
        ? "Шаг должен быть больше нуля."
        : frequency && max === 0
          ? "Максимум частоты должен быть больше нуля."
          : frequency &&
              [min, max, step].some(
                (v) => v !== undefined && (!Number.isInteger(v) || v < 0),
              )
            ? "Для частоты нужны целые неотрицательные значения."
            : "";
  function commit() {
    if (error) return;
    if (min !== settings.min || max !== settings.max || step !== settings.step)
      update({ min, max, step });
    setDraft({});
  }
  return (
    <>
      <div className="chart-axis-bounds">
        {bounds.map(([key, label]) => (
          <label key={key}>
            {label}
            <input
              type="text"
              inputMode="decimal"
              aria-label={label + " · " + name}
              aria-invalid={error ? true : undefined}
              disabled={disabled}
              placeholder="Авто"
              value={value(key)}
              onChange={(event) =>
                setDraft({ ...draft, [key]: event.target.value })
              }
              onBlur={commit}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === "Escape") {
                  event.stopPropagation();
                  event.preventDefault();
                  if (event.key === "Escape") setDraft({});
                  else event.currentTarget.blur();
                }
              }}
            />
          </label>
        ))}
      </div>
      {error && <span role="alert">{error} Изменения не применены.</span>}
      <small>
        Границы и шаг задаются в исходных единицах. Пустое поле оставляет
        автоматический расчёт.
      </small>
    </>
  );
}

export default function ChartAxisControls({
  spec,
  axis,
  columns,
  disabled = false,
  onChange,
}: Props) {
  const settings = spec.axisSettings?.[axis] ?? {};
  const composed =
    spec.kind === "composed" && (axis === "left" || axis === "right");
  const name = composed
    ? axis === "left"
      ? "левая ось Y"
      : "правая ось Y"
    : axis === "x" || (spec.kind === "bar" && spec.orientation === "horizontal")
      ? "ось X"
      : isCalendarHeatmap(spec)
        ? "значение календаря"
        : "ось Y";
  const label = composed
    ? "Числа · " + name
    : axis === "x"
      ? "Числа на оси X"
      : axis === "frequency"
        ? "Числа на оси Y"
        : "Числа";
  const percentStack = axis !== "x" && isPercentStack(spec);
  const canSetBounds =
    !percentStack && spec.kind !== "sparkline" && spec.kind !== "heatmap";
  const format = percentStack
    ? "percent"
    : resolvedChartFormat(spec, axis, columns);
  const percent = format === "percent" || format === "percent100";
  const automatic = {
    ...spec,
    axisSettings: { ...spec.axisSettings, [axis]: undefined },
  };
  const tableFormat = inheritedAxisStyle(automatic, axis, columns);
  const inherits = inheritedAxisStyle(spec, axis, columns);
  function patch(changes: ChartAxisSettings) {
    const next = Object.fromEntries(
      Object.entries({ ...settings, ...changes }).filter(
        ([, v]) => v !== undefined && v !== "",
      ),
    );
    const axisSettings = { ...spec.axisSettings };
    if (Object.keys(next).length) axisSettings[axis] = next;
    else delete axisSettings[axis];
    return {
      axisSettings: Object.keys(axisSettings).length ? axisSettings : undefined,
    };
  }
  function changeFormat(value: string) {
    if (value === "inherit") {
      onChange(
        patch({
          numberFormat: undefined,
          decimals: undefined,
          unit: undefined,
          scale: undefined,
        }),
      );
      return;
    }
    const numberFormat = value as ChartNumberFormat;
    const next: Partial<ChartSpec> = {};
    if (composed) {
      next.composedAxes = {
        ...spec.composedAxes,
        [axis]: { ...spec.composedAxes?.[axis], numberFormat },
      };
    } else if (axis === "left" || (spec.kind === "histogram" && axis === "x")) {
      next.numberFormat = numberFormat;
    }
    const separate =
      !!tableFormat ||
      axis === "frequency" ||
      (axis === "x" && spec.kind === "scatter");
    if (
      separate ||
      settings.numberFormat ||
      settings.decimals !== undefined ||
      settings.scale
    )
      Object.assign(
        next,
        patch({
          numberFormat: separate ? numberFormat : undefined,
          decimals: undefined,
          ...(value.startsWith("percent") && { scale: undefined }),
        }),
      );
    // Legacy scatter plots drew both coordinates using the same format.
    // Once edited, keep the other coordinate's format independent.
    if (
      spec.kind === "scatter" &&
      axis === "left" &&
      !spec.axisSettings?.x?.numberFormat &&
      !inheritedAxisStyle(spec, "x", columns)
    )
      next.axisSettings = {
        ...("axisSettings" in next ? next.axisSettings : spec.axisSettings),
        x: {
          ...spec.axisSettings?.x,
          numberFormat: configuredChartFormat(spec, "x"),
        },
      };
    onChange(next);
  }
  const preview = percentStack
    ? {
        ...spec,
        axisSettings: {
          ...spec.axisSettings,
          [axis]: {
            numberFormat: "percent" as const,
            decimals: settings.decimals,
          },
        },
      }
    : spec;
  const sample =
    format === "percent"
      ? 0.1234
      : format === "percent100"
        ? 12.34
        : settings.scale === "billion"
          ? 1234567890
          : settings.scale === "million"
            ? 1234567
            : 12345;
  return (
    <>
      <label className="board-chart-field">
        Числа
        <Select
          aria-label={label}
          disabled={disabled || percentStack}
          value={inherits && !percentStack ? "inherit" : format}
          onValueChange={changeFormat}
          options={[
            ...(tableFormat
              ? [{ value: "inherit", label: "Как в таблице" }]
              : []),
            { value: "auto", label: "Авто" },
            { value: "compact", label: "Компактно · 34.1k" },
            { value: "integer", label: "Целые" },
            { value: "decimal", label: "До 2 знаков" },
            ...(axis !== "frequency" || percentStack
              ? [
                  { value: "percent", label: "0,12 → 12%" },
                  { value: "percent100", label: "12 → 12%" },
                ]
              : []),
          ]}
        />
      </label>
      <details className="chart-axis-controls" open>
        <summary>
          {canSetBounds ? "Шкала и единицы" : "Формат значения"}
          <span>{formatAxisNumber(sample, preview, axis, columns)}</span>
        </summary>
        <div className="chart-axis-options">
          {canSetBounds && (
            <AxisBounds
              key={[axis, spec.kind, spec.x, spec.y.join(",")].join("/")}
              name={name}
              frequency={axis === "frequency"}
              settings={settings}
              disabled={disabled}
              update={(changes) => onChange(patch(changes))}
            />
          )}
          {spec.kind === "histogram" &&
            axis === "x" &&
            (settings.min !== undefined || settings.max !== undefined) && (
              <small>
                Границы обрезают видимую часть интервалов. Частоты сохраняются.
              </small>
            )}
          {!percent && (
            <label className="board-chart-field">
              Масштаб
              <Select
                aria-label={"Масштаб · " + name}
                value={settings.scale ?? "auto"}
                disabled={disabled}
                onValueChange={(s) =>
                  onChange(
                    patch({
                      scale:
                        s === "auto"
                          ? undefined
                          : (s as ChartAxisSettings["scale"]),
                    }),
                  )
                }
                options={[
                  { value: "auto", label: "Авто" },
                  { value: "none", label: "Без сокращений" },
                  { value: "thousand", label: "Тысячи" },
                  { value: "million", label: "Миллионы" },
                  { value: "billion", label: "Миллиарды" },
                ]}
              />
            </label>
          )}
          {!percentStack && (
            <label className="board-chart-field">
              Единица
              <input
                type="text"
                aria-label={"Единица · " + name}
                disabled={disabled}
                maxLength={20}
                placeholder="₽, шт., м²"
                value={settings.unit ?? ""}
                onChange={(e) => onChange(patch({ unit: e.target.value }))}
              />
            </label>
          )}
          <label className="board-chart-field">
            Точность
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={8}
              step={1}
              placeholder="Авто"
              title="От 0 до 8 знаков после запятой. Очистите поле для автоматического выбора."
              aria-label={"Знаков после запятой · " + name}
              value={settings.decimals ?? ""}
              disabled={disabled}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                const input = event.currentTarget;
                if (!input.validity.valid) return;
                onChange(
                  patch({
                    decimals:
                      input.value === "" ? undefined : input.valueAsNumber,
                  }),
                );
              }}
            />
          </label>
          {Object.values(settings).some((value) => value !== undefined) && (
            <button
              type="button"
              disabled={disabled}
              onClick={() =>
                onChange(
                  patch({
                    min: undefined,
                    max: undefined,
                    step: undefined,
                    unit: undefined,
                    decimals: undefined,
                    scale: undefined,
                    numberFormat: undefined,
                  }),
                )
              }
            >
              Сбросить шкалу и единицы
            </button>
          )}
        </div>
      </details>
    </>
  );
}
