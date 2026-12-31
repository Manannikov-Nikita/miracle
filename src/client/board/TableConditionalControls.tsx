import {
  ChartBarHorizontal, Gradient, PaintBucket, Plus, TextAa, TextT, X,
} from "@phosphor-icons/react";
import {
  defaultTableColorScale, resolveTableColor, tableComparisonOps, tablePalette,
  type TableColumnOptions, type TableComparison, type TableThreshold,
} from "../../shared/tableTypes";
import ColorPicker from "../colors/ColorPicker";
import { usePaletteOptions } from "../colors/ColorSwatches";
import { Select } from "../components/Select";
import { Draft } from "./TableSettingFields";

const comparisons = {
  gt: [">", "Больше"],
  lt: ["<", "Меньше"],
  eq: ["=", "Равно"],
  gte: ["≥", "Больше или равно"],
  lte: ["≤", "Меньше или равно"],
  neq: ["≠", "Не равно"],
} as const;

const comparisonOptions = tableComparisonOps.map(value => {
  const [symbol, label] = comparisons[value];
  return {
    value,
    label,
    content: (
      <>
        <span className="table-threshold-symbol" aria-hidden="true">{symbol}</span>
        <span className="table-threshold-label">{label}</span>
      </>
    ),
  };
});

export const tableCellDisplays = [
  { value: "auto", label: "Обычный текст", Icon: TextAa },
  { value: "color-text", label: "Цвет текста", Icon: TextT },
  { value: "color-background", label: "Цвет фона", Icon: PaintBucket },
  { value: "color-scale", label: "Цветовая шкала", Icon: Gradient },
  { value: "bar", label: "Полоса значения", Icon: ChartBarHorizontal },
] as const;

function ColorScaleSettings({
  scale,
  disabled,
  change,
}: {
  scale: NonNullable<TableColumnOptions["colorScale"]>;
  disabled: boolean;
  change: (scale: NonNullable<TableColumnOptions["colorScale"]>) => void;
}) {
  const swatch = (end: "min" | "max") => (
    <ColorPicker
      label={end === "min" ? "Цвет минимума" : "Цвет максимума"}
      value={scale[end]}
      showValueInTitle={false}
      disabled={disabled}
      onChange={(color) => change({ ...scale, [end]: color })}
    />
  );
  return (
    <div className="table-scale-colors">
      {swatch("min")}
      <div
        className="table-scale-preview"
        aria-hidden="true"
        style={{
          background: `linear-gradient(to right, ${scale.min}, transparent, ${scale.max})`,
        }}
      />
      {swatch("max")}
    </div>
  );
}

export type TableConditionalProps = {
  options: TableColumnOptions;
  set: (patch: Partial<TableColumnOptions>) => void;
  disabled: boolean;
  numeric: boolean;
};

export default function TableConditionalControls({
  options,
  set,
  disabled,
  numeric,
}: TableConditionalProps) {
  const thresholds = options.thresholds ?? [];
  const colors = usePaletteOptions()[0].palette.colors;
  const addThreshold = () => {
    const used = new Set(thresholds.map(t => resolveTableColor(t.color)?.toLowerCase()));
    const color = colors.find(hex => !used.has(hex.toLowerCase())) ?? colors[thresholds.length % colors.length];
    set({ thresholds: [...thresholds, { value: "0", color }] });
  };
  const updateThreshold = (index: number, patch: Partial<TableThreshold>) => {
    set({ thresholds: thresholds.map((t, i) => i === index ? { ...t, ...patch } : t) });
  };
  const display = options.display ?? "auto";
  return (
    <>
      <div className="table-segments table-conditional-modes" role="group" aria-label="Оформление ячейки">
        {tableCellDisplays.map(({ value, label, Icon }) => {
          if (!numeric && value !== display && (value === "color-scale" || value === "bar")) return null;
          return (
            <button
              type="button"
              key={value}
              className={value === "color-text" ? "table-conditional-ink" : undefined}
              aria-label={label}
              title={label}
              aria-pressed={display === value}
              disabled={disabled}
              onClick={() => { if (display !== value) set({ display: value }); }}
            >
              <Icon size={18} aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {display === "color-scale" ? (
        <ColorScaleSettings
          scale={options.colorScale ?? defaultTableColorScale}
          disabled={disabled}
          change={(colorScale) => set({ colorScale })}
        />
      ) : (
        <>
          {thresholds.map((threshold, index) => (
            <div className="table-threshold" key={index}>
              <ColorPicker
                label={`Цвет порога ${index + 1}`}
                value={resolveTableColor(threshold.color) ?? tablePalette.green}
                showValueInTitle={false}
                disabled={disabled}
                onChange={(color) => updateThreshold(index, { color })}
              />
              <div className="table-threshold-condition">
                <Select
                  aria-label={`Условие порога ${index + 1} · ${comparisons[threshold.op ?? "gte"][1]}`}
                  value={threshold.op ?? "gte"}
                  options={comparisonOptions}
                  align="start"
                  disabled={disabled}
                  onValueChange={(op) => updateThreshold(index, { op: op as TableComparison })}
                />
                <Draft
                  label={`Значение порога ${index + 1}`}
                  caption=""
                  value={threshold.value}
                  allowEmpty={false}
                  numeric
                  disabled={disabled}
                  change={(value) => updateThreshold(index, { value })}
                />
              </div>
              <button
                type="button"
                className="table-setting-remove"
                disabled={disabled}
                aria-label={`Удалить порог ${index + 1}`}
                title={`Удалить порог ${index + 1}`}
                onClick={() =>
                  set({
                    thresholds: thresholds.filter((_, i) => i !== index),
                  })
                }
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            className="table-setting-add table-threshold-add"
            type="button"
            title="Добавить порог"
            disabled={disabled || thresholds.length >= 12}
            onClick={addThreshold}
          >
            <Plus size={16} aria-hidden="true" /> Порог
          </button>
        </>
      )}
    </>
  );
}
