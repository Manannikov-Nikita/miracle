import { isPanningPointer } from "./svg-point";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { chartMetricName, metricAxis } from "../../../shared/chart-appearance";
import { formatAxisNumber } from "../chart-number";
import AxisNotice from "./AxisNotice";
import { labelStride } from "./numeric-axis";
import ChartTooltip from "./ChartTooltip";
import CartesianFocus from "./CartesianFocus";
import {
  focusColumns,
  pointerFocus,
  keyboardFocus,
  type PlotFocus,
  type Sample,
} from "./cartesian-focus";
import CartesianMarks from "./CartesianMarks";
import { cartesianGeometry, truncateTick } from "./cartesian-geometry";
import { plotLoadingSeries, type ChartPlotProps } from "./plot-types";
import { useChartPaint } from "./mark-paint";
import { SkeletonMarks } from "../ChartSkeleton";

const noSamples: Sample[] = [];
const fallbackSize = { width: 460, height: 240 };

export default function CartesianPlot(props: ChartPlotProps) {
  const host = useRef<HTMLDivElement>(null);
  const [keyboard, setKeyboard] = useState(false);
  // Static rendering has no layout effect. In a browser wait for the real
  // dimensions to avoid computing large series twice on the first frame.
  const [size, setSize] = useState<typeof fallbackSize | null>(
    typeof document === "undefined" ? fallbackSize : null,
  );
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const measure = (width: number, height: number) => {
      if (width && height)
        setSize((prev) =>
          prev?.width === width && prev.height === height
            ? prev
            : { width, height },
        );
    };
    // Hidden canvases without layout keep the fallback until ResizeObserver runs.
    measure(
      el.clientWidth || fallbackSize.width,
      el.clientHeight || fallbackSize.height,
    );
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        measure(
          Math.round(entry.contentRect.width),
          Math.round(entry.contentRect.height),
        );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="bk-cartesian"
      ref={host}
      data-horizontal={
        props.spec.kind === "bar" && props.spec.orientation === "horizontal"
      }
      data-keyboard={keyboard || undefined}
    >
      {size && (
        <CartesianContent
          props={props}
          size={size}
          keyboard={keyboard}
          setKeyboard={setKeyboard}
        />
      )}
    </div>
  );
}

function CartesianContent({
  props,
  size,
  keyboard,
  setKeyboard,
}: {
  props: ChartPlotProps;
  size: { width: number; height: number };
  keyboard: boolean;
  setKeyboard: (value: boolean) => void;
}) {
  const { spec, label, columns, loading } = props;
  const [focus, setFocus] = useState<PlotFocus | null>(null);
  const clip = useId();
  const tooltipId = useId();
  const paint = useChartPaint(
    props.series,
    props.colors,
    props.presentationBackground,
  );
  const g = useMemo(
    () => cartesianGeometry(props, size.width, size.height),
    [props.spec, props.series, props.colors, columns, size],
  );
  const number = (v: number) => formatAxisNumber(v, spec, "left", columns);
  const tickLabel = (full: string, pixels: number) => {
    const text = truncateTick(full, pixels);
    return text === full ? (
      full
    ) : (
      <>
        {text}
        <title>{full}</title>
      </>
    );
  };
  const primaryStride = g.horizontal
    ? (spec.xLabelStep ??
      labelStride(g.ticks, g.right - g.left, g.xLabels.spacing))
    : labelStride(g.ticks, g.bottom - g.top, 16);
  const secondaryStride = labelStride(g.secondary.ticks, g.bottom - g.top, 16);
  const categoryStride = g.horizontal
    ? Math.max(1, Math.ceil(22 / g.slot))
    : (spec.xLabelStep ?? Math.max(1, Math.ceil(g.xLabels.spacing / g.slot)));
  const tickBaseline = g.bottom + g.bottomGutter;
  // Most charts on a board are never inspected. Build the hit index on demand
  // and reuse it until the data or its geometry changes.
  const focusIndex = useMemo(() => {
    let index: ReturnType<typeof focusColumns> | undefined;
    return () => (index ??= focusColumns(g));
  }, [g]);
  useEffect(() => {
    if (loading) setFocus(null);
  }, [loading]);
  const active =
    !loading && focus && focus.category < g.categories.length ? focus : null;
  const samples = active ? focusIndex()[active.category] : noSamples;
  const selected = active ? (samples[active.sample] ?? samples[0]) : undefined;
  const shared = spec.kind === "composed";
  const highlighted = useMemo(() => {
    if (shared)
      return samples.filter(
        (sample) => sample.point.value !== null && !sample.point.clipped,
      );
    return selected && selected.point.value !== null && !selected.point.clipped
      ? [selected]
      : noSamples;
  }, [shared, samples, selected]);
  // Keep comparisons anchored above the category even when the pointer crosses
  // another series within the same column.
  const anchor =
    shared && active && highlighted.length
      ? {
          x: g.center(active.category),
          y: Math.min(...highlighted.map((s) => s.y)),
        }
      : selected;
  const tooltipRows = useMemo(() => {
    const row = (sample: Sample) => ({
      key: sample.key,
      name: sample.mark.name,
      color: sample.color,
      value:
        sample.point.tooltip ??
        sample.point.display ??
        (sample.point.value === null
          ? "—"
          : formatAxisNumber(sample.point.value, spec, sample.mark.side)),
      active: sample === selected,
    });
    return {
      length: samples.length,
      visible(capacity: number) {
        // A category can contain thousands of observations. Format only the
        // rows that fit, always reserving a place for the focused observation.
        const shown = samples.slice(0, capacity);
        if (selected && !shown.includes(selected))
          shown[shown.length - 1] = selected;
        return shown.map(row);
      },
    };
  }, [samples, selected, spec]);
  const { width, height } = size;
  const categoryTitle = columns.find((c) => c.id === spec.x)?.name;
  const metricTitle = (side: "left" | "right") =>
    spec.countRows
      ? "Количество строк"
      : spec.y
          .filter((id) => metricAxis(spec, id) === side)
          .map((id) => chartMetricName(spec, id) ?? columns.find((c) => c.id === id)?.name)
          .filter(Boolean)
          .join(", ");
  const nameX = g.horizontal ? metricTitle("left") : categoryTitle;
  const nameY = g.horizontal ? categoryTitle : metricTitle("left");
  return (
    <>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        aria-describedby={active ? tooltipId : undefined}
        aria-roledescription="график"
        tabIndex={0}
        onFocus={() => {
          if (!focus) {
            setKeyboard(true);
            setFocus(keyboardFocus("Home", g, focusIndex(), null));
          }
        }}
        onBlur={() => setFocus(null)}
        onPointerLeave={() => setFocus(null)}
        onPointerMove={(event) => {
          if (isPanningPointer(event.buttons)) {
            if (focus) setFocus(null);
            return;
          }
          const rect = event.currentTarget.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const x = ((event.clientX - rect.left) * width) / rect.width;
          const y = ((event.clientY - rect.top) * height) / rect.height;
          setKeyboard(false);
          const next = pointerFocus(g, focusIndex(), x, y);
          setFocus((prev) =>
            prev?.category === next?.category && prev?.sample === next?.sample
              ? prev
              : next,
          );
        }}
        onKeyDown={(event) => {
          if (
            ![
              "Home",
              "End",
              "Escape",
              "ArrowRight",
              "ArrowLeft",
              "ArrowDown",
              "ArrowUp",
            ].includes(event.key)
          )
            return;
          event.preventDefault();
          event.stopPropagation();
          setKeyboard(true);
          setFocus((prev) => keyboardFocus(event.key, g, focusIndex(), prev));
        }}
      >
        {!loading && paint.defs}
        {!loading && (
          <AxisNotice
            clipped={g.clipped}
            automaticStep={g.automaticStep}
            width={width}
          />
        )}
        {!loading && (
          <defs>
            <clipPath id={clip}>
              <rect className="bk-reveal" width={width} height={height} />
            </clipPath>
          </defs>
        )}
        {g.primaryAssigned &&
          g.ticks.map((t, i) => (
            <g key={t}>
              {spec.showGrid !== false && (
                <line
                  className="bk-grid"
                  x1={g.horizontal ? g.scale(t) : g.left}
                  x2={g.horizontal ? g.scale(t) : g.right}
                  y1={g.horizontal ? g.top : g.scale(t)}
                  y2={g.horizontal ? g.bottom : g.scale(t)}
                />
              )}
              {(g.horizontal ? g.showX : g.showY) &&
                i % primaryStride === 0 && (
                  <text
                    {...(g.horizontal
                      ? g.xLabels.position(g.scale(t), tickBaseline)
                      : {
                          x: g.left - 5,
                          y: g.scale(t) + 3,
                          textAnchor: "end",
                        })}
                  >
                    {tickLabel(
                      number(t),
                      g.horizontal
                        ? g.xLabels.angle
                          ? g.xLabels.maxWidth
                          : 56
                        : g.left - 10,
                    )}
                  </text>
                )}
            </g>
          ))}
        {g.secondary.ticks.map((t, i) =>
          g.showRightY || (!g.primaryAssigned && spec.showGrid !== false) ? (
            <g key={t}>
              {!g.primaryAssigned && spec.showGrid !== false && (
                <line
                  className="bk-grid"
                  x1={g.left}
                  x2={g.right}
                  y1={g.secondary.scale(t)}
                  y2={g.secondary.scale(t)}
                />
              )}
              {g.showRightY && i % secondaryStride === 0 && (
                <text
                  className="bk-right-tick"
                  x={g.right + 5}
                  y={g.secondary.scale(t) + 3}
                  textAnchor="start"
                >
                  {tickLabel(
                    formatAxisNumber(t, spec, "right", columns),
                    width - g.right - 10,
                  )}
                </text>
              )}
            </g>
          ) : null,
        )}
        {g.showRightY && width >= 210 && (
          <text
            className="bk-axis-name"
            transform={`translate(${width - 8} ${(g.top + g.bottom) / 2}) rotate(90)`}
            textAnchor="middle"
          >
            {truncateTick(metricTitle("right"), g.bottom - g.top)}
          </text>
        )}
        {(g.horizontal ? g.showY : g.showX) &&
          Array.from(
            { length: Math.ceil(g.categories.length / categoryStride) },
            (_, tick) => {
              const i = tick * categoryStride;
              const available = g.horizontal
                ? g.axisLeft - 18
                : g.xLabels.tickWidth(g.slot * categoryStride);
              return (
                <text
                  key={i}
                  className="bk-category-tick"
                  data-inspected={i === active?.category || undefined}
                  {...(g.horizontal
                    ? {
                        x: g.axisLeft - 5,
                        y: g.center(i) + 3,
                        textAnchor: "end",
                      }
                    : g.xLabels.position(g.center(i), tickBaseline))}
                >
                  {g.categoryLabel(i, available)}
                  <title>{g.categories[i]}</title>
                </text>
              );
            },
          )}
        {g.showX && height >= 100 && (
          <text
            className="bk-axis-name"
            x={(g.left + g.right) / 2}
            y={height - 3}
            textAnchor="middle"
          >
            {truncateTick(nameX || "", g.right - g.left)}
          </text>
        )}
        {g.showY && width >= 210 && (
          <text
            className="bk-axis-name"
            transform={`translate(10 ${(g.top + g.bottom) / 2}) rotate(-90)`}
            textAnchor="middle"
          >
            {truncateTick(nameY || "", g.bottom - g.top)}
          </text>
        )}
        {loading ? (
          <SkeletonMarks
            x={g.left}
            y={g.top}
            width={g.right - g.left}
            height={g.bottom - g.top}
            count={g.categories.length}
            spec={spec}
            series={plotLoadingSeries(props.series, props.colors)}
            gridRows={
              spec.kind === "line" && spec.showGrid !== false
                ? g.ticks.map((t) => (g.scale(t) - g.top) / (g.bottom - g.top))
                : undefined
            }
            baseline={
              g.horizontal
                ? (g.zero - g.left) / (g.right - g.left)
                : (g.zero - g.top) / (g.bottom - g.top)
            }
          />
        ) : (
          <g
            className="bk-marks"
            data-dimmed={highlighted.length > 0}
            data-keyboard={keyboard || undefined}
            clipPath={`url(#${clip})`}
          >
            <CartesianMarks
              geometry={g}
              spec={spec}
              width={width}
              emphasizedBars={highlighted}
              paint={paint}
            />
          </g>
        )}
        {active && (
          <CartesianFocus
            g={g}
            category={active.category}
            shared={shared}
            highlighted={highlighted}
            paint={paint}
            width={width}
            height={height}
          />
        )}
      </svg>
      {active && (
        <ChartTooltip
          id={tooltipId}
          motion={!keyboard}
          x={anchor?.x ?? (g.horizontal ? g.zero : g.center(active.category))}
          y={anchor?.y ?? (g.horizontal ? g.center(active.category) : g.zero)}
          width={width}
          height={height}
          title={g.categories[active.category]}
          rows={tooltipRows}
        />
      )}
    </>
  );
}
