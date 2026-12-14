import { useSyncExternalStore } from "react";

export const SQL_RELATION_COLORS_STORAGE_KEY =
  "miracle.sql-editor.relation-colors";
export const SQL_COMMENT_STYLE_STORAGE_KEY = "miracle.sql-editor.comment-style";
export type SqlCommentStyle = "block" | "line";

function readRelationColors() {
  try {
    return (
      window.localStorage.getItem(SQL_RELATION_COLORS_STORAGE_KEY) !== "false"
    );
  } catch {
    return true;
  }
}

function subscribe(key: string, listener: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === key) listener();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(key, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(key, listener);
  };
}

const subscribeColors = (listener: () => void) =>
  subscribe(SQL_RELATION_COLORS_STORAGE_KEY, listener);
const subscribeCommentStyle = (listener: () => void) =>
  subscribe(SQL_COMMENT_STYLE_STORAGE_KEY, listener);

export function useSqlRelationColors(): boolean {
  return useSyncExternalStore(subscribeColors, readRelationColors, () => true);
}

function readCommentStyle(): SqlCommentStyle {
  try {
    return window.localStorage.getItem(SQL_COMMENT_STYLE_STORAGE_KEY) === "line"
      ? "line"
      : "block";
  } catch {
    return "block";
  }
}

export function useSqlCommentStyle(): SqlCommentStyle {
  return useSyncExternalStore(
    subscribeCommentStyle,
    readCommentStyle,
    () => "block" as const,
  );
}

function savePreference(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    return false;
  }
  // Native storage events reach other tabs only.
  window.dispatchEvent(new Event(key));
  return true;
}

export const saveSqlRelationColors = (enabled: boolean) =>
  savePreference(SQL_RELATION_COLORS_STORAGE_KEY, String(enabled));
export const saveSqlCommentStyle = (style: SqlCommentStyle) =>
  savePreference(SQL_COMMENT_STYLE_STORAGE_KEY, style);
