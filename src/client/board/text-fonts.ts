import { isLocalFont, type TextFont } from "../../shared/text-style";

type NamedFont = Exclude<TextFont, `local:${string}`>;
const sans =
  '"Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export const fontFamilies = {
  sans,
  onest: `"Onest Variable", ${sans}`,
  humanist: '"PT Sans", "Segoe UI", sans-serif',
  display: '"Roboto Condensed Variable", "Arial Narrow", sans-serif',
  mono: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
  caveat: '"Caveat Variable", cursive',
  marck: '"Marck Script", cursive',
  pressStart: '"Press Start 2P", monospace',
  rubikPixels: '"Rubik Pixels", sans-serif',
  arial: `Arial, ${sans}`,
  arialBlack: `"Arial Black", ${sans}`,
  helveticaNeue: `"Helvetica Neue", ${sans}`,
  serif: 'Georgia, "Times New Roman", serif',
} satisfies Record<NamedFont, string>;

const names = {
  sans: "Inter",
  onest: "Onest",
  humanist: "PT Sans",
  display: "Roboto Condensed",
  mono: "JetBrains Mono",
  caveat: "Caveat",
  marck: "Marck Script",
  pressStart: "Press Start 2P",
  rubikPixels: "Rubik Pixels",
  arial: "Arial",
  arialBlack: "Arial Black",
  helveticaNeue: "Helvetica Neue",
  serif: "Georgia",
} satisfies Record<NamedFont, string>;

export function fontLabel(value: TextFont): string {
  return isLocalFont(value) ? value.slice("local:".length) : names[value];
}

export function fontStack(value: TextFont): string {
  return isLocalFont(value)
    ? `"${fontLabel(value)}", ${sans}`
    : (fontFamilies[value] ?? sans);
}

const system = new Set<TextFont>([
  "serif",
  "arial",
  "arialBlack",
  "helveticaNeue",
]);

export function isSystemFont(value: TextFont) {
  return system.has(value) || isLocalFont(value);
}

export function fontOption(value: TextFont) {
  return {
    value,
    label: fontLabel(value),
    fontFamily: fontStack(value),
    group: isSystemFont(value) ? "На компьютере" : "Встроенные",
  };
}

export const textFontOptions = (Object.keys(names) as NamedFont[]).map(
  fontOption,
);
