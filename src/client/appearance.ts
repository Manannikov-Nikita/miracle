import { useSyncExternalStore } from "react";

export const appearances = {
  miracle: "Miracle",
  "material-dark": "Material Dark",
  "material-light": "Material Light",
} as const;

export type Appearance = keyof typeof appearances;
const storageKey = "miracle.appearance";

export function readAppearance(): Appearance {
  try {
    const value = window.localStorage.getItem(storageKey);
    if (value && Object.hasOwn(appearances, value)) return value as Appearance;
  } catch {
    // The default also works when browser storage is unavailable.
  }
  return "miracle";
}

export function colorScheme(appearance: Appearance) {
  return appearance === "material-light" ? "light" : "dark";
}

function applyAppearance() {
  const appearance = readAppearance();
  const root = document.documentElement;
  root.dataset.appearance = appearance;
  root.dataset.theme = colorScheme(appearance);
  const themeColor = getComputedStyle(root).getPropertyValue("--bg").trim();
  if (themeColor) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor);
  window.dispatchEvent(new Event(storageKey));
}

export function initializeAppearance() {
  applyAppearance();
  function onStorage(event: StorageEvent) {
    if (event.key === null || event.key === storageKey) applyAppearance();
  }
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function saveAppearance(appearance: Appearance) {
  try {
    window.localStorage.setItem(storageKey, appearance);
  } catch {
    return false;
  }
  applyAppearance();
  return true;
}

export function subscribeAppearance(listener: () => void) {
  window.addEventListener(storageKey, listener);
  return () => window.removeEventListener(storageKey, listener);
}

export function useAppearance() {
  return useSyncExternalStore(subscribeAppearance, readAppearance, () => "miracle" as const);
}

export function monacoTheme(appearance: Appearance) {
  return appearance === "miracle" ? "miracle-dark" : appearance;
}
