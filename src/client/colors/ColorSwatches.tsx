import { createContext, useContext, useState } from "react";
import { CHART_PALETTES } from "../../shared/chart-appearance";
import { themeBaseColors } from "../../shared/color-roles";
import type { CustomChartPalette } from "../../shared/types";
import { useThemeInk } from "../appearance";
import { Select } from "../components/Select";
import { normalizeHex } from "./color-values";
import type { SavedColor } from "./saved-colors";
import { useSavedPalettes } from "./saved-palettes";

export const ColorPaletteContext = createContext<CustomChartPalette | null>(
  null,
);

export type DefaultColor = {
  label: string;
  color: string;
  selected: boolean;
  onSelect: () => void;
};

// The first column holds the field's default and/or the transparent swatch.
const BASE_COLUMNS = 7;
function Swatches({
  label,
  colors,
  current,
  select,
  name,
  transparentLabel,
  defaultOption,
  columns = colors.length === 5 ? 5 : 6,
}: {
  label: string;
  colors: string[];
  current: string | null;
  select: (color: string) => void;
  name: (hex: string, index: number) => string;
  transparentLabel?: string;
  defaultOption?: DefaultColor;
  columns?: number;
}) {
  return (
    <div
      className="miracle-color-swatches"
      role="group"
      aria-label={label}
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
    >
      {colors.map((hex, index) => {
        const option = index === 0 ? defaultOption : undefined;
        const transparent = hex === "transparent";
        const title = transparent ? transparentLabel : option?.label ?? name(hex.toUpperCase(), index);
        return (
          <button
            key={index}
            type="button"
            className={`miracle-color-swatch${transparent ? " is-transparent" : ""}`}
            aria-label={title}
            title={option ? `${title} · ${hex.toUpperCase()}` : title}
            aria-pressed={option ? option.selected : current === (transparent ? hex : normalizeHex(hex))}
            style={transparent ? undefined : { backgroundColor: hex }}
            onClick={option ? option.onSelect : () => select(hex)}
          />
        );
      })}
    </div>
  );
}

export function usePaletteOptions() {
  const active = useContext(ColorPaletteContext);
  const { palettes } = useSavedPalettes();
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
  return groups.flatMap((group) =>
    group.palettes
      .filter((p) => p.colors.length)
      .map((palette) => ({
        palette,
        group: group.label,
        label: palette.name,
        value: group.id + ":" + palette.id,
      })),
  );
}

export function ColorSwatches({
  current,
  select,
  saved,
  paletteId,
  transparentLabel,
  defaultOption,
}: {
  current: string | null;
  select: (color: string) => void;
  saved: SavedColor[];
  paletteId?: string;
  transparentLabel?: string;
  defaultOption?: DefaultColor;
}) {
  const { theme, text } = useThemeInk();
  const baseColors = [defaultOption?.color ?? text, ...themeBaseColors(theme).map(item => item.color)];
  if (transparentLabel) {
    baseColors[BASE_COLUMNS] = defaultOption ? "transparent" : text;
    if (!defaultOption) baseColors[0] = "transparent";
  }
  const options = usePaletteOptions();
  const [selected, setSelected] = useState<string>();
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
          colors={baseColors}
          columns={BASE_COLUMNS}
          defaultOption={defaultOption}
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
