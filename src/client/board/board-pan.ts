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
    const { clientX, clientY, ctrlKey } = pending;
    forwarded = new WheelEvent("wheel", {
      bubbles: true, cancelable: true, clientX, clientY, ctrlKey, deltaX: dx, deltaY: dy,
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
    if (event.shiftKey || event.altKey || event.metaKey || event.deltaMode !== 0 ||
        (event.target instanceof Element && event.target.closest(".nowheel"))) {
      flush();
      return;
    }
    // XYFlow converts pixel pinch deltas to powers of two. Their sum
    // describes exactly the same scale around a fixed cursor. Split at
    // reversals (min/max constraints), a new focal point or a mode change.
    if (pending && (event.ctrlKey !== pending.ctrlKey || (event.ctrlKey && (
      event.clientX !== pending.clientX || event.clientY !== pending.clientY ||
      Math.sign(event.deltaY) !== Math.sign(dy)
    )))) flush();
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
  // The flow root restores the pressed preview in capture phase. Apply
  // pending camera deltas before it computes the point in board space.
  window.addEventListener("pointerdown", flush, true);
  window.addEventListener("blur", flush);
  return () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    pane.removeEventListener("wheel", wheel);
    window.removeEventListener("pointerdown", flush, true);
    window.removeEventListener("blur", flush);
  };
}
