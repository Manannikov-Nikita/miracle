import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Engine } from "../shared/types";

// The original preference remains the common layer for existing installations.
export const SQL_FORMAT_STORAGE_KEY = "miracle.sql-editor.formatting";
export const sqlFormatStorageKey = (engine?: Engine) =>
  engine ? SQL_FORMAT_STORAGE_KEY + "." + engine : SQL_FORMAT_STORAGE_KEY;

export const MIN_SQL_WIDTH = 20;
export const MAX_SQL_WIDTH = 500;
export const SQL_IN_LIST_COUNTS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20] as const;
// In automatic mode this is a visual guide only. The formatter still receives zero.
export const AUTO_SQL_RULER_COLUMN = 100;
const letterCase = z.enum(["upper", "lower", "preserve"]);
const off = z.boolean().default(false);
const on = z.boolean().default(true);
const placement = z.enum(["default", "fit", "newLine"]).default("default");
const wrap = z.enum(["default", "chop", "ifLong", "wrap"]).default("default");
const commas = z.enum(["default", "before", "after"]).default("default");
const schema = z.object({
  disabled: off,
  indent: z.literal([1, 2, 3, 4, 5, 6, 7, 8, "tab"]).default(4),
  tabSize: z.literal([2, 4, 8]).default(4),
  continuationIndent: z.literal([0, 2, 4, 8]).default(0),
  keywordCase: letterCase.default("upper"),
  functionCase: letterCase.default("upper"),
  identifierCase: letterCase.default("preserve"),
  identifierQuotes: z
    .enum(["preserve", "quote", "unquote"])
    .default("preserve"),
  dataTypeCase: letterCase.default("preserve"),
  logicalOperatorNewline: z.enum(["before", "after"]).default("before"),
  linesBetweenQueries: z.literal([0, 1, 2, 3]).default(2),
  maxLineLength: z
    .union([
      z.literal(0),
      z.number().int().min(MIN_SQL_WIDTH).max(MAX_SQL_WIDTH),
    ])
    .default(0),
  clauseBody: z.enum(["fit", "newLine"]).default("fit"),
  keywordAlignment: z.enum(["left", "indented", "right"]).default("left"),
  alignClauseItems: off,
  commaPosition: z.enum(["before", "after", "auto"]).default("after"),
  collapseShort: z.enum(["never", "subqueries", "all"]).default("never"),
  alignComments: off,
  keepLineBreaks: off,
  keepEmptyLineIndent: off,
  commentAtFirstColumn: off,
  newlineBeforeSemicolon: off,

  selectBody: placement,
  selectWrap: wrap,
  selectComma: commas,
  selectMaxInline: z.literal([0, 1, 2, 3, 4, 5, 6, 8, 10]).default(0),
  breakAfterDistinct: off,
  alignSelect: on,
  alignAliases: on,
  useAs: off,
  fromBody: placement,
  fromWrap: wrap,
  fromComma: commas,
  whereBody: placement,
  havingBody: placement,
  whereWrap: wrap,
  inListWrap: z
    .union([
      z.enum(["preserve", "wrap", "chop"]),
      z.literal(SQL_IN_LIST_COUNTS),
    ])
    .default("preserve"),
  groupBody: placement,
  groupWrap: wrap,
  groupComma: commas,
  orderBody: placement,
  orderWrap: wrap,
  orderComma: commas,
  alignOrder: off,
  limitBody: placement,
  withBody: placement,
  withComma: commas,
  alignCteAs: off,
  cteParentheses: z.enum(["sameLine", "newLine"]).default("sameLine"),
  cteBody: z.enum(["fit", "newLine"]).default("fit"),
  cteClosing: z
    .enum(["default", "fit", "opening", "body", "with"])
    .default("default"),

  firstJoin: placement,
  nextJoin: placement,
  joinIndent: z
    .enum(["default", "from", "indented", "table"])
    .default("default"),
  alignJoinTables: off,
  alignJoinAliases: off,
  joinCondition: z
    .enum(["default", "fit", "newLine", "table", "tableIndented"])
    .default("default"),
  subqueryOpening: z
    .enum(["default", "newLine", "indented"])
    .default("default"),
  subqueryBody: z
    .enum(["default", "fit", "unindented", "aligned", "indented"])
    .default("default"),
  subqueryClosing: z
    .enum(["default", "fit", "unindented", "opening", "body"])
    .default("default"),

  spaceAroundOperators: on,
  spaceBeforeCall: off,
  spaceInsideCall: off,
  spaceInsideParens: off,
  spaceBeforeComma: off,
  spaceAfterComma: on,
  argumentWrap: z.enum(["default", "chop", "ifLong"]).default("default"),
  argumentComma: commas,
  caseWrapWhen: on,
  caseIndentWhen: on,
  caseWrapThen: off,
  caseAlignThen: off,
  caseAlignElse: off,
  caseEnd: z.enum(["case", "when", "inline"]).default("case"),
  caseWrapResults: off,
  caseCollapse: off,

  insertWrap: wrap,
  insertOpening: z.enum(["default", "sameLine", "newLine"]).default("default"),
  insertClosing: z
    .enum(["default", "sameLine", "newLine", "underOpening"])
    .default("default"),
  insertSpaces: off,
  insertComma: commas,
  updateWrap: wrap,
  updateComma: commas,
  insertBody: placement,
  valuesBody: placement,
  updateBody: placement,
  wrapInto: off,
  collapseValues: off,
  alignValues: off,
  alignSet: off,
  ddlWrap: wrap,
  ddlOpening: z.enum(["default", "sameLine", "newLine"]).default("default"),
  ddlClosing: z
    .enum(["default", "sameLine", "newLine", "underOpening"])
    .default("default"),
  ddlAlignTypes: off,
  ddlAlignDefaults: off,
  ddlAlignNulls: off,
  wrapAlter: off,
  wrapConstraints: off,
  wrapViewAs: off,
  viewBody: placement,
  indentViewQuery: off,
});

export type SqlFormatPreferences = z.infer<typeof schema>;
export type FormatKey = keyof SqlFormatPreferences;
const fields = schema.keyof().options;
export const defaultSqlFormat = schema.parse({});

function read(engine?: Engine) {
  try {
    return window.localStorage.getItem(sqlFormatStorageKey(engine));
  } catch {
    return null;
  }
}

// A missing or malformed override must inherit the shared value, even if it
// differs from the factory default. Explicit false and zero remain overrides.
function parse(raw: string | null): Partial<SqlFormatPreferences> {
  if (!raw) return {};
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== "object") return {};
    return Object.fromEntries(
      fields
        .filter(
          (key) =>
            key in data && schema.shape[key].safeParse(data[key]).success,
        )
        .map((key) => [key, data[key]]),
    );
  } catch {
    return {};
  }
}

function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key.startsWith(SQL_FORMAT_STORAGE_KEY)) notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(SQL_FORMAT_STORAGE_KEY, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SQL_FORMAT_STORAGE_KEY, notify);
  };
}

export function useSqlFormatPreferences(engine?: Engine) {
  const common = useSyncExternalStore(
    subscribe,
    () => read(),
    () => null,
  );
  const local = useSyncExternalStore(
    subscribe,
    () => (engine ? read(engine) : null),
    () => null,
  );
  return useMemo(() => {
    const overrides = parse(local);
    const settings = { ...defaultSqlFormat, ...parse(common), ...overrides };
    return { settings, overrides };
  }, [common, local]);
}

export function saveSqlFormatPreferences(
  engine: Engine | undefined,
  changes: Partial<SqlFormatPreferences> | null,
): boolean {
  const key = sqlFormatStorageKey(engine);
  try {
    // Merge just the edited fields in case another window changed this scope.
    const next =
      changes === null
        ? {}
        : { ...parse(window.localStorage.getItem(key)), ...changes };
    const raw = JSON.stringify(next);
    if (raw === "{}") window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, raw);
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(SQL_FORMAT_STORAGE_KEY));
  return true;
}
