import type { TextStyleSpec } from "../../shared/text-style";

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
