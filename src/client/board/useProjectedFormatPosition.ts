import { useLayoutEffect, useRef } from "react";
import { useStore } from "@xyflow/react";
import { placeFormatBar, rotationHandleBounds } from "./format-bar-position";

/** Place a canvas toolbar from projected coordinates even when the flow node
 * is culled or replaced with a lightweight preview during a pan. */
export function useProjectedFormatPosition(
  { x, y, width, height }: { x: number; y: number; width: number; height: number },
  { imageRotation, editing = false, caption = 0, aboveOnly = false }: {
    imageRotation?: number;
    editing?: boolean;
    caption?: number;
    aboveOnly?: boolean;
  },
) {
  const layer = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const canvasWidth = useStore(state => state.width);
  const canvasHeight = useStore(state => state.height);
  useLayoutEffect(() => {
    const toolbar = bar.current!;
    const container = layer.current!;
    const canvas = container.parentElement;
    const minimap = canvas?.querySelector(".react-flow__minimap");
    const place = () => {
      const room = container.getBoundingClientRect();
      const bounds = new DOMRect(room.left + x, room.top + y - caption, width, height + caption);
      const above = y - caption - toolbar.offsetHeight - 15;
      const card = imageRotation === undefined ? null :
        canvas?.querySelector(".board-artifact-image.board-artifact-selected");
      const handles = rotationHandleBounds(container, card ?? null, minimap);
      const below = Math.max(y + height + 15, ...handles.map(handle => handle.bottom - room.top + 6));
      placeFormatBar(toolbar, room, bounds, { handles });
      if (!aboveOnly && above < 6 && below + toolbar.offsetHeight < room.height - 65 && below >= 6)
        toolbar.style.top = below + "px";
      toolbar.style.visibility = !editing && (x + width <= 0 || y + height <= 0 ||
        x >= room.width || y - caption >= room.height) ? "hidden" : "";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [x, y, width, height, canvasWidth, canvasHeight, editing, imageRotation, caption, aboveOnly]);
  return { layer, bar };
}
