import type { SlideTableSpec, TableAppearance } from "../../shared/tableTypes";
import { hexToRgb, rgbToHex } from "../colors/color-values";
import { chartSurfaceColors, contrastRatio } from "./chart-surface";

export const slideTableDefaults = {
  headerFontSize: 22,
  rowFontSize: 20,
  striped: true,
  verticalLines: false,
  horizontalLines: true,
} as const;

export function slideTablePadding(surface?: SlideTableSpec["surface"]) {
  return surface?.mode === "transparent" ? 0 : (surface?.padding ?? 0);
}

export function mixTableColors(base: string, tint: string, amount: number) {
  const a = hexToRgb(base)!;
  const b = hexToRgb(tint)!;
  return rgbToHex({
    r: a.r + (b.r - a.r) * amount,
    g: a.g + (b.g - a.g) * amount,
    b: a.b + (b.b - a.b) * amount,
  });
}

// On medium fills a darker stripe can force a switch to white text on
// alternate rows. Tint away from the ink when there isn't room to darken.
function tint(base: string, ink: string, alpha: number) {
  const amount = alpha / 255;
  const color =
    contrastRatio(mixTableColors(base, ink, amount), ink) >= 4.5
      ? ink
      : contrastRatio(ink, "#ffffff") > contrastRatio(ink, "#000000")
        ? "#ffffff"
        : "#000000";
  return {
    opaque: mixTableColors(base, color, amount),
    overlay: color + alpha.toString(16).padStart(2, "0"),
  };
}

// Match readable solid slides and frames. On gradients or mid-tones choose a
// neutral backing that also works with any explicitly selected text colors.
function autoFill(
  appearance: TableAppearance,
  background: string,
  gradient: boolean,
) {
  const customInk = [
    !appearance.headerBackground && appearance.headerColor,
    !appearance.rowBackground && appearance.rowColor,
  ].filter((color): color is string => !!color);
  const contrast = (fill: string) =>
    Math.min(...customInk.map((color) => contrastRatio(color, fill)));
  if (
    !gradient &&
    contrastRatio(chartSurfaceColors(background).text, background) >= 7 &&
    contrast(background) >= 4.5
  )
    return background;
  const white = "#ffffff";
  const dark = "#172033";
  if (customInk.length) {
    const best = contrast(white) >= contrast(dark) ? white : dark;
    if (contrast(best) < 4.5 && contrast("#000000") > contrast(best))
      return "#000000";
    return best;
  }
  return contrastRatio(background, white) < contrastRatio(background, dark)
    ? white
    : dark;
}

/** Resolve for display only. Never persist these derived colors or sizes. */
export function presentationTableStyle(
  appearance: TableAppearance = {},
  surface: SlideTableSpec["surface"],
  background: string,
  gradientEnd?: string,
) {
  const gradient =
    !!gradientEnd && gradientEnd.toLowerCase() !== background.toLowerCase();
  const fill =
    surface?.mode === "solid"
      ? (surface.color ?? "#ffffff")
      : surface?.mode === "transparent"
        ? undefined
        : autoFill(appearance, background, gradient);
  const base = fill ?? background;
  const row = appearance.rowBackground ?? base;
  const rowColor = appearance.rowColor ?? chartSurfaceColors(row).text;
  const headerTint = tint(
    base,
    appearance.headerColor ?? chartSurfaceColors(base).text,
    26,
  );
  const header = appearance.headerBackground ?? headerTint.opaque;
  const headerColor = appearance.headerColor ?? chartSurfaceColors(header).text;
  const stripeTint = tint(row, rowColor, 13);
  const stripe = appearance.alternateBackground ?? stripeTint.opaque;
  const alternateColor = appearance.rowColor ?? chartSurfaceColors(stripe).text;
  const striped = appearance.striped ?? slideTableDefaults.striped;
  const transparent = surface?.mode === "transparent";
  return {
    fill,
    padding: slideTablePadding(surface),
    grid: mixTableColors(row, chartSurfaceColors(row).text, 0.19),
    alternateColor: striped ? alternateColor : rowColor,
    checkboxMark: row,
    alternateCheckboxMark: striped ? stripe : row,
    lowContrast:
      (gradient &&
        transparent &&
        (!appearance.headerBackground || !appearance.rowBackground)) ||
      contrastRatio(rowColor, row) < 4.5 ||
      contrastRatio(headerColor, header) < 4.5 ||
      (striped && contrastRatio(alternateColor, stripe) < 4.5),
    appearance: {
      ...slideTableDefaults,
      ...appearance,
      striped,
      headerColor,
      rowColor,
      headerBackground:
        appearance.headerBackground ??
        (transparent ? headerTint.overlay : header),
      alternateBackground:
        appearance.alternateBackground ??
        (transparent && !appearance.rowBackground
          ? stripeTint.overlay
          : stripe),
    },
  };
}
