import {
  Component,
  memo,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  chartSeriesColor,
  composedMetricStyle,
} from "../../shared/chart-appearance";
import { ErrorBox } from "../components/UI";
import {
  paddingCss,
  paddingSides,
  type BoardPadding,
} from "../../shared/board-padding";
import ChartSkeleton from "./ChartSkeleton";
import {
  BoardChartFillContext,
  BoardChartOverviewContext,
} from "./board-chart-overview";
import ChartThumbnail from "./chart-kit/ChartThumbnail";
import { bindLegendScroll } from "./chart-kit/legend-scroll";
import { visibleStackData } from "./chart-kit/cartesian-stacks";
import ScatterPlot from "./chart-kit/ScatterPlot";
import { useAppearance } from "../appearance";
import { useRoleColors } from "../colors/role-colors";
import { resolveChartColors } from "../../shared/board-role-colors";
import { BoardActions } from "./board-actions";
import {
  boardSurface,
  chartSurfaceColors,
  chartSurfacePadding,
  resolveChartSurface,
} from "./chart-surface";
import CartesianPlot from "./chart-kit/CartesianPlot";
import MatrixPlot from "./chart-kit/MatrixPlot";
import HistogramPlot from "./chart-kit/HistogramPlot";
import GanttPlot from "./chart-kit/GanttPlot";
import TrendPlot from "./chart-kit/TrendPlot";
import { useChartPaint } from "./chart-kit/mark-paint";
import type { ChartPlotProps } from "./chart-kit/plot-types";
import type { ChartKind, ChartMarkStyle } from "../../shared/types";
import "./chart-kit/charts.css";

type Props = Omit<ChartPlotProps, "colors"> & { presentation?: boolean };

function StyledKey({
  style,
  color,
  line,
}: {
  style: ChartMarkStyle;
  color: string;
  line: boolean;
}) {
  const series = useMemo(
    () => [{ name: "", data: [], seriesStyle: style }],
    [style],
  );
  const colors = useMemo(() => [color], [color]);
  const paint = useChartPaint(series, colors);
  const outline = line && paint.outline(style, color, 2);
  return (
    <svg aria-hidden="true" width="20" height="12" style={{ flex: "none" }}>
      {paint.defs}
      {line ? (
        <>
          {outline && <path d="M1 6H19" {...outline} />}
          <path d="M1 6H19" {...paint.line(style, color, 2)} />
        </>
      ) : (
        <rect
          x="3"
          y="2"
          width="14"
          height="8"
          rx="2"
          {...paint.fill(style, color)}
        />
      )}
    </svg>
  );
}

const plots = {
  bar: CartesianPlot,
  line: CartesianPlot,
  area: CartesianPlot,
  composed: CartesianPlot,
  heatmap: MatrixPlot,
  histogram: HistogramPlot,
  gantt: GanttPlot,
  sparkline: TrendPlot,
  scatter: ScatterPlot,
} satisfies Record<ChartKind, (props: ChartPlotProps) => ReactNode>;

type PlotBoundaryProps = {
  children: ReactNode;
  reset: Props;
  overview: boolean;
};

class PlotBoundary extends Component<PlotBoundaryProps, { error?: Error }> {
  state: { error?: Error } = {};
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prev: Readonly<PlotBoundaryProps>) {
    const next = this.props.reset;
    if (
      this.state.error &&
      (prev.reset.spec !== next.spec ||
        prev.reset.series !== next.series ||
        prev.overview !== this.props.overview)
    )
      this.setState({ error: undefined });
  }
  render() {
    if (this.state.error && this.props.reset.loading)
      return this.props.overview ? null : (
        <ChartSkeleton spec={this.props.reset.spec} />
      );
    return this.state.error ? (
      <ErrorBox
        className="board-error nowheel"
        title="Не удалось отобразить график."
        error={this.state.error}
        actions={
          <button
            type="button"
            onClick={() => this.setState({ error: undefined })}
          >
            Повторить
          </button>
        }
      />
    ) : (
      this.props.children
    );
  }
}

// A small legend still fits after the 640×365 board zoom breakpoint. Check
// the smallest scaled card, not the current DOM size, to avoid resize loops.
function fitsScaledLegend(
  entries: readonly { caption: string }[],
  side: boolean,
  padding: BoardPadding = 6,
) {
  const { top, right, bottom, left } = paddingSides(padding);
  const width = 640 / 1.3 - left - right;
  const height = 365 / 1.3 - top - bottom;
  // Allow for a styled key, padding and gaps, and one em per character.
  const keyWidth = (caption: string) => 40 + caption.length * 11;
  if (side)
    return (
      entries.length * 26 - 4 <= height &&
      entries.every(({ caption }) => keyWidth(caption) <= width - 224)
    );
  return (
    entries.reduce((sum, { caption }) => sum + keyWidth(caption), 0) <= width
  );
}

function ChartKitPlot({ overview, presentation, ...props }: Props & { overview: boolean }) {
  const { series } = props;
  const roles = useRoleColors();
  const spec = useMemo(() => resolveChartColors(props.spec, roles), [props.spec, roles]);
  const { canvasBackground, presentation: onSlide } = useContext(BoardActions);
  const animate = spec.animate ?? !(presentation ?? onSlide);
  const presentationBackground = props.presentationBackground ?? canvasBackground;
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const entries = useMemo(
    () =>
      series.map((item, index) => ({
        item,
        caption: item.caption ?? item.name,
        // A histogram counts occurrences. It must not inherit hidden metrics
        // from the original chart even when both share the same color key.
        key:
          spec.kind === "histogram"
            ? `histogram:${item.colorKey ?? index}`
            : (item.colorKey ?? String(index)),
        color: chartSeriesColor(spec, item, index),
      })),
    [series, spec],
  );
  const showLegend =
    spec.legend &&
    ((spec.kind !== "histogram" && spec.kind !== "gantt") || Boolean(spec.series)) &&
    entries.some(({ caption }) => caption);
  useEffect(() => {
    if (props.loading) return;
    setHidden((previous) => {
      if (!previous.size) return previous;
      const remaining = new Set(
        entries
          .filter((entry) => previous.has(entry.key))
          .map((entry) => entry.key),
      );
      return remaining.size === previous.size ? previous : remaining;
    });
  }, [entries, props.loading]);
  const data = useMemo(() => {
    const visible = showLegend
      ? entries.filter((entry) => !hidden.has(entry.key))
      : entries;
    return {
      ...visibleStackData(
        visible.map((entry) => entry.item),
        spec,
      ),
      colors: visible.map((entry) => entry.color),
    };
  }, [entries, hidden, showLegend, spec]);
  const previewedSeries = useRef<typeof data.series | null>(null);
  useEffect(() => {
    if (overview) previewedSeries.current = data.series;
    else if (previewedSeries.current !== data.series)
      previewedSeries.current = null;
  }, [overview, data.series]);
  const theme = useAppearance();
  const fill = useMemo(
    () =>
      spec.surface
        ? resolveChartSurface(
            spec,
            entries.map(({ color, item }) => ({
              color,
              opacity: item.seriesStyle?.opacity,
            })),
            presentationBackground,
            props.gradientEnd,
            theme,
          ).fill
        : undefined,
    [entries, spec, presentationBackground, props.gradientEnd, theme],
  );
  const surface = fill ?? presentationBackground;
  const padding = chartSurfacePadding(spec.surface, fill);
  const setCardFill = useContext(BoardChartFillContext);
  const autoFill = spec.surface?.mode === "auto" ? fill : undefined;
  useLayoutEffect(() => {
    if (!setCardFill || !autoFill) return;
    setCardFill(autoFill);
    return () => setCardFill(undefined);
  }, [setCardFill, autoFill]);
  const ink = surface ? chartSurfaceColors(surface) : undefined;
  const position = spec.legendPosition ?? "top";
  const expandLegend = showLegend && spec.legendPriority !== false;
  const legend = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!legend.current) return;
    const horizontal = !expandLegend && (position === "top" || position === "bottom");
    return bindLegendScroll(legend.current, horizontal);
  }, [showLegend, overview, expandLegend, position, entries]);
  const expandCategories =
    spec.kind === "bar" &&
    spec.orientation === "horizontal" &&
    spec.showYAxis !== false &&
    spec.categoryLabelPriority !== false;
  const keepLabelSize = useMemo(() => {
    if (overview) return false;
    const side = position === "left" || position === "right";
    if (expandLegend && !fitsScaledLegend(entries, side, padding)) return true;
    // The compact 98px axis has 80px for twelve 6.4px characters.
    return (
      expandCategories &&
      entries.some(({ item }) =>
        item.data.some(([x], index) => {
          const label =
            item.displayData?.[index]?.x ??
            item.categoryLabels?.[String(x)] ??
            String(x);
          return label.length > 12;
        }),
      )
    );
  }, [overview, position, expandLegend, entries, padding, expandCategories]);
  const Plot = overview ? ChartThumbnail : plots[spec.kind];
  return (
    <div
      className="board-chart bk-chart"
      data-kind={spec.kind}
      data-animate={animate}
      data-detail={overview ? "thumbnail" : undefined}
      data-zoom-restored={
        (!overview &&
          !props.loading &&
          previewedSeries.current === data.series) ||
        undefined
      }
      data-legend-position={showLegend && !overview ? position : undefined}
      data-fit-labels={keepLabelSize || undefined}
      style={
        {
          "--bk-text": ink?.text ?? "var(--board-text, #eeeff0)",
          "--bk-muted": ink?.muted ?? "var(--board-muted, #a9adb1)",
          "--bk-grid": ink?.grid ?? "var(--board-border, #3b3e43)",
          "--bk-surface": surface ?? "var(--board-surface, #27292d)",
          backgroundColor: setCardFill ? undefined : fill,
          padding: padding === undefined ? undefined : paddingCss(padding),
          borderRadius:
            fill && !setCardFill ? (spec.surface?.radius ?? 8) : undefined,
        } as CSSProperties
      }
    >
      {showLegend && !overview && (
        <div
          ref={legend}
          className="bk-legend nowheel nodrag nopan nokey"
          role="group"
          aria-label="Легенда"
          data-align={spec.legendAlign ?? "center"}
          data-priority={expandLegend ? "legend" : "plot"}
        >
          {entries.map(({ item, key, color, caption }) => (
            <button
              type="button"
              key={key}
              title={caption}
              aria-pressed={!hidden.has(key)}
              onClick={() =>
                setHidden((prev) => {
                  const next = new Set(prev);
                  if (next.has(key)) next.delete(key);
                  else next.add(key);
                  return next;
                })
              }
            >
              {item.seriesStyle ? (
                <StyledKey
                  style={item.seriesStyle}
                  color={color}
                  line={
                    spec.kind === "line" ||
                    spec.kind === "sparkline" ||
                    (spec.kind === "composed" &&
                      composedMetricStyle(spec, item.metricId ?? spec.y[0]) ===
                        "line")
                  }
                />
              ) : (
                <span className="bk-key" style={{ background: color }} />
              )}
              <span>{caption}</span>
            </button>
          ))}
        </div>
      )}
      <div className="bk-plot">
        {props.loading && !entries.length ? (
          overview ? null : (
            <ChartSkeleton
              spec={spec}
              count={series[0]?.xCategories?.length ?? series[0]?.data.length}
            />
          )
        ) : data.series.length ||
          (spec.kind === "histogram" && !entries.length) ? (
          <Plot
            key={spec.kind}
            {...props}
            presentationBackground={surface ?? boardSurface(theme)}
            spec={data.spec}
            series={data.series}
            colors={data.colors}
          />
        ) : (
          <div className="bk-no-series" role="status">
            {spec.kind === "gantt" && !entries.length
              ? "Нет задач с датами начала и окончания."
              : overview
                ? "Все ряды скрыты"
                : "Все ряды скрыты. Выберите ряд в легенде."}
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(function BoardChartPlot(props: Props) {
  const overview = useContext(BoardChartOverviewContext);
  return (
    <PlotBoundary reset={props} overview={overview}>
      <ChartKitPlot {...props} overview={overview} />
    </PlotBoundary>
  );
});
