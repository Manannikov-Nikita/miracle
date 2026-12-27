import type { Engine } from "./types.js";
import { afterBlockComment, afterLineComment, dollarQuoteTag, usesBackslashEscapes } from "./sql-quoting.js";

export type DateGranularity = "day" | "week" | "month";
export type WeekStartsOn = "monday" | "sunday";
export const DEFAULT_DATE_ALIAS = "date";
export const DATE_ALIAS_PATTERN = /^[\p{L}_][\p{L}\p{N}_]{0,63}$/u;
export function datePlaceholder(alias = DEFAULT_DATE_ALIAS) {
  return "{{" + alias + "}}";
}

export interface DateRangeOptions {
  /** Snapshot of the SQL template alias for saved queries and resumed runs. */
  alias?: string;
  startDate: string;
  endDate: string;
  granularity: DateGranularity;
  /** Omitted values retain the original Monday-based weekly execution. */
  weekStartsOn?: WeekStartsOn;
  /** Additional attempts after the initial request. */
  retries: number;
}
export interface DateBatchItem {
  date: string;
  status:
    | "pending"
    | "running"
    | "retrying"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted";
  attempts: number;
  rowCount?: number;
  error?: string;
  /** Active time accumulated across retries and resumes, excluding pauses. */
  elapsedMs?: number;
  /** Start of the current active segment, added to elapsedMs while running. */
  activeStartedAt?: string;
}
export interface DateBatchProgress {
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  currentDate?: string;
  attempt: number;
  items: DateBatchItem[];
}
export const MAX_DATE_ITERATIONS = 10000;
export const MAX_DATE_RETRIES = 10;

function calendarDate(value: string): Date {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    value.startsWith("0000-")
  )
    throw new Error("Укажите дату в формате ГГГГ-ММ-ДД");
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  )
    throw new Error("Такой календарной даты не существует");
  return date;
}

/** Calendar-only arithmetic, independent of machine timezone and DST. */
export function dateRangeDates(options: DateRangeOptions): string[] {
  const start = calendarDate(options.startDate);
  const end = calendarDate(options.endDate);
  if (start > end)
    throw new Error("Дата окончания должна быть не раньше даты начала");
  if (!["day", "week", "month"].includes(options.granularity))
    throw new Error("Выберите шаг: дни, недели или месяцы");
  if (
    !Number.isInteger(options.retries) ||
    options.retries < 0 ||
    options.retries > MAX_DATE_RETRIES
  )
    throw new Error(
      `Число повторов должно быть целым от 0 до ${MAX_DATE_RETRIES}`,
    );
  if (
    options.weekStartsOn !== undefined &&
    options.weekStartsOn !== "monday" &&
    options.weekStartsOn !== "sunday"
  )
    throw new Error("Начало недели должно быть понедельником или воскресеньем");
  const weekStart = options.weekStartsOn === "sunday" ? 0 : 1;
  if (
    options.granularity === "week" &&
    (start.getUTCDay() !== weekStart || end.getUTCDay() !== weekStart)
  )
    throw new Error(
      `Для недель выберите ${weekStart === 0 ? "воскресенье" : "понедельник"} в обеих датах`,
    );
  if (
    options.granularity === "month" &&
    (start.getUTCDate() !== 1 || end.getUTCDate() !== 1)
  )
    throw new Error("Для месяцев выберите первое число в обеих датах");
  const dates: string[] = [];
  for (const cursor = new Date(start); cursor <= end;) {
    if (dates.length >= MAX_DATE_ITERATIONS)
      throw new Error(
        `В диапазоне допустимо не более ${MAX_DATE_ITERATIONS} дат`,
      );
    dates.push(cursor.toISOString().slice(0, 10));
    if (options.granularity === "month")
      cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else
      cursor.setUTCDate(
        cursor.getUTCDate() + (options.granularity === "week" ? 7 : 1),
      );
  }
  return dates;
}

interface Placeholder {
  start: number;
  length: number;
  quoted: boolean;
}

/** Recognize parameter values without changing comments or SQL identifiers. */
function* datePlaceholders(sql: string, engine: Engine, alias: string): Generator<Placeholder> {
  // Called on every edit. Most statements have no template tokens.
  if (!sql.includes("{{")) return;
  const legacy = datePlaceholder();
  const custom = datePlaceholder(alias);
  function tokenLength(index: number) {
    if (sql[index] !== "{") return 0;
    if (sql.startsWith(custom, index)) return custom.length;
    return sql.startsWith(legacy, index) ? legacy.length : 0;
  }
  for (let i = 0; i < sql.length;) {
    const c = sql[i];
    const tag = c === "$" ? dollarQuoteTag(sql, i, engine) : undefined;
    if (sql.startsWith("--", i) || (engine === "clickhouse" && c === "#")) {
      i = afterLineComment(sql, i);
    } else if (sql.startsWith("/*", i)) {
      const end = afterBlockComment(sql, i);
      if (end < 0) return;
      i = end;
    } else if (c === "'" || c === '"' || c === "`") {
      const quote = c;
      const backslashEscapes = usesBackslashEscapes(sql, i, engine);
      i++;
      while (i < sql.length) {
        if (backslashEscapes && sql[i] === "\\") {
          i += 2;
          continue;
        }
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) i += 2;
          else {
            i++;
            break;
          }
        } else if (quote === "'" && tokenLength(i)) {
          const length = tokenLength(i);
          yield { start: i, length, quoted: true };
          i += length;
        } else i++;
      }
    } else if (tag) {
      i += tag.length;
      const end = sql.indexOf(tag, i);
      const stop = end < 0 ? sql.length : end;
      while (i < stop) {
        if (tokenLength(i)) {
          const length = tokenLength(i);
          yield { start: i, length, quoted: true };
          i += length;
        } else i++;
      }
      i = end < 0 ? sql.length : end + tag.length;
    } else if (tokenLength(i)) {
      const length = tokenLength(i);
      yield { start: i, length, quoted: false };
      i += length;
    } else i++;
  }
}
/** Prefer the current spelling, while keeping saved templates runnable after a rename. */
export function resolveSqlDateAlias(sql: string, engine: Engine | undefined, preferred: string, saved?: string) {
  for (const alias of [preferred, saved]) {
    if (!alias || alias === DEFAULT_DATE_ALIAS || !sql.includes(datePlaceholder(alias))) continue;
    const custom = datePlaceholder(alias);
    for (const token of datePlaceholders(sql, engine ?? "clickhouse", alias))
      if (sql.startsWith(custom, token.start)) return alias;
  }
  return DEFAULT_DATE_ALIAS;
}

export function hasDatePlaceholder(
  sql: string,
  engine: Engine = "clickhouse",
  alias = DEFAULT_DATE_ALIAS,
): boolean {
  return !datePlaceholders(sql, engine, alias).next().done;
}
/** Both `date = {{date}}` and `date = '{{date}}'` are supported. */
export function substituteDate(
  sql: string,
  date: string,
  engine: Engine = "clickhouse",
  alias = DEFAULT_DATE_ALIAS,
): string {
  calendarDate(date);
  const pieces: string[] = [];
  let offset = 0;
  for (const token of datePlaceholders(sql, engine, alias)) {
    pieces.push(
      sql.slice(offset, token.start),
      token.quoted ? date : `'${date}'`,
    );
    offset = token.start + token.length;
  }
  pieces.push(sql.slice(offset));
  return pieces.join("");
}
