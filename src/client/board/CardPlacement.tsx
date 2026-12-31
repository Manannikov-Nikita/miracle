import {
  memo,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { useStoreApi, useViewport } from "@xyflow/react";
import { Funnel } from "@phosphor-icons/react";
import type { BoardNode } from "../../shared/types";
import {
  boardSnapTargets,
  snapBoardBounds,
  type AlignmentGuide,
} from "./alignment";
import { AlignmentGuides } from "./AlignmentGuides";
import type { CanvasHandle } from "../canvas-workspace";
import type { CardPlacementKind, StartCardPlacement } from "./board-actions";
import type { CanvasPoint } from "./canvas-tools";
import { visibleTableSize, type TableMeasurements } from "./flow-nodes";
import { boardView } from "./board-window";
import ChartSkeleton from "./ChartSkeleton";
import "./chart-loading.css";

export const linkedChartSize = { width: 520, height: 340 };

type Placement = {
  sourceId: string;
  kind: CardPlacementKind;
  size: { width: number; height: number };
  origin: CanvasPoint;
  alt: boolean;
  pointerId?: number;
};

const CardPreview = memo(function CardPreview({
  kind,
  size,
}: Pick<Placement, "kind" | "size">) {
  const { zoom } = useViewport();
  return (
    <div
      className="board-card-preview"
      data-kind={kind}
      aria-hidden="true"
      style={{
        ...size,
        transform: `translate(-50%, -50%) scale(${zoom})`,
      }}
    >
      {kind === "chart" ? (
        <>
          <div className="board-linked-chart-heading" />
          <ChartSkeleton
            preview
            count={8}
            series={[{ color: "var(--board-accent)" }]}
          />
        </>
      ) : (
        <div className="board-filtered-table-preview">
          <Funnel size={18} /> Таблица с фильтрами
        </div>
      )}
    </div>
  );
});

export default function CardPlacement({
  ref,
  active,
  nodes,
  tables,
  canvas,
  onPlace,
}: {
  ref: Ref<StartCardPlacement>;
  active: boolean;
  nodes: readonly BoardNode[];
  tables?: TableMeasurements;
  canvas: RefObject<CanvasHandle | null>;
  onPlace: (id: string, kind: CardPlacementKind, position: CanvasPoint) => void;
}) {
  const [placement, setPlacement] = useState<Placement>();
  const [guides, setGuides] = useState<AlignmentGuide[]>([]);
  const flow = useStoreApi();
  const targets = useMemo(
    () => (placement ? boardSnapTargets(nodes, tables) : []),
    [placement, nodes, tables],
  );
  const anchor = useRef<HTMLDivElement>(null);
  // A press on a second pane can activate it and pick up a card at once.
  // Only cancel when leaving the pane, not on that first activation.
  useLayoutEffect(() => {
    if (!active) setPlacement(undefined);
  }, [active]);
  useImperativeHandle(
    ref,
    () => (sourceId, kind, event) => {
      const source = nodes.find((node) => node.id === sourceId);
      if (!source) return;
      const visible = visibleTableSize(source, tables?.heights, tables?.widths);
      const size =
        kind === "chart"
          ? linkedChartSize
          : {
              width: visible?.width ?? source.width ?? 480,
              height: visible?.height ?? source.height ?? 300,
            };
      const card = { sourceId, kind, size, alt: event.altKey };
      if ("pointerId" in event) {
        setPlacement({
          ...card,
          origin: { x: event.clientX, y: event.clientY },
          pointerId: event.pointerId,
        });
      } else {
        const bounds = event.currentTarget
          .closest(".board-canvas")
          ?.getBoundingClientRect();
        if (bounds)
          setPlacement({
            ...card,
            origin: {
              x: bounds.left + bounds.width / 2,
              y: bounds.top + bounds.height / 2,
            },
          });
      }
    },
    [nodes, tables],
  );

  const place = useEffectEvent(onPlace);
  const resolve = useEffectEvent(
    (point: CanvasPoint, alt: boolean, size: Placement["size"]) => {
      const handle = canvas.current!;
      const center = handle.screenToCanvas(point);
      const zoom = handle.toolAppearance?.().zoom ?? 1;
      const { width, height } = size;
      const x = center.x - width / 2;
      const y = center.y - height / 2;
      const state = flow.getState();
      const area = state.width && state.height ? boardView(state) : undefined;
      const { dx, dy, guides } = alt
        ? { dx: 0, dy: 0, guides: [] }
        : snapBoardBounds(
            { x, y, right: x + width, bottom: y + height },
            area ? targets.filter(({ bounds }) => bounds.right > area.x && bounds.bottom > area.y &&
              bounds.x < area.right && bounds.y < area.bottom) : targets,
            zoom,
          );
      return {
        position: { x: x + dx, y: y + dy },
        screen: { x: point.x + dx * zoom, y: point.y + dy * zoom },
        guides,
      };
    },
  );
  useLayoutEffect(() => {
    const target = anchor.current;
    const layer = target?.parentElement;
    if (!placement || !target || !layer) return;
    const { sourceId, kind, size, origin } = placement;
    let pointer = placement.pointerId;
    let firstPress = pointer !== undefined;
    let alt = placement.alt;
    let point = origin;
    let frame = 0;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const cleanup = () => {
      controller.abort();
      cancelAnimationFrame(frame);
    };
    const cancel = () => {
      cleanup();
      setPlacement(undefined);
    };
    const accepts = (p: CanvasPoint) => {
      const handle = canvas.current;
      return handle?.containsPoint(p) && handle.acceptsToolPoint?.(p) !== false;
    };
    const drop = () => {
      cancel();
      if (canvas.current && accepts(point))
        place(sourceId, kind, resolve(point, alt, size).position);
    };

    // Move just the preview layer. Don't rerender the workspace or ask the
    // table for chart data until the user actually places the card.
    const paint = () => {
      frame = 0;
      const { screen, guides } = resolve(point, alt, size);
      const bounds = layer.getBoundingClientRect();
      target.style.transform = `translate3d(${screen.x - bounds.left}px, ${screen.y - bounds.top}px, 0)`;
      setGuides((previous) =>
        previous.length || guides.length ? guides : previous,
      );
    };
    const schedulePaint = () => {
      if (!frame) frame = requestAnimationFrame(paint);
    };
    const move = (event: PointerEvent) => {
      if (pointer !== undefined && event.pointerId !== pointer) return;
      alt = event.altKey;
      point = { x: event.clientX, y: event.clientY };
      if (firstPress && Math.hypot(point.x - origin.x, point.y - origin.y) >= 4)
        firstPress = false;
      schedulePaint();
    };
    const down = (event: PointerEvent) => {
      if (
        event.button !== 0 ||
        !accepts({ x: event.clientX, y: event.clientY })
      ) {
        cancel();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      pointer = event.pointerId;
      firstPress = false;
      move(event);
    };
    const up = (event: PointerEvent) => {
      if (event.pointerId !== pointer || event.button !== 0) return;
      move(event);
      // A tap picks up the card. A drag places it on this release.
      if (firstPress) {
        firstPress = false;
        pointer = undefined;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      drop();
    };
    const key = (event: KeyboardEvent) => {
      alt = event.altKey;
      if (event.key === "Alt") {
        schedulePaint();
        return;
      }
      if (event.type === "keyup") return;
      const step = event.shiftKey ? 40 : 10;
      switch (event.key) {
        case "Escape":
          cancel();
          break;
        case "Enter":
          drop();
          break;
        case "ArrowUp":
          point = { ...point, y: point.y - step };
          break;
        case "ArrowDown":
          point = { ...point, y: point.y + step };
          break;
        case "ArrowLeft":
          point = { ...point, x: point.x - step };
          break;
        case "ArrowRight":
          point = { ...point, x: point.x + step };
          break;
        default:
          return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (event.key.startsWith("Arrow")) schedulePaint();
    };

    paint();
    const unsubscribe = flow.subscribe((state, previous) => {
      if (state.transform !== previous.transform) schedulePaint();
    });
    controller.signal.addEventListener("abort", unsubscribe);
    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerdown", down, options);
    window.addEventListener("pointerup", up, options);
    window.addEventListener("pointercancel", cancel, options);
    window.addEventListener("keydown", key, options);
    window.addEventListener("keyup", key, options);
    window.addEventListener("blur", cancel, { signal: controller.signal });
    return cleanup;
  }, [placement, canvas, flow]);

  return placement ? (
    <div className="board-card-placement nodrag nopan">
      <div ref={anchor} className="board-card-anchor">
        <CardPreview kind={placement.kind} size={placement.size} />
      </div>
      {guides.length > 0 && <AlignmentGuides guides={guides} />}
      <span className="board-screen-reader-status" role="status">
        Выберите место указателем или стрелками. Enter — разместить{" "}
        {placement.kind === "chart" ? "график" : "таблицу с фильтрами"}, Esc —
        отменить.
      </span>
    </div>
  ) : null;
}
