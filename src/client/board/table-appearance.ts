import type { CSSProperties } from "react";
import {
  tableFontSize,
  type TableAppearance,
  type TableSpec,
} from "../../shared/tableTypes";
import { boardTableGridDimensions } from "./table-content-size";
import { fontFamilies } from "./text-fonts";

/** Leave room for one line of text and the cell's vertical padding. */
export function tableTextHeight(
  fontSize: number | undefined,
  minHeight: number,
) {
  return Math.max(
    minHeight,
    Math.ceil((fontSize ?? tableFontSize.default) * 1.4) + 10,
  );
}

export function tableRowHeight(
  spec?: TableSpec,
  compactHeight: number = boardTableGridDimensions.rowHeight,
) {
  return tableTextHeight(
    spec?.appearance?.rowFontSize,
    spec?.density === "comfortable" ? 38 : compactHeight,
  );
}

export function tableHeaderHeight(spec?: TableSpec) {
  return tableTextHeight(
    spec?.appearance?.headerFontSize,
    boardTableGridDimensions.headerHeight,
  );
}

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
      "--table-header-font-family":
        appearance.headerFontFamily &&
        fontFamilies[appearance.headerFontFamily],
      "--table-header-font-size":
        appearance.headerFontSize && `${appearance.headerFontSize}px`,
      "--table-row-background": appearance.rowBackground,
      "--table-row-color": appearance.rowColor,
      "--table-row-font-family":
        appearance.rowFontFamily && fontFamilies[appearance.rowFontFamily],
      "--table-row-font-size":
        appearance.rowFontSize && `${appearance.rowFontSize}px`,
      "--table-row-align": appearance.rowAlign,
      "--table-alternate-background": stripe,
    } as CSSProperties,
    "data-table-colored-header": Boolean(appearance.headerColor) || undefined,
    "data-table-row-font-size": appearance.rowFontSize,
    "data-table-filled-rows":
      Boolean(appearance.rowBackground || stripe) || undefined,
    "data-table-styled-rows":
      Boolean(appearance.rowColor || appearance.rowBackground || stripe) ||
      undefined,
    "data-table-vertical-lines": appearance.verticalLines,
    "data-table-horizontal-lines": appearance.horizontalLines,
  };
}
