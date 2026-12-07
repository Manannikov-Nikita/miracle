import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Preserve native column layout until even a wrapped table exceeds its cell. */
export function NotebookTable({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLTableElement>(null);
  useLayoutEffect(() => {
    const table = ref.current;
    const container = table?.parentElement;
    if (!table || !container || !table.closest(".jupyter-cell")) return;
    let lastWidth = -1;
    let labelled = false;
    function layout(width: number) {
      if (!table || width <= 0 || lastWidth === width) return;
      lastWidth = width;
      table.removeAttribute("data-wrap-rows");
      if (table.offsetWidth <= width + 1) return;
      table.setAttribute("data-wrap-rows", "");
      if (labelled) return;
      labelled = true;
      // A wide, regular DataFrame can continue on many lines. Repeat the
      // column names alongside those values while preserving the original table.
      const first = table.rows[0];
      if (!first) return;
      const headings = [...first.cells];
      if (
        !headings.every(
          (cell) =>
            cell.tagName === "TH" && cell.colSpan === 1 && cell.rowSpan === 1,
        )
      )
        return;
      for (const row of [...table.rows].slice(1)) {
        if (row.cells.length !== headings.length) continue;
        [...row.cells].forEach((cell, index) => {
          cell.dataset.column = headings[index].textContent || "";
        });
      }
    }
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      layout(entry.contentRect.width),
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, [children]);
  return <table ref={ref}>{children}</table>;
}
