import type { VisualTableColumn } from "../../shared/visual-table";
import type { TableFormatStyle } from "../../shared/visual-table-format";
import { fontStack } from "./text-fonts";

export function visualTableColumnWidth(column: VisualTableColumn) {
  return column.width ?? (column.formula ? 210 : 160);
}

/** Use the original proportions every time the card grows or shrinks.
 * Round boundaries, not individual widths, so the final edge is exact. */
export function fillTableColumnWidths(available: number, basis: number[]) {
  const total = basis.reduce((sum, width) => sum + width, 0);
  const budget = Math.floor(available);
  if (!total || budget <= total) return;
  return proportionalWidths(budget, basis, total);
}

/** Reserve each visible column's minimum, then divide the spare space
 * proportionally to the original widths above those minima. */
export function shrinkTableColumnWidths(available: number, basis: number[], minimums: number[]) {
  const budget = Math.floor(available);
  if (budget <= 0 || budget >= basis.reduce((sum, width) => sum + width, 0)) return;
  const remaining = budget - minimums.reduce((sum, width) => sum + width, 0);
  if (remaining <= 0) return minimums;
  const spare = basis.map((width, i) => Math.max(0, width - minimums[i]));
  const shares = proportionalWidths(remaining, spare, spare.reduce((sum, width) => sum + width, 0));
  return minimums.map((width, i) => width + shares[i]);
}

function proportionalWidths(budget: number, basis: number[], total: number) {
  let cumulative = 0;
  let edge = 0;
  return basis.map((width) => {
    cumulative += width;
    const next = Math.round((budget * cumulative) / total);
    const fitted = next - edge;
    edge = next;
    return fitted;
  });
}

/** Share each additional pixel between columns which still have clipped text.
 * Recompute from the minimum so shrinking and growing follow the same path. */
export function fitTableColumnWidths(
  available: number,
  preferred: number[],
  min: number | readonly number[],
  max: number,
  wrapped?: number[],
) {
  const widths = preferred.map((_, i) => typeof min === "number" ? min : min[i]);
  let room = Math.floor(available) - widths.reduce((sum, width) => sum + width, 0);
  const distribute = (targets: number[]) => {
    const gaps = targets
      .map((target, index) => ({
        index,
        gap: Math.min(max, Math.ceil(target)) - widths[index],
      }))
      .filter(({ gap }) => gap > 0);
    gaps.sort((a, b) => a.gap - b.gap);
    gaps.forEach(({ index, gap }, i) => {
      const add = Math.min(gap, Math.floor(room / (gaps.length - i)));
      widths[index] += add;
      room -= add;
    });
  };
  // Slide columns can share the space equally when all captions and values
  // fit. Fixed widths have already been excluded by the caller.
  const fitsEvenly = wrapped && preferred.every(
    (width) => Math.ceil(width) * preferred.length <= available,
  );
  if (!fitsEvenly) {
    if (room > 0 && wrapped) distribute(wrapped);
    if (room > 0) distribute(preferred);
  }
  if (room > 0) distribute(widths.map(() => max));
  return widths;
}

type ColumnContent = {
  name: string;
  sorted?: boolean;
  controlsWidth?: number;
  extraWidthEm?: (index: number) => number;
  headerFormat?: TableFormatStyle;
  cellFormat?: (index: number) => TableFormatStyle | undefined;
  values: () => Iterable<string>;
  summary?: string;
};

// Find the narrowest heading that keeps words intact in the three available
// lines. Compute once per caption/font, never during a resize.
function wrappedTitle(
  ctx: CanvasRenderingContext2D,
  name: string,
  full: number,
) {
  const words = name.trim().split(/\s+/);
  if (words.length < 2) return full;
  const sizes = words.map((word) => ctx.measureText(word).width);
  const space = ctx.measureText(" ").width;
  let low = Math.ceil(Math.max(...sizes));
  let high = Math.ceil(full);
  while (low < high) {
    const width = Math.floor((low + high) / 2);
    let lines = 1;
    let used = 0;
    for (const size of sizes) {
      if (used && used + space + size > width) {
        lines++;
        used = 0;
      }
      used += (used ? space : 0) + size;
    }
    if (lines > 3) low = width + 1;
    else high = width;
  }
  return low;
}

/** Measure the formatted page, including rows outside the virtual viewport.
 * Canvas metrics use unscaled CSS pixels at every board zoom. */
export function measureTableColumns(
  host: HTMLElement,
  columns: ColumnContent[],
  max: number,
) {
  const doc = host.ownerDocument;
  const view = doc.defaultView;
  if (!view?.CanvasRenderingContext2D || !columns.length) return;
  const grid = host.classList.contains("sql-table-grid");
  const header = host.querySelector(
    grid ? ".sql-table-column-name" : ".table-header-sort",
  );
  if (!header) return;
  const cell = host.querySelector(
    grid
      ? ".ag-row:not(.ag-row-pinned) .ag-cell-not-inline-editing"
      : ".table-view-row > td",
  );
  const ctx = doc.createElement("canvas").getContext("2d");
  if (!ctx) return;
  const wrapped = host.closest(".presentation-artifact")
    ? ([] as number[])
    : undefined;
  // The first visible cell may itself have a font override. In formatted
  // grids read the inherited table defaults, then apply each cell's rules.
  const defaults = columns.some((column) => column.cellFormat) && view.getComputedStyle(host);
  const baseFont = (kind: "header" | "row", sample: Element) => {
    if (!defaults) return view.getComputedStyle(sample);
    return {
      fontWeight: kind === "row" ? "400" : wrapped ? "600" : "500",
      fontSize: defaults.getPropertyValue(`--table-${kind}-font-size`) || "12px",
      fontFamily: defaults.getPropertyValue(`--table-${kind}-font-family`) ||
        defaults.getPropertyValue("--font-table") || defaults.fontFamily,
    };
  };
  const headerStyle = baseFont("header", header);
  const rowStyle = baseFont("row", cell ?? header);
  const font = (base: typeof rowStyle, style?: TableFormatStyle) => {
    const weight = style?.bold ? "700" : base.fontWeight;
    const size = style?.fontSize ? `${style.fontSize}px` : base.fontSize;
    const family = style?.fontFamily ? fontStack(style.fontFamily) : base.fontFamily;
    return `${style?.italic ? "italic " : ""}${weight} ${size} ${family}`;
  };
  // Both renderers include padding, cell borders and a little rounding room.
  const inset = grid ? 20 : 24;
  const headers = columns.map(({ name, sorted, controlsWidth, headerFormat }) => {
    ctx.font = font(headerStyle, headerFormat);
    const padding = inset + (controlsWidth ?? (sorted ? (grid ? 24 : 17) : 0));
    const full = ctx.measureText(name).width;
    wrapped?.push(wrappedTitle(ctx, name, full) + padding);
    return Math.min(max, Math.ceil(full + padding));
  });
  ctx.font = `600 ${rowStyle.fontSize} ${rowStyle.fontFamily}`;
  const summaries = columns.map(({ summary }) =>
    summary ? Math.min(max, Math.ceil(ctx.measureText(summary).width + inset)) : 0,
  );
  const defaultFont = font(rowStyle);
  let activeFont = defaultFont;
  ctx.font = activeFont;
  const em = parseFloat(rowStyle.fontSize) || 12;
  const cache = new Map<string, number>();
  const preferred = columns.map((column, index) => {
    let width = Math.max(summaries[index], wrapped?.[index] ?? headers[index]);
    let row = 0;
    for (const text of column.values()) {
      if (width >= max) break;
      const style = column.cellFormat?.(row);
      const extra = (column.extraWidthEm?.(row) ?? 0) * (style?.fontSize ?? em);
      row++;
      if (!text && !extra) continue;
      const face = style ? font(rowStyle, style) : defaultFont;
      const key = defaults ? `${face}\0${text}` : text;
      let size = cache.get(key);
      if (size === undefined) {
        if (face !== activeFont) {
          ctx.font = face;
          activeFont = face;
        }
        size = ctx.measureText(text).width + inset;
        if (cache.size < 2048) cache.set(key, size);
      }
      width = Math.max(width, size + extra);
    }
    if (wrapped) wrapped[index] = Math.min(max, Math.ceil(width));
    return Math.min(max, Math.ceil(Math.max(width, headers[index])));
  });
  return { headers, summaries, preferred, wrapped };
}
