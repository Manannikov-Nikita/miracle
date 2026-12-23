import { createContext, useContext, useState } from "react";
import { CHART_PALETTES } from "../../shared/chart-appearance";
import type { CustomChartPalette } from "../../shared/types";
import { Select } from "../components/Select";
import { normalizeHex } from "./color-values";
import type { SavedColor } from "./saved-colors";
import { useSavedPalettes } from "./saved-palettes";

export const ColorPaletteContext = createContext<CustomChartPalette | null>(
  null,
);

const BASE_COLORS = [
  "#ffffff",
  "#dbeafe",
  "#dcfce7",
  "#fef3c7",
  "#fee2e2",
  "#172033",
  "#000000",
  "#3b82f6",
  "#22c55e",
  "#f59e0b",
  "#ef4444",
  "#a78bfa",
];

function Swatches({
  label,
  colors,
  current,
  select,
  name,
  transparentLabel,
}: {
  label: string;
  colors: string[];
  current: string | null;
  select: (color: string) => void;
  name: (hex: string, index: number) => string;
  transparentLabel?: string;
}) {
  const columns = transparentLabel ? 7 : colors.length === 5 ? 5 : 6;
  return (
    <div
      className="miracle-color-swatches"
      role="group"
      aria-label={label}
      style={{
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      }}
    >
      {transparentLabel && (
        <button
          type="button"
          className="miracle-color-swatch is-transparent"
          aria-label={transparentLabel}
          title={transparentLabel}
          aria-pressed={current === "transparent"}
          onClick={() => select("transparent")}
        />
      )}
      {colors.map((hex, index) => {
        const title = name(hex.toUpperCase(), index);
        return (
          <button
            key={index}
            type="button"
            className="miracle-color-swatch"
            aria-label={title}
            title={title}
            aria-pressed={current === normalizeHex(hex)}
            style={{ backgroundColor: hex }}
            onClick={() => select(hex)}
          />
        );
      })}
    </div>
  );
}

export function ColorSwatches({
  current,
  select,
  saved,
  paletteId,
  transparentLabel,
}: {
  current: string | null;
  select: (color: string) => void;
  saved: SavedColor[];
  paletteId?: string;
  transparentLabel?: string;
}) {
  const active = useContext(ColorPaletteContext);
  const { palettes } = useSavedPalettes();
  const [selected, setSelected] = useState<string>();
  // A chart can retain an earlier palette, including after library edits or deletion.
  const isActive = (palette: CustomChartPalette) =>
    active !== null &&
    palette.id === active.id &&
    active.name === palette.name &&
    active.colors.length === palette.colors.length &&
    active.colors.every(
      (hex, i) => hex.toLowerCase() === palette.colors[i].toLowerCase(),
    );
  const groups = [
    { label: "Палитра графика", id: "chart", palettes: active ? [active] : [] },
    {
      label: "Моя палитра",
      id: "saved",
      palettes: palettes.filter((p) => !isActive(p)),
    },
    {
      label: "Встроенная палитра",
      id: "default",
      palettes: CHART_PALETTES.filter((p) => !isActive(p)),
    },
  ];
  const options = groups.flatMap((group) =>
    group.palettes
      .filter((p) => p.colors.length)
      .map((palette) => ({
        palette,
        group: group.label,
        label: palette.name,
        value: group.id + ":" + palette.id,
      })),
  );
  const chosen =
    options.find(({ value }) => value === selected) ??
    options.find(({ value }) => paletteId && value === "saved:" + paletteId) ??
    options[0];
  const { palette } = chosen;
  return (
    <>
      <div className="miracle-color-palette-section">
        <label className="miracle-color-palette-heading">
          <span className="miracle-color-section-label">{chosen.group}</span>
          <Select
            options={options}
            value={chosen.value}
            aria-label="Палитра цветов"
            onValueChange={setSelected}
          />
        </label>
        <Swatches
          label={`Палитра «${palette.name}»`}
          colors={palette.colors}
          name={(hex) => `${palette.name} · ${hex}`}
          current={current}
          select={select}
        />
      </div>
      <div className="miracle-color-palette-section">
        <span className="miracle-color-section-label">Базовые цвета</span>
        <Swatches
          label="Базовые цвета"
          colors={BASE_COLORS}
          transparentLabel={transparentLabel}
          name={(hex) => `Базовый цвет ${hex}`}
          current={current}
          select={select}
        />
      </div>
      {saved.length > 0 && (
        <div className="miracle-color-palette-section">
          <span className="miracle-color-section-label">Сохранённые цвета</span>
          <Swatches
            label="Сохранённые цвета"
            colors={saved.map((item) => item.color)}
            name={(hex, index) => `${saved[index].name} · ${hex}`}
            current={current}
            select={select}
          />
        </div>
      )}
    </>
  );
}
