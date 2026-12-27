import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** Place the editor in screen coordinates, outside the scaled and clipped grid. */
export default function SqlTableFormulaPopover({
  anchor,
  children,
  onDismiss,
  maxWidth = 550,
}: {
  anchor: HTMLButtonElement;
  children: ReactNode;
  onDismiss: (anchor: HTMLButtonElement) => void;
  maxWidth?: number;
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
    const toolbar = anchor.closest(".table-format-layer");

    const position = () => {
      if (!anchor.isConnected || (toolbar instanceof HTMLElement && toolbar.style.visibility === "hidden")) {
        onDismiss(anchor);
        return;
      }
      const rect = anchor.getBoundingClientRect();
      const bounds = (toolbar ?? host).getBoundingClientRect();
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
      const width = Math.max(0, Math.min(maxWidth, right - left));
      element.style.width = `${width}px`;
      const contentHeight =
        element.firstElementChild?.getBoundingClientRect().height ?? 0;
      const below = bottom - rect.bottom - gap;
      const above = rect.top - top - gap;
      const placeBelow = below >= contentHeight || below >= above;
      const availableHeight = Math.max(0, placeBelow ? below : above);
      const height = Math.min(contentHeight, availableHeight);
      const y = placeBelow ? rect.bottom + gap : rect.top - gap - height;

      element.style.left = `${Math.max(left, Math.min(rect.left, right - width))}px`;
      element.style.top = `${Math.max(top, Math.min(y, bottom - height))}px`;
      element.style.maxHeight = `${availableHeight}px`;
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
    if (element.firstElementChild) resize.observe(element.firstElementChild);
    const gridArea = anchor.closest(".sql-table-grid-area");
    if (gridArea) resize.observe(gridArea);
    const movement = new MutationObserver(schedulePosition);
    for (const selector of [
      ".react-flow__viewport",
      ".react-flow__node",
      ".ag-header-cell",
      ".table-format-bar",
      ".table-format-layer",
    ]) {
      const element = anchor.closest(selector);
      if (element) movement.observe(element, { attributeFilter: ["style"] });
    }
    const header = anchor.closest(".ag-header");
    if (header) movement.observe(header, { childList: true, subtree: true });
    const dismissOutside = (event: PointerEvent) => {
      const path = event.composedPath();
      if (path.includes(anchor) || path.includes(element)) return;
      // Radix portals the menu or option list outside the editor's scroll area.
      for (const trigger of element.querySelectorAll(
        '[aria-expanded="true"][aria-controls]',
      )) {
        const id = trigger.getAttribute("aria-controls");
        const popup = id && doc.getElementById(id);
        if (popup && path.includes(popup)) return;
      }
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
  }, [anchor, host, onDismiss, maxWidth]);

  return createPortal(
    <div className="sql-table-column-formula-popover" ref={popover}>
      {children}
    </div>,
    host,
  );
}
