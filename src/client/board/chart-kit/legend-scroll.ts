/** Compact top/bottom legends scroll along a single line. Wrapped and side
 * legends use the native vertical scroll path. Keep fades off each open end. */
export function bindLegendScroll(legend: HTMLElement, horizontal: boolean) {
  const measure = () => {
    const offset = horizontal ? legend.scrollLeft : legend.scrollTop;
    const limit = horizontal
      ? legend.scrollWidth - legend.clientWidth
      : legend.scrollHeight - legend.clientHeight;
    legend.toggleAttribute("data-more-before", limit > 1 && offset > 1);
    legend.toggleAttribute("data-more-after", limit > 1 && limit - offset > 1);
  };
  const wheel = (event: WheelEvent) => {
    if (event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey ||
        event.altKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const width = legend.clientWidth;
    const max = legend.scrollWidth - width;
    if (max <= 1) return;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? width : 1;
    const next = Math.max(0, Math.min(max, legend.scrollLeft + event.deltaY * unit));
    if (next === legend.scrollLeft) return;
    event.preventDefault();
    legend.scrollLeft = next;
  };
  const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : undefined;
  if (observer) observer.observe(legend);
  else measure();
  legend.addEventListener("scroll", measure, { passive: true });
  if (horizontal) legend.addEventListener("wheel", wheel, { passive: false });
  return () => {
    observer?.disconnect();
    legend.removeEventListener("scroll", measure);
    legend.removeEventListener("wheel", wheel);
  };
}
