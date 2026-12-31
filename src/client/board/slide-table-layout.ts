import { PRESENTATION_HEIGHT, PRESENTATION_MAX_SLIDES } from "../../shared/presentation";
import { paddingSides } from "../../shared/board-padding";
import type { SlideTableSpec, TableAppearance } from "../../shared/tableTypes";
import { tableTextHeight } from "./table-appearance";
import { slideTableDefaults, slideTablePadding } from "./presentation-table-style";

export type SlideTablePage = { offset: number; limit: number };
export const slideTableFooter = 30;

export type SlideTableMetrics = {
  header: number;
  row: number;
  summary: number;
  heights?: number[];
  /** Editable grids own their viewport. Other views use the page footer. */
  scrollable?: boolean;
};

export function slideTableLayout(
  height: number,
  metrics: SlideTableMetrics,
  total: number,
  range: SlideTableSpec = {},
  start = range.offset ?? 0,
  tableTop = 0,
) {
  const offset = range.offset ?? 0;
  const end = Math.min(total, offset + (range.limit ?? total));
  const count = Math.max(0, end - offset);
  const remaining = Math.max(0, end - start);
  const fixed = metrics.header + metrics.summary;
  const { top, bottom } = paddingSides(slideTablePadding(range.surface));
  const insets = top + bottom;
  // An auto-sized table can extend below the slide. Measure split pages
  // against the available space without shrinking the table itself.
  const available = metrics.scrollable === false
    ? Math.min(height, PRESENTATION_HEIGHT - tableTop)
    : height;
  const innerHeight = Math.max(0, available - insets);
  function fit(from: number, room: number) {
    let used = 0;
    let size = 0;
    while (from + size < end) {
      const next = metrics.heights?.[from + size - start] ?? metrics.row;
      if (used + next > room) break;
      used += next;
      size++;
    }
    return { size, used };
  }
  const whole = fit(start, innerHeight - fixed);
  const overflow = whole.size < remaining || start > offset;
  // The range caption belongs to the slide, so never paint it over a cell.
  const footer = overflow && metrics.scrollable === undefined ? slideTableFooter : 0;
  const page = footer ? fit(start, innerHeight - fixed - footer) : whole;
  const pages: SlideTablePage[] = [];
  if (overflow && start === offset) {
    let from = offset;
    while (from < end && pages.length <= PRESENTATION_MAX_SLIDES) {
      const limit = fit(from, innerHeight - fixed).size;
      if (!limit) break;
      pages.push({ offset: from, limit });
      from += limit;
    }
    if (from < end) pages.length = 0;
  }
  let fullHeight = insets + fixed + remaining * metrics.row;
  metrics.heights?.forEach((value, index) => {
    if (index < remaining) fullHeight += value - metrics.row;
  });
  return {
    visible: page.size,
    overflow,
    pages,
    count,
    end,
    fullHeight,
    innerHeight,
    pageHeight: Math.min(
      fixed + page.used,
      Math.max(0, innerHeight - footer),
    ),
  };
}

/** Keep the header/body hierarchy and never shrink below the user's smaller
 * existing size. If there is no legible fit the editor offers a split instead. */
export function slideTableFontFit(
  height: number,
  metrics: SlideTableMetrics,
  count: number,
  appearance: TableAppearance = {},
  comfortable = false,
) {
  const row = appearance.rowFontSize ?? slideTableDefaults.rowFontSize;
  const header = appearance.headerFontSize ?? slideTableDefaults.headerFontSize;
  const lines = Math.max(1, Math.round((metrics.header - 11) / (header * 1.4)));
  const extra = (metrics.heights ?? []).reduce(
    (n, value) => n + Math.max(0, value - metrics.row),
    0,
  );
  for (let size = Math.max(row, header) - 1; size >= 12; size--) {
    const rowFontSize = Math.min(
      row,
      Math.round((row * size) / Math.max(row, header)),
    );
    const headerFontSize = Math.min(
      header,
      Math.round((header * size) / Math.max(row, header)),
    );
    if (
      rowFontSize < Math.min(row, 12) ||
      headerFontSize < Math.min(header, 12)
    )
      break;
    const body = tableTextHeight(rowFontSize, comfortable ? 38 : 30);
    const head = tableTextHeight(headerFontSize * lines, 36) + 1;
    if (head + body * (count + Number(!!metrics.summary)) + extra <= height)
      return { headerFontSize, rowFontSize };
  }
}
