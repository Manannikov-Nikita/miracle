import { useSyncExternalStore } from "react";
import {
  codeFontKeys,
  defaultFonts,
  defaultTextStyles,
  fontPreferencesSchema,
  interfaceFontKeys,
  textStylePresetsSchema,
  type FontPreferences,
  type TextStylePreset,
  type TextStyleScope,
} from "../shared/font-preferences";
import type { TextFont } from "../shared/text-style";
import { fontFamilies, fontStack, textFontOptions } from "./board/text-fonts";
import {
  getProjectSettings,
  subscribeProjectSettings,
} from "./project-settings";

export { defaultFonts, type FontPreferences } from "../shared/font-preferences";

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

export const fontOptions = {
  interface: textFontOptions.filter(({ value }) =>
    interfaceFontKeys.some((key) => key === value),
  ),
  code: codeFontKeys.map((value) => ({
    value,
    label: codeNames[value],
    fontFamily: codeFamilies[value],
  })),
  text: textFontOptions,
  shape: textFontOptions,
  table: textFontOptions,
};

export const FONTS_STORAGE_KEY = "miracle.fonts";
const fields = Object.keys(fontOptions) as (keyof typeof fontOptions)[];
let snapshot: FontPreferences | undefined;

export function withTextStyles(fonts: FontPreferences, scope: TextStyleScope, presets: TextStylePreset[]): FontPreferences {
  const { textStyles, ...families } = fonts;
  const styles = { ...textStyles };
  if (presets.length === defaultTextStyles.length && presets.every(({ name, fontSize, fontFamily, textColor }, i) =>
    name === defaultTextStyles[i].name && fontSize === defaultTextStyles[i].fontSize && !fontFamily && !textColor))
    delete styles[scope];
  else styles[scope] = presets;
  return Object.keys(styles).length ? { ...families, textStyles: styles } : families;
}

export function textStylesFor(fonts: FontPreferences, presentation?: boolean) {
  return fonts.textStyles?.[presentation ? "presentation" : "board"] ?? defaultTextStyles;
}

export function bodyTextStyle(fonts: FontPreferences, kind: "text" | "shape", presentation?: boolean) {
  const body = textStylesFor(fonts, presentation)[1];
  return {
    fontSize: body.fontSize,
    fontFamily: body.fontFamily ?? fonts[kind],
    ...(body.textColor && { textColor: body.textColor }),
  };
}

export function isDefaultFonts(fonts: FontPreferences) {
  return !fonts.textStyles?.board && !fonts.textStyles?.presentation &&
    fields.every((key) => fonts[key] === defaultFonts[key]);
}

function loadFonts(): FontPreferences {
  try {
    const raw = window.localStorage.getItem(FONTS_STORAGE_KEY);
    if (!raw) return defaultFonts;
    const stored = JSON.parse(raw);
    let fonts = { ...defaultFonts };
    for (const key of fields) {
      // Retain valid roles even if one personal preference is corrupted.
      const role = fontPreferencesSchema.shape[key].safeParse(stored?.[key]);
      if (role.success) Object.assign(fonts, { [key]: role.data });
    }
    for (const scope of ["board", "presentation"] as const) {
      if (!stored?.textStyles?.[scope]) continue;
      const styles = textStylePresetsSchema.safeParse(stored.textStyles[scope]);
      if (styles.success) fonts = withTextStyles(fonts, scope, styles.data);
    }
    return fonts;
  } catch {
    return defaultFonts;
  }
}

export function readFonts(): FontPreferences {
  // A large board can contain hundreds of text and shape subscribers.
  return getProjectSettings().settings?.fonts ?? (snapshot ??= loadFonts());
}

function applyFonts() {
  snapshot = undefined;
  const fonts = readFonts();
  const style = document.documentElement.style;
  style.setProperty("--font-sans", fontStack(fonts.interface));
  style.setProperty("--font-mono", codeFamilies[fonts.code]);
  style.setProperty("--font-table", fontStack(fonts.table));
  window.dispatchEvent(new Event(FONTS_STORAGE_KEY));
}

export function initializeFonts() {
  let project = getProjectSettings().settings?.fonts;
  applyFonts();
  const unsubscribe = subscribeProjectSettings(() => {
    const next = getProjectSettings().settings?.fonts;
    if (next === project) return;
    project = next;
    applyFonts();
  });
  const onStorage = (event: StorageEvent) => {
    if (!project && (event.key === null || event.key === FONTS_STORAGE_KEY))
      applyFonts();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    unsubscribe();
    window.removeEventListener("storage", onStorage);
    snapshot = undefined;
  };
}

export function saveFonts(fonts: FontPreferences) {
  if (getProjectSettings().settings?.fonts) return false;
  try {
    if (isDefaultFonts(fonts)) {
      window.localStorage.removeItem(FONTS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(FONTS_STORAGE_KEY, JSON.stringify(fonts));
    }
  } catch {
    return false;
  }
  applyFonts();
  return true;
}

export function subscribeFonts(listener: () => void) {
  window.addEventListener(FONTS_STORAGE_KEY, listener);
  return () => window.removeEventListener(FONTS_STORAGE_KEY, listener);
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
  authored?: TextFont,
) {
  return useSyncExternalStore(
    subscribeFonts,
    () => authored ?? readFonts()[kind],
    () => authored ?? defaultFonts[kind],
  );
}
