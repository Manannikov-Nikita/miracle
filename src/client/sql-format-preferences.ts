import { useMemo, useSyncExternalStore } from "react";
import { z } from "zod";

export const SQL_FORMAT_STORAGE_KEY = "miracle.sql-editor.formatting";

const letterCase = z.enum(["upper", "lower", "preserve"]);
const schema = z.object({
  indent: z.literal([2, 4, 8, "tab"]).catch(4),
  keywordCase: letterCase.catch("upper"),
  functionCase: letterCase.catch("upper"),
  logicalOperatorNewline: z.enum(["before", "after"]).catch("before"),
  linesBetweenQueries: z.literal([0, 1, 2, 3]).catch(2),
  alignAliases: z.boolean().catch(true),
});

export type SqlFormatPreferences = z.infer<typeof schema>;
export const defaultSqlFormat = schema.parse({});

function read() {
  try {
    return window.localStorage.getItem(SQL_FORMAT_STORAGE_KEY);
  } catch {
    return null;
  }
}

function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SQL_FORMAT_STORAGE_KEY) notify();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(SQL_FORMAT_STORAGE_KEY, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SQL_FORMAT_STORAGE_KEY, notify);
  };
}

export function useSqlFormatPreferences(): SqlFormatPreferences {
  const raw = useSyncExternalStore(subscribe, read, () => null);
  return useMemo(() => {
    try {
      return raw ? schema.parse(JSON.parse(raw)) : defaultSqlFormat;
    } catch {
      return defaultSqlFormat;
    }
  }, [raw]);
}

export function saveSqlFormatPreferences(
  value: SqlFormatPreferences | null,
): boolean {
  try {
    if (value === null) window.localStorage.removeItem(SQL_FORMAT_STORAGE_KEY);
    else
      window.localStorage.setItem(
        SQL_FORMAT_STORAGE_KEY,
        JSON.stringify(value),
      );
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(SQL_FORMAT_STORAGE_KEY));
  return true;
}
