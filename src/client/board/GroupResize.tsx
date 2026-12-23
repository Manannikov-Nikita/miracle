import { useEffect, useRef } from "react";
import { useViewport } from "@xyflow/react";
import { unionBounds } from "../../shared/board-layout";
import { getNodeVisualBounds, type Point } from "../../shared/board-geometry";
import type { BoardDocument, BoardEdge, BoardNode } from "../../shared/types";
import { resizeGroup } from "./board-groups";
import { edgeBounds } from "./edge-appearance";

const corners = [
  ["nw", "слева сверху"],
  ["ne", "справа сверху"],
  ["sw", "слева снизу"],
  ["se", "справа снизу"],
] as const;

export function GroupResize({
  source,
  members,
  edges,
  preview,
  commit,
}: {
  source: BoardDocument;
  members: BoardNode[];
  edges: BoardEdge[];
  preview: (document: BoardDocument | null) => void;
  commit: (document: BoardDocument) => void;
}) {
  const { x, y, zoom } = useViewport();
  const boxes = members.map(getNodeVisualBounds);
  for (const edge of edges) {
    const bounds = edgeBounds(edge, members);
    if (bounds) boxes.push(bounds);
  }
  const box = unionBounds(boxes);
  const width = (box.right - box.x) * zoom;
  const height = (box.bottom - box.y) * zoom;
  const drag = useRef<{
    pointerId: number;
    resize: (point: Point) => BoardDocument;
  } | null>(null);
  const cancel = () => {
    if (!drag.current) return;
    drag.current = null;
    preview(null);
  };
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", cancel);
    return () => {
      cancel();
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", cancel);
    };
  }, [source, preview]);
  return (
    <div
      className="board-group-bounds nodrag nopan"
      style={{ left: box.x * zoom + x, top: box.y * zoom + y, width, height }}
    >
      {corners.map(([corner, label]) => {
        const left = corner.endsWith("w");
        const top = corner.startsWith("n");
        const anchor = {
          x: left ? box.right : box.x,
          y: top ? box.bottom : box.y,
        };
        const resize = (factor: number) =>
          resizeGroup(
            source,
            new Set(members.map((node) => node.id)),
            anchor,
            factor,
          );
        return (
          <button
            type="button"
            className="board-group-grip"
            key={corner}
            aria-label={`Изменить размер выделения ${label}`}
            title="Потяните за угол или используйте клавиши со стрелками"
            style={{
              left: left ? 0 : "100%",
              top: top ? 0 : "100%",
              cursor: left === top ? "nwse-resize" : "nesw-resize",
            }}
            onPointerDown={(event) => {
              if (event.button !== 0 || drag.current) return;
              event.preventDefault();
              event.stopPropagation();
              event.currentTarget.setPointerCapture(event.pointerId);
              const startX = event.clientX,
                startY = event.clientY;
              const dx = left ? -width : width,
                dy = top ? -height : height;
              drag.current = {
                pointerId: event.pointerId,
                resize: (point) =>
                  resize(
                    1 +
                      ((point.x - startX) * dx + (point.y - startY) * dy) /
                        Math.max(1, dx * dx + dy * dy),
                  ),
              };
            }}
            onPointerMove={(event) => {
              if (drag.current?.pointerId === event.pointerId)
                preview(
                  drag.current.resize({ x: event.clientX, y: event.clientY }),
                );
            }}
            onPointerUp={(event) => {
              if (drag.current?.pointerId !== event.pointerId) return;
              const next = drag.current.resize({
                x: event.clientX,
                y: event.clientY,
              });
              cancel();
              if (next !== source) commit(next);
            }}
            onPointerCancel={cancel}
            onLostPointerCapture={cancel}
            onKeyDown={(event) => {
              if (drag.current) return;
              const direction = {
                ArrowLeft: left ? 1 : -1,
                ArrowRight: left ? -1 : 1,
                ArrowUp: top ? 1 : -1,
                ArrowDown: top ? -1 : 1,
              }[event.key];
              if (!direction) return;
              event.preventDefault();
              event.stopPropagation();
              commit(resize(1 + direction * (event.shiftKey ? 0.1 : 0.01)));
            }}
          />
        );
      })}
    </div>
  );
}
