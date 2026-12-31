import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { barLabelInk } from "../chart-surface";
import {
  calendarPage,
  calendarTooltip,
  heatmapColumns,
  heatmapRows,
} from "./heatmap-calendar";
import { isPanningPointer } from "./svg-point";
import { categoryTick, labelWidth, xLabelLayout } from "./x-axis-labels";
import { formatChartDate } from "../../../shared/chart-date";
// Bklit UI's heatmap rectangle layout and column-wave entrance, adapted for
// SQL categories and signed metrics. bklit/bklit-ui@76299da (MIT).
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { formatAxisNumber } from "../chart-number";
import { plotLoadingSeries, type ChartPlotProps } from "./plot-types";
import { SkeletonMarks } from "../ChartSkeleton";
import { metricText, usePlotViewport } from "./compact-plot";
import { heatmapRectCells } from "./bklit/heatmap-rect-cells";
import ChartTooltip from "./ChartTooltip";
import { useChartPaint } from "./mark-paint";
import { unitPosition } from "./unit-position";
import { pointAppearance } from "./point-appearance";
import "./compact-plots.css";

function shorten(value: string, pixels: number) {
  const count = Math.max(1, Math.floor(pixels / 7));
  return value.length <= count ? value : value.slice(0, count - 1).replace(/[\uD800-\uDBFF]$/, "") + "…";
}

export default function MatrixPlot(props: ChartPlotProps) {
  return <Heatmap key={props.spec.heatmapLayout ?? "matrix"} {...props} />;
}

function Heatmap({
  columns,
  spec,
  series,
  colors,
  label,
  presentationBackground,
  loading,
}: ChartPlotProps) {
  const paint = useChartPaint(series, colors);
  const focusMask = useId();
  const tooltipId = useId();
  const pointerInspection = useRef(false);
  const { host, width, height } = usePlotViewport();
  const [focus, setFocus] = useState<{
    col: number;
    row: number;
    pointer: boolean;
  } | null>(null);
  const [page, setPage] = useState(0);
  const calendar = useMemo(() => {
    const mode = spec.heatmapLayout;
    if (loading || !series[0] || !mode || mode === "matrix") return;
    return calendarPage(series[0], mode, page, width, spec.calendarMonths);
  }, [series, spec.heatmapLayout, spec.calendarMonths, page, width, loading]);
  const { categories, bins, min, max, rowLabels, rows } = useMemo(() => {
    const categories = calendar?.ticks ??
      series[0]?.xCategories ?? [
        ...new Set(series.flatMap((item) => item.data.map(([x]) => String(x)))),
      ];
    const lookup = series.map(
      (item) => new Map(item.data.map(([x], i) => [String(x), i])),
    );
    const values = series.flatMap((item) =>
      item.data.flatMap(([, value]) => (value === null ? [] : [value])),
    );
    const rows = calendar?.rows ?? series.length;
    const bins = categories.map((x, col) =>
      Array.from({ length: rows }, (_, row) => {
        const source = calendar ? 0 : row;
        const date = calendar?.dateAt(col, row);
        const index = lookup[source].get(date ?? x) ?? -1;
        return {
          source,
          date,
          index,
          value: series[source].data[index]?.[1] ?? undefined,
        };
      }),
    );
    return {
      categories,
      bins,
      rows,
      rowLabels: calendar?.rowLabels ?? series.map((item) => item.name),
      min: values.length ? Math.min(...values) : undefined,
      max: values.length ? Math.max(...values) : undefined,
    };
  }, [series, calendar]);
  const hasScale = spec.legend && min !== undefined && max !== undefined;
  const scaleHeight = hasScale ? 24 : 0;
  const showX = !calendar && spec.showXAxis !== false;
  const showY = calendar ? !calendar.monthly : spec.showYAxis !== false;
  const xTitle = showX && spec.xLabel?.trim();
  const yTitle = showY && !calendar && spec.yLabel?.trim();
  const titleFor = (col: number) =>
    series[0]?.categoryLabels?.[categories[col]] ?? categories[col];
  const ticks = useMemo(
    () =>
      calendar?.ticks ??
      categories.map((key) =>
        formatChartDate(
          series[0]?.categoryLabels?.[key] ?? key,
          spec.categoryDateFormat,
        ),
      ),
    [categories, series, spec.categoryDateFormat, calendar],
  );
  const xLabels = useMemo(
    () => xLabelLayout(spec, width, height - scaleHeight, ticks),
    [spec, width, height, scaleHeight, ticks],
  );
  const labelSpace = showY
    ? Math.min(labelWidth(rowLabels, true), 172, width * 0.28)
    : 0;
  const startX = Math.max(
    labelSpace + (yTitle ? 16 : 0) + (showY ? 8 : 2),
    showX ? xLabels.leftInset : 0,
  );
  const quarters = calendar?.quarters;
  const startY = quarters ? 28 : calendar ? 48 : 3;
  const bottom =
    scaleHeight +
    (showX ? 21 + xLabels.extraHeight : 0) +
    (xTitle ? 15 : 0) +
    3;
  const gridWidth = Math.max(
    1,
    width - startX - Math.max(2, showX ? xLabels.rightInset : 0),
  );
  const gridHeight = Math.max(1, height - startY - bottom);
  const groups = calendar?.groups ?? 1;
  const grid = useMemo(
    () => heatmapColumns(gridWidth, categories.length, groups),
    [gridWidth, categories.length, groups],
  );
  const xStep = grid.step;
  const vertical = useMemo(
    () => heatmapRows(gridHeight, rows, quarters),
    [gridHeight, rows, quarters],
  );
  const yStep = vertical.step;
  const gap = Math.min(
    5,
    Math.max(2, Math.min(xStep, yStep) * 0.1),
    xStep / 6,
    yStep / 6,
  );
  const radius = Math.min(7, xStep * 0.16, yStep * 0.16);
  const valueSize = Math.min(
    17,
    Math.max(11, Math.floor(Math.min(xStep, yStep) * 0.38)),
  );
  const cells = useMemo(
    () =>
      heatmapRectCells({
        data: bins,
        bins: (column) => column,
        count: (bin) => bin.value,
        binWidth: xStep,
        binHeight: yStep,
        gap,
        xScale: (column) => startX + grid.left(column) + gap / 2,
        yScale: (row) => startY + vertical.top(row) - gap / 2,
      }),
    [bins, grid, vertical, xStep, yStep, gap, startX, startY],
  );
  const svgCells = useMemo(
    () =>
      cells.map((column, col) => (
        <g
          key={calendar ? col : categories[col]}
          className="matrix-column"
          style={{
            animationDelay: `${(col / Math.max(1, categories.length - 1)) * 480}ms`,
          }}
        >
          {column.map((cell) => {
            const { source, date, index } = cell.bin;
            if (calendar && !date) return null;
            const item = series[source];
            const value = cell.count;
            const intensity =
              value === undefined || min === undefined || max === undefined
                ? 0
                : max === min
                  ? 0.8
                  : 0.2 + 0.8 * unitPosition(value, min, max);
            const { style, color } = pointAppearance(
              item,
              index,
              colors[source],
            );
            const label = item.displayData?.[index]?.label;
            const text =
              value !== undefined && (style?.showLabel ?? spec.showLabels)
                ? label === undefined
                  ? metricText(item, index, spec)
                  : shorten(label, cell.width - 6)
                : "";
            const opacity = intensity * (style?.opacity ?? 1);
            const showDay =
              date &&
              spec.showDayNumbers !== false &&
              cell.height >= 12 &&
              cell.width >= 13;
            const fontSize = Math.min(
              valueSize,
              Math.floor(
                (cell.width - Math.min(6, cell.width * 0.16)) /
                  (Math.max(1, text.length) * 0.66),
              ),
              Math.floor(cell.height - (showDay ? 18 : 3)),
            );
            const showValue = !!text && fontSize >= 10 && (text !== "…" || label === text);
            const middle = cell.y + cell.height / 2;
            const ink =
              (showValue || showDay) && value !== undefined
                ? barLabelInk(color, opacity, presentationBackground)
                : "var(--bk-muted, currentColor)";
            return (
              <g key={cell.row} data-date={date}>
                <rect
                  x={cell.x}
                  y={cell.y}
                  width={cell.width}
                  height={cell.height}
                  rx={radius}
                  {...(value === undefined
                    ? date
                      ? { fill: "currentColor" }
                      : {
                          fill: "none",
                          stroke: "currentColor",
                          strokeOpacity: 0.25,
                          strokeWidth: Math.min(1, cell.width / 4),
                        }
                    : paint.fill(style, color))}
                  fillOpacity={date && value === undefined ? 0.055 : opacity}
                />
                {showDay && (
                  <text
                    className="matrix-day"
                    fill={ink}
                    x={cell.x + cell.width / 2}
                    y={middle - (showValue ? fontSize / 2 + 2 : 0)}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={
                      showValue
                        ? 10
                        : Math.min(
                            valueSize,
                            Math.floor(cell.width * 0.66),
                            Math.floor(cell.height * 0.8),
                          )
                    }
                    opacity={showValue ? 0.83 : 1}
                  >
                    {Number(date.slice(8))}
                  </text>
                )}
                {showValue && (
                  <text
                    className="matrix-value"
                    x={cell.x + cell.width / 2}
                    y={middle + (showDay ? 7 : 0)}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fill={ink}
                    fontSize={fontSize}
                  >
                    {text}
                    {label !== undefined && label !== text && <title>{label}</title>}
                  </text>
                )}
              </g>
            );
          })}
        </g>
      )),
    [
      cells,
      categories,
      colors,
      paint,
      max,
      min,
      series,
      spec,
      calendar,
      radius,
      valueSize,
      presentationBackground,
    ],
  );
  useEffect(() => {
    if (loading) setFocus(null);
  }, [loading]);
  const selected = !loading && focus ? cells[focus.col]?.[focus.row] : null;
  const active = calendar && !selected?.bin.date ? null : selected;
  const item = active && series[active.bin.source];
  function turnPage(next: number) {
    setFocus(null);
    pointerInspection.current = false;
    setPage(next);
  }
  const xLabelStride =
    spec.xLabelStep ?? Math.max(1, Math.ceil(xLabels.spacing / xStep));
  const yLabelStride = Math.max(1, Math.ceil(15 / yStep));
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    if (calendar && (event.key === "PageUp" || event.key === "PageDown")) {
      event.preventDefault();
      event.stopPropagation();
      turnPage(
        Math.max(
          0,
          Math.min(
            calendar.pages - 1,
            calendar.index + (event.key === "PageUp" ? -1 : 1),
          ),
        ),
      );
      return;
    }
    const first = calendar?.position(0) ?? { col: 0, row: 0 };
    const origin = active && focus ? focus : first;
    let { col, row } = origin;
    switch (event.key) {
      case "ArrowLeft":
        col--;
        break;
      case "ArrowRight":
        col++;
        break;
      case "ArrowUp":
        row--;
        break;
      case "ArrowDown":
        row++;
        break;
      case "Home":
        col = 0;
        break;
      case "End":
        col = categories.length - 1;
        break;
      case "Escape":
        setFocus(null);
        event.stopPropagation();
        return;
      default:
        return;
    }
    pointerInspection.current = false;
    event.preventDefault();
    event.stopPropagation();
    if (calendar) {
      const index =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? calendar.length - 1
            : calendar.ordinal(col, row, origin.col, origin.row);
      setFocus({ pointer: false, ...calendar.position(index) });
    } else {
      setFocus({
        pointer: false,
        col: Math.max(0, Math.min(categories.length - 1, col)),
        row: Math.max(0, Math.min(rows - 1, row)),
      });
    }
  };
  return (
    <div
      ref={host}
      className="matrix-plot"
      data-pointer={focus?.pointer || undefined}
    >
      {calendar && (
        <div
          className="matrix-periods nodrag nopan"
          style={{ gap: grid.gutter }}
          aria-live="polite"
        >
          {calendar.titles.map((title, i) => (
            <div className="matrix-period" key={i}>
              <strong title={title}>{title}</strong>
              {i === calendar.titles.length - 1 && calendar.pages > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Предыдущий период"
                    data-shortcut="PageUp"
                    disabled={!calendar.index}
                    onClick={() => turnPage(calendar.index - 1)}
                  >
                    <CaretLeft size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label="Следующий период"
                    data-shortcut="PageDown"
                    disabled={calendar.index + 1 >= calendar.pages}
                    onClick={() => turnPage(calendar.index + 1)}
                  >
                    <CaretRight size={14} />
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {width > 0 && height > 0 && (
        <svg
          role="img"
          aria-roledescription="Тепловая карта"
          aria-label={label}
          aria-describedby={active ? tooltipId : undefined}
          tabIndex={0}
          width="100%"
          height="100%"
          viewBox={`0 0 ${width} ${height}`}
          onKeyDown={onKeyDown}
          onFocus={() =>
            setFocus(
              (previous) =>
                previous ?? {
                  ...(calendar?.position(0) ?? { col: 0, row: 0 }),
                  pointer: false,
                },
            )
          }
          onBlur={() => {
            pointerInspection.current = false;
            setFocus(null);
          }}
          onPointerDown={() => {
            pointerInspection.current = true;
          }}
          onPointerLeave={() => {
            if (pointerInspection.current) setFocus(null);
            pointerInspection.current = false;
          }}
          onPointerMove={(event) => {
            if (isPanningPointer(event.buttons)) {
              if (focus) setFocus(null);
              return;
            }
            pointerInspection.current = true;
            const rect = event.currentTarget.getBoundingClientRect();
            const col = grid.columnAt(
              ((event.clientX - rect.left) / rect.width) * width - startX,
            );
            const row = vertical.rowAt(
              ((event.clientY - rect.top) / rect.height) * height - startY,
            );
            if (
              col >= 0 &&
              row >= 0 &&
              col < categories.length &&
              row < rows &&
              (!calendar || cells[col][row].bin.date)
            )
              setFocus((previous) =>
                previous?.col === col &&
                previous.row === row &&
                previous.pointer
                  ? previous
                  : { col, row, pointer: true },
              );
            else setFocus(null);
          }}
        >
          {paint.defs}
          {active && (
            <defs>
              <mask
                id={focusMask}
                maskUnits="userSpaceOnUse"
                x={0}
                y={0}
                width={width}
                height={height}
                style={{ maskType: "alpha" }}
              >
                <rect
                  width={width}
                  height={height}
                  fill="white"
                  fillOpacity={0.68}
                />
                <rect
                  x={active.x}
                  y={active.y}
                  width={active.width}
                  height={active.height}
                  fill="white"
                />
              </mask>
            </defs>
          )}
          {loading ? (
            <SkeletonMarks
              spec={spec}
              series={plotLoadingSeries(series, colors)}
              count={categories.length}
              x={startX}
              y={startY}
              width={xStep * categories.length}
              height={yStep * series.length}
              gap={gap}
            />
          ) : (
            <g mask={active ? `url(#${focusMask})` : undefined}>{svgCells}</g>
          )}
          {showY &&
            rowLabels.map(
              (name, row) =>
                row % yLabelStride === 0 && (
                  <text
                    key={row}
                    x={startX - 8}
                    y={startY + (row + 0.5) * yStep}
                    textAnchor="end"
                    dominantBaseline="central"
                    className="matrix-tick"
                  >
                    {shorten(name, labelSpace)}
                  </text>
                ),
            )}
          {calendar &&
            (quarters ?? [{ row: 0, titles: [] }]).map(({ row, titles }) => {
              const top = startY + vertical.top(row);
              return (
                <g key={row}>
                  {vertical.heading >= 11 &&
                    titles.map((title, i) => (
                      <text
                        key={title}
                        className="matrix-month"
                        x={startX + grid.left(i * 7) + gap / 2}
                        y={top - (vertical.showWeekdays ? 23 : 5)}
                        fontSize={Math.min(13, vertical.heading - 2)}
                      >
                        {xStep < 11 ? title.slice(0, 3) : title}
                      </text>
                    ))}
                  {(!quarters || vertical.showWeekdays) &&
                    ticks.map((label, col) => {
                      if (
                        calendar.monthly
                          ? xStep < 9
                          : col % Math.ceil(42 / xStep) ||
                            (xStep < 33 && col === ticks.length - 1)
                      )
                        return null;
                      return (
                        <text
                          key={col}
                          x={startX + grid.left(col) + xStep / 2}
                          y={top - 6}
                          textAnchor="middle"
                          className="matrix-tick"
                        >
                          {calendar.monthly && xStep < 17 ? label[0] : label}
                        </text>
                      );
                    })}
                </g>
              );
            })}
          {showX &&
            categories.map(
              (category, col) =>
                col % xLabelStride === 0 && (
                  <text
                    key={category}
                    {...xLabels.position(
                      startX + (col + 0.5) * xStep,
                      startY + rows * yStep - 1,
                    )}
                    className="matrix-tick"
                  >
                    {categoryTick(
                      titleFor(col),
                      ticks[col],
                      spec,
                      xLabels.tickWidth(xStep * xLabelStride),
                    )}
                  </text>
                ),
            )}
          {xTitle && (
            <text
              x={startX + gridWidth / 2}
              y={height - scaleHeight - 4}
              textAnchor="middle"
              className="matrix-tick"
            >
              {shorten(xTitle, gridWidth)}
            </text>
          )}
          {yTitle && (
            <text
              transform={`translate(12,${startY + gridHeight / 2}) rotate(-90)`}
              textAnchor="middle"
              className="matrix-tick"
            >
              {shorten(yTitle, gridHeight)}
            </text>
          )}
          {active && (
            <g
              style={{ transform: `translate(${active.x}px, ${active.y}px)` }}
              className="matrix-focus"
              pointerEvents="none"
              fill="none"
            >
              <rect
                width={active.width}
                height={active.height}
                rx={radius}
                stroke={presentationBackground ?? "var(--board-bg, #202124)"}
                strokeWidth={3.5}
              />
              <rect
                width={active.width}
                height={active.height}
                rx={radius}
                stroke="currentColor"
                strokeWidth={1.6}
              />
            </g>
          )}
        </svg>
      )}
      {hasScale && (
        <div className="matrix-scale" aria-label="Шкала интенсивности">
          <span>{formatAxisNumber(min!, spec, "left", columns)}</span>
          {min !== max && (
            <>
              <i
                aria-hidden="true"
                style={{ color: colors.length === 1 ? colors[0] : undefined }}
              />
              <span>{formatAxisNumber(max!, spec, "left", columns)}</span>
            </>
          )}
        </div>
      )}
      {active && item && (
        <ChartTooltip
          id={tooltipId}
          motion={focus?.pointer}
          x={active.x + active.width / 2}
          y={active.y + active.height / 2}
          width={width}
          height={height}
          title={
            active.bin.date
              ? calendarTooltip(active.bin.date)
              : active.bin.index >= 0
                ? (item.displayData?.[active.bin.index]?.x ??
                  titleFor(active.column))
                : titleFor(active.column)
          }
          rows={[
            {
              key: item.colorKey ?? String(active.row),
              name: item.caption ?? item.name,
              value: metricText(item, active.bin.index, spec),
              color:
                active.count === undefined
                  ? (item.seriesStyle?.color ?? colors[active.bin.source])
                  : pointAppearance(
                      item,
                      active.bin.index,
                      colors[active.bin.source],
                    ).color,
              active: true,
            },
          ]}
        />
      )}
    </div>
  );
}
