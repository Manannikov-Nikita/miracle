import { createContext, useContext, useLayoutEffect } from "react";
import type { TableSpec } from "../../shared/types";
import type { presentationTableStyle } from "./presentation-table-style";
import type { SlideTableMetrics } from "./slide-table-layout";
import { tableRowHeight } from "./table-appearance";
import { slideGridMetrics } from "./table-content-size";

export type SlideTableReport = SlideTableMetrics & { total: number; sourceSchema: string };
export type SlideTableContextValue = {
  editor: boolean;
  style: ReturnType<typeof presentationTableStyle>;
  start: number;
  limit?: number;
  maxHeight?: number;
  report: (metrics: SlideTableReport | undefined) => void;
};
export const SlideTableContext = createContext<SlideTableContextValue | null>(null);
export const useSlideTable = () => useContext(SlideTableContext);

export function useSlideTableMeasure(
  host: HTMLElement | null,
  total: number | undefined,
  layout: TableSpec | undefined,
) {
  const report = useSlideTable()?.report;
  const row = tableRowHeight(layout);
  const wrap = Boolean(layout?.wrap);
  const sourceSchema = layout?.sourceSchema ?? "";
  useLayoutEffect(() => {
    if (!report || !host || total === undefined) return;
    const grid = host.classList.contains("sql-table-grid");
    const table = host.querySelector("table");
    const measure = () => {
      if (!host.clientWidth) return;
      const truncated = Array.from(
        host.querySelectorAll<HTMLElement>(
          ".sql-table-column-name, .table-header-sort > span",
        ),
      ).some(
        (title) =>
          title.clientHeight && title.scrollHeight > title.clientHeight + 1,
      );
      if (grid) {
        const metrics = slideGridMetrics(host, row, wrap);
        if (metrics)
          report({
            ...metrics,
            total,
            sourceSchema,
            tooWide: metrics.tooWide || truncated,
          });
      } else if (table) {
        const heights: number[] | undefined = wrap ? [] : undefined;
        if (heights)
          for (const tr of table.querySelectorAll<HTMLTableRowElement>(
            ".table-view-row",
          ))
            heights[Number(tr.dataset.index)] = tr.offsetHeight;
        report({
          total,
          sourceSchema,
          heights,
          header: table.tHead?.offsetHeight ?? 0,
          summary: table.tFoot?.offsetHeight ?? 0,
          row,
          tooWide: truncated || table.offsetWidth > host.clientWidth + 1,
        });
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    for (const part of host.querySelectorAll(
      "table,thead,tfoot,.sql-table-column-title,.table-header-sort,.ag-header,.ag-grid-pinned-bottom-rows,.ag-grid-scrolling-container",
    ))
      observer.observe(part);
    return () => observer.disconnect();
  }, [host, report, row, total, wrap, sourceSchema]);
  useLayoutEffect(() => () => report?.(undefined), [report]);
}
