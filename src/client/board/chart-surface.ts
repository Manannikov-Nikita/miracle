import type { ChartSpec } from "../../shared/types";
import type { Appearance } from "../appearance";
import { presentationColors } from "./presentation-colors";

// The board card and the chart contrast inspector must use the same paint.
const boardThemes = {
  miracle: { background: "#202225", muted: "#a9adb1" },
  blueprint: { background: "#172033", muted: "#bbcee3" },
  "material-dark": { background: "#141218", muted: "#cac4d0" },
  "material-light": { background: "#fdf7ff", muted: "#49454f" },
};

export function boardSurface(theme: Appearance) {
  return boardThemes[theme].background;
}

export function chartSurfacePadding(surface: ChartSpec["surface"], fill?: string) {
  // Auto may find the canvas readable without painting a background. Keep
  // explicit insets even then. Transparent mode hides the surface controls.
  return fill ? (surface?.padding ?? 8) : surface?.mode === "auto" ? surface.padding : undefined;
}

function rgb(color: string) {
  return [1, 3, 5].map((offset) =>
    parseInt(color.slice(offset, offset + 2), 16),
  );
}
function luminance(channels: number[]) {
  const [r, g, b] = channels.map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const ratio = (a: number, b: number) =>
  (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

export function contrastRatio(first: string, second: string) {
  return ratio(luminance(rgb(first)), luminance(rgb(second)));
}

function composite(channels: number[], opacity: number, base: number[]) {
  return opacity === 1
    ? channels
    : channels.map((c, i) => c * opacity + base[i] * (1 - opacity));
}

function readableText(themed: string, l: number) {
  if (ratio(luminance(rgb(themed)), l) >= 4.5) return themed;
  return ratio(0, l) >= ratio(1, l) ? "#000000" : "#ffffff";
}

/** In-bar text sits on the painted mark, not on the slide or chart fill. */
export function barLabelInk(
  color: string,
  opacity = 1,
  background = boardThemes.miracle.background,
) {
  const l = luminance(composite(rgb(color), opacity, rgb(background)));
  return readableText(presentationColors(color).text, l);
}

// The slide's preferred light or dark text can still be too close to a
// mid-tone fill. Keep legend and card titles readable on custom colors.
export function chartSurfaceColors(background: string) {
  const colors = presentationColors(background);
  return {
    ...colors,
    text: readableText(colors.text, luminance(rgb(background))),
  };
}

export type SeriesInk = { color: string; opacity?: number; name?: string };

/** Auto changes only the background. Use base series paint (including
 * opacity). A dedicated fill or a parent frame covers the slide gradient. */
export function resolveChartSurface(
  spec: ChartSpec,
  colors: readonly (string | SeriesInk)[],
  background?: string,
  gradientEnd?: string,
  theme: Appearance = "miracle",
) {
  const surface = background ?? boardThemes[theme].background;
  const inks = new Map<
    string,
    { channels: number[]; opacity: number; name?: string }
  >();
  for (const entry of colors) {
    const {
      color,
      opacity = 1,
      name,
    } = typeof entry === "string" ? { color: entry } : entry;
    const key = color + "/" + opacity;
    if (!inks.has(key)) inks.set(key, { channels: rgb(color), opacity, name });
  }
  const score = (color: string, muted = presentationColors(color).muted) => {
    const base = rgb(color);
    const l = luminance(base);
    const axes = ratio(luminance(rgb(muted)), l);
    let marks = 21;
    let weakestSeries: string | undefined;
    for (const { channels, opacity, name } of inks.values()) {
      const painted = composite(channels, opacity, base);
      const contrast = ratio(luminance(painted), l);
      if (contrast < marks) {
        marks = contrast;
        weakestSeries = name;
      }
    }
    return {
      axes,
      marks,
      weakestSeries,
      quality: Math.min(axes / 4.5, marks / 3),
    };
  };
  const mode = spec.surface?.mode ?? "transparent";
  const gradient = Boolean(
    gradientEnd && gradientEnd.toLowerCase() !== surface.toLowerCase(),
  );
  const original = score(
    surface,
    background ? undefined : boardThemes[theme].muted,
  );
  let fill: string | undefined;
  if (mode === "solid") fill = spec.surface?.color ?? "#ffffff";
  if (mode === "auto" && (gradient || original.quality < 1)) {
    const light = score("#ffffff");
    const dark = score("#172033");
    if (gradient || Math.max(light.quality, dark.quality) > original.quality)
      fill = light.quality >= dark.quality ? "#ffffff" : "#172033";
  }
  return {
    fill,
    visible: fill ?? surface,
    gradient: gradient && !fill,
    ...(fill ? score(fill) : original),
  };
}
