import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Place the editor in screen coordinates, outside the scaled and clipped grid. */
export default function SqlTableFormulaPopover({
  anchor,
  children,
  creating,
  onDismiss,
}: {
  anchor: HTMLButtonElement;
  children: ReactNode;
  creating: boolean;
  onDismiss: (anchor: HTMLButtonElement) => void;
}) {
  const popover = useRef<HTMLDivElement>(null);
  const host =
    anchor.closest<HTMLElement>(".board-workspace") ??
    anchor.ownerDocument.body;

  useLayoutEffect(() => {
    const element = popover.current;
    const doc = anchor.ownerDocument;
    const view = doc.defaultView;
    if (!element || !view) return;

    const position = () => {
      if (!anchor.isConnected) {
        onDismiss(anchor);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const bounds = host.getBoundingClientRect();
      const margin = 8;
      const gap = 6;
      const left = Math.max(0, bounds.left) + margin;
      const top = Math.max(0, bounds.top) + margin;
      const right =
        Math.min(
          view.innerWidth,
          bounds.width ? bounds.right : view.innerWidth,
        ) - margin;
      const bottom =
        Math.min(
          view.innerHeight,
          bounds.height ? bounds.bottom : view.innerHeight,
        ) - margin;
      const width = Math.max(0, Math.min(390, right - left));
      const maxHeight = creating ? 370 : 285;
      const below = bottom - rect.bottom - gap;
      const above = rect.top - top - gap;
      const placeBelow = below >= maxHeight || below >= above;
      const height = Math.max(
        0,
        Math.min(maxHeight, placeBelow ? below : above),
      );
      const y = placeBelow ? rect.bottom + gap : rect.top - gap - height;

      element.style.left = `${Math.max(left, Math.min(rect.left, right - width))}px`;
      element.style.top = `${Math.max(top, Math.min(y, bottom - height))}px`;
      element.style.width = `${width}px`;
      element.style.height = `${height}px`;
    };

    position();
    let frame: number | undefined;
    const schedulePosition = () => {
      if (frame !== undefined) return;
      frame = view.requestAnimationFrame(() => {
        frame = undefined;
        position();
      });
    };
    const resize = new ResizeObserver(schedulePosition);
    resize.observe(anchor);
    resize.observe(host);
    const gridArea = anchor.closest(".sql-table-grid-area");
    if (gridArea) resize.observe(gridArea);
    const movement = new MutationObserver(schedulePosition);
    for (const selector of [
      ".react-flow__viewport",
      ".react-flow__node",
      ".ag-header-cell",
    ]) {
      const element = anchor.closest(selector);
      if (element) movement.observe(element, { attributeFilter: ["style"] });
    }
    const header = anchor.closest(".ag-header");
    if (header) movement.observe(header, { childList: true, subtree: true });
    const dismissOutside = (event: PointerEvent) => {
      if (
        event.composedPath().includes(anchor) ||
        event.composedPath().includes(element)
      )
        return;
      onDismiss(anchor);
    };
    doc.addEventListener("pointerdown", dismissOutside, true);
    view.addEventListener("resize", schedulePosition);
    view.addEventListener("scroll", schedulePosition, {
      capture: true,
      passive: true,
    });
    return () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame);
      resize.disconnect();
      movement.disconnect();
      doc.removeEventListener("pointerdown", dismissOutside, true);
      view.removeEventListener("resize", schedulePosition);
      view.removeEventListener("scroll", schedulePosition, true);
    };
  }, [anchor, creating, host, onDismiss]);

  return createPortal(
    <div className="sql-table-column-formula-popover" ref={popover}>
      {children}
    </div>,
    host,
  );
}
