// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSavedColors } from "../src/client/colors/saved-colors";
import { SAVED_PALETTES_STORAGE_KEY, useSavedPalettes } from "../src/client/colors/saved-palettes";
import {
  defaultFonts,
  FONTS_STORAGE_KEY,
  initializeFonts,
  readFonts,
  saveFonts,
  useBoardFont,
  useCodeFont,
  useFonts,
} from "../src/client/font-preferences";
import {
  exportSharedSettings,
  getProjectSettings,
  importSharedSettings,
  setProjectSettings,
  useProjectSettings,
} from "../src/client/shared-settings";
import {
  defaultSqlFormat,
  readSqlFormatLayers,
  saveSqlFormatPreferences,
  sqlFormatStorageKey,
  useSqlFormatPreferences,
} from "../src/client/sql-format-preferences";
import type { SharedSettings } from "../src/shared/shared-settings";

const personal = {
  version: 1,
  fonts: { ...defaultFonts, code: "robotoMono", text: "caveat" },
  sqlFormat: {
    general: { indent: 2, keywordCase: "lower" },
    trino: { maxLineLength: 80 },
    jdbc: { disabled: true },
  },
  palettes: {
    colors: [{ id: "red", name: "Красный", color: "#FF0000" }],
    sets: [{ id: "pie", name: "Доли", colors: ["#abcdef", "#abcdef"] }],
  },
} satisfies SharedSettings;

const shared = {
  version: 1,
  fonts: {
    interface: "local:Пример Sans",
    code: "fira",
    text: "onest",
    shape: "marck",
    table: "display",
  },
  sqlFormat: {
    general: { indent: 8, maxLineLength: 120, disabled: true },
    trino: { disabled: false, maxLineLength: 0 },
  },
  palettes: {
    colors: [{ id: "blue", name: "Синий", color: "#0000FF" }],
    sets: [{ id: "line", name: "Динамика", colors: ["#0000ff"] }],
  },
} satisfies SharedSettings;

function usePreferences() {
  return {
    project: useProjectSettings(),
    fonts: useFonts(),
    code: useCodeFont(),
    text: useBoardFont("text"),
    shape: useBoardFont("shape"),
    table: useBoardFont("table"),
    authored: useBoardFont("text", "serif"),
    colors: useSavedColors(),
    charts: useSavedPalettes(),
    general: useSqlFormatPreferences(),
    trino: useSqlFormatPreferences("trino"),
  };
}

describe("shared settings in the active project", () => {
  let root: Root;
  let stopFonts: () => void;
  let current: ReturnType<typeof usePreferences>;
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    stopFonts = initializeFonts();
    root = createRoot(document.createElement("div"));
    function Probe() {
      current = usePreferences();
      return null;
    }
    await act(async () => root.render(createElement(Probe)));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    stopFonts();
    document.documentElement.removeAttribute("style");
    setProjectSettings({});
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("exports project roles with palettes without locking personal preferences or reposting roles", async () => {
    const colorRoles = { background: "#123456" };
    const project = { version: 1, colorRoles } as const;
    await act(async () => setProjectSettings({ source: ".mir", settings: project }));
    await act(async () => importSharedSettings(personal));
    expect(current.charts.locked).toBe(false);
    expect(current.trino.locked).toBe(false);
    expect(exportSharedSettings()).toEqual({ ...personal, colorRoles });
    expect(exportSharedSettings(undefined, "project")).toEqual(personal);
    expect(exportSharedSettings({ palettes: false, fonts: true, sqlFormat: false }))
      .toEqual({ version: 1, fonts: personal.fonts });
    expect(() => importSharedSettings(project)).toThrow(/\.mir/);
    await act(async () => setProjectSettings({}));
    expect(exportSharedSettings()).toEqual(personal);
  });

  it("replaces only imported sections and refreshes mounted hooks in the same tab", async () => {
    localStorage.setItem("other", "private");
    await act(async () => importSharedSettings(personal));
    expect(current.colors.colors).toEqual(personal.palettes.colors);
    expect(current.charts.palettes).toEqual(personal.palettes.sets);
    expect(current.fonts).toEqual(personal.fonts);
    expect(current.code).toContain("Roboto Mono");
    expect(current.general.settings.indent).toBe(2);
    expect(current.trino.overrides).toEqual(personal.sqlFormat.trino);
    expect(exportSharedSettings()).toEqual(personal);

    await act(async () =>
      importSharedSettings({ version: 1, sqlFormat: { general: { indent: 3 } } }),
    );
    expect(localStorage.getItem(sqlFormatStorageKey("jdbc"))).toBeNull();
    expect(localStorage.getItem(sqlFormatStorageKey("trino"))).toBeNull();
    expect(current.trino.overrides).toEqual({});
    expect(current.trino.settings.indent).toBe(3);
    expect(exportSharedSettings().palettes).toEqual(personal.palettes);

    await act(async () =>
      importSharedSettings({ version: 1, palettes: { colors: [], sets: [] } }),
    );
    expect(current.colors.colors).toEqual([]);
    expect(current.charts.palettes).toEqual([]);
    expect(readSqlFormatLayers()).toEqual({ general: { indent: 3 } });
    expect(readFonts()).toEqual(personal.fonts);
    expect(localStorage.getItem("other")).toBe("private");
  });

  it("applies .mir immediately, rejects stale edits and restores personal preferences without writes", async () => {
    await act(async () => importSharedSettings(personal));
    const previous = current;
    const save = vi.spyOn(Storage.prototype, "setItem");
    const remove = vi.spyOn(Storage.prototype, "removeItem");
    await act(async () => setProjectSettings({ source: ".mir", settings: shared }));
    const state = current.project;
    expect(state).toBe(getProjectSettings());
    await act(async () => setProjectSettings(structuredClone(state)));
    expect(getProjectSettings()).toBe(state);
    expect(current.colors).toMatchObject({ locked: true, colors: shared.palettes.colors });
    expect(current.charts).toMatchObject({ locked: true, palettes: shared.palettes.sets });
    expect(current.general).toMatchObject({ locked: true, settings: shared.sqlFormat.general });
    expect(current.trino.settings).toMatchObject({ indent: 8, disabled: false, maxLineLength: 0 });
    expect(current.trino.overrides).toEqual(shared.sqlFormat.trino);
    expect(readSqlFormatLayers()).toEqual(shared.sqlFormat);
    const exported = exportSharedSettings();
    expect(exported).toEqual(shared);
    exported.palettes!.colors.length = 0;
    expect(current.colors.colors).toHaveLength(1);
    expect(previous.colors.add("#123456")).toBe(false);
    expect(previous.colors.remove("red")).toBe(false);
    expect(previous.charts.create("Ещё")).toBe(false);
    expect(previous.charts.restoreColors("pie", [], personal.palettes.sets[0].colors)).toBe(
      false,
    );
    expect(saveSqlFormatPreferences("trino", null)).toBe(false);
    expect(saveSqlFormatPreferences(undefined, { indent: 3 })).toBe(false);
    expect(saveFonts(defaultFonts)).toBe(false);
    expect(saveFonts(personal.fonts)).toBe(false);
    await act(async () => setProjectSettings({}));
    expect(current.colors.locked).toBe(false);
    expect(current.charts.locked).toBe(false);
    expect(current.general.locked).toBe(false);
    expect(exportSharedSettings()).toEqual(personal);
    expect(save).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
  });

  it("locks only present sections, even when empty, and never imports half of a blocked file", async () => {
    await act(async () => importSharedSettings(personal));
    await act(async () =>
      setProjectSettings({ source: ".mir", settings: { version: 1, sqlFormat: {} } }),
    );
    expect(current.trino.settings).toEqual(defaultSqlFormat);
    expect(readSqlFormatLayers()).toEqual({});
    expect(current.charts.locked).toBe(false);
    expect(() => importSharedSettings(shared)).toThrow(/SQL.*проектом/);
    expect(exportSharedSettings().palettes).toEqual(personal.palettes);
    await act(async () => importSharedSettings({ version: 1, palettes: shared.palettes }));
    expect(current.charts.palettes).toEqual(shared.palettes.sets);

    const palettes = { colors: [], sets: [] };
    await act(async () =>
      setProjectSettings({ source: ".mir", settings: { version: 1, palettes } }),
    );
    expect(current.colors.colors).toEqual([]);
    expect(current.charts.locked).toBe(true);
    expect(current.trino.locked).toBe(false);
    expect(() => importSharedSettings(shared)).toThrow(/Палитры.*проектом/);
    expect(readSqlFormatLayers()).toEqual(personal.sqlFormat);
    await act(async () => importSharedSettings({ version: 1, sqlFormat: shared.sqlFormat }));
    expect(exportSharedSettings()).toEqual({ ...shared, palettes, fonts: personal.fonts });

    await act(async () => setProjectSettings({ source: ".mir", error: "Ошибка чтения" }));
    expect(current.project.error).toBe("Ошибка чтения");
    expect(current.colors.locked).toBe(false);
    expect(exportSharedSettings()).toEqual({ ...shared, fonts: personal.fonts });
  });

  it("applies .mir fonts at startup and on edits, preserving authored fonts and personal choices", async () => {
    const inventory = vi.fn();
    vi.stubGlobal("queryLocalFonts", inventory);
    await act(async () => importSharedSettings(personal));
    stopFonts();
    await act(async () => {
      setProjectSettings({ source: ".mir", settings: { version: 1, fonts: shared.fonts } });
      stopFonts = initializeFonts();
    });
    const style = document.documentElement.style;
    expect(current.fonts).toEqual(shared.fonts);
    expect(current.code).toContain("Fira Code");
    expect(current.text).toBe("onest");
    expect(current.shape).toBe("marck");
    expect(current.table).toBe("display");
    expect(current.authored).toBe("serif");
    expect(style.getPropertyValue("--font-sans")).toContain("Пример Sans");
    expect(style.getPropertyValue("--font-mono")).toBe(current.code);
    expect(style.getPropertyValue("--font-table")).toContain("Roboto Condensed");
    expect(() => importSharedSettings(shared)).toThrow(/Шрифты.*проектом/);
    expect(exportSharedSettings()).toEqual({ ...personal, fonts: shared.fonts });

    await act(async () =>
      setProjectSettings({ source: ".mir", settings: { version: 1, fonts: defaultFonts } }),
    );
    expect(current.fonts).toEqual(defaultFonts);
    expect(style.getPropertyValue("--font-mono")).toContain("JetBrains Mono");
    expect(JSON.parse(localStorage.getItem(FONTS_STORAGE_KEY)!)).toEqual(personal.fonts);
    await act(async () => setProjectSettings({}));
    expect(current.fonts).toEqual(personal.fonts);
    expect(style.getPropertyValue("--font-mono")).toContain("Roboto Mono");
    expect(inventory).not.toHaveBeenCalled();
  });

  it("imports only font names and restores defaults without changing other sections", async () => {
    await act(async () => importSharedSettings(personal));
    await act(async () => importSharedSettings({ version: 1, fonts: shared.fonts }));
    expect(exportSharedSettings()).toEqual({ ...personal, fonts: shared.fonts });
    expect(JSON.parse(localStorage.getItem(FONTS_STORAGE_KEY)!)).toEqual(shared.fonts);
    await act(async () => importSharedSettings({ version: 1, fonts: defaultFonts }));
    expect(localStorage.getItem(FONTS_STORAGE_KEY)).toBeNull();
    expect(current.fonts).toEqual(defaultFonts);
    expect(exportSharedSettings()).toEqual({ ...personal, fonts: defaultFonts });
  });

  it("validates all sections and protects newer palette libraries before any writes", () => {
    const save = vi.spyOn(Storage.prototype, "setItem");
    expect(() =>
      importSharedSettings({
        ...shared,
        palettes: { colors: [], sets: [{ id: "x", name: "X", colors: ["?"] }] },
      }),
    ).toThrow(/palettes/);
    expect(save).not.toHaveBeenCalled();
    localStorage.setItem(SAVED_PALETTES_STORAGE_KEY, '{"version":2}');
    expect(() => importSharedSettings(personal)).toThrow(/новой версии/);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("rolls back updated and removed keys when the last write fails", async () => {
    await act(async () => importSharedSettings(personal));
    const stored = { ...localStorage };
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
      if (key === SAVED_PALETTES_STORAGE_KEY)
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      write.call(this, key, value);
    });
    const notifications = vi.spyOn(window, "dispatchEvent");
    expect(() => importSharedSettings(shared)).toThrow(/импортировать/);
    expect({ ...localStorage }).toEqual(stored);
    expect(current.fonts).toEqual(personal.fonts);
    expect(exportSharedSettings()).toEqual(personal);
    expect(notifications).not.toHaveBeenCalled();
  });
});
