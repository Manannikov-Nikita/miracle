// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import SettingsDialog from "../src/client/components/SettingsDialog";
import * as client from "../src/client/api";
import { initializeAppearance, saveBoardBackground } from "../src/client/appearance";
import { readAutosaveInterval } from "../src/client/autosave-preferences";
import {
  SQL_FORMAT_STORAGE_KEY,
  sqlFormatStorageKey,
} from "../src/client/sql-format-preferences";
import { SAVED_COLORS_STORAGE_KEY } from "../src/client/colors/saved-colors";
import {
  SQL_COMMENT_STYLE_STORAGE_KEY,
  saveSqlCommentStyle,
  SQL_RELATION_COLORS_STORAGE_KEY,
  useSqlRelationColors,
} from "../src/client/sql-editor-preferences";
import * as gridPreferences from "../src/client/presentation-grid-preferences";
import { DEFAULT_PRESENTATION_GRID } from "../src/shared/presentation";

describe("saved color settings", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    localStorage.clear();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => {
      localStorage.clear();
      window.dispatchEvent(
        new StorageEvent("storage", { key: null, storageArea: localStorage }),
      );
      root.unmount();
    });
    host.remove();
    vi.unstubAllGlobals();
  });
  function element<T extends HTMLElement = HTMLElement>(label: string): T {
    const result = document.querySelector<T>(`[aria-label="${label}"]`);
    expect(result, label).toBeTruthy();
    return result!;
  }
  function button(text: string): HTMLButtonElement {
    const result = [...document.querySelectorAll("button")].find(
      (item) =>
        item.textContent?.trim() === text ||
        item.getAttribute("aria-label") === text,
    );
    expect(result, text).toBeTruthy();
    return result!;
  }
  async function click(text: string) {
    await act(async () => button(text).click());
  }
  async function input(label: string, value: string) {
    const field = element<HTMLInputElement>(label);
    await act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new Event("change", { bubbles: true }));
    });
    return field;
  }
  function saved() {
    return JSON.parse(localStorage.getItem(SAVED_COLORS_STORAGE_KEY)!)
      .colors as { id: string; name: string; color: string }[];
  }
  async function render() {
    function EditorPreference() {
      return createElement(
        "output",
        { id: "editor-colors" },
        String(useSqlRelationColors()),
      );
    }
    function Harness() {
      const [open, setOpen] = useState(false);
      return createElement(
        "div",
        {},
        createElement(
          "button",
          { onClick: () => setOpen(true) },
          "Открыть настройки",
        ),
        createElement(SettingsDialog, { open, onOpenChange: setOpen }),
        createElement(EditorPreference),
      );
    }
    await act(async () => root.render(createElement(Harness)));
    await act(async () => button("Открыть настройки").focus());
    await click("Открыть настройки");
  }
  function seed() {
    localStorage.setItem(
      SAVED_COLORS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        colors: [
          { id: "mint", name: "Мята", color: "#83F3C0" },
          { id: "blue", name: "Синий", color: "#0088FF" },
        ],
      }),
    );
  }
  function storageReport() {
    return {
      cleanup: { temporary: "reviewed", metadata: "schemas", duckdb: "cache", compact: "sqlite" },
      compact: { walBytes: 512, scratchBytes: 0, estimatedSavings: 128 },
      disk: {
        project: { bytes: 1024, count: 1 }, database: 6144, auxiliary: 512, cache: 512,
      },
      partial: false,
      snapshots: {
        pinned: { bytes: 2048, count: 1 },
        active: { bytes: 512, count: 1 },
        temporary: { bytes: 512, count: 2 },
        quotaBytes: 4096,
      },
      database: { images: 512, messages: 200, documents: 10, history: 16, metadata: 0, reusable: 0 },
    };
  }
  it("loads storage on demand, keeps quota separate from disk usage and refreshes after failure", async () => {
    const data = storageReport();
    const api = vi.spyOn(client, "api")
      .mockResolvedValueOnce(data)
      .mockRejectedValueOnce(new Error("Недоступно"))
      .mockResolvedValueOnce({
        ...data, partial: true,
        snapshots: { ...data.snapshots, quotaBytes: 3072 },
      });
    await render();
    expect(api).not.toHaveBeenCalled();
    await click("Хранилище");
    expect(api).toHaveBeenCalledWith("/api/settings/storage", { signal: expect.anything() });
    const panel = document.querySelector('[role="tabpanel"]:not([hidden])')!;
    expect(panel.textContent).toContain("8 КиБ");
    expect(panel.textContent).toContain("3 КиБ из 4 КиБ");
    expect(panel.textContent).toContain("Временные · 2");
    expect(panel.textContent).not.toContain("исчерпана");
    await click("Обновить");
    expect(panel.textContent).toContain("Повторить");
    await click("Повторить");
    expect(panel.textContent).toContain("≥ 8 КиБ");
    expect(panel.textContent).toContain("Квота снимков исчерпана");
    expect(panel.textContent).not.toContain("Повторить");
    await click("Палитра");
    expect(api.mock.calls[2]![1]?.signal?.aborted).toBe(true);
  });
  it("shows consequences before cleanup, allows cancellation and sends only the confirmed selection", async () => {
    const initial = storageReport();
    const after = storageReport();
    after.snapshots.temporary = { bytes: 0, count: 0 };
    const api = vi.spyOn(client, "api")
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(after);
    await render();
    await click("Хранилище");
    const panel = document.querySelector('[role="tabpanel"]:not([hidden])')!;
    await click("Очистить…");
    expect(panel.querySelector("input:checked")).toBeNull();
    expect(panel.textContent).toContain("≈ 128 Б");
    expect(element<HTMLInputElement>("Кэш схем подключений").disabled).toBe(true);
    await act(async () => element("Кэш снимков DuckDB").click());
    expect(panel.textContent).toContain("таблицам перестанут работать");
    await click("Отмена");
    expect(api).toHaveBeenCalledTimes(1);
    await click("Очистить…");
    await act(async () => element("Временные снимки SQL").click());
    expect(panel.textContent).toContain("без возможности отмены");
    expect(api).toHaveBeenCalledTimes(1);
    await click("Удалить снимки");
    expect(api.mock.calls[1]).toEqual(["/api/settings/storage/cleanup", {
      method: "POST", body: JSON.stringify({ action: "temporary", revision: "reviewed" }),
    }]);
    expect(api).toHaveBeenCalledTimes(3);
    expect(panel.textContent).toContain("Временные · 0");
    expect(panel.textContent).toContain("освободилось 512 Б");
    const compacted = storageReport();
    compacted.compact.walBytes = 0;
    compacted.disk.database += 128;
    api.mockResolvedValueOnce(undefined).mockResolvedValueOnce(compacted);
    await click("Очистить…");
    await act(async () => element("Сжатие базы SQLite").click());
    await click("Сжать базу");
    expect(panel.textContent).toContain("База и журнал занимают на 384 Б меньше");
  });
  it("stores a validated board background independently and lets the user return to the theme", async () => {
    await render();
    await click("Оформление");
    const trigger = button("Фон доски");
    expect(trigger.textContent).toContain("Как в теме");
    await act(async () => { expect(saveBoardBackground("#bAf")).toBe(true); });
    expect(trigger.textContent).toContain("#BBAAFF");
    expect(saveBoardBackground("url(test)")).toBe(false);
    expect(localStorage.getItem("miracle.board.background")).toBe("#bbaaff");
    await click("Фон доски");
    await click("Как в теме");
    expect(trigger.textContent).toContain("Как в теме");
    expect(localStorage.getItem("miracle.board.background")).toBeNull();
  });
  it("applies the selected appearance to the document and remembers it after reopening settings", async () => {
    await render();
    await click("Оформление");
    const option = (name: string) => document.querySelector<HTMLInputElement>(
      `[role="tabpanel"]:not([hidden]) input[type="radio"][value="${name}"]`,
    )!;
    expect(option("miracle").checked).toBe(true);
    await act(async () => option("material-light").click());
    expect(document.documentElement.dataset.appearance).toBe("material-light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("miracle.appearance")).toBe("material-light");
    await click("Закрыть");
    await click("Открыть настройки");
    expect(option("material-light").checked).toBe(true);
    await act(async () => option("material-dark").click());
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.appearance).toBe("material-dark");
    await act(async () => option("blueprint").click());
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.appearance).toBe("blueprint");
    expect(localStorage.getItem("miracle.appearance")).toBe("blueprint");
    expect(option("blueprint").closest("label")?.textContent).toContain("Чертёж");
  });
  it("restores the saved theme on startup and follows changes and resets from another tab", async () => {
    localStorage.setItem("miracle.appearance", "material-light");
    const cleanup = initializeAppearance();
    try {
      expect(document.documentElement.dataset.theme).toBe("light");
      await render();
      await click("Оформление");
      const checked = () => document.querySelector<HTMLInputElement>(
        '[role="tabpanel"]:not([hidden]) input[type="radio"]:checked',
      )?.value;
      expect(checked()).toBe("material-light");
      await act(async () => {
        localStorage.setItem("miracle.appearance", "material-dark");
        window.dispatchEvent(new StorageEvent("storage", { key: "miracle.appearance", storageArea: localStorage }));
      });
      expect(checked()).toBe("material-dark");
      expect(document.documentElement.dataset.theme).toBe("dark");
      await act(async () => {
        localStorage.clear();
        window.dispatchEvent(new StorageEvent("storage", { key: null, storageArea: localStorage }));
      });
      expect(checked()).toBe("miracle");
      expect(document.documentElement.dataset.appearance).toBe("miracle");
    } finally {
      cleanup();
    }
  });
  it("sets each autosave interval independently and follows changes from another browser tab", async () => {
    await render();
    await click("Автосохранение");
    const dropdowns = document.querySelectorAll<HTMLButtonElement>('[role="tabpanel"]:not([hidden]) [role="combobox"]');
    const [boards, files, notebooks] = dropdowns;
    expect(boards.textContent).toBe("Каждые 10 секунд");
    expect(files.textContent).toBe("Каждые 10 секунд");
    expect(notebooks.textContent).toBe("Каждые 10 секунд");
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    try {
      await act(async () => files.click());
      const interval = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find(item => item.textContent === "Каждые 15 секунд")!;
      await act(async () => interval.click());
      expect(readAutosaveInterval("files")).toBe(15_000);
      expect(files.textContent).toBe("Каждые 15 секунд");
      await act(async () => {
        localStorage.setItem("miracle.autosave.boards", "manual");
        window.dispatchEvent(new StorageEvent("storage", { key: "miracle.autosave.boards" }));
      });
      expect(boards.textContent).toBe("Вручную");
      expect(notebooks.textContent).toBe("Каждые 10 секунд");
      await click("Закрыть");
      await click("Открыть настройки");
      await click("Автосохранение");
      expect(document.querySelector('[role="tabpanel"]:not([hidden])')?.textContent).toContain("Каждые 15 секунд");
    } finally {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  });
  it("keeps explicit saves in the same footer and labels each panel through its tab", async () => {
    vi.spyOn(client, "api").mockResolvedValue({ query: "q", notebook: "n", board: "b", presentation: "p" });
    vi.spyOn(gridPreferences, "loadDefaultPresentationGrid").mockResolvedValue(DEFAULT_PRESENTATION_GRID);
    await render();
    for (const section of ["Проект", "SQL-редактор", "Презентации", "Автосохранение", "Форматирование SQL"]) {
      await click(section);
      const panel = document.querySelector('[role="tabpanel"]:not([hidden])')!;
      expect(panel.getAttribute("aria-labelledby")).toBe(button(section).id);
      expect(Array.from(panel.querySelectorAll("h3"), title => title.textContent)).not.toContain(section);
      if (["Проект", "SQL-редактор", "Презентации"].includes(section)) {
        const save = button("Сохранить");
        expect(save.closest(".settings-save")).toBeTruthy();
        expect(panel.contains(save.form)).toBe(true);
      }
    }
  });
  it("loads the workspace grid before editing and preserves its full draft on a save error", async () => {
    const loading = Promise.withResolvers<typeof DEFAULT_PRESENTATION_GRID>();
    const saving = Promise.withResolvers<typeof DEFAULT_PRESENTATION_GRID>();
    const load = vi.spyOn(gridPreferences, "loadDefaultPresentationGrid")
      .mockRejectedValueOnce(new Error("Временно недоступно"))
      .mockReturnValueOnce(loading.promise);
    const save = vi.spyOn(gridPreferences, "saveDefaultPresentationGrid")
      .mockRejectedValueOnce(new Error("Не удалось записать"))
      .mockReturnValueOnce(saving.promise);
    await render();
    expect(load).not.toHaveBeenCalled();
    await click("Презентации");
    const panel = document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')!;
    expect(panel.textContent).toContain("Не удалось загрузить параметры сетки");
    expect(panel.querySelector("form")).toBeNull();
    await click("Повторить");
    expect(panel.textContent).toContain("Загружаем настройки");
    expect(panel.querySelector("form")).toBeNull();

    const savedGrid = { ...DEFAULT_PRESENTATION_GRID, columns: 8, visible: true };
    await act(async () => loading.resolve(savedGrid));
    const fields = panel.querySelectorAll<HTMLInputElement>('input[type="number"]');
    expect(fields).toHaveLength(5);
    expect(fields[0].value).toBe("8");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
        .set!.call(fields[0], "10");
      fields[0].dispatchEvent(new Event("input", { bubbles: true }));
    });
    const show = panel.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    await act(async () => show.click());
    await click("Сохранить");
    expect(panel.textContent).toContain("Не удалось сохранить параметры сетки");
    expect(fields[0].value).toBe("10");
    expect(show.checked).toBe(false);
    await click("Сохранить");
    const next = { ...savedGrid, columns: 10, visible: false };
    expect(save).toHaveBeenLastCalledWith(next);
    expect(panel.textContent).toContain("Сохраняем настройки");
    expect(fields[0].disabled).toBe(true);
    await act(async () => saving.resolve(next));
    expect(panel.textContent).toContain("Настройки сетки сохранены");
  });
  it("previews saved SQL formatting, follows other windows and resets only formatting", async () => {
    localStorage.setItem(SQL_FORMAT_STORAGE_KEY, "broken");
    localStorage.setItem(SQL_RELATION_COLORS_STORAGE_KEY, "false");
    await render();
    await click("Форматирование SQL");
    const preview = () => element("Предпросмотр SQL").querySelector("code")!.textContent;
    const original = preview();
    expect(original).toContain("SELECT region      AS area,");
    expect(original).toContain("FROM sales_data\nGROUP BY region;");
    expect(original).toContain("WHERE day = {{date}}");
    const toggle = document.querySelector<HTMLInputElement>(".sql-format-align input")!;
    await act(async () => toggle.click());
    expect(preview()).toContain("SELECT region AS area,");
    expect(JSON.parse(localStorage.getItem(SQL_FORMAT_STORAGE_KEY)!)).toMatchObject({ alignAliases: false });
    await click("Закрыть");
    await click("Открыть настройки");
    expect(preview()).toContain("SELECT region AS area,");
    await act(async () => {
      localStorage.setItem(SQL_FORMAT_STORAGE_KEY, JSON.stringify({
        keywordCase: "lower", indent: 2, linesBetweenQueries: -1,
      }));
      window.dispatchEvent(new StorageEvent("storage", { key: SQL_FORMAT_STORAGE_KEY }));
    });
    expect(preview()).toContain("select region      as area,");
    expect(preview()).toContain("\n  sales_data as (select region,");
    expect(preview()).toContain(";\n\n\nselect");
    await click("Сбросить");
    expect(preview()).toBe(original);
    expect(localStorage.getItem(SQL_FORMAT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(SQL_RELATION_COLORS_STORAGE_KEY)).toBe("false");
  });
  it("inherits shared SQL settings live while keeping edited fields local to one dialect", async () => {
    localStorage.setItem(SQL_FORMAT_STORAGE_KEY, JSON.stringify({ indent: 2, keywordCase: "lower", clauseBody: "newLine" }));
    await render();
    await click("Форматирование SQL");
    const preview = () => element("Предпросмотр SQL").querySelector("code")!.textContent;
    expect(button("Общие").getAttribute("aria-pressed")).toBe("true");
    for (const dialect of ["ClickHouse", "DuckDB", "Trino"]) {
      await click(dialect);
      expect(preview()).toContain("select\n  region      as area,");
    }
    const toggle = document.querySelector<HTMLInputElement>(".sql-format-align input")!;
    await act(async () => toggle.click());
    expect(preview()).toContain("select\n  region as area,");
    await click("Общие");
    expect(preview()).toContain("select\n  region      as area,");
    await click("Trino");
    await act(async () => {
      localStorage.setItem(SQL_FORMAT_STORAGE_KEY, JSON.stringify({ indent: 4, keywordCase: "upper" }));
      window.dispatchEvent(new StorageEvent("storage", { key: SQL_FORMAT_STORAGE_KEY }));
    });
    expect(preview()).toContain("SELECT region AS area,");
    await click("Закрыть");
    await click("Открыть настройки");
    await click("Trino");
    expect(preview()).toContain("SELECT region AS area,");
    await click("DuckDB");
    expect(preview()).toContain("SELECT region      AS area,");
  });
  it("resets one SQL override or an entire dialect without changing other dialects", async () => {
    localStorage.setItem(SQL_FORMAT_STORAGE_KEY, JSON.stringify({ indent: 2, clauseBody: "newLine" }));
    localStorage.setItem(sqlFormatStorageKey("clickhouse"), JSON.stringify({ keywordCase: "lower" }));
    await render();
    await click("Форматирование SQL");
    await click("Trino");
    const preview = () => element("Предпросмотр SQL").querySelector("code")!.textContent;
    const key = sqlFormatStorageKey("trino");
    await act(async () => {
      localStorage.setItem(key, JSON.stringify({ indent: 8, alignAliases: false, linesBetweenQueries: -1, clauseBody: "fit" }));
      window.dispatchEvent(new StorageEvent("storage", { key }));
    });
    expect(preview()).toContain("SELECT region AS area,");
    await click("Вернуть общее значение: После SELECT, FROM, WHERE и GROUP BY");
    expect(preview()).toContain("SELECT\n        region AS area,");
    expect(preview()).toContain(";\n\n\nSELECT");
    await click("Вернуть общее значение: Отступ");
    expect(preview()).toContain("SELECT\n  region AS area,");
    await click("Сбросить");
    expect(preview()).toContain("SELECT\n  region      AS area,");
    await click("ClickHouse");
    expect(preview()).toContain("select\n  region      as area,");
    await click("Общие");
    expect(preview()).toContain("SELECT\n  region      AS area,");
  });
  it("keeps SQL settings search focused after clearing with Escape or the clear button", async () => {
    await render();
    await click("Форматирование SQL");
    const field = await input("Поиск правил форматирования", "join");
    await act(async () => {
      field.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape", bubbles: true, cancelable: true,
      }));
    });
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(field.hasAttribute("data-escape-scope")).toBe(false);
    await input("Поиск правил форматирования", "case");
    await act(async () => button("Очистить поиск настроек").focus());
    await click("Очистить поиск настроек");
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
  });
  it("searches across SQL sections and previews the selected dialect's rule", async () => {
    await render();
    await click("Форматирование SQL");
    await click("DuckDB");
    await input("Поиск правил форматирования", "case then");
    const preview = () => element("Предпросмотр SQL").querySelector("code")!.textContent!;
    const checkbox = [...document.querySelectorAll<HTMLLabelElement>(".sql-format-align")]
      .find(label => label.textContent?.trim() === "Выравнивать THEN")!.querySelector("input")!;
    expect(preview()).toContain("WHEN qty = 1 THEN");
    await act(async () => checkbox.click());
    const lines = preview().split("\n").filter(line => line.includes("THEN"));
    expect(lines).toHaveLength(2);
    expect(lines[0].indexOf("THEN")).toBe(lines[1].indexOf("THEN"));
    expect(JSON.parse(localStorage.getItem(sqlFormatStorageKey("duckdb"))!)).toEqual({caseAlignThen:true});
    await click("Вернуть общее значение: Выравнивать THEN");
    expect(preview()).toContain("WHEN qty = 1 THEN");
    await click("JOIN и CTE");
    expect(element<HTMLInputElement>("Поиск правил форматирования").value).toBe("");
    expect(preview()).toContain("LEFT JOIN");
    expect(localStorage.getItem(sqlFormatStorageKey("duckdb"))).toBeNull();
  });
  it("inherits CTE style and allows automatic wrapping to override a shared margin", async () => {
    localStorage.setItem(SQL_FORMAT_STORAGE_KEY, JSON.stringify({
      maxLineLength: 30, cteParentheses: "newLine",
    }));
    await render();
    await click("Форматирование SQL");
    const preview = () => element("Предпросмотр SQL").querySelector("code")!.textContent;
    await click("DuckDB");
    expect(preview()).toContain("sales_data AS\n    (SELECT");
    expect(preview()).toMatch(/price \* qty \+ tax\n +AS amount/);
    const width = document.querySelector<HTMLInputElement>(".sql-format-width input")!;
    expect(width.value).toBe("30");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(width, "");
      width.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(preview()).toContain("price * qty + tax AS amount");
    await click("Trino");
    expect(preview()).toMatch(/price \* qty \+ tax\n +AS amount/);
    await click("DuckDB");
    expect(preview()).toContain("price * qty + tax AS amount");
    await click("Вернуть общее значение: Длина строки");
    expect(preview()).toMatch(/price \* qty \+ tax\n +AS amount/);
  });
  it("defaults to SQL block comments and follows the editor preference across windows", async () => {
    await render();
    await click("SQL-редактор");
    const comment = () => document.querySelector('[id$="-sql-comment"]')!.textContent;
    expect(comment()).toContain("Многострочный");
    await act(async () => { saveSqlCommentStyle("line"); });
    expect(comment()).toContain("Построчный");
    expect(localStorage.getItem(SQL_COMMENT_STYLE_STORAGE_KEY)).toBe("line");
    await act(async () => {
      localStorage.removeItem(SQL_COMMENT_STYLE_STORAGE_KEY);
      window.dispatchEvent(new StorageEvent("storage", { key: SQL_COMMENT_STYLE_STORAGE_KEY }));
    });
    expect(comment()).toContain("Многострочный");
  });
  it("enables SQL relation colors by default and preserves explicit choices", async () => {
    await render();
    const editorValue = () =>
      document.querySelector("#editor-colors")!.textContent;
    expect(editorValue()).toBe("true");
    await click("SQL-редактор");
    const toggle = document.querySelector<HTMLInputElement>(
      '[role="tabpanel"]:not([hidden]) input[type="checkbox"]',
    )!;
    expect(toggle.checked).toBe(true);
    await act(async () => toggle.click());
    expect(toggle.checked).toBe(false);
    expect(editorValue()).toBe("false");
    expect(localStorage.getItem(SQL_RELATION_COLORS_STORAGE_KEY)).toBe("false");
    await click("Закрыть");
    await render();
    await click("SQL-редактор");
    const restored = document.querySelector<HTMLInputElement>(
      '[role="tabpanel"]:not([hidden]) input[type="checkbox"]',
    )!;
    expect(restored.checked).toBe(false);
    await act(async () => {
      localStorage.removeItem(SQL_RELATION_COLORS_STORAGE_KEY);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SQL_RELATION_COLORS_STORAGE_KEY,
          storageArea: localStorage,
        }),
      );
    });
    expect(restored.checked).toBe(true);
    expect(editorValue()).toBe("true");
  });
  it.each(["true", "false"])("reads the existing SQL colors key (%s)", async (value) => {
    localStorage.setItem(SQL_RELATION_COLORS_STORAGE_KEY, value);
    await render();
    expect(document.querySelector("#editor-colors")!.textContent).toBe(value);
  });
  it("switches settings panels from the keyboard and reports failed SQL settings writes", async () => {
    await render();
    const palette = button("Палитра");
    expect(
      palette.closest('[role="tablist"]')?.getAttribute("aria-orientation"),
    ).toBe("vertical");
    await act(async () => {
      palette.focus();
      palette.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      );
    });
    const sql = button("SQL-редактор");
    expect(document.activeElement).toBe(sql);
    expect(sql.getAttribute("aria-selected")).toBe("true");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
    const toggle = document.querySelector<HTMLInputElement>(
      '[role="tabpanel"]:not([hidden]) input[type="checkbox"]',
    )!;
    await act(async () => toggle.click());
    expect(toggle.checked).toBe(true);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "сохранить",
    );
  });
  it("keeps the palette name and actions in a compact row when creating or renaming", async () => {
    const style = document.createElement("style");
    // SettingsDialog loads its styles before the shared styles in main.tsx.
    style.textContent =
      readFileSync("src/client/colors/color-settings.css", "utf8") +
      readFileSync("src/client/styles.css", "utf8");
    document.head.append(style);

    function expectCompactForm(submitLabel: string) {
      const field = element<HTMLInputElement>("Название палитры");
      const form = field.form!;
      const layout = getComputedStyle(form);
      expect(layout.display).toBe("flex");
      expect(layout.flexDirection).toBe("row");
      expect(layout.alignItems).toBe("center");
      expect(parseFloat(layout.gap)).toBeLessThanOrEqual(10);
      expect(getComputedStyle(field).height).toBe("24px");
      for (const label of [submitLabel, "Отмена"]) {
        const action = button(label);
        expect(action.form).toBe(form);
        expect(getComputedStyle(action).minHeight).toBe("24px");
      }
    }

    try {
      await render();
      await click("Новая палитра");
      expectCompactForm("Создать");
      await input("Название палитры", "Продажи");
      await click("Создать");
      await click("Переименовать палитру · Продажи");
      expectCompactForm("Сохранить");
    } finally {
      style.remove();
    }
  });
  it("adds only the confirmed color to a named chart palette", async () => {
    await render();
    await click("Новая палитра");
    await input("Название палитры", "Продажи");
    await click("Создать");
    const swatches = () => element('Цвета палитры «Продажи»');
    const add = "Добавить цвет · Продажи";
    expect(swatches().querySelectorAll("button")).toHaveLength(1);

    await click(add);
    await input("HEX", "#ef4444");
    await act(async () =>
      element("Насыщенность и яркость").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    expect(swatches().querySelectorAll("button")).toHaveLength(1);

    await click(add);
    expect(element<HTMLInputElement>("HEX").value).toBe("3B82F6");
    expect(element("Насыщенность и яркость").tabIndex).toBe(0);
    expect(document.querySelector('[aria-label="Свой цвет"]')).toBeNull();
    expect(document.querySelector('[aria-label="Палитра цветов"]')).toBeNull();
    expect(document.querySelector(".miracle-color-heading h2")?.textContent).toBe("Продажи");
    await input("HEX", "#f59e0b");
    await click("Отмена");
    expect(swatches().querySelectorAll("button")).toHaveLength(1);

    await click(add);
    await input("HEX", "#ef4444");
    await act(async () =>
      element("Насыщенность и яркость").dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await input("HEX", "#22c55e");
    expect(swatches().querySelectorAll("button")).toHaveLength(1);
    await click("Добавить");
    expect(swatches().querySelectorAll("button")).toHaveLength(2);
    expect(swatches().querySelector("button")?.getAttribute("aria-label")).toContain(
      "#22C55E",
    );
    expect(swatches().lastElementChild?.getAttribute("aria-label")).toBe(add);
  });
  it("edits and removes only the selected swatch", async () => {
    await render();
    await click("Новая палитра");
    await input("Название палитры", "Продажи");
    await click("Создать");
    const add = "Добавить цвет · Продажи";
    await click(add);
    await input("HEX", "#ef4444");
    await click("Добавить");
    await click(add);
    await input("HEX", "#22c55e");
    await click("Добавить");

    await click("Изменить цвет 1 · #EF4444 · Продажи");
    await input("HEX", "#f59e0b");
    await click("Сохранить");
    expect(button("Изменить цвет 2 · #22C55E · Продажи")).toBeTruthy();

    await click("Изменить цвет 1 · #F59E0B · Продажи");
    await click("Удалить цвет");
    const swatches = element('Цвета палитры «Продажи»');
    expect([...swatches.querySelectorAll("button")].map((item) =>
      item.getAttribute("aria-label"),
    )).toEqual(["Изменить цвет 1 · #22C55E · Продажи", add]);
  });
  it("explains an empty palette and immediately persists a named color", async () => {
    await render();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Сохранённые цвета",
    );
    expect(document.body.textContent).toContain("Добавьте первый цвет");
    await input("Название нового цвета", "Мой акцент");
    await click("Добавить цвет");
    expect(saved()).toEqual([
      {
        id: expect.any(String),
        name: "Мой акцент",
        color: expect.stringMatching(/^#[0-9A-F]{6}$/),
      },
    ]);
    expect(element<HTMLInputElement>("Название цвета · Мой акцент").value).toBe(
      "Мой акцент",
    );
    expect(element<HTMLInputElement>("Название нового цвета").value).toBe("");
  });
  it("edits a saved name and color through the shared picker", async () => {
    seed();
    await render();
    const name = await input("Название цвета · Мята", "Акцент");
    await act(async () => name.blur());
    expect(saved()[0].name).toBe("Акцент");
    await click("Изменить цвет · Акцент");
    expect(element<HTMLInputElement>("Название цвета").value).toBe("Акцент");
    const title = await input("Название цвета", "Тёмный акцент");
    await act(async () => title.blur());
    expect(saved()[0].name).toBe("Тёмный акцент");
    const hex = await input("HEX", "#123abc");
    expect(hex.value).toBe("123abc");
    await act(async () =>
      hex.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    expect(saved()[0].color).toBe("#123ABC");
    expect(saved()[0].id).toBe("mint");
  });
  it("preserves a name being typed across cross-tab edits and syncs untouched names", async () => {
    seed();
    await render();
    const draft = await input("Название цвета · Мята", "Мой черновик");
    async function externalNames(mint: string, blue: string) {
      await act(async () => {
        localStorage.setItem(
          SAVED_COLORS_STORAGE_KEY,
          JSON.stringify({
            version: 1,
            colors: [
              { id: "mint", name: mint, color: "#83F3C0" },
              { id: "blue", name: blue, color: "#0088FF" },
            ],
          }),
        );
        window.dispatchEvent(
          new StorageEvent("storage", {
            key: SAVED_COLORS_STORAGE_KEY,
            storageArea: localStorage,
          }),
        );
      });
    }
    await externalNames("Другая вкладка", "Новое синее имя");
    expect(draft.value).toBe("Мой черновик");
    expect(
      element<HTMLInputElement>("Название цвета · Новое синее имя").value,
    ).toBe("Новое синее имя");
    await act(async () => draft.blur());
    expect(saved().map((color) => color.name)).toEqual([
      "Мой черновик",
      "Новое синее имя",
    ]);
    await externalNames("После сохранения", "Новое синее имя");
    expect(draft.value).toBe("После сохранения");
  });
  it("reorders and deletes saved colors accessibly", async () => {
    seed();
    await render();
    expect(button("Переместить выше · Мята").disabled).toBe(true);
    await click("Переместить выше · Синий");
    expect(saved().map((color) => color.id)).toEqual(["blue", "mint"]);
    expect(
      [
        ...document.querySelectorAll<HTMLInputElement>(
          '[aria-label^="Название цвета · "]',
        ),
      ].map((field) => field.value),
    ).toEqual(["Синий", "Мята"]);
    await click("Удалить цвет · Синий");
    expect(saved().map((color) => color.id)).toEqual(["mint"]);
  });
  it("shows a storage error and retains the unsaved new-color draft", async () => {
    await render();
    await input("Название нового цвета", "Не потерять");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota", "QuotaExceededError");
    });
    await click("Добавить цвет");
    expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(element<HTMLInputElement>("Название нового цвета").value).toBe(
      "Не потерять",
    );
    expect(
      document.querySelectorAll('[aria-label^="Название цвета · "]'),
    ).toHaveLength(0);
  });
  it("closes only the nested picker on Escape, then restores settings opener focus", async () => {
    await render();
    await click("Новый цвет");
    await act(async () =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Сохранённые цвета",
    );
    expect(document.querySelector('[aria-label="HEX"]')).toBeNull();
    await click("Закрыть");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(button("Открыть настройки"));
  });
});
