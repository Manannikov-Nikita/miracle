import type { ReactNode } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CaretDown, ChartBarHorizontal, Check } from "@phosphor-icons/react";
import type { ChartSpec, Column } from "../../shared/types";
import { isNumericColumn } from "../../shared/column-types";
import { chartFormula, metricAggregate, metricSource } from "../../shared/chart-aggregates";
import { defaultChart } from "./model";
import { ganttBindings } from "./gantt-bindings";

const types = [
  { kind: "bar", label: "Столбцы" },
  { kind: "histogram", label: "Гистограмма" },
  { kind: "line", label: "Линии" },
  { kind: "area", label: "Область" },
  { kind: "scatter", label: "Точки" },
  { kind: "composed", label: "Комбинированный" },
  { kind: "sparkline", label: "Спарклайн" },
  { kind: "heatmap", label: "Тепловая карта" },
  { kind: "gantt", label: "Гант" },
] as const;

export function chartTypeName(spec: ChartSpec) {
  if (spec.kind === "bar" && spec.orientation === "horizontal")
    return "Горизонтальные столбцы";
  return types.find((item) => item.kind === spec.kind)!.label;
}

export function ChartTypePreview({
  kind,
  horizontal = false,
}: {
  kind: ChartSpec["kind"];
  horizontal?: boolean;
}) {
  return (
    <svg className="chart-type-icon" viewBox="0 0 48 36" fill="none" aria-hidden="true" focusable="false">
      {kind !== "sparkline" && kind !== "heatmap" && kind !== "gantt" && (
        <path d="M5 4V31H44" stroke="currentColor" opacity="0.35" />
      )}
      {kind === "gantt" && (
        <g fill="currentColor">
          <path d="M6 4H43M11 5V32M23 5V32M35 5V32" stroke="currentColor" opacity=".32" />
          <rect x="6" y="8" width="17" height="5" rx="2" />
          <rect x="15" y="16" width="20" height="5" rx="2" opacity=".65" />
          <rect x="29" y="24" width="14" height="5" rx="2" />
        </g>
      )}
      {kind === "histogram" && (
        <path d="M9 30v-5h5v-7h5V9h5V5h5v8h5v9h5v5h4v3Z" fill="currentColor" />
      )}
      {kind === "composed" && (
        <>
          <path
            d="M10 30V20h6v10m6 0V13h6v17m6 0V17h6v13"
            fill="currentColor"
            opacity=".48"
          />
          <path
            d="m10 17 13-8 10 3 9-7"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </>
      )}
      {kind === "sparkline" && (
        <path
          d="m3 24 7-3 5 3 7-11 5 5 5-7 5 3 7-8"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinejoin="round"
        />
      )}
      {kind === "heatmap" && (
        <g fill="currentColor">
          {[
            0.22, 0.48, 0.72, 1, 0.65, 0.34, 0.88, 0.52, 0.4, 0.84, 0.57, 0.28,
          ].map((opacity, i) => (
            <rect
              key={i}
              x={5 + (i % 4) * 10}
              y={5 + Math.floor(i / 4) * 9}
              width="8"
              height="7"
              rx="1"
              opacity={opacity}
            />
          ))}
        </g>
      )}
      {kind === "bar" &&
        (horizontal ? (
          <g fill="currentColor">
            <rect x="6" y="6" width="24" height="5" rx="1" />
            <rect x="6" y="15" width="34" height="5" rx="1" />
            <rect x="6" y="24" width="18" height="5" rx="1" />
          </g>
        ) : (
          <g fill="currentColor">
            <rect x="11" y="19" width="6" height="11" rx="1" />
            <rect x="23" y="8" width="6" height="22" rx="1" />
            <rect x="35" y="14" width="6" height="16" rx="1" />
          </g>
        ))}
      {(kind === "line" || kind === "area") && (
        <>
          {kind === "area" && (
            <path
              d="M10 25L20 14L30 19L41 6V30H10Z"
              fill="currentColor"
              opacity="0.3"
            />
          )}
          <path
            d="M10 25L20 14L30 19L41 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
      {kind === "scatter" && (
        <g fill="currentColor">
          <circle cx="12" cy="24" r="2" />
          <circle cx="18" cy="14" r="2" />
          <circle cx="23" cy="22" r="2" />
          <circle cx="29" cy="10" r="2" />
          <circle cx="34" cy="17" r="2" />
          <circle cx="40" cy="7" r="2" />
        </g>
      )}
    </svg>
  );
}

export default function ChartTypePicker({
  spec,
  columns,
  hint,
  onChange,
  disabled,
}: {
  spec: ChartSpec;
  columns: Column[];
  hint?: ReactNode;
  onChange: (spec: ChartSpec) => void;
  disabled: boolean;
}) {
  const { kind: value, orientation } = spec;
  const numeric = columns.filter(isNumericColumn);
  const available = (id: string) => numeric.some((column) => column.id === id);
  const derived = (id: string) => !!chartFormula(spec, id) || metricAggregate(spec, id) === "count" ||
    metricSource(spec, id) !== id;
  function requirement(kind: ChartSpec["kind"]) {
    if (kind === "gantt" && columns.length < 2) return "Нужны задача и дата";
    if (kind === "scatter" && (!numeric.length || (numeric.length < 2 &&
      !spec.y.some(id => derived(id) && metricSource(spec, id) !== numeric[0].id))))
      return "Нужны два числовых поля";
    if (kind === "histogram" && !numeric.length) return "Нужно числовое поле";
  }
  function changeKind(kind: ChartSpec["kind"]) {
    if (kind === value || requirement(kind)) return;
    if (kind === "gantt") {
      const bindings = ganttBindings(columns);
      const series = spec.series && ![bindings.x, ...bindings.y, bindings.ganttProgress].includes(spec.series)
        ? spec.series : undefined;
      onChange({
        ...spec, ...bindings, kind, series, countRows: undefined, sort: "none",
        stacked: undefined, stackMode: undefined, markRules: undefined,
        labelColumn: columns.some(c => c.id === spec.labelColumn) ? spec.labelColumn : undefined,
        analysis: spec.analysis?.filter ? { filter: spec.analysis.filter } : {},
      });
      return;
    }
    if (value !== "gantt") return changePlot(spec, kind);
    // The pair of dates is never a pair of numerical metrics.
    const { x, y, countRows } = defaultChart(columns);
    changePlot({
      ...spec, x, y, countRows, ganttProgress: undefined, sort: "none",
      series: spec.series === x || y.includes(spec.series ?? "") ? undefined : spec.series,
      markRules: undefined,
    }, kind);
  }
  function changePlot(spec: ChartSpec, kind: ChartSpec["kind"]) {
    if (kind === "scatter") {
      // Reuse the selected metrics. Prefer an unused numeric X so the
      // initial scatter does not plot the same column against itself.
      const selected = spec.y.filter(id => available(id) || derived(id));
      const inputs = selected.map(id => metricSource(spec, id));
      const unused = numeric.filter(c => !inputs.includes(c.id));
      const x =
        unused.find((c) => c.id === spec.x)?.id ??
        unused.find((c) => c.id !== spec.series)?.id ??
        unused[0]?.id ??
        selected.filter(available).at(-1) ?? numeric.at(-1)!.id;
      const y = selected.filter(id => metricSource(spec, id) !== x);
      if (!y.length) y.push(numeric.find((c) => c.id !== x)!.id);
      onChange({ ...spec, kind, countRows: undefined, x, y, series: spec.series === x ? undefined : spec.series });
      return;
    }
    if (kind === "composed" && !spec.countRows) {
      const x =
        value === "histogram"
          ? (columns.find((c) => !isNumericColumn(c))?.id ?? spec.x)
          : spec.x;
      const y =
        value === "histogram" && numeric.some((c) => c.id === spec.x)
          ? [spec.x]
          : [...spec.y];
      for (const column of numeric) {
        if (y.length >= 2) break;
        if (column.id !== x && !y.includes(column.id)) y.push(column.id);
      }
      onChange({ ...spec, kind, x, y });
      return;
    }
    if (kind !== "histogram" && value !== "histogram") {
      onChange({ ...spec, kind });
      return;
    }
    const sample = available(spec.x)
      ? spec.x
      : (spec.y.find(available) ?? numeric[0]?.id ?? "");
    if (kind === "histogram") {
      onChange({ ...spec, kind, countRows: undefined, x: sample, y: [] });
      return;
    }
    // A saved histogram has no Y metric. Reuse its observations when returning
    // to a regular chart.
    const category =
      columns.find((c) => !isNumericColumn(c))?.id ??
      columns.find((c) => c.id !== sample)?.id ??
      sample;
    onChange({
      ...spec,
      kind,
      x: category,
      y: sample ? [sample] : [],
    });
  }
  const selected = types.find(({ kind }) => kind === value)!;
  const horizontal = orientation === "horizontal";
  const selectedLabel = chartTypeName(spec);
  return (
    <span className="board-chart-types">
      <span><span>Тип<span className="chart-type-suffix"> графика</span></span>{hint}</span>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          className="select-trigger board-chart-type-trigger"
          disabled={disabled}
          aria-label={`Тип графика: ${selectedLabel}`}
          title={selectedLabel}
        >
          <span className="board-chart-type-preview">
            <ChartTypePreview kind={value} horizontal={horizontal} />
          </span>
          <span className="board-chart-type-name">{selected.label}</span>
          <CaretDown size={13} aria-hidden="true" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="board-chart-type-menu menu-surface nodrag nopan nowheel nokey"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            onKeyDown={(event) => event.stopPropagation()}
            onKeyUp={(event) => event.stopPropagation()}
          >
            <DropdownMenu.Label className="board-chart-type-heading">
              Тип графика
            </DropdownMenu.Label>
            <DropdownMenu.RadioGroup
              className="board-chart-type-options"
              aria-label="Тип графика"
              value={value}
              onValueChange={(kind) => changeKind(kind as ChartSpec["kind"])}
            >
              {types.map(({ kind, label }) => {
                const reason = requirement(kind);
                return (
                  <DropdownMenu.RadioItem
                    className="board-chart-type-option"
                    key={kind}
                    value={kind}
                    disabled={disabled || !!reason}
                    textValue={label}
                    aria-label={label}
                    aria-description={reason}
                    title={reason ?? label}
                  >
                    <span className="board-chart-type-preview">
                      <ChartTypePreview kind={kind} horizontal={horizontal} />
                    </span>
                    <span>
                      {label}
                      {reason && <small>{reason}</small>}
                    </span>
                    <DropdownMenu.ItemIndicator className="board-chart-type-check">
                      <Check size={10} weight="bold" aria-hidden="true" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                );
              })}
            </DropdownMenu.RadioGroup>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {value === "bar" && (
        <label className="board-chart-orientation" title="Горизонтально">
          <input
            type="checkbox"
            aria-label="Горизонтально"
            checked={horizontal}
            disabled={disabled}
            onChange={(event) =>
              onChange({
                ...spec,
                orientation: event.target.checked ? "horizontal" : "vertical",
              })
            }
          />
          <ChartBarHorizontal size={17} aria-hidden="true" />
        </label>
      )}
    </span>
  );
}
