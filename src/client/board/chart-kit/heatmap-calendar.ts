import type { ChartSeriesItem } from "../model";

const day = 86_400_000;
const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
const monthLabel = new Intl.DateTimeFormat("ru", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});
const monthName = new Intl.DateTimeFormat("ru", {
  timeZone: "UTC",
  month: "long",
});
const fullDate = new Intl.DateTimeFormat("ru", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "long",
  year: "numeric",
});

function monday(date: number) {
  return date - ((new Date(date).getUTCDay() + 6) % 7) * day;
}

function shortDate(ms: number, year = false) {
  const d = new Date(ms).toISOString();
  return (
    d.slice(8, 10) + "." + d.slice(5, 7) + (year ? "." + d.slice(0, 4) : "")
  );
}

export const calendarTooltip = (date: string) =>
  fullDate.format(new Date(date));

// Keep the gutters between months out of the hit area, including at board zoom.
export function heatmapColumns(width: number, columns: number, groups = 1) {
  const gutter = groups > 1 ? Math.min(24, width * 0.03) : 0;
  const step = (width - (groups - 1) * gutter) / Math.max(1, columns);
  const groupWidth = step * 7;
  return {
    step,
    gutter,
    left: (col: number) => col * step + Math.floor(col / 7) * gutter,
    columnAt(x: number) {
      if (!gutter) return Math.floor(x / step);
      const group = Math.floor(x / (groupWidth + gutter));
      const local = x - group * (groupWidth + gutter);
      return local >= groupWidth ? -1 : group * 7 + Math.floor(local / step);
    },
  };
}

// A quarter can occupy five or six weeks. Use the same cell height in all
// quarters and exclude their headings and gaps from pointer inspection.
export function heatmapRows(
  height: number,
  rows: number,
  quarters?: readonly { row: number; weeks: number }[],
  thumbnail = false,
) {
  const count = quarters?.length ?? 0;
  const available = height / Math.max(1, count);
  const showWeekdays = !thumbnail && available >= 112;
  const heading = thumbnail
    ? 0
    : Math.min(available * 0.4, showWeekdays ? 37 : 19);
  const gutter = Math.min(12, available * (thumbnail ? 0.12 : 0.07));
  const step =
    (height - count * heading - Math.max(count - 1, 0) * gutter) /
    Math.max(1, rows);
  const starts = quarters?.flatMap(({ row, weeks }, i) =>
    Array.from(
      { length: weeks },
      (_, w) => (row + w) * step + heading + i * (heading + gutter),
    ),
  );
  return {
    step,
    heading,
    showWeekdays,
    top: (row: number) => starts?.[row] ?? row * step,
    rowAt: (y: number) =>
      starts
        ? starts.findIndex((top) => y >= top && y < top + step)
        : Math.floor(y / step),
  };
}

// chartSeries supplies ISO UTC days. Each page uses the same intensity scale,
// including months with no measurements between two populated months.
export function calendarPage(
  series: ChartSeriesItem,
  layout: "week" | "month" | "year",
  page: number,
  width: number,
  calendarMonths: 1 | 2 | 3 = 1,
) {
  const first = Date.parse(String(series.data[0]?.[0]));
  const last = Date.parse(String(series.data.at(-1)?.[0]));
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first) return;
  const yearly = layout === "year";
  const monthly = layout !== "week";
  const firstMonth = new Date(first);
  firstMonth.setUTCDate(1);
  if (yearly) firstMonth.setUTCMonth(0);
  const end = new Date(last);
  const weeks = (monday(last) - monday(first)) / (7 * day) + 1;
  const capacity = Math.max(1, Math.floor((width - 38) / 16));
  const months =
    (end.getUTCFullYear() - firstMonth.getUTCFullYear()) * 12 +
    end.getUTCMonth() -
    firstMonth.getUTCMonth() +
    1;
  const visible = yearly ? 12 : monthly ? Math.min(months, calendarMonths) : 1;
  const groups = yearly ? 3 : visible;
  // Slide by one month so the last page also has a full set of months.
  const pages = yearly
    ? Math.ceil(months / 12)
    : monthly
      ? months - visible + 1
      : Math.ceil(weeks / capacity);
  const index = Math.min(Math.max(0, page), pages - 1);
  const monthAt = (i: number) =>
    new Date(firstMonth).setUTCMonth(
      firstMonth.getUTCMonth() + (yearly ? 12 * index : index) + i,
    );
  const start = monthly
    ? monthAt(0)
    : monday(first) + index * capacity * 7 * day;
  const finish = monthly
    ? monthAt(visible) - day
    : Math.min(start + capacity * 7 * day - day, monday(last) + 6 * day);
  const length = (finish - start) / day + 1;
  const panels = Array.from({ length: visible }, (_, i) => {
    const from = monthly ? monthAt(i) : start;
    const until = monthly ? monthAt(i + 1) : finish + day;
    const month = (yearly ? monthName : monthLabel).format(from);
    return {
      first: (from - start) / day,
      end: (until - start) / day,
      origin: (monday(from) - start) / day,
      rows: Math.ceil((until - monday(from)) / (7 * day)),
      title: monthly
        ? month[0].toUpperCase() + month.slice(1)
        : shortDate(start, true) + " – " + shortDate(finish, true),
    };
  });
  const cols = monthly ? 7 * groups : length / 7;
  let rows = 0;
  const bands = Array.from({ length: visible / groups }, (_, i) => {
    const months = panels.slice(i * groups, (i + 1) * groups);
    const weeks = monthly ? Math.max(...months.map((p) => p.rows)) : 7;
    const row = rows;
    rows += weeks;
    return { row, weeks, titles: months.map((p) => p.title) };
  });
  const bandOfRow = bands.flatMap(
    (band, i) => Array(band.weeks).fill(i) as number[],
  );
  const ticks = monthly
    ? bands[0].titles.flatMap(() => weekdays)
    : Array.from({ length: cols }, (_, i) => shortDate(start + i * 7 * day));
  function position(n: number) {
    const ordinal = Math.max(0, Math.min(length - 1, n));
    const panel = panels.findIndex((p) => ordinal < p.end);
    const i = ordinal - panels[panel].origin;
    const week = Math.floor(i / 7),
      weekday = i % 7;
    return monthly
      ? {
          col: (panel % groups) * 7 + weekday,
          row: bands[Math.floor(panel / groups)].row + week,
        }
      : { col: week, row: weekday };
  }
  // Use the focused month as the origin when an arrow crosses a week boundary.
  function ordinal(col: number, row: number, fromCol = col, fromRow = row) {
    if (!monthly) return col * 7 + row;
    const band = bandOfRow[fromRow];
    const group = Math.floor(fromCol / 7);
    const panel = panels[band * groups + group];
    return panel.origin + (row - bands[band].row) * 7 + col - group * 7;
  }
  function dateAt(col: number, row: number) {
    const panel =
      panels[monthly ? bandOfRow[row] * groups + Math.floor(col / 7) : 0];
    const n = ordinal(col, row);
    if (n < panel.first || n >= panel.end) return;
    return new Date(start + n * day).toISOString().slice(0, 10);
  }
  return {
    monthly,
    groups,
    quarters: yearly ? bands : undefined,
    index,
    pages,
    rows,
    cols,
    ticks,
    position,
    ordinal,
    dateAt,
    length,
    rowLabels: monthly ? [] : weekdays,
    titles: yearly
      ? [String(new Date(start).getUTCFullYear())]
      : bands[0].titles,
  };
}
