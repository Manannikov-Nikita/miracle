import {
  CalendarDots,
  GridFour,
  Hash,
  Play,
  Sigma,
  type Icon,
} from "@phosphor-icons/react";
import type { ChartSpec, Column } from "../../shared/types";
import {
  chartMetricName,
  isCalendarHeatmap,
} from "../../shared/chart-appearance";
import { Select } from "../components/Select";
import ChartChoices from "./ChartChoices";
import LegendPositionPicker from "./LegendPositionPicker";

function LabelPositionIcon({
  horizontal,
  inside = false,
}: {
  horizontal: boolean;
  inside?: boolean;
}) {
  return (
    <svg
      aria-hidden
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="currentColor"
    >
      <g transform={horizontal ? "rotate(90 10 10)" : undefined}>
        <rect x="4" y="6" width="12" height="12" rx="1.5" opacity=".35" />
        <rect x="6" y={inside ? 8 : 2} width="8" height="2" rx="1" />
      </g>
    </svg>
  );
}

function DisplayToggle({
  icon: Icon,
  label,
  caption = label,
  checked,
  onChange,
}: {
  icon: Icon;
  label: string;
  caption?: string;
  checked: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <label className="chart-display-toggle" data-tooltip={label}>
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <Icon aria-hidden size={15} />
      <span>{caption}</span>
    </label>
  );
}

export default function ChartDisplayControls({
  spec,
  columns,
  presentation,
  disabled,
  onChange,
}: {
  spec: ChartSpec;
  columns: Column[];
  presentation: boolean;
  disabled: boolean;
  onChange: (patch: Partial<ChartSpec>) => void;
}) {
  const calendar = isCalendarHeatmap(spec);
  const heatmap = spec.kind === "heatmap";
  const sparkline = spec.kind === "sparkline";
  const gantt = spec.kind === "gantt";
  const horizontal = spec.kind === "bar" && spec.orientation === "horizontal";
  const hasSeriesLegend =
    !calendar &&
    (Boolean(spec.series) ||
      (spec.kind !== "histogram" &&
        !gantt &&
        (spec.y.length > 1 || spec.y.some((id) => chartMetricName(spec, id)))));
  const canShowLabels = !(sparkline && spec.kpi?.enabled);
  // A rule or an individual series can enable labels independently. Keep a
  // stale binding repairable even when the regular label toggle is hidden.
  const showLabelColumn =
    (spec.labelColumn !== undefined &&
      !columns.some((c) => c.id === spec.labelColumn)) ||
    (canShowLabels &&
      (spec.showLabels ||
        spec.markRules?.some(({ style }) => style.showLabel) ||
        Object.values(spec.seriesStyles ?? {}).some(
          (style) => style.showLabel,
        )));
  const showPlacement = hasSeriesLegend && spec.legend;
  return (
    <>
      {(heatmap || hasSeriesLegend) && (
        <div className="board-chart-legend">
          <div className="chart-legend-toggles">
            <label className="chart-switch">
              <input
                type="checkbox"
                checked={spec.legend}
                onChange={(event) => onChange({ legend: event.target.checked })}
              />
              {hasSeriesLegend ? "Легенда" : "Цветовая шкала"}
            </label>
            {showPlacement && (
              <label
                className="chart-switch"
                data-tooltip="Прокручивайте легенду колесом мыши или трекпадом. Сверху и снизу она прокручивается по горизонтали, сбоку — по вертикали."
              >
                <input
                  type="checkbox"
                  aria-label="Прокручивать легенду"
                  checked={spec.legendPriority === false}
                  onChange={(event) =>
                    onChange({ legendPriority: !event.target.checked })
                  }
                />
                Прокрутка
              </label>
            )}
          </div>
          {showPlacement && (
            <LegendPositionPicker
              position={spec.legendPosition}
              align={spec.legendAlign}
              disabled={disabled}
              onChange={onChange}
            />
          )}
        </div>
      )}
      <div className="board-chart-appearance">
        <div
          className="board-chart-visibility"
          role="group"
          aria-label="Отображение графика"
        >
          {!sparkline && !heatmap && (
            <DisplayToggle
              icon={GridFour}
              label="Сетка"
              checked={spec.showGrid ?? true}
              onChange={(showGrid) => onChange({ showGrid })}
            />
          )}
          {canShowLabels && (
            <DisplayToggle
              icon={Hash}
              label={sparkline ? "Последнее значение" : "Значения"}
              caption={sparkline ? "Значение" : "Значения"}
              checked={spec.showLabels ?? false}
              onChange={(showLabels) => onChange({ showLabels })}
            />
          )}
          {calendar && (
            <DisplayToggle
              icon={CalendarDots}
              label="Номера дней"
              caption="Дни"
              checked={spec.showDayNumbers ?? true}
              onChange={(showDayNumbers) => onChange({ showDayNumbers })}
            />
          )}
          {spec.kind === "bar" &&
            spec.stacked &&
            spec.stackMode !== "percent" &&
            spec.series && (
              <DisplayToggle
                icon={Sigma}
                label="Итоги столбцов"
                caption="Итоги"
                checked={spec.showTotals !== false}
                onChange={(showTotals) => onChange({ showTotals })}
              />
            )}
          <DisplayToggle
            icon={Play}
            label="Анимация появления"
            caption="Анимация"
            checked={spec.animate ?? !presentation}
            onChange={(animate) => onChange({ animate })}
          />
        </div>
        {showLabelColumn && (
          <label className="board-chart-field">
            Подписи
            <Select
              aria-label="Столбец для подписей данных"
              disabled={disabled}
              value={spec.labelColumn ?? ""}
              placeholder="Столбец недоступен"
              onValueChange={(value) =>
                onChange({ labelColumn: value || undefined })
              }
              options={[
                {
                  value: "",
                  label: gantt ? "Прогресс или даты" : "Значение метрики",
                },
                ...columns.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
          </label>
        )}
        {spec.showLabels && spec.kind === "bar" && (
          <div className="board-chart-field">
            Положение
            <ChartChoices
              label="Положение подписей"
              disabled={disabled}
              value={spec.labelPosition ?? "auto"}
              onChange={(labelPosition) => onChange({ labelPosition })}
              options={[
                { value: "auto", label: "Авто" },
                {
                  value: "outside",
                  label: "Снаружи",
                  icon: <LabelPositionIcon horizontal={horizontal} />,
                },
                {
                  value: "inside",
                  label: "Внутри",
                  icon: <LabelPositionIcon horizontal={horizontal} inside />,
                },
              ]}
            />
          </div>
        )}
        {horizontal && spec.showYAxis !== false && (
          <label
            className="chart-switch"
            data-tooltip="При увеличении ширины графика сначала раскрывать длинные названия на оси Y"
          >
            <input
              type="checkbox"
              aria-label="Сначала раскрывать подписи категорий"
              checked={spec.categoryLabelPriority !== false}
              onChange={(event) =>
                onChange({ categoryLabelPriority: event.target.checked })
              }
            />
            Приоритет подписей категорий
          </label>
        )}
      </div>
    </>
  );
}
