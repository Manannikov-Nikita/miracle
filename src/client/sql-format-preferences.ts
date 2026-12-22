import { useMemo, useSyncExternalStore } from "react";
import {
  resolveSqlFormat,
  sqlFormatEngines,
  validSqlFormatOverrides,
  type SqlFormatLayers,
  type SqlFormatPreferences,
} from "../shared/sql-format/preferences";
import type { Engine } from "../shared/types";
export * from "../shared/sql-format/preferences";

// The original preference remains the common layer for existing installations.
export const SQL_FORMAT_STORAGE_KEY = "miracle.sql-editor.formatting";
export const sqlFormatStorageKey = (engine?: Engine) =>
  engine ? SQL_FORMAT_STORAGE_KEY + "." + engine : SQL_FORMAT_STORAGE_KEY;

function read(engine?: Engine) {
  try {
    return window.localStorage.getItem(sqlFormatStorageKey(engine));
  } catch {
    return null;
  }
}

function parse(raw: string | null): Partial<SqlFormatPreferences> {
  try {
    return raw ? validSqlFormatOverrides(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

// Keep this out of agent prompts. Send only settings explicitly configured
// in this browser, and let the server choose the dialect for each file.
export function readSqlFormatLayers(): SqlFormatLayers {
  const layers: SqlFormatLayers = {};
  for (const engine of [undefined, ...sqlFormatEngines]) {
    const overrides = parse(read(engine));
    if (Object.keys(overrides).length) layers[engine ?? "general"] = overrides;
  }
  return layers;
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
    const settings = resolveSqlFormat(parse(common), overrides);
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
