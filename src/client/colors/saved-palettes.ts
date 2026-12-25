import { useSyncExternalStore } from "react";
import {
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "../../shared/chart-appearance";
import type { CustomChartPalette } from "../../shared/types";
import { getProjectSettings, useProjectSettings } from "../project-settings";
import { normalizeHex } from "./color-values";

export const SAVED_PALETTES_STORAGE_KEY = "miracle.saved-palettes.v1";

// Match the identifier bound for an applied palette in board-schema.ts.
const MAX_PALETTE_ID_LENGTH = 200;
const STORAGE_ERROR =
  "Не удалось открыть хранилище палитр. Проверьте настройки браузера и свободное место.";
const CORRUPT_ERROR =
  "Часть сохранённых палитр повреждена. Изменения сохранят доступные палитры и цвета.";
const COLOR_ERROR = "Укажите цвет в формате HEX, например #83F3C0.";

interface Snapshot {
  palettes: CustomChartPalette[];
  error: string | null;
}

interface ReadResult {
  snapshot: Snapshot;
  writable: boolean;
}

const emptySnapshot: Snapshot = { palettes: [], error: null };
const emptyLibrary: ReadResult = { snapshot: emptySnapshot, writable: true };
const unreadableLibrary: ReadResult = {
  snapshot: {
    palettes: [],
    error:
      "Не удалось прочитать сохранённые палитры. Создайте палитру, чтобы начать новую библиотеку.",
  },
  writable: true,
};
const newerLibrary: ReadResult = {
  snapshot: {
    palettes: [],
    error: "Библиотека сохранена в более новой версии Miracle.",
  },
  writable: false,
};

function nameError(name: string): string | null {
  if (!name) return "Введите название палитры.";
  if (name.length > MAX_PALETTE_NAME_LENGTH)
    return `Название палитры должно быть не длиннее ${MAX_PALETTE_NAME_LENGTH} символов.`;
  return null;
}

export function parseSavedPalettes(raw: string | null): ReadResult {
  if (raw === null) return emptyLibrary;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return unreadableLibrary;
  }
  if (!payload || typeof payload !== "object" || !("version" in payload))
    return unreadableLibrary;
  if (typeof payload.version === "number" && payload.version > 1)
    return newerLibrary;
  if (
    payload.version !== 1 ||
    !("palettes" in payload) ||
    !Array.isArray(payload.palettes)
  )
    return unreadableLibrary;

  const palettes: CustomChartPalette[] = [];
  const ids = new Set<string>();
  let corrupt = false;
  for (const entry of payload.palettes) {
    const name = typeof entry?.name === "string" ? entry.name.trim() : "";
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !entry.id.trim() ||
      entry.id.length > MAX_PALETTE_ID_LENGTH ||
      ids.has(entry.id) ||
      nameError(name) ||
      !Array.isArray(entry.colors)
    ) {
      corrupt = true;
      continue;
    }
    const colors: string[] = [];
    for (const value of entry.colors) {
      const color = typeof value === "string" ? normalizeHex(value) : null;
      if (!color || colors.length >= MAX_PALETTE_COLORS) {
        corrupt = true;
        continue;
      }
      colors.push(color);
    }
    ids.add(entry.id);
    palettes.push({ id: entry.id, name, colors });
  }
  return {
    snapshot: { palettes, error: corrupt ? CORRUPT_ERROR : null },
    writable: true,
  };
}

function createStore(browser: Window) {
  let snapshot = emptySnapshot;
  let library = emptyLibrary;
  let lastRaw: string | null = null;
  const listeners = new Set<() => void>();

  function publish(next: Snapshot) {
    if (next.palettes === snapshot.palettes && next.error === snapshot.error)
      return;
    snapshot = next;
    listeners.forEach((listener) => listener());
  }

  function fail(error: string): false {
    publish({ palettes: snapshot.palettes, error });
    return false;
  }

  function refresh(): boolean {
    try {
      const raw = browser.localStorage.getItem(SAVED_PALETTES_STORAGE_KEY);
      if (raw !== lastRaw) {
        library = parseSavedPalettes(raw);
        lastRaw = raw;
      }
    } catch {
      return fail(STORAGE_ERROR);
    }
    publish(library.snapshot);
    return library.writable && !getProjectSettings().settings?.palettes;
  }

  function persist(palettes: CustomChartPalette[]): boolean {
    const raw = JSON.stringify({ version: 1, palettes });
    try {
      browser.localStorage.setItem(SAVED_PALETTES_STORAGE_KEY, raw);
    } catch {
      return fail(STORAGE_ERROR);
    }
    lastRaw = raw;
    library = { snapshot: { palettes, error: null }, writable: true };
    publish(library.snapshot);
    return true;
  }

  function changePalette(
    id: string,
    change: (palette: CustomChartPalette) => CustomChartPalette | string | null,
    expectedColors?: readonly string[],
  ): boolean {
    if (!refresh()) return false;
    const index = snapshot.palettes.findIndex((entry) => entry.id === id);
    if (index < 0) return fail("Эта палитра уже удалена.");
    const palette = snapshot.palettes[index];
    if (
      expectedColors &&
      (expectedColors.length !== palette.colors.length ||
        expectedColors.some((color, i) => color !== palette.colors[i]))
    )
      return fail("Цвета палитры изменились в другой вкладке. Откройте выбор цвета заново.");
    const replacement = change(palette);
    if (typeof replacement === "string") return fail(replacement);
    const palettes = [...snapshot.palettes];
    if (replacement) palettes[index] = replacement;
    else palettes.splice(index, 1);
    return persist(palettes);
  }

  function changeColor(
    id: string,
    index: number,
    value: string | undefined,
    expectedColors = snapshot.palettes.find((palette) => palette.id === id)?.colors,
  ): boolean {
    return changePalette(id, (palette) => {
      const { colors } = palette;
      if (!Number.isInteger(index) || index < 0 || index >= colors.length)
        return "Этот цвет уже удалён из палитры.";
      const next = [...colors];
      if (value === undefined) {
        next.splice(index, 1);
      } else {
        const color = normalizeHex(value);
        if (!color) return COLOR_ERROR;
        next[index] = color;
      }
      return { ...palette, colors: next };
    }, expectedColors);
  }

  function onStorage(event: StorageEvent) {
    if (event.key !== null && event.key !== SAVED_PALETTES_STORAGE_KEY) return;
    try {
      if (event.storageArea && event.storageArea !== browser.localStorage)
        return;
    } catch {
      // refresh handles blocked storage and keeps the last readable library.
    }
    refresh();
  }

  refresh();

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      if (listeners.size === 0) {
        browser.addEventListener("storage", onStorage);
        refresh();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0)
          browser.removeEventListener("storage", onStorage);
      };
    },
    create(value: string): boolean {
      if (!refresh()) return false;
      const name = value.trim();
      const error = nameError(name);
      if (error) return fail(error);
      const id =
        browser.crypto.randomUUID?.() ??
        `palette-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
      return persist([...snapshot.palettes, { id, name, colors: [] }]);
    },
    rename(id: string, value: string): boolean {
      const name = value.trim();
      return changePalette(
        id,
        (palette) => nameError(name) ?? { ...palette, name },
      );
    },
    remove(id: string): boolean {
      return changePalette(id, () => null);
    },
    addColor(id: string, value: string, expectedColors?: string[]): boolean {
      return changePalette(id, (palette) => {
        const color = normalizeHex(value);
        if (!color) return COLOR_ERROR;
        if (palette.colors.length >= MAX_PALETTE_COLORS)
          return `В палитре может быть не больше ${MAX_PALETTE_COLORS} цветов.`;
        return { ...palette, colors: [...palette.colors, color] };
      }, expectedColors);
    },
    updateColor(id: string, index: number, value: string, expectedColors?: string[]): boolean {
      return changeColor(id, index, value, expectedColors);
    },
    removeColor(id: string, index: number, expectedColors?: string[]): boolean {
      return changeColor(id, index, undefined, expectedColors);
    },
    restoreColors(id: string, colors: string[], expectedColors: string[]): boolean {
      return changePalette(id, (palette) => {
        if (colors.length > MAX_PALETTE_COLORS || colors.some((color) => normalizeHex(color) !== color))
          return COLOR_ERROR;
        return { ...palette, colors: [...colors] };
      }, expectedColors);
    },
  };
}

type Store = ReturnType<typeof createStore>;
const stores = new WeakMap<Window, Store>();
const unavailable = () => false;
const serverStore: Store = {
  getSnapshot: () => emptySnapshot,
  subscribe: () => () => {},
  create: unavailable,
  rename: unavailable,
  remove: unavailable,
  addColor: unavailable,
  updateColor: unavailable,
  removeColor: unavailable,
  restoreColors: unavailable,
};

export function useSavedPalettes() {
  const project = useProjectSettings().settings?.palettes;
  let store = typeof window === "undefined" ? serverStore : stores.get(window);
  if (!store) {
    store = createStore(window);
    stores.set(window, store);
  }
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    serverStore.getSnapshot,
  );
  return {
    palettes: project?.sets ?? snapshot.palettes,
    error: project ? null : snapshot.error,
    locked: Boolean(project),
    create: store.create,
    rename: store.rename,
    remove: store.remove,
    addColor: store.addColor,
    updateColor: store.updateColor,
    removeColor: store.removeColor,
    restoreColors: store.restoreColors,
  };
}
