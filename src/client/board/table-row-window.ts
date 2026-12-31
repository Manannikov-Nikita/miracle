import type { GridApi } from "ag-grid-community";

/** Keep AG Grid's row virtualization on very tall cards. Move its viewport
 * down the card by exactly the distance scrolled inside the grid, so every
 * row stays at its original canvas coordinate while the camera pans. */
export function tableRowWindow(host: HTMLElement, api: GridApi) {
  const viewport = host.querySelector<HTMLElement>(".ag-grid-viewport");
  const view = host.ownerDocument.defaultView;
  if (!viewport || !view || !host.closest("article[data-canvas-table]")) return;
  let top = 0;
  let stop: (() => void) | undefined;
  const align = () => {
    if (host.dataset.tableScrollable !== "false") return;
    if (viewport.scrollTop !== top) viewport.scrollTop = top;
    if (viewport.scrollLeft) viewport.scrollLeft = 0;
  };
  viewport.addEventListener("scroll", align, true);

  const watch = (canvas: Element, camera: Element, node: Element) => {
    const paint = () => {
      const height = host.offsetHeight;
      const bounds = host.getBoundingClientRect();
      const area = canvas.getBoundingClientRect();
      if (!height || !bounds.height || !area.height) return;
      const scale = height / bounds.height;
      // Include overscan on both sides, also at the minimum board zoom.
      const visible = Math.ceil(area.height * scale);
      const margin = Math.max(300, Math.ceil(visible / 2));
      const size = Math.min(height, visible + margin * 2);
      top = Math.max(0, Math.min(height - size, Math.floor((area.top - bounds.top) * scale) - margin));
      viewport.style.height = size + "px";
      viewport.style.top = top + "px";
      align();
    };
    const cameraChange = new MutationObserver(paint);
    for (const element of [camera, node])
      cameraChange.observe(element, { attributeFilter: ["style"] });
    const sizeChange = view.ResizeObserver && new view.ResizeObserver(paint);
    sizeChange?.observe(host);
    sizeChange?.observe(canvas);
    viewport.setAttribute("data-table-window", "");
    paint();
    return () => {
      cameraChange.disconnect();
      sizeChange?.disconnect();
      viewport.removeAttribute("data-table-window");
      viewport.style.removeProperty("height");
      viewport.style.removeProperty("top");
      viewport.scrollTop = top = 0;
    };
  };

  return {
    update() {
      if (host.dataset.tableScrollable === "false" && api.getDisplayedRowCount() > 500) {
        if (stop) return;
        const canvas = host.closest(".react-flow");
        const camera = host.closest(".react-flow__viewport");
        const node = host.closest(".react-flow__node");
        if (canvas && camera && node) stop = watch(canvas, camera, node);
      } else {
        stop?.();
        stop = undefined;
        align();
      }
    },
    disconnect() {
      viewport.removeEventListener("scroll", align, true);
      stop?.();
    },
  };
}
