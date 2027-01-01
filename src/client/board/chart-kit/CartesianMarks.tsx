import {
  Fragment,
  memo,
  useCallback,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  type CSSProperties,
} from "react";
import type { ChartSpec } from "../../../shared/types";
import { formatAxisNumber } from "../chart-number";
import { barRect, type Geometry, type Sample } from "./cartesian-focus";
import { denseBarPaths, denseBarThreshold } from "./dense-bars";
import { observationTicks } from "./observation-ticks";
import "./hover-bar.css";
import StackedBarMarks from "./StackedBarMarks";
import type { useChartPaint } from "./mark-paint";
import { LinePath } from "./bklit/line-path";
import { truncateTick } from "./cartesian-geometry";
import { dataLabelLayout } from "./data-label-layout";

// On crowded plots an explicit label column can still annotate local peaks.
// Choose one visible point per band across all series, then fit its caption
// around authored labels. The dense bar path and hover index stay intact.
function sparseColumnLabels(
  g: Geometry,
  width: number,
  position: ChartSpec["labelPosition"],
  reserve = dataLabelLayout(),
) {
  const spacing = g.horizontal ? 20 : 76;
  const peaks = new Map<number, {
    label: string;
    at: number;
    end: number;
    size: number;
    sign: number;
  }>();
  for (const mark of g.marks) {
    if (mark.style === "bar" && position === "inside") continue;
    const offset = mark.style === "bar" ? mark.offset + g.barWidth / 2 : 0;
    for (const point of mark.points) {
      if (
        point.value === null ||
        point.clipped ||
        !point.label ||
        point.style?.showLabel !== undefined
      )
        continue;
      const band = Math.floor((point.category * g.slot) / spacing);
      const size = Math.abs(point.endPx - point.basePx);
      if ((peaks.get(band)?.size ?? -1) >= size) continue;
      peaks.set(band, {
        label: point.label,
        at: g.center(point.category) + offset,
        end: point.endPx,
        size,
        sign: point.value < 0 ? -1 : 1,
      });
    }
  }
  return Array.from(peaks, ([band, { label, at, end, sign }]) => {
    const anchor = g.horizontal ? (sign < 0 ? "end" : "start") : "middle";
    const x = g.horizontal ? end + sign * 4 : at;
    const y = g.horizontal ? at + 3 : end + (sign < 0 ? 12 : -5);
    const room = g.horizontal
      ? Math.min(width * 0.14, sign < 0 ? x : width - x)
      : Math.min(spacing - 4, 2 * x, 2 * (width - x));
    if (room < 12) return null;
    const caption = truncateTick(label, room);
    if (!reserve(caption, x, y, anchor)) return null;
    return (
      <text key={band} className="bk-value" x={x} y={y} textAnchor={anchor}>
        {caption}
        {caption !== label && <title>{label}</title>}
      </text>
    );
  });
}

export default memo(function CartesianMarks({
  geometry: g,
  spec,
  width,
  emphasizedBars,
  paint,
}: {
  geometry: Geometry;
  spec: ChartSpec;
  width: number;
  emphasizedBars: readonly Sample[];
  paint: ReturnType<typeof useChartPaint>;
}) {
  // Index the real rectangles once. Pointer inspection touches only bars that
  // enter or leave focus, retaining their position, animation and point colors.
  const pathClip = useId();
  const bars = useRef(new WeakMap<Sample["point"], SVGGraphicsElement>());
  const register = useCallback(
    (point: Sample["point"], node: SVGGraphicsElement | null) => {
      if (node) bars.current.set(point, node);
      else bars.current.delete(point);
    },
    [],
  );
  const seriesGroups = useRef(new Map<string, SVGGElement>());
  useLayoutEffect(() => {
    const selected = emphasizedBars[0]?.mark;
    if (spec.kind === "composed" || !selected || selected.style === "bar")
      return;
    const group = seriesGroups.current.get(selected.key);
    group?.classList.add("bk-active-series");
    return () => group?.classList.remove("bk-active-series");
  }, [emphasizedBars, spec.kind, g]);
  const previous = useRef(new Set<SVGGraphicsElement>());
  useLayoutEffect(() => {
    const next = new Set<SVGGraphicsElement>();
    for (const sample of emphasizedBars) {
      const rect = bars.current.get(sample.point);
      if (rect) next.add(rect);
    }
    for (const rect of previous.current) {
      if (!next.has(rect)) rect.classList.remove("bk-active-bar");
    }
    for (const rect of next) {
      if (!previous.current.has(rect)) rect.classList.add("bk-active-bar");
    }
    previous.current = next;
  }, [emphasizedBars, g]);

  const dense = useMemo(() => denseBarPaths(g, spec), [g, spec]);
  const content = useMemo(() => {
    if (g.stacked && spec.kind === "bar")
      return (
        <StackedBarMarks
          g={g}
          spec={spec}
          width={width}
          register={register}
          paint={paint}
        />
      );
    const crop = g.cropPaths ? `url(#${pathClip})` : undefined;
    let reserve: ReturnType<typeof dataLabelLayout> | undefined;
    const separateLines =
      spec.kind === "composed" &&
      spec.surface?.mode === "auto" &&
      g.marks.some((mark) => mark.style === "bar");
    const labelRoom = g.slot >= (g.horizontal ? 13 : 20);
    const marks = g.marks.map((m) => {
      const inside = spec.labelPosition === "inside" && m.style === "bar";
      const ticks = observationTicks(g, m);
      const notches = ticks && (
        <g
          className="bk-observation-ticks"
          fill="none"
          pointerEvents="none"
          aria-hidden="true"
        >
          <path d={ticks} stroke="var(--bk-surface)" strokeWidth={2.5} />
          <path d={ticks} stroke="var(--bk-text)" strokeOpacity={0.72} />
        </g>
      );
      const path = dense?.get(m);
      if (path !== undefined)
        return (
          <g key={m.key} data-series-style="bar" data-dense-bars="">
            {path && (
              <path
                className="bk-bar"
                d={path}
                fill={m.color}
                pointerEvents="none"
              />
            )}
            {notches}
          </g>
        );
      return (
        <g
          key={m.key}
          data-series-style={m.style}
          data-dense-bars={
            m.style === "bar" && m.points.length >= denseBarThreshold
              ? ""
              : undefined
          }
          ref={(el) => {
            if (el) seriesGroups.current.set(m.key, el);
            else seriesGroups.current.delete(m.key);
          }}
        >
          {(
            m.parts ?? [
              {
                stroke: m.stroke,
                fill: m.fill,
                style: m.seriesStyle,
                color: m.color,
              },
            ]
          ).map((part, index) => {
            if (!part.stroke && !part.fill) return null;
            // The same palette can be legible on a slide but hard to distinguish
            // where the line crosses a column. Preserve authored outlines.
            const outline =
              paint.outline(part.style, part.color) ??
              (separateLines &&
              m.style === "line" &&
              part.style?.borderWidth === undefined &&
              !part.style?.borderStyle &&
              part.style?.opacity === undefined
                ? { stroke: "var(--bk-surface)", strokeWidth: 5 }
                : undefined);
            return (
              <Fragment key={index}>
                {part.fill && (
                  <path
                    d={part.fill}
                    className="bk-area-fill"
                    clipPath={crop}
                    fillOpacity={g.stacked ? 0.38 : 0.18}
                    {...paint.fill(part.style, part.color)}
                    stroke="none"
                  />
                )}
                {part.stroke && outline && (
                  <LinePath
                    className="bk-line-outline"
                    clipPath={crop}
                    d={part.stroke}
                    fill="none"
                    strokeLinejoin="round"
                    {...outline}
                  />
                )}
                {part.stroke && (
                  <LinePath
                    className="bk-line"
                    clipPath={crop}
                    d={part.stroke}
                    fill="none"
                    strokeLinejoin="round"
                    {...paint.line(part.style, part.color)}
                  />
                )}
              </Fragment>
            );
          })}
          {m.points.map((p, i) => {
            if (p.value === null || (p.clipped && m.style !== "bar"))
              return null;
            const hasLabels =
              !p.clipped &&
              p.label !== "" &&
              (p.style?.showLabel ?? spec.showLabels) &&
              (labelRoom || p.style?.showLabel === true);
            const zero = p.basePx;
            const marker =
              m.style !== "bar" &&
              (p.keepMarker ||
                m.points.length < 70 ||
                (m.points[i - 1]?.value == null &&
                  m.points[i + 1]?.value == null));
            if (m.style !== "bar" && !marker && !hasLabels) return null;
            const pos = g.center(p.category);
            const v = p.endPx;
            const start = pos + m.offset;
            const length = Math.abs(v - zero);
            const color = p.color ?? m.color;
            const text = hasLabels
              ? (p.label ?? p.display ?? formatAxisNumber(p.value, spec, m.side))
              : "";
            const dx = p.value < 0 ? -1 : 1;
            const labelX = g.horizontal
              ? inside
                ? (v + zero) / 2
                : v + dx * 4
              : m.style === "bar"
                ? start + g.barWidth / 2
                : pos;
            let labelY = g.horizontal
              ? start + g.barWidth / 2 + 3
              : inside
                ? (v + zero) / 2 + 4
                : v + (p.value < 0 ? 12 : -5);
            const anchor = g.horizontal && !inside
              ? dx < 0 ? "end" : "start"
              : "middle";
            let room = g.horizontal
              ? width * 0.14
              : p.style?.showLabel ? Math.max(g.slot, 72) : g.slot;
            if (p.label !== undefined) {
              if (inside)
                room = Math.min(room, (g.horizontal ? length : g.barWidth) - 3);
              if (anchor === "middle")
                room = Math.min(room, 2 * Math.min(labelX, width - labelX));
            }
            const caption = hasLabels ? truncateTick(text, room) : "";
            const labelLength = p.label === undefined ? text.length : caption.length;
            let drawLabel = hasLabels &&
              (!inside || length >= (g.horizontal ? labelLength * 7 : 14));
            if (drawLabel && (p.label !== undefined || (spec.kind === "composed" && g.marks.length > 1))) {
              reserve ??= dataLabelLayout();
              drawLabel = room >= 12 && reserve(caption, labelX, labelY, anchor);
              // Two axes can put different values at exactly the same height.
              // Keep the second number close to its mark, clear of the first.
              if (!drawLabel && room >= 12 && p.label === undefined && !inside) {
                for (const alternate of [labelY - dx * 13, labelY + dx * 18]) {
                  if (alternate < g.top + 9 || alternate > g.bottom) continue;
                  if (!reserve(caption, labelX, alternate, anchor)) continue;
                  labelY = alternate;
                  drawLabel = true;
                  break;
                }
              }
            }
            return (
              <Fragment key={i}>
                {m.style === "bar" ? (
                  <rect
                    className="bk-bar"
                    ref={(el) => {
                      register(p, el);
                    }}
                    style={
                      {
                        "--bk-delay": `${Math.min(180, (i * 180) / m.points.length)}ms`,
                        transformOrigin: g.horizontal
                          ? `${zero}px 0`
                          : `0 ${zero}px`,
                      } as CSSProperties
                    }
                    {...barRect(g, start, v, zero)}
                    {...paint.fill(p.style, color)}
                  />
                ) : (
                  marker && (
                    <circle
                      cx={pos}
                      cy={v}
                      r="2.5"
                      {...paint.fill(p.style, color)}
                    />
                  )
                )}
                {drawLabel && (
                  <text
                    className={inside ? "bk-inside" : "bk-value"}
                    style={
                      inside ? paint.insideLabel(p.style, color) : undefined
                    }
                    x={labelX}
                    y={labelY}
                    textAnchor={anchor}
                  >
                    {caption}
                    {p.label !== undefined && caption !== text && <title>{text}</title>}
                  </text>
                )}
              </Fragment>
            );
          })}
          {notches}
        </g>
      );
    });
    if (!labelRoom && spec.showLabels && spec.labelColumn) {
      marks.push(
        <g key="column-labels" pointerEvents="none" stroke="var(--bk-surface)">
          {sparseColumnLabels(g, width, spec.labelPosition, reserve)}
        </g>,
      );
    }
    if (!crop) return marks;
    return (
      <>
        <defs>
          <clipPath id={pathClip}>
            <rect
              x={g.left}
              y={g.top}
              width={g.right - g.left}
              height={g.bottom - g.top}
            />
          </clipPath>
        </defs>
        {marks}
      </>
    );
  }, [g, spec, width, register, paint, pathClip, dense]);

  if (!dense) return content;
  // Only the focused observation changes while scrubbing. A shorter bar
  // remains inspectable even when hidden behind a taller one of the same hue.
  return (
    <>
      {content}
      {emphasizedBars.map(
        ({ key, mark, point, color }) =>
          dense.has(mark) && (
            <rect
              key={key}
              className="bk-bar bk-active-bar"
              data-dense-bars=""
              fill={color}
              pointerEvents="none"
              {...barRect(
                g,
                g.center(point.category) + mark.offset,
                point.endPx,
                point.basePx,
              )}
            />
          ),
      )}
    </>
  );
});
