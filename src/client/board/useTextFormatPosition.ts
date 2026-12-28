import { useLayoutEffect, type RefObject } from "react";
import { placeFormatBar } from "./format-bar-position";

export function useTextFormatPosition(
  anchor: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLDivElement | null>,
  host: HTMLElement | null,
) {
  useLayoutEffect(() => {
    if (!host) return;
    const editor = anchor.current;
    const bar = panel.current;
    const layer = bar?.parentElement;
    const view = editor?.ownerDocument.defaultView;
    if (!editor || !bar || !layer || !view) return;

    const viewport = editor.closest(".react-flow__viewport");
    const node = editor.closest(".react-flow__node");
    const card = editor.closest(".board-artifact") ?? editor;
    // The flow node tracks the painted bounds of a rotated shape.
    const shape = card.matches(".board-artifact-shape");
    const block = shape && node ? node : card;
    const place = () => {
      const bounds = layer.getBoundingClientRect();
      const box = block.getBoundingClientRect();
      const visible = box.right > bounds.left && box.left < bounds.right &&
        box.bottom > bounds.top && box.top < bounds.bottom;
      layer.style.visibility = visible ? "" : "hidden";
      if (!visible) return;
      const badge = card.querySelector(".shape-rotation-handle, .text-rotation-handle")?.getBoundingClientRect();
      placeFormatBar(bar, bounds, box, { badge });
    };

    place();
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = view.requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    const resize = new ResizeObserver(schedule);
    for (const element of [layer, block, bar]) resize.observe(element);
    const movement = new MutationObserver(schedule);
    if (viewport) movement.observe(viewport, { attributeFilter: ["style"] });
    if (node) movement.observe(node, { attributeFilter: ["style"] });
    movement.observe(card, { attributeFilter: ["style"], childList: shape });
    view.addEventListener("scroll", schedule, true);
    return () => {
      if (frame) view.cancelAnimationFrame(frame);
      resize.disconnect();
      movement.disconnect();
      view.removeEventListener("scroll", schedule, true);
    };
  }, [anchor, panel, host]);
}
