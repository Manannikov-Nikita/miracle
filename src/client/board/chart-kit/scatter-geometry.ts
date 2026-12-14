import { axisMagnitude, numericAxis } from "./numeric-axis";
import { xLabelLayout } from "./x-axis-labels";
import type { ChartPlotProps } from "./plot-types";
import { formatAxisNumber, resolvedChartFormat } from "../chart-number";
import { pointAppearance, hasChartLabels } from "./point-appearance";
import type { ChartMarkStyle, ChartSpec } from "../../../shared/types";

export function scatterTick(
  value: number,
  spec: ChartSpec,
  axis: "x" | "left",
  columns: ChartPlotProps["columns"],
) {
  const format = resolvedChartFormat(spec, axis, columns);
  if (
    !spec.axisSettings?.[axis] &&
    format === "auto" &&
    value !== 0 &&
    (Math.abs(value) < 1e-6 || Math.abs(value) >= 1e12)
  ) {
    return value.toExponential(1).replace(".0e", "e").replace("e+", "e");
  }
  return formatAxisNumber(value, spec, axis, columns);
}

export type ScatterDatum = {
  key: string;
  x: number;
  y: number;
  cx: number;
  cy: number;
  color: string;
  style?: ChartMarkStyle;
  series: number;
  index: number;
};
export const scatterRadius = 5;
const hitRadius = 14;
const tile = (value: number) => Math.floor(value / hitRadius);
const tileKey = (col: number, row: number) => `${col},${row}`;

export function scatterGeometry(
  { spec, series, colors }: Pick<ChartPlotProps, "spec" | "series" | "colors">,
  width: number,
  height: number,
) {
  const showX = spec.showXAxis !== false,
    showY = spec.showYAxis !== false;
  const xLabels = xLabelLayout(spec, width, height);
  const left = Math.max(
    showY ? Math.min(70, width * 0.25) : 8,
    xLabels.leftInset,
  );
  const right = Math.max(left + 1, width - (showX ? 19 : 8));
  const manual = [spec.axisSettings?.left, spec.axisSettings?.x].some(
    (cfg) =>
      cfg?.min !== undefined ||
      cfg?.max !== undefined ||
      cfg?.step !== undefined,
  );
  const top =
    (manual ? 14 : 0) + (hasChartLabels(series, spec.showLabels) ? 21 : 10);
  const bottom = Math.max(
    top + 1,
    height - (showX ? 32 : 10) - xLabels.extraHeight,
  );
  let xmin = 0,
    xmax = 0,
    ymin = 0,
    ymax = 0;
  const allPoints: ScatterDatum[] = [];
  for (const [s, item] of series.entries()) {
    for (const [i, [x, y]] of item.data.entries()) {
      if (
        typeof x !== "number" ||
        y === null ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      )
        continue;
      xmin = Math.min(xmin, x);
      xmax = Math.max(xmax, x);
      ymin = Math.min(ymin, y);
      ymax = Math.max(ymax, y);
      allPoints.push({
        key: `${item.colorKey ?? s}:${i}`,
        x,
        y,
        cx: 0,
        cy: 0,
        ...pointAppearance(item, i, colors[s]),
        series: s,
        index: i,
      });
    }
  }
  function project(
    min: number,
    max: number,
    pixels: [number, number],
    count: number,
    key: "x" | "left",
  ) {
    const settings = spec.axisSettings?.[key];
    const unit = axisMagnitude(min, max, settings);
    const empty =
      min === 0 &&
      max === 0 &&
      settings?.min === undefined &&
      settings?.max === undefined;
    const scale = numericAxis(
      empty ? -1 : min / unit,
      empty ? 1 : max / unit,
      pixels,
      count,
      settings,
      unit,
    );
    return {
      at: scale.scale,
      ticks: scale.ticks,
      outside: (value: number) => scale.outside(value / unit),
      automaticStep: scale.automaticStep,
    };
  }
  const xAxis = project(
    xmin,
    xmax,
    [left, right],
    Math.max(2, Math.min(8, Math.floor((right - left) / 75))),
    "x",
  );
  const yAxis = project(
    ymin,
    ymax,
    [bottom, top],
    Math.max(2, Math.min(7, Math.floor((bottom - top) / 36))),
    "left",
  );
  const points = allPoints.filter(
    (p) => !xAxis.outside(p.x) && !yAxis.outside(p.y),
  );
  const index = new Map<string, ScatterDatum>();
  const tiles = new Map<string, ScatterDatum[]>();
  const bands = Array.from({ length: 12 }, (): ScatterDatum[] => []);
  for (const point of points) {
    point.cx = xAxis.at(point.x);
    point.cy = yAxis.at(point.y);
    index.set(point.key, point);
    const key = tileKey(tile(point.cx), tile(point.cy));
    const cell = tiles.get(key);
    if (cell) cell.push(point);
    else tiles.set(key, [point]);
    const band = Math.max(
      0,
      Math.min(
        bands.length - 1,
        Math.floor(((point.cx - left) / (right - left)) * bands.length),
      ),
    );
    bands[band].push(point);
  }
  const order = [...points].sort(
    (a, b) =>
      a.x - b.x || a.y - b.y || a.series - b.series || a.index - b.index,
  );
  const ranks = new Map(order.map((p, i) => [p.key, i]));
  function hit(x: number, y: number) {
    if (
      x < left - hitRadius ||
      x > right + hitRadius ||
      y < top - hitRadius ||
      y > bottom + hitRadius
    )
      return null;
    let nearest: ScatterDatum | null = null,
      best = hitRadius * hitRadius;
    const col = tile(x),
      row = tile(y);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) {
        const items = tiles.get(tileKey(col + dx, row + dy));
        if (!items) continue;
        for (const p of items) {
          const dist = (p.cx - x) ** 2 + (p.cy - y) ** 2;
          if (dist <= best) {
            best = dist;
            nearest = p;
          }
        }
      }
    return nearest;
  }
  return {
    points,
    clipped: points.length !== allPoints.length,
    automaticStep: xAxis.automaticStep || yAxis.automaticStep,
    bands,
    index,
    order,
    ranks,
    hit,
    xAxis,
    yAxis,
    left,
    right,
    top,
    bottom,
    showX,
    showY,
    xLabels,
  };
}
