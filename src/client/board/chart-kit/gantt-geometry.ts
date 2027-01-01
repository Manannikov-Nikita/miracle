import { scaleLinear, scaleUtc } from "d3-scale";
import { formatChartDate, type ChartDateFormat } from "../../../shared/chart-date";
import type { ChartSeriesItem } from "../model";

const day = 86_400_000;

/** A group determines paint, never the row's position. Keep the source
 * index for conditional styles, including when several tasks share a name. */
export function ganttTimeline(series: ChartSeriesItem[]) {
  let start = Infinity;
  let end = -Infinity;
  let calendar = true;
  const rows = series.flatMap((item, group) =>
    (item.gantt ?? []).map((point, index) => {
      start = Math.min(start, point.start);
      end = Math.max(end, point.end);
      if (point.start % day || point.end % day || point.start === point.end)
        calendar = false;
      return { item, group, point, index };
    }),
  );
  rows.sort((a, b) => a.point.order - b.point.order);
  if (!rows.length) return { rows, start: 0, end: day, calendar };
  // Give coincident milestones a useful, centred time window.
  if (start === end) {
    start -= day / 2;
    end += day / 2;
  }
  return { rows, start, end, calendar };
}

function tickLabel(time: Date, interval: number, format?: ChartDateFormat) {
  const iso = time.toISOString();
  if (format) return formatChartDate(iso, format);
  if (interval < 1_000) return iso.slice(11, 23);
  if (interval < 60_000) return iso.slice(11, 19);
  if (interval < day)
    return formatChartDate(iso, interval < day / 4 ? "HH:mm" : "D MMM HH:mm");
  if (interval < 28 * day) return formatChartDate(iso, "D MMM");
  return formatChartDate(iso, interval < 365 * day ? "MMM YYYY" : "YYYY");
}

/** UTC calendar boundaries keep weeks/months aligned even at DST changes.
 * Grid lines may be denser than captions, particularly with a long format. */
export function ganttAxis(
  start: number,
  end: number,
  left: number,
  right: number,
  format?: ChartDateFormat,
  calendar = false,
) {
  const width = Math.max(1, right - left);
  // Date objects lose sub-millisecond precision. Use them only for ticks.
  const scale = scaleLinear().domain([start, end]).range([left, right]);
  const count = Math.max(2, Math.floor(width / 48));
  const dates = scaleUtc()
    .domain([start, end])
    .ticks(calendar ? Math.min(count, (end - start) / day) : count)
    .filter((date) => +date >= start);
  if (!dates.length) dates.push(new Date(start));
  const step = dates.length > 1 ? +dates[1] - +dates[0] : end - start;
  let previousEnd = left - 12;
  let previousLabel = "";
  const ticks = dates.map((date) => {
    const x = scale(date);
    const text = tickLabel(date, step, format);
    const size = text.length * 6.4;
    // At daily resolution the label names the cell between two midnights.
    // The last midnight is an exclusive boundary, not another task day.
    const anchor = calendar && step === day ? scale(+date + day / 2) : x;
    const from = Math.max(left, Math.min(right - size, anchor - size / 2));
    const visible = (!calendar || +date < end) &&
      text !== previousLabel && size <= width && from >= previousEnd + 10;
    if (visible) {
      previousEnd = from + size;
      previousLabel = text;
    }
    return { x, label: visible ? text : "", center: from + size / 2 };
  });
  return { scale, ticks };
}
