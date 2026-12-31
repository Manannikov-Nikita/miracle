import type { GridApi } from "ag-grid-community";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { VisualTableRow } from "../../shared/visual-table";
import "./table-row-preview.css";

export default function TableRowPreview({ host, api, rowHeight }: {
  host: HTMLDivElement;
  api: GridApi<VisualTableRow>;
  rowHeight: number;
}) {
  // The card shares the canvas transform but sits outside the clipped grid.
  const card = host.closest<HTMLElement>(".board-artifact, .react-flow__node");
  const path = useRef<SVGPathElement>(null);

  useLayoutEffect(() => {
    const line = path.current;
    const preview = line?.ownerSVGElement;
    const view = host.ownerDocument.defaultView;
    if (!line || !preview || !view || api.isDestroyed()) return;

    const draw = () => {
      if (api.isDestroyed()) return;
      const bounds = preview.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const scale = bounds.height / rowHeight;
      const width = bounds.width / scale;
      const gridLeft = (host.getBoundingClientRect().left - bounds.left) / scale;
      const { left, right } = api.getHorizontalPixelRange();
      const columns = api.getAllDisplayedColumns();
      let d = `M0 0V${rowHeight}H${width}V0`;
      // Frozen columns stay on the left. Only the center scrolls, including
      // columns that AG Grid has already virtualized out of the DOM.
      let pinned = gridLeft;
      let center = 0;
      for (const column of columns.slice(0, -1)) {
        const fixed = column.isPinned();
        if (fixed) pinned += column.getActualWidth();
        else center += column.getActualWidth();
        if (!fixed && (center <= left || center >= right)) continue;
        const x = fixed ? pinned : pinned + center - left;
        if (x > 0 && x < width) d += `M${x} 0V${rowHeight}`;
      }
      line.setAttribute("d", d);
    };

    let frame = 0;
    const schedule = () => {
      if (!frame) frame = view.requestAnimationFrame(() => { frame = 0; draw(); });
    };
    draw();
    const resize = new ResizeObserver(schedule);
    resize.observe(host);
    resize.observe(preview);
    host.addEventListener("scroll", schedule, true);
    api.addEventListener("columnResized", schedule);
    api.addEventListener("displayedColumnsChanged", schedule);
    return () => {
      view.cancelAnimationFrame(frame);
      resize.disconnect();
      host.removeEventListener("scroll", schedule, true);
      if (!api.isDestroyed()) {
        api.removeEventListener("columnResized", schedule);
        api.removeEventListener("displayedColumnsChanged", schedule);
      }
    };
  }, [host, api, card, rowHeight]);

  return card && createPortal(
    <svg className="table-row-preview" style={{ height: rowHeight }} aria-hidden="true">
      <path ref={path} vectorEffect="non-scaling-stroke" />
    </svg>,
    card,
  );
}
