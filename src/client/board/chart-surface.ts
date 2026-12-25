import type { ChartSpec } from "../../shared/types";
import { themeRoleColors as boardThemes, type Appearance } from "../../shared/color-roles";
import {
  luminance,
  presentationColors,
  ratio,
  readableText,
  rgb,
} from "../../shared/surface-colors";

export { chartSurfaceColors, contrastRatio } from "../../shared/surface-colors";

export function boardSurface(theme: Appearance) {
  return boardThemes[theme].background;
}

export function chartSurfacePadding(surface: ChartSpec["surface"], fill?: string) {
  // Auto may find the canvas readable without painting a background. Keep
  // explicit insets even then. Transparent mode hides the surface controls.
  return fill ? (surface?.padding ?? 8) : surface?.mode === "auto" ? surface.padding : undefined;
}

function composite(channels: number[], opacity: number, base: number[]) {
  return opacity === 1
    ? channels
    : channels.map((c, i) => c * opacity + base[i] * (1 - opacity));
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
