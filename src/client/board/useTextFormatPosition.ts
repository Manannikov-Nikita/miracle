import { useLayoutEffect, type RefObject } from "react";
import { placeFormatBar, rotationHandleBounds } from "./format-bar-position";

export function useTextFormatPosition(
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLDivElement | null>,
  host?: HTMLElement | null,
) {
  useLayoutEffect(() => {
    const editor = anchor.current;
    const bar = panel.current;
    const layer = bar?.parentElement;
    const view = editor?.ownerDocument.defaultView;
    if (!editor || !bar || !layer || !view) return;

    const viewport = editor.closest(".react-flow__viewport");
    const minimap = (host ?? layer.parentElement)?.querySelector(".react-flow__minimap");
    const node = editor.closest(".react-flow__node");
    const card = editor.closest(".board-artifact") ?? editor;
    // The flow node tracks the painted bounds of a rotated shape.
    const shape = card.matches(".board-artifact-shape");
    const block = shape && node ? node : card;
    const group = block.matches(".board-group-bounds");
    const place = () => {
      const bounds = layer.getBoundingClientRect();
      const box = block.getBoundingClientRect();
      const visible = box.right > bounds.left && box.left < bounds.right &&
        box.bottom > bounds.top && box.top < bounds.bottom;
      layer.style.visibility = visible ? "" : "hidden";
      if (!visible) {
        layer.removeAttribute("data-corner-over-minimap");
        return;
      }
      const handles = rotationHandleBounds(layer, card, minimap);
      placeFormatBar(bar, bounds, box, { handles });
      if (group && box.top - bounds.top < bar.offsetHeight + 21 &&
          box.bottom + bar.offsetHeight + 80 < bounds.bottom)
        bar.style.top = box.bottom - bounds.top + 15 + "px";
    };

    place();
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = view.requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(schedule);
    for (const element of [layer, block, bar]) resize?.observe(element);
    const movement = new MutationObserver(schedule);
    if (viewport) movement.observe(viewport, { attributeFilter: ["style"] });
    if (node) movement.observe(node, { attributeFilter: ["style"] });
    movement.observe(card, { attributeFilter: ["style"], childList: true });
    view.addEventListener("scroll", schedule, true);
    return () => {
      if (frame) view.cancelAnimationFrame(frame);
      resize?.disconnect();
      movement.disconnect();
      view.removeEventListener("scroll", schedule, true);
    };
  }, [anchor, panel, host]);
}
