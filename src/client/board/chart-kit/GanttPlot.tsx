import { useId, useMemo, useRef, useState } from "react";
import ChartSkeleton from "../ChartSkeleton";
import { truncateTick } from "./cartesian-geometry";
import ChartTooltip from "./ChartTooltip";
import { usePlotViewport } from "./compact-plot";
import { ganttAxis, ganttTimeline } from "./gantt-geometry";
import { useChartPaint } from "./mark-paint";
import { plotLoadingSeries, type ChartPlotProps } from "./plot-types";
import { pointAppearance } from "./point-appearance";
import { isPanningPointer, svgLocalPoint } from "./svg-point";
import "./gantt.css";

type Row = ReturnType<typeof ganttTimeline>["rows"][number];
type Selection = { row: Row; x?: number };

function dates({ point }: Row) {
  return point.startLabel === point.endLabel
    ? point.startLabel
    : `${point.startLabel} – ${point.endLabel}`;
}

function progress(value: number) {
  return `${Number(value.toFixed(2)).toLocaleString("ru-RU")}%`;
}

function GanttChart({ spec, label, colors, series, columns, presentationBackground }: ChartPlotProps) {
  const { host, width, height } = usePlotViewport();
  const scroll = useRef<HTMLDivElement>(null);
  const tooltipId = useId();
  const [offset, setOffset] = useState(0);
  const [selection, select] = useState<Selection | null>(null);
  const paint = useChartPaint(series, colors, presentationBackground);
  const { rows, start, end, calendar } = useMemo(() => ganttTimeline(series), [series]);
  const taskWidth = useMemo(() => rows.reduce(
    (max, { point }) => Math.max(max, point.task.length * 7 + 18), 60,
  ), [rows]);
  const header = spec.showXAxis === false ? 0 : 24;
  const viewport = Math.max(1, height - header);
  const pitch = Math.max(26, Math.floor(viewport / Math.max(1, rows.length)));
  const total = Math.max(viewport, rows.length * pitch);
  const overflow = total > viewport;
  const left = spec.showYAxis === false ? 10 : Math.min(taskWidth, width * 0.32, 215);
  const right = Math.max(left + 1, width - (overflow ? 20 : 10));
  const { scale, ticks } = useMemo(
    () => ganttAxis(start, end, left, right, spec.categoryDateFormat, calendar),
    [start, end, left, right, spec.categoryDateFormat, calendar],
  );
  const today = Date.now();
  const now = today >= start && today < end ? scale(today) : undefined;
  // Large schedules only mount the visible tasks and a little overscan.
  const top = Math.min(offset, total - viewport);
  const first = Math.max(0, Math.floor(top / pitch) - 2);
  const last = Math.ceil((top + viewport) / pitch) + 2;
  const current = selection ? rows.indexOf(selection.row) : -1;
  const active = rows[current];
  const anchor = (current + 0.5) * pitch - top;
  const inspect = active && anchor >= 0 && anchor <= viewport;
  const taskTitle = columns.find((col) => col.id === spec.x)?.name;
  const captionTitle = columns.find((col) => col.id === spec.labelColumn)?.name;

  function focus(index: number) {
    const target = Math.min(rows.length - 1, Math.max(0, index));
    if (!rows[target]) return;
    const frame = scroll.current;
    if (frame) {
      frame.scrollTop = Math.max((target + 1) * pitch - viewport, Math.min(target * pitch, frame.scrollTop));
      setOffset(frame.scrollTop);
    }
    select({ row: rows[target] });
  }

  return (
    <div className="bk-gantt" ref={host}>
      {header > 0 && (
        <div className="bk-gantt-axis" style={{ height: header }} aria-hidden="true">
          {spec.showYAxis !== false && (
            <strong style={{ maxWidth: Math.max(0, left - 12) }}>{taskTitle}</strong>
          )}
          {ticks.map(({ x, label, center }) => label && (
            <span key={x} style={{ left: center }}>{label}</span>
          ))}
        </div>
      )}
      <div
        ref={scroll}
        className={`bk-gantt-scroll nokey${overflow ? " nowheel" : ""}`}
        onScroll={(event) => {
          setOffset(event.currentTarget.scrollTop);
          if (selection?.x !== undefined) select(null);
        }}
      >
        <svg
          width="100%"
          height={total}
          role="img"
          aria-roledescription="Диаграмма Ганта"
          aria-label={`${label} · Задач: ${rows.length}`}
          aria-describedby={inspect ? tooltipId : undefined}
          tabIndex={0}
          onFocus={() => { if (!selection) focus(Math.ceil(top / pitch)); }}
          onBlur={() => select(null)}
          onPointerMove={(event) => {
            if (isPanningPointer(event.buttons)) return;
            const pos = svgLocalPoint(event.currentTarget, event.clientX, event.clientY, width, total);
            if (!pos) return;
            const row = rows[Math.floor(pos.y / pitch)];
            select(row ? { row, x: pos.x } : null);
          }}
          onPointerLeave={() => { if (selection?.x !== undefined) select(null); }}
          onKeyDown={(event) => {
            const page = Math.max(1, Math.floor(viewport / pitch));
            const targets: Record<string, number> = {
              ArrowDown: current + 1,
              ArrowUp: current - 1,
              PageDown: current + page,
              PageUp: current - page,
              Home: 0,
              End: rows.length - 1,
            };
            if (event.key === "Escape") select(null);
            else if (Object.hasOwn(targets, event.key)) focus(targets[event.key]);
            else return;
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          {paint.defs}
          {spec.showGrid !== false && (
            <g stroke="var(--bk-grid)" strokeDasharray="3 4" className="bk-gantt-grid">
              {ticks.map(({ x }) => <line key={x} x1={x} x2={x} y2={total} />)}
            </g>
          )}
          {now !== undefined && (
            <g className="bk-gantt-today" stroke="#ed745f">
              <title>Сегодня</title>
              <line x1={now} x2={now} y2={total} />
              <circle cx={now} cy={top + 3} r={2.25} fill="#ed745f" />
            </g>
          )}
          <g className="bk-gantt-bars">
            {rows.slice(first, last).map((row, i) => {
              const { point, item, group, index } = row;
              const { style, color } = pointAppearance(item, index, colors[group]);
              const fill = paint.fill(style, color);
              const x = scale(point.start);
              const w = Math.max(2, scale(point.end) - x);
              const h = Math.min(22, Math.floor(pitch * 0.6));
              const milestone = point.start === point.end;
              const fraction = (point.progress ?? 100) / 100;
              const caption = spec.labelColumn ? point.label :
                point.progress === undefined ? dates(row) : progress(point.progress);
              const spaceBefore = x - left - 8;
              const spaceAfter = right - x - w - 8;
              // Keep text on just one side of the progress boundary so that
              // the same foreground contrasts with the entire background.
              const overFill = fraction >= 0.5;
              const spaceInside = w * Math.max(fraction, 1 - fraction) - 12;
              const inside = !milestone && spec.labelPosition !== "outside" &&
                spaceInside >= Math.min((caption?.length ?? 0) * 7, Math.max(spaceBefore, spaceAfter));
              const before = !inside && spaceBefore > spaceAfter;
              const labelWidth = inside ? spaceInside : Math.max(spaceBefore, spaceAfter);
              const center = x + w * (overFill ? fraction : 1 + fraction) / 2;
              const labelX = inside ? center : before ? x - 8 : x + w + 8;
              return (
                <g
                  key={point.order}
                  transform={`translate(0 ${(first + i + 0.5) * pitch})`}
                  className="bk-gantt-row"
                >
                  {active === row && (
                    <rect width="100%" y={-pitch / 2} height={pitch} rx={4} fill="currentColor" opacity={0.06} />
                  )}
                  {spec.showYAxis !== false && left > 22 && (
                    <text x={2} fill="var(--bk-text)" dominantBaseline="central">
                      {truncateTick(point.task, left - 16)}
                    </text>
                  )}
                  {milestone ? (
                    <path className="bk-gantt-milestone" d={`M${x},-7l7,7 -7,7 -7,-7Z`} {...fill} />
                  ) : (
                    <>
                      <rect
                        x={x} y={-h / 2} width={w} height={h} rx={4}
                        {...fill} fillOpacity={(fill.fillOpacity ?? 1) * (fraction < 1 ? 0.3 : 1)}
                      />
                      {fraction > 0 && fraction < 1 && (
                        <rect
                          className="bk-gantt-progress"
                          x={x} y={-h / 2} width={w * fraction} height={h} rx={4}
                          fill={fill.fill} fillOpacity={fill.fillOpacity}
                        />
                      )}
                    </>
                  )}
                  {caption && (style?.showLabel ?? spec.showLabels) && labelWidth > 13 && (
                    <text
                      className="bk-gantt-caption bk-value"
                      x={labelX}
                      dominantBaseline="central"
                      textAnchor={inside ? "middle" : before ? "end" : "start"}
                      {...(inside && overFill
                        ? paint.insideLabel(style, color)
                        : { fill: "var(--bk-text)" })}
                    >
                      {truncateTick(caption, labelWidth)}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      {inspect && (
        <ChartTooltip
          id={tooltipId}
          width={width}
          height={height}
          x={selection?.x ?? scale((active.point.start + active.point.end) / 2)}
          y={header + anchor}
          motion={selection?.x !== undefined}
          title={active.point.task}
          rows={[
            { key: "dates", name: spec.series ? active.item.caption ?? active.item.name : "", value: dates(active) },
            ...(active.point.progress !== undefined
              ? [{ key: "progress", name: "Прогресс", value: progress(active.point.progress) }]
              : []),
            ...(active.point.label
              ? [{ key: "caption", name: captionTitle ?? "", value: active.point.label }]
              : []),
          ].map((entry) => ({
            ...entry,
            color: pointAppearance(active.item, active.index, colors[active.group]).color,
          }))}
        />
      )}
    </div>
  );
}

export default function GanttPlot(props: ChartPlotProps) {
  if (props.loading)
    return <ChartSkeleton spec={props.spec} series={plotLoadingSeries(props.series, props.colors)} />;
  return <GanttChart {...props} />;
}
