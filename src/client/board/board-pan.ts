// Trackpads can send several deltas before a single paint. Pass the first
// one through immediately, then give XYFlow their sum once per frame. Keep
// XYFlow in charge of camera speed, gesture boundaries and viewport limits.
export function batchBoardPan(pane: Element) {
  let frame: number | undefined;
  let pending: WheelEvent | undefined;
  let dx = 0, dy = 0;
  let forwarded: WheelEvent | undefined;
  function flush() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (!pending) return;
    const { clientX, clientY } = pending;
    forwarded = new WheelEvent("wheel", {
      bubbles: true, cancelable: true, clientX, clientY, deltaX: dx, deltaY: dy,
    });
    pending = undefined;
    dx = dy = 0;
    pane.dispatchEvent(forwarded);
    forwarded = undefined;
  }
  function tick() {
    frame = undefined;
    if (!pending) return;
    flush();
    frame = requestAnimationFrame(tick);
  }
  function wheel(event: Event) {
    if (!(event instanceof WheelEvent) || event === forwarded || event.defaultPrevented) return;
    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey || event.deltaMode !== 0 ||
        (event.target instanceof Element && event.target.closest(".nowheel"))) {
      flush();
      return;
    }
    if (frame === undefined) {
      frame = requestAnimationFrame(tick);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dx += event.deltaX;
    dy += event.deltaY;
    pending = event;
  }
  pane.addEventListener("wheel", wheel, { passive: false });
  pane.addEventListener("pointerdown", flush, true);
  window.addEventListener("blur", flush);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    pane.removeEventListener("wheel", wheel);
    pane.removeEventListener("pointerdown", flush, true);
    window.removeEventListener("blur", flush);
  };
}
