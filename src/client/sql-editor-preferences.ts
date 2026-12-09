import { useSyncExternalStore } from "react";

export const SQL_RELATION_COLORS_STORAGE_KEY =
  "miracle.sql-editor.relation-colors";

function readRelationColors() {
  try {
    return window.localStorage.getItem(SQL_RELATION_COLORS_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function subscribe(listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === SQL_RELATION_COLORS_STORAGE_KEY)
      listener();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(SQL_RELATION_COLORS_STORAGE_KEY, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SQL_RELATION_COLORS_STORAGE_KEY, listener);
  };
}

export function useSqlRelationColors(): boolean {
  return useSyncExternalStore(subscribe, readRelationColors, () => true);
}

export function saveSqlRelationColors(enabled: boolean): boolean {
  try {
    window.localStorage.setItem(
      SQL_RELATION_COLORS_STORAGE_KEY,
      String(enabled),
    );
  } catch {
    return false;
  }
  // Native storage events reach other tabs only.
  window.dispatchEvent(new Event(SQL_RELATION_COLORS_STORAGE_KEY));
  return true;
}
