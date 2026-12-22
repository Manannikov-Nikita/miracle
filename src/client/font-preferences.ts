import { useSyncExternalStore } from "react";
import { isLocalFont, type TextFont } from "../shared/text-style";
import { fontFamilies, fontStack, textFontOptions } from "./board/text-fonts";

type Font = TextFont;
const codeFamilies = {
  mono: fontFamilies.mono,
  fira: '"Fira Code", "JetBrains Mono", monospace',
  robotoMono: '"Roboto Mono", "JetBrains Mono", monospace',
};
const codeNames = {
  mono: "JetBrains Mono",
  fira: "Fira Code",
  robotoMono: "Roboto Mono",
};
type CodeFont = keyof typeof codeFamilies;

export type FontPreferences = {
  interface: Font;
  code: CodeFont;
  text: Font;
  shape: Font;
  table: Font;
};

export const defaultFonts: FontPreferences = {
  interface: "sans",
  code: "mono",
  text: "sans",
  shape: "sans",
  table: "sans",
};

export const fontOptions = {
  interface: textFontOptions.filter(({ value }) =>
    [
      "sans",
      "onest",
      "humanist",
      "display",
      "serif",
      "mono",
      "arial",
      "arialBlack",
      "helveticaNeue",
    ].includes(value),
  ),
  code: (Object.keys(codeFamilies) as CodeFont[]).map((value) => ({
    value,
    label: codeNames[value],
    fontFamily: codeFamilies[value],
  })),
  text: textFontOptions,
  shape: textFontOptions,
  table: textFontOptions,
};

const storageKey = "miracle.fonts";
const fields = Object.keys(defaultFonts) as (keyof FontPreferences)[];
let snapshot: FontPreferences | undefined;

export function isDefaultFonts(fonts: FontPreferences) {
  return fields.every((key) => fonts[key] === defaultFonts[key]);
}

function loadFonts(): FontPreferences {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return defaultFonts;
    const stored = JSON.parse(raw);
    const fonts = { ...defaultFonts };
    for (const key of fields) {
      if (
        (key !== "code" && isLocalFont(stored?.[key])) ||
        fontOptions[key].some(({ value }) => value === stored?.[key])
      ) {
        fonts[key] = stored[key];
      }
    }
    return fonts;
  } catch {
    return defaultFonts;
  }
}

export function readFonts(): FontPreferences {
  // A large board can contain hundreds of text and shape subscribers.
  return (snapshot ??= loadFonts());
}

function applyFonts() {
  const fonts = (snapshot = loadFonts());
  const style = document.documentElement.style;
  style.setProperty("--font-sans", fontStack(fonts.interface));
  style.setProperty("--font-mono", codeFamilies[fonts.code]);
  style.setProperty("--font-table", fontStack(fonts.table));
  window.dispatchEvent(new Event(storageKey));
}

export function initializeFonts() {
  applyFonts();
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === storageKey) applyFonts();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener("storage", onStorage);
    snapshot = undefined;
  };
}

export function saveFonts(fonts: FontPreferences) {
  try {
    if (isDefaultFonts(fonts)) {
      window.localStorage.removeItem(storageKey);
    } else {
      window.localStorage.setItem(storageKey, JSON.stringify(fonts));
    }
  } catch {
    return false;
  }
  applyFonts();
  return true;
}

export function subscribeFonts(listener: () => void) {
  window.addEventListener(storageKey, listener);
  return () => window.removeEventListener(storageKey, listener);
}

export function useFonts() {
  return useSyncExternalStore(subscribeFonts, readFonts, () => defaultFonts);
}

export function readCodeFont() {
  return codeFamilies[readFonts().code];
}

export function useCodeFont() {
  return useSyncExternalStore(
    subscribeFonts,
    readCodeFont,
    () => codeFamilies.mono,
  );
}

export function useBoardFont(
  kind: "text" | "shape" | "table",
  authored?: Font,
) {
  return useSyncExternalStore(
    subscribeFonts,
    () => authored ?? readFonts()[kind],
    () => authored ?? defaultFonts[kind],
  );
}
