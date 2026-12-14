import { dateValue } from "./date-values.js";

export const CHART_DATE_FORMATS = [
  "DD.MM",
  "DD.MM.YY",
  "DD.MM.YYYY",
  "YYYY-MM-DD",
  "D MMM",
  "D MMM YYYY",
  "MM.YY",
  "MM.YYYY",
  "YYYY-MM",
  "MMM",
  "MMM YYYY",
  "YYYY",
  "HH:mm",
  "DD.MM HH:mm",
] as const;
export type ChartDateFormat = (typeof CHART_DATE_FORMATS)[number];

const months = [
  "янв",
  "фев",
  "мар",
  "апр",
  "май",
  "июн",
  "июл",
  "авг",
  "сен",
  "окт",
  "ноя",
  "дек",
];

/** Only shorten the displayed caption. Keep the precision of monthly buckets. */
export function formatChartDate(
  value: string,
  format: ChartDateFormat | undefined,
): string {
  if (!format) return value;
  const text = value.trim();
  const monthly = /^\d{4}-\d{2}$/.test(text);
  const ns = dateValue(monthly ? text + "-01" : text);
  if (ns === undefined) return value;
  // BigInt division truncates toward zero. Floor pre-epoch fractions to
  // avoid rounding 23:59:59.999999999 up to the next UTC day.
  const ms = (ns < 0n ? ns - 999_999n : ns) / 1_000_000n;
  const date = new Date(Number(ms));
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = date.getUTCDate();
  const shortDate = monthly
    ? month
    : String(day).padStart(2, "0") + "." + month;
  const name = months[date.getUTCMonth()];
  const time = text.includes(":") ? date.toISOString().slice(11, 16) : "";
  switch (format) {
    case "DD.MM":
      return shortDate;
    case "DD.MM.YY":
      return shortDate + "." + year.slice(-2);
    case "DD.MM.YYYY":
      return shortDate + "." + year;
    case "YYYY-MM-DD":
      return monthly ? text : date.toISOString().slice(0, 10);
    case "D MMM":
    case "D MMM YYYY": {
      const label = monthly
        ? name
        : day + " " + (name === "май" ? "мая" : name);
      return format === "D MMM" ? label : label + " " + year;
    }
    case "MM.YY":
      return month + "." + year.slice(-2);
    case "MM.YYYY":
      return month + "." + year;
    case "YYYY-MM":
      return year + "-" + month;
    case "MMM":
      return name;
    case "MMM YYYY":
      return name + " " + year;
    case "YYYY":
      return year;
    case "HH:mm":
      return time || value;
    case "DD.MM HH:mm":
      return time ? shortDate + " " + time : shortDate;
  }
}
