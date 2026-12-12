import type { TextStyleSpec } from "../../shared/text-style";

type Font = NonNullable<TextStyleSpec["fontFamily"]>;

export const fontFamilies: Record<Font, string> = {
  sans: '"Inter Variable", Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  humanist: '"PT Sans", "Segoe UI", sans-serif',
  display: '"Roboto Condensed Variable", "Arial Narrow", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
  caveat: '"Caveat Variable", cursive',
  marck: '"Marck Script", cursive',
  pressStart: '"Press Start 2P", monospace',
  rubikPixels: '"Rubik Pixels", sans-serif',
};

const names: Record<Font, string> = {
  sans: "Inter",
  serif: "Georgia",
  mono: "JetBrains Mono",
  humanist: "PT Sans",
  display: "Roboto Condensed",
  caveat: "Caveat",
  marck: "Marck Script",
  pressStart: "Press Start 2P",
  rubikPixels: "Rubik Pixels",
};

export const textFontOptions = (Object.keys(names) as Font[]).map((value) => ({
  value,
  label: names[value],
  fontFamily: fontFamilies[value],
}));
