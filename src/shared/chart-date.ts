import { dateValue } from "./date-values.js";

export const CHART_DATE_FORMATS = [
  "DD.MM",
  "DD.MM.YY",
  "DD.MM.YYYY",
  "YYYY-MM-DD",
  "D",
  "D MMM",
  "D MMM YYYY",
  "D MMMM",
  "D MMMM YYYY",
  "MMM D",
  "MMMM D",
  "MM.YY",
  "MM.YYYY",
  "YYYY-MM",
  "MMM",
  "MMM YYYY",
  "MMMM",
  "MMMM YYYY",
  "YYYY",
  "HH:mm",
  "DD.MM HH:mm",
  "D MMM HH:mm",
] as const;
export type ChartDateFormat = (typeof CHART_DATE_FORMATS)[number];

const months = [
  ["янв", "январь", "января"],
  ["фев", "февраль", "февраля"],
  ["мар", "март", "марта"],
  ["апр", "апрель", "апреля"],
  ["май", "май", "мая"],
  ["июн", "июнь", "июня"],
  ["июл", "июль", "июля"],
  ["авг", "август", "августа"],
  ["сен", "сентябрь", "сентября"],
  ["окт", "октябрь", "октября"],
  ["ноя", "ноябрь", "ноября"],
  ["дек", "декабрь", "декабря"],
] as const;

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
  const [name, full, genitive] = months[date.getUTCMonth()];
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
    case "D":
      return monthly ? text : String(day);
    case "D MMM":
    case "D MMM HH:mm":
    case "D MMM YYYY": {
      const label = monthly
        ? name
        : day + " " + (name === "май" ? "мая" : name);
      if (format === "D MMM YYYY") return label + " " + year;
      return format === "D MMM HH:mm" && time ? label + " " + time : label;
    }
    case "D MMMM":
    case "D MMMM YYYY": {
      const label = monthly ? full : day + " " + genitive;
      return format === "D MMMM" ? label : label + " " + year;
    }
    case "MMM D":
      return monthly ? name : name + " " + day;
    case "MMMM D":
      return monthly ? full : full + " " + day;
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
    case "MMMM":
      return full;
    case "MMMM YYYY":
      return full + " " + year;
    case "YYYY":
      return year;
    case "HH:mm":
      return time || value;
    case "DD.MM HH:mm":
      return time ? shortDate + " " + time : shortDate;
  }
}
