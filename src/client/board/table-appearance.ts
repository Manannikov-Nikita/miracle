import type { CSSProperties } from "react";
import type { TableAppearance } from "../../shared/tableTypes";

/** Both table renderers inherit the slide or board palette until a color is authored. */
export function tableAppearanceProps(
  appearance?: TableAppearance,
  style?: CSSProperties,
) {
  if (!appearance) return { style };
  const stripe = appearance.striped
    ? (appearance.alternateBackground ??
      "color-mix(in srgb, var(--table-row-color, var(--board-text)) 8%, var(--table-row-background, var(--table-surface, var(--board-bg))))")
    : undefined;
  return {
    style: {
      ...style,
      "--table-header-background": appearance.headerBackground,
      "--table-header-color": appearance.headerColor,
      "--table-row-background": appearance.rowBackground,
      "--table-row-color": appearance.rowColor,
      "--table-alternate-background": stripe,
    } as CSSProperties,
    "data-table-colored-header": Boolean(appearance.headerColor) || undefined,
    "data-table-filled-rows":
      Boolean(appearance.rowBackground || stripe) || undefined,
    "data-table-styled-rows":
      Boolean(appearance.rowColor || appearance.rowBackground || stripe) ||
      undefined,
    "data-table-vertical-lines": appearance.verticalLines,
    "data-table-horizontal-lines": appearance.horizontalLines,
  };
}
