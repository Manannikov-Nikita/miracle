import type { CSSProperties } from "react";
import {
  tableFontSize,
  type TableAppearance,
  type TableSpec,
} from "../../shared/tableTypes";
import { boardTableGridDimensions } from "./table-content-size";
import { fontStack } from "./text-fonts";
import { presentationColors } from "./presentation-colors";

/** Automatic ink follows each authored fill, even on a board of the opposite theme. */
export function tableInk(appearance?: TableAppearance) {
  const automatic = (background?: string) =>
    background ? presentationColors(background).text : undefined;
  const row = appearance?.rowColor ?? automatic(appearance?.rowBackground);
  return {
    header: appearance?.headerColor ?? automatic(appearance?.headerBackground),
    row,
    alternate: appearance?.striped
      ? appearance.rowColor ?? automatic(appearance.alternateBackground) ?? row
      : undefined,
  };
}

/** Leave room for one line of text and the cell's vertical padding. */
export function tableTextHeight(
  fontSize: number | undefined,
  minHeight: number,
  lineHeight = 1.4,
) {
  return Math.max(
    minHeight,
    Math.ceil((fontSize ?? tableFontSize.default) * lineHeight) + 10,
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
  const ink = tableInk(appearance);
  const stripe = appearance.striped
    ? (appearance.alternateBackground ??
      "color-mix(in srgb, var(--table-row-color, var(--board-text)) 8%, var(--table-row-background, var(--table-surface, var(--board-bg))))")
    : undefined;
  return {
    style: {
      ...style,
      "--table-header-background": appearance.headerBackground,
      "--table-header-color": ink.header,
      "--table-header-font-family":
        appearance.headerFontFamily &&
        fontStack(appearance.headerFontFamily),
      "--table-header-font-size":
        appearance.headerFontSize && `${appearance.headerFontSize}px`,
      "--table-row-background": appearance.rowBackground,
      "--table-row-color": ink.row,
      "--table-alternate-color": ink.alternate,
      "--table-row-font-family":
        appearance.rowFontFamily && fontStack(appearance.rowFontFamily),
      "--table-row-font-size":
        appearance.rowFontSize && `${appearance.rowFontSize}px`,
      "--table-row-align": appearance.rowAlign,
      "--table-alternate-background": stripe,
    } as CSSProperties,
    "data-table-colored-header": Boolean(ink.header) || undefined,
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
