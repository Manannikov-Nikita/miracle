import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import type { Engine } from "../shared/types";

// The original preference remains the common layer for existing installations.
export const SQL_FORMAT_STORAGE_KEY = "miracle.sql-editor.formatting";
export const sqlFormatStorageKey = (engine?: Engine) =>
  engine ? SQL_FORMAT_STORAGE_KEY + "." + engine : SQL_FORMAT_STORAGE_KEY;

export const MIN_SQL_WIDTH = 20;
export const MAX_SQL_WIDTH = 500;
const letterCase = z.enum(["upper", "lower", "preserve"]);
const schema = z.object({
  indent: z.literal([2, 4, 8, "tab"]),
  keywordCase: letterCase,
  functionCase: letterCase,
  logicalOperatorNewline: z.enum(["before", "after"]),
  linesBetweenQueries: z.literal([0, 1, 2, 3]),
  alignAliases: z.boolean(),
  maxLineLength: z.union([
    z.literal(0),
    z.number().int().min(MIN_SQL_WIDTH).max(MAX_SQL_WIDTH),
  ]),
  cteParentheses: z.enum(["sameLine", "newLine"]),
  cteBody: z.enum(["fit", "newLine"]),
});

export type SqlFormatPreferences = z.infer<typeof schema>;
export type FormatKey = keyof SqlFormatPreferences;
const fields = schema.keyof().options;
export const defaultSqlFormat: SqlFormatPreferences = {
  indent: 4,
  keywordCase: "upper",
  functionCase: "upper",
  logicalOperatorNewline: "before",
  linesBetweenQueries: 2,
  alignAliases: true,
  maxLineLength: 0,
  cteParentheses: "sameLine",
  cteBody: "fit",
};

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
