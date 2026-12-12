import type { TextStyleSpec } from "../../shared/text-style";

export const textFontOptions = [
  { value: "sans", label: "Без засечек" },
  { value: "serif", label: "С засечками" },
  { value: "mono", label: "Моноширинный" },
  { value: "humanist", label: "PT Sans" },
  { value: "display", label: "Roboto Condensed" },
] as const;

export const fontFamilies: Record<
  NonNullable<TextStyleSpec["fontFamily"]>,
  string
> = {
  sans: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  humanist: '"PT Sans", "Segoe UI", sans-serif',
  display: '"Roboto Condensed Variable", "Arial Narrow", sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: '"JetBrains Mono", "SFMono-Regular", Consolas, monospace',
};
