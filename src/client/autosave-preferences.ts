import { useSyncExternalStore } from "react";

export type AutosaveKind = "boards" | "files" | "notebooks";

const defaults: Record<AutosaveKind, number | null> = {
  boards: 1_000,
  files: null,
  notebooks: 1_000,
};

export const autosaveIntervals = [
  { value: null, label: "Вручную" },
  { value: 1_000, label: "Каждую секунду" },
  { value: 5_000, label: "Каждые 5 секунд" },
  { value: 15_000, label: "Каждые 15 секунд" },
  { value: 30_000, label: "Каждые 30 секунд" },
  { value: 60_000, label: "Каждую минуту" },
  { value: 300_000, label: "Каждые 5 минут" },
];

const prefix = "miracle.autosave.";
const changed = "miracle:autosave-changed";

export function readAutosaveInterval(kind: AutosaveKind): number | null {
  try {
    const raw = window.localStorage.getItem(prefix + kind);
    if (raw === "manual") return null;
    const value = Number(raw);
    if (autosaveIntervals.some(option => option.value === value)) return value;
  } catch { /* Use the defaults if browser storage is unavailable. */ }
  return defaults[kind];
}

function subscribe(notify: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key.startsWith(prefix)) notify();
  }
  window.addEventListener("storage", onStorage);
  window.addEventListener(changed, notify);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(changed, notify);
  };
}

export function useAutosaveInterval(kind: AutosaveKind) {
  return useSyncExternalStore(subscribe, () => readAutosaveInterval(kind), () => defaults[kind]);
}

export function saveAutosaveInterval(kind: AutosaveKind, interval: number | null) {
  if (!autosaveIntervals.some(option => option.value === interval)) return false;
  try {
    window.localStorage.setItem(prefix + kind, interval === null ? "manual" : String(interval));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(changed));
  return true;
}
