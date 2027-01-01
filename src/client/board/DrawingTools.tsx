import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useReactFlow } from "@xyflow/react";
import { X } from "@phosphor-icons/react";
import { drawingBrushes, type DrawingBrush, type DrawingPoint, type DrawingStyle } from "../../shared/drawing";
import type { BoardNode } from "../../shared/types";
import { resolveRoleColor } from "../../shared/color-roles";
import { useRoleColors } from "../colors/role-colors";
import ColorPicker from "../colors/ColorPicker";
import DrawingStroke from "./DrawingStroke";
import { appendSample, drawingNode, erasesStroke, strokeWidth } from "./drawing-geometry";

const names = { pen: "Перо", crayon: "Мелок", marker: "Маркер", brush: "Кисть", eraser: "Ластик" };
const sizeNames = ["Тонкий", "Средний", "Толстый"];
const colors = [
  ["Серый", "#959ba5"], ["Красный", "#f47674"], ["Оранжевый", "#f89f50"],
  ["Жёлтый", "#ffcf57"], ["Зелёный", "#65bf85"], ["Бирюзовый", "#55cabb"],
  ["Синий", "#6696f6"], ["Фиолетовый", "#ae88ed"], ["Розовый", "#e384b4"],
];
type Tool = DrawingBrush | "eraser";
type Stroke = ReturnType<typeof drawingNode>;
type Gesture = {
  id: number;
  style?: DrawingStyle;
  samples: DrawingPoint[];
  erased: Set<string>;
  faded: HTMLElement[];
  cards?: Map<string, HTMLElement>;
  previous?: { x: number; y: number };
  frame?: number;
};

function Nib({ tool, color }: { tool: Tool; color: string }) {
  const id = useId().replace(/:/g, "");
  const gloss = "url(#" + id + ")";
  const silver = "url(#" + id + "s)";
  return (
    <svg viewBox="0 0 42 100" width="42" height="100" aria-hidden="true" fill={color}>
      <defs>
        <linearGradient id={id}>
          <stop stopColor="#000" stopOpacity=".34" />
          <stop offset=".18" stopColor="#fff" stopOpacity=".08" />
          <stop offset=".32" stopColor="#fff" stopOpacity=".34" />
          <stop offset=".61" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity=".38" />
        </linearGradient>
        <linearGradient id={id + "s"}>
          <stop stopColor="#858892" /><stop offset=".24" stopColor="#fff" /><stop offset=".58" stopColor="#caccd5" />
          <stop offset=".82" stopColor="#858990" /><stop offset="1" stopColor="#bfc2cd" />
        </linearGradient>
      </defs>
      {tool === "pen" && <>
        <path d="M11 45 18 19 20 7Q21 4 22 7L24 19 31 45V100H11Z" fill="#303036" />
        <path d="M18 18 20 6Q21 3 22 6L24 18Z" fill={silver} />
        <path d="M11 44H31V100H11Z" fill={silver} />
        <path d="M11 45H31V55H11Z" />
        <path d="M11 45 18 19H24L31 45V100H11Z" fill={gloss} />
      </>}
      {tool === "crayon" && <>
        <path d="M9 33 17 12Q18 10 20 10H23Q25 10 26 12L33 33V100H9Z" />
        <path d="M9 33H33V100H9Z" fill="white" opacity=".27" />
        <path d="M9 39H33V41H9ZM9 44H33V48H9ZM9 76H33V79H9Z" fill="#292833" opacity=".6" />
        <path d="M9 33 17 12Q18 10 20 10H23Q25 10 26 12L33 33V100H9Z" fill={gloss} />
      </>}
      {tool === "marker" && <>
        <path d="M13 16 28 8V28H13Z" />
        <path d="M10 24H32L36 42V100H6V42Z" fill="#e1e2e8" />
        <path d="M6 45H36V100H6Z" />
        <path d="M10 24H32L36 42V100H6V42Z" fill={gloss} />
        <path d="M7 47H35" stroke="#262631" strokeOpacity=".33" strokeWidth="2" />
      </>}
      {tool === "brush" && <>
        <path d="M12 38C2 21 24 20 18 2Q43 21 30 38Z" />
        <path d="M12 38C2 21 24 20 18 2Q43 21 30 38Z" fill={gloss} />
        <path d="M15 35Q11 27 21 17M25 35Q30 27 24 14" stroke="#fff" strokeWidth="1.3" opacity=".3" fill="none" />
        <path d="M12 35H30L27 57H15Z" fill={silver} />
        <path d="M13 39H29M15 53H27M15 55H27" stroke="#363644" opacity=".45" />
        <path d="M15 57H27L30 100H12Z" />
        <path d="M15 57H27L30 100H12Z" fill={gloss} />
      </>}
      {tool === "eraser" && <>
        <rect x="6" y="12" width="30" height="86" rx="6" />
        <path d="M5 38H37V100H5Z" fill="#c6c7d1" />
        <path d="M5 45H37V65H5Z" fill="#565465" />
        <path d="M14 56H28" stroke="#eee" strokeWidth="3" strokeLinecap="round" />
        <rect x="6" y="12" width="30" height="86" rx="6" fill={gloss} />
      </>}
    </svg>
  );
}

export default function DrawingTools({ ink, nodes, slideId, bounds, canErase, onDraw, onErase, onExit }: {
  ink: string;
  nodes: BoardNode[];
  slideId?: string;
  bounds?: { width: number; height: number };
  canErase: (id: string) => boolean;
  onDraw: (node: Stroke) => void;
  onErase: (ids: Set<string>) => void;
  onExit: () => void;
}) {
  const flow = useReactFlow();
  const roles = useRoleColors();
  const [tool, setTool] = useState<Tool>("pen");
  const [expanded, setExpanded] = useState(false);
  const [styles, setStyles] = useState({
    pen: { color: ink, size: 2 },
    crayon: { color: "#65bf85", size: 2 },
    marker: { color: "#ae88ed", size: 2 },
    brush: { color: "#58a4e7", size: 2 },
    eraser: { color: "#ea9da8", size: 2 },
  });
  const selected = styles[tool];
  const change = (patch: Partial<typeof selected>) =>
    setStyles(all => ({ ...all, [tool]: { ...all[tool], ...patch } }));
  const gesture = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Stroke>();
  const eraserTip = useRef<HTMLDivElement>(null);
  const radius = [6, 12, 22][selected.size - 1];
  // A single pen event can contain several samples. Cache the painted
  // boxes once and reject distant strokes before looking up IDs or points.
  const drawings = useMemo(() => tool === "eraser" ? nodes.flatMap(node => {
    if (node.data.kind !== "drawing" || node.slideId !== slideId) return [];
    const { x, y } = node.position;
    return [{ node, x, y, right: x + (node.width ?? node.data.drawing.width),
      bottom: y + (node.height ?? node.data.drawing.height) }];
  }).sort((a, b) => a.x - b.x) : [], [nodes, slideId, tool]);
  function reset() {
    const current = gesture.current;
    if (current?.frame !== undefined) cancelAnimationFrame(current.frame);
    current?.faded.forEach(element => element.removeAttribute("data-erasing"));
    gesture.current = null;
  }
  useLayoutEffect(() => reset, []);

  function sample(event: PointerEvent, point: { x: number; y: number }, zoom: number, active: Gesture, canvas: HTMLElement) {
    if (active.style) {
      if (bounds) {
        const pad = strokeWidth(active.style) / 2 + 1;
        if (!active.samples.length && (point.x < 0 || point.y < 0 || point.x > bounds.width || point.y > bounds.height))
          return;
        point.x = Math.min(bounds.width - pad, Math.max(pad, point.x));
        point.y = Math.min(bounds.height - pad, Math.max(pad, point.y));
      }
      appendSample(active.samples, point, event.pointerType === "pen" ? event.pressure : 0, zoom);
      return;
    }
    const from = active.previous ?? point, pad = radius / zoom;
    const left = Math.min(from.x, point.x) - pad, right = Math.max(from.x, point.x) + pad;
    const top = Math.min(from.y, point.y) - pad, bottom = Math.max(from.y, point.y) + pad;
    for (const box of drawings) {
      if (box.x > right) break;
      if (box.right < left || box.y > bottom || box.bottom < top) continue;
      const { node } = box;
      if (active.erased.has(node.id) || !erasesStroke(node, from, point, pad) ||
          !canErase(node.id)) continue;
      active.erased.add(node.id);
      // A sweep can erase hundreds of strokes. Index the painted cards once
      // and only look again if windowing has since replaced a card.
      active.cards ??= new Map(Array.from(canvas.querySelectorAll<HTMLElement>("[data-board-card-menu]"),
        card => [card.dataset.boardCardMenu!, card] as const));
      const cached = active.cards.get(node.id);
      const element = cached?.isConnected ? cached :
        canvas.querySelector<HTMLElement>('[data-board-card-menu="' + CSS.escape(node.id) + '"]');
      if (element) {
        element.dataset.erasing = "";
        active.faded.push(element);
      }
    }
    active.previous = point;
  }
  function move(event: ReactPointerEvent<HTMLDivElement>) {
    if (eraserTip.current) {
      const area = event.currentTarget.getBoundingClientRect();
      eraserTip.current.style.transform = "translate(" + (event.clientX - area.left - radius) + "px," +
        (event.clientY - area.top - radius) + "px)";
    }
    const active = gesture.current;
    if (!active || active.id !== event.pointerId) return;
    const canvas = event.currentTarget.parentElement!;
    // Read the canvas bounds once per event, even when a pen reports
    // multiple pressure samples between two paints.
    const zoom = flow.getZoom();
    const point = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }, { snapToGrid: false });
    const previous = active.samples.at(-1);
    for (const input of event.nativeEvent.getCoalescedEvents?.() ?? []) {
      sample(input, {
        x: point.x + (input.clientX - event.clientX) / zoom,
        y: point.y + (input.clientY - event.clientY) / zoom,
      }, zoom, active, canvas);
    }
    sample(event.nativeEvent, point, zoom, active, canvas);
    if (previous === active.samples.at(-1)) return;
    if (!active.style || !active.samples.length || active.frame !== undefined) return;
    active.frame = requestAnimationFrame(() => {
      active.frame = undefined;
      if (active.style) setPreview(drawingNode(active.samples, active.style, "preview", slideId));
    });
  }
  const viewport = flow.getViewport();
  return <>
    <div className="drawing-surface nodrag nopan" data-tool={tool}
      onContextMenu={event => event.preventDefault()}
      onPointerDown={event => {
        if (gesture.current || event.button !== 0 || event.isPrimary === false) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        gesture.current = {
          id: event.pointerId,
          style: tool === "eraser" ? undefined : { brush: tool, ...selected },
          samples: [], erased: new Set(), faded: [],
        };
        move(event);
      }}
      onPointerMove={move}
      onPointerUp={event => {
        const current = gesture.current;
        if (!current || current.id !== event.pointerId) return;
        move(event);
        reset();
        setPreview(undefined);
        if (current.style && current.samples.length)
          onDraw(drawingNode(current.samples, current.style, crypto.randomUUID(), slideId));
        else if (current.erased.size) onErase(current.erased);
      }}
      onLostPointerCapture={event => {
        if (gesture.current?.id !== event.pointerId) return;
        reset();
        setPreview(undefined);
      }}
    >
      {tool === "eraser" && <div className="drawing-eraser-tip" ref={eraserTip}
        style={{ width: radius * 2, height: radius * 2 }} />}
      {preview && <div className="drawing-preview" style={{
        left: preview.position.x * viewport.zoom + viewport.x,
        top: preview.position.y * viewport.zoom + viewport.y,
        width: preview.width * viewport.zoom, height: preview.height * viewport.zoom,
      }}><DrawingStroke stroke={preview.data.drawing} /></div>}
    </div>
    <div className="drawing-tray nodrag nopan nowheel nokey">
      <div className="drawing-implements" role="toolbar" aria-label="Инструменты рисования">
        {[...drawingBrushes, "eraser" as const].map(item => (
          <button type="button" key={item} title={names[item] + " · ещё раз для настроек"}
            aria-label={names[item]} aria-pressed={tool === item} aria-expanded={tool === item && expanded}
            onClick={() => {
              if (tool === item) setExpanded(!expanded);
              else { setTool(item); setExpanded(false); }
            }}>
            <Nib tool={item} color={resolveRoleColor(styles[item].color, roles)} />
          </button>
        ))}
        <button type="button" aria-label="Завершить рисование" title="Завершить рисование · Esc" onClick={onExit}>
          <X size={15} />
        </button>
      </div>
      {expanded && <div className="drawing-options">
        <div role="group" aria-label="Толщина">
          {sizeNames.map((name, i) => <button key={name} type="button" aria-label={name} title={name}
            aria-pressed={selected.size === i + 1} onClick={() => change({ size: i + 1 })}>
            <span style={{ width: 4 + 5 * i, height: 4 + 5 * i }} />
          </button>)}
        </div>
        {tool !== "eraser" && <div role="group" aria-label="Цвет">
          {[["Основной цвет", ink], ...colors].map(([label, color]) => (
            <button type="button" key={label} aria-label={label} title={label}
              aria-pressed={color === selected.color} onClick={() => change({ color })}>
              <span style={{ backgroundColor: color }} />
            </button>
          ))}
          <ColorPicker className="drawing-custom" value={selected.color} label="Другой цвет"
            showValueInTitle={false} onChange={color => change({ color })} />
        </div>}
      </div>}
    </div>
  </>;
}
