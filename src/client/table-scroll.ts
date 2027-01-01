/** Share one scroll path between native result tables and AG Grid's viewport. */
export function bindTableScroll(viewport: HTMLElement) {
  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const { deltaMode, deltaX, deltaY } = event;
    const shifted = event.shiftKey && !deltaX;
    if (!deltaY || (!shifted && Math.abs(deltaX) < Math.abs(deltaY))) return;
    if (viewport.closest('.sql-table-grid[data-table-scrollable="false"]')) return;

    // AG Grid's sticky rows scroll by deltaY and may cancel the native X
    // gesture, even if Y is just slight trackpad drift. Keep the default.
    if (event.target instanceof Element &&
        event.target.closest(".ag-grid-pinned-top-rows, .ag-grid-pinned-bottom-rows"))
      event.stopPropagation();

    // Some browsers already translate Shift+wheel to horizontal scrolling.
    if (!shifted || !event.cancelable) return;
    const width = viewport.clientWidth;
    const max = viewport.scrollWidth - width;
    if (max <= 0) return;
    const unit = deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : deltaMode === WheelEvent.DOM_DELTA_PAGE ? width : 1;
    const next = Math.max(0, Math.min(max, viewport.scrollLeft + deltaY * unit));
    if (next === viewport.scrollLeft) return;
    event.preventDefault();
    viewport.scrollLeft = next;
  };
  viewport.addEventListener("wheel", wheel, { capture: true, passive: false });
  return () => viewport.removeEventListener("wheel", wheel, true);
}
