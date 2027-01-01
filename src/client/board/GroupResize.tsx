import { useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, type Ref } from "react";
import { GroupMoveContext } from "./group-move";
import { useStore, useStoreApi, useViewport } from "@xyflow/react";
import { unionBounds } from "../../shared/board-layout";
import {
  getLineGeometry, getNodeRotation, getNodeVisualBounds, SHAPE_CURVES, SHAPE_POLYGON_POINTS,
  type Point,
} from "../../shared/board-geometry";
import { rectangleCornerRadii, resolveShape } from "../../shared/shapes";
import { frameGestureIds } from "../../shared/frame-gestures";
import type { BoardDocument, BoardEdge, BoardNode } from "../../shared/types";
import type { BoardCanvasNode } from "./edge-flow";
import { marqueeSelection, resizeGroup, selectionEdges } from "./board-groups";
import { marqueeNode } from "./marquee-geometry";
import { edgeBounds, edgeGeometry } from "./edge-appearance";
import { documentEdgeGeometry } from "./edge-geometry";

const corners = [
  ["nw", "слева сверху"],
  ["ne", "справа сверху"],
  ["sw", "слева снизу"],
  ["se", "справа снизу"],
] as const;

// Relative coordinates keep the SVG path stable when the whole selection
// moves. Round away floating-point noise well below the maximum zoom.
const coord = (value: number) => Math.round(value * 1000) / 1000;

function memberOutline(node: BoardNode, origin: Point) {
  const { width: w = 480, height: h = 300 } = node;
  const x = node.position.x - origin.x, y = node.position.y - origin.y;
  const angle = getNodeRotation(node);
  const radians = angle * Math.PI / 180;
  const cos = Math.cos(radians), sin = Math.sin(radians);
  const point = (u: number, v: number) => {
    const dx = u - w / 2, dy = v - h / 2;
    return `${coord(x + w / 2 + dx * cos - dy * sin)} ${coord(y + h / 2 + dx * sin + dy * cos)}`;
  };
  const shape = node.data.kind === "shape" ? node.data.shape : undefined;
  const type = shape?.type ?? "rectangle";
  if (type === "line") {
    const { start, end } = getLineGeometry(shape, w, h);
    return `M${point(start.x, start.y)}L${point(end.x, end.y)}`;
  }
  if (type === "ellipse") {
    const arc = `A${coord(w / 2)} ${coord(h / 2)} ${angle} 0 1 `;
    const left = point(0, h / 2);
    return `M${left}${arc}${point(w, h / 2)}${arc}${left}Z`;
  }
  const project = (u: number, v: number) => point(u * w / 100, v * h / 100);
  const polygon = SHAPE_POLYGON_POINTS[type];
  if (polygon) return "M" + polygon.map(p => project(p.x, p.y)).join("L") + "Z";
  const curve = SHAPE_CURVES[type];
  if (curve) return curve.outline.map(c => {
    if (c[0] === "Z") return "Z";
    if (c[0] === "C") return `C${project(c[1], c[2])} ${project(c[3], c[4])} ${project(c[5], c[6])}`;
    return c[0] + project(c[1], c[2]);
  }).join("");
  const radius = shape && resolveShape(shape).cornerRadius;
  if (!radius) return `M${point(0, 0)}L${point(w, 0)}L${point(w, h)}L${point(0, h)}Z`;
  const { topLeft: tl, topRight: tr, bottomRight: br, bottomLeft: bl } = rectangleCornerRadii(w, h, radius);
  const arc = (r: number, u: number, v: number) =>
    r ? `A${coord(r)} ${coord(r)} 0 0 1 ${point(u, v)}` : "";
  return `M${point(tl, 0)}L${point(w - tr, 0)}${arc(tr, w, tr)}` +
    `L${point(w, h - br)}${arc(br, w - br, h)}L${point(bl, h)}${arc(bl, 0, h - bl)}` +
    `L${point(0, tl)}${arc(tl, tl, 0)}Z`;
}

// Resolve only the two endpoints per connection. Scanning every selected
// card for both ends is quadratic when moving large connected diagrams.
function endpoints(edge: BoardEdge, byId: ReadonlyMap<string, BoardNode>) {
  const pair: BoardNode[] = [];
  const source = edge.source && byId.get(edge.source);
  const target = edge.target && byId.get(edge.target);
  if (source) pair.push(source);
  if (target) pair.push(target);
  return pair;
}

// The marquee changes on every pointer event. Subscribe directly so the
// workspace, cards and their controls render only the committed selection.
export function MarqueeOutlines({ nodes, edges }: { nodes: readonly BoardCanvasNode[]; edges: BoardEdge[] }) {
  const store = useStoreApi();
  const id = useId();
  const ref = useRef<SVGPathElement>(null);
  const links = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const path = ref.current!;
    const svg = path.ownerSVGElement!;
    const layer = links.current!;
    const cache = new Map<string, string>();
    const routes = new Map<string, string>();
    const byId = new Map<string, BoardNode>();
    let scene: BoardNode[] | undefined;
    // BoardEdgeView highlights each selected edge at its own width + 5.
    // Batch the same widths together (one path for ordinary drawings).
    const halos = new Map<number, SVGPathElement>();
    const paintEdges = (selected: BoardEdge[]) => {
      const batches = new Map<number, string[]>();
      for (const edge of selected) {
        let d = routes.get(edge.id);
        if (!d) {
          const geometry = documentEdgeGeometry(edge, endpoints(edge, byId));
          if (!geometry) continue;
          d = edgeGeometry(geometry, edge.appearance, edge.bend)[0];
          routes.set(edge.id, d);
        }
        const width = edge.appearance?.width ?? 1.5;
        if (!halos.has(width)) {
          const halo = layer.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
          halo.setAttribute("stroke-width", String(width + 5));
          layer.append(halo);
          halos.set(width, halo);
        }
        if (!batches.has(width)) batches.set(width, []);
        batches.get(width)!.push(d);
      }
      for (const [width, halo] of halos) {
        const batch = batches.get(width);
        if (batch) halo.setAttribute("d", batch.join(""));
        else halo.removeAttribute("d");
      }
    };
    let last: Set<string> | undefined;
    const update = (state: ReturnType<typeof store.getState>, previous?: typeof state) => {
      const rect = state.userSelectionRect;
      if (previous && rect === previous.userSelectionRect &&
          state.userSelectionActive === previous.userSelectionActive &&
          (!state.userSelectionActive || state.transform === previous.transform)) return;
      if (!rect || !state.userSelectionActive) {
        if (svg.hasAttribute("data-count")) {
          path.removeAttribute("d");
          paintEdges([]);
          svg.removeAttribute("data-count");
          last = undefined;
        }
        return;
      }
      const [x, y, zoom] = state.transform;
      const ids = marqueeSelection(nodes,
        { x: (rect.x - x) / zoom, y: (rect.y - y) / zoom },
        { x: (rect.x + rect.width - x) / zoom, y: (rect.y + rect.height - y) / zoom },
      );
      if (!last || previous?.transform !== state.transform) {
        const transform = `translate(${x} ${y}) scale(${zoom})`;
        path.setAttribute("transform", transform);
        layer.setAttribute("transform", transform);
      }
      if (last && last.size === ids.size && [...ids].every(id => last!.has(id))) return;
      last = ids;
      if (!scene && ids.size) {
        scene = [];
        for (const node of nodes) {
          if (node.type !== "artifact" || node.hidden || node.selectable === false || node.data.sourceOnly) continue;
          const member = marqueeNode(node);
          scene.push(member);
          byId.set(member.id, member);
        }
      }
      const cards = scene ?? [];
      const members = ids.size > 1 && cards.some(node => node.data.kind === "frame" && ids.has(node.id))
        ? frameGestureIds(cards, ids) : ids;
      if (edges.length) paintEdges(ids.size > 1 ? selectionEdges(cards, edges, members) : []);
      const parts: string[] = [];
      for (const node of cards) {
        if (!members.has(node.id)) continue;
        let part = cache.get(node.id);
        if (!part) {
          part = memberOutline(node, { x: 0, y: 0 });
          cache.set(node.id, part);
        }
        parts.push(part);
      }
      path.setAttribute("d", parts.join(""));
      svg.dataset.count = String(parts.length);
    };
    update(store.getState());
    const unsubscribe = store.subscribe(update);
    return () => {
      unsubscribe();
      layer.replaceChildren();
    };
  }, [store, nodes, edges]);
  return (
    <svg className="board-marquee-outlines" aria-hidden="true">
      <use href={`#${id}`} stroke="var(--board-bg)" strokeWidth={3.5} strokeOpacity={0.6} />
      <path id={id} ref={ref} fill="none" strokeWidth="inherit" vectorEffect="non-scaling-stroke" />
      <g ref={links} className="board-marquee-edges" fill="none" stroke="var(--board-accent)" strokeOpacity={1} opacity={0.22} />
    </svg>
  );
}

export function GroupResize({
  ref,
  source,
  members,
  edges,
  dragAnchor,
  readOnly = false,
  preview,
  commit,
}: {
  ref?: Ref<HTMLDivElement>;
  source: BoardDocument;
  members: BoardNode[];
  edges: BoardEdge[];
  dragAnchor?: BoardNode;
  readOnly?: boolean;
  preview: (document: BoardDocument | null) => void;
  commit: (document: BoardDocument) => void;
}) {
  const { x, y, zoom } = useViewport();
  // The controlled node list reaches XYFlow in an effect. Follow the same
  // projected position as NodeWrapper so the frame cannot lead the cards.
  const live = useStore(state => dragAnchor && state.nodeLookup.get(dragAnchor.id)?.internals.positionAbsolute);
  const origin = dragAnchor && getNodeVisualBounds(dragAnchor);
  const move = useContext(GroupMoveContext);
  const dx = move?.dx ?? (live && origin ? live.x - origin.x : 0);
  const dy = move?.dy ?? (live && origin ? live.y - origin.y : 0);
  const id = useId();
  const { box, outlines } = useMemo(() => {
    const boxes = members.map(getNodeVisualBounds);
    if (edges.length) {
      const byId = new Map(members.map(node => [node.id, node]));
      for (const edge of edges) {
        const bounds = edgeBounds(edge, endpoints(edge, byId));
        if (bounds) boxes.push(bounds);
      }
    }
    const box = unionBounds(boxes);
    const origin = members[0]?.position ?? box;
    const viewBox = [box.x - origin.x, box.y - origin.y, box.right - box.x, box.bottom - box.y]
      .map(coord).join(" ");
    const outlines = source.kind !== "presentation" && (
      <svg className="board-group-outlines" viewBox={viewBox} preserveAspectRatio="none" aria-hidden="true">
        <use href={`#${id}`} stroke="var(--board-bg)" strokeWidth={3.5} strokeOpacity={0.6} />
        <path
          id={id}
          d={members.map(node => memberOutline(node, origin)).join("")}
          fill="none" strokeWidth="inherit" vectorEffect="non-scaling-stroke"
        />
      </svg>
    );
    return { box, outlines };
  }, [members, edges, source.kind, id]);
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
  }, [source, preview, readOnly]);
  return (
    <div
      ref={ref}
      className="board-group-bounds nodrag nopan"
      style={{ transform: `translate(${(box.x + dx) * zoom + x}px, ${(box.y + dy) * zoom + y}px)`, width, height }}
    >
      {outlines}
      {!readOnly && corners.map(([corner, label]) => {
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
            data-shortcut="← ↑ ↓ →"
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
