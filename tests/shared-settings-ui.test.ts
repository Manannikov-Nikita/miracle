// @vitest-environment jsdom
import { Blob as NodeBlob } from "node:buffer";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SettingsDialog from "../src/client/components/SettingsDialog";
import * as client from "../src/client/api";
import {
  defaultFonts,
  initializeFonts,
  readFonts,
} from "../src/client/font-preferences";
import { SAVED_COLORS_STORAGE_KEY } from "../src/client/colors/saved-colors";
import { SAVED_PALETTES_STORAGE_KEY } from "../src/client/colors/saved-palettes";
import { SQL_FORMAT_STORAGE_KEY } from "../src/client/sql-format-preferences";
import { setProjectSettings } from "../src/client/project-settings";
import { parseSharedSettings } from "../src/shared/shared-settings";
import { defaultTextStyles } from "../src/shared/font-preferences";

const palettes = {
  colors: [{ id: "sky", name: "Небо", color: "#78A9FF" }],
  sets: [{ id: "main", name: "Основная", colors: ["#87cfc0", "#78a9ff"] }],
};
const fonts = {
  ...defaultFonts,
  code: "fira",
  text: "caveat",
  interface: "onest",
} as const;
const sqlFormat = {
  general: { keywordCase: "lower" },
  duckdb: { keywordCase: "upper" },
} as const;
const settings = { version: 1, palettes, fonts, sqlFormat } as const;
let host: HTMLDivElement, root: Root, stopFonts: () => void;

function panel() {
  return document.querySelector<HTMLElement>(
    '[role="tabpanel"]:not([hidden])',
  )!;
}
function button(label: string) {
  const match = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent?.trim() === label ||
      item.getAttribute("aria-label") === label,
  );
  expect(match, label).toBeTruthy();
  return match!;
}
function checkbox(label: string) {
  return panel().querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  )!;
}
async function click(label: string) {
  await act(async () => button(label).click());
}
async function chooseFile(text: string) {
  const input = panel().querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([text], ".mir");
  Object.defineProperty(file, "text", { value: async () => text });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  stopFonts = initializeFonts();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(SettingsDialog, { open: true, onOpenChange: vi.fn() }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  stopFonts();
  setProjectSettings({});
  host.remove();
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows only the shared libraries, locks all five font roles and lets users browse SQL dialects", async () => {
  await act(async () => setProjectSettings({ source: ".mir", settings }));
  expect(panel().textContent).toContain("Только чтение · .mir");
  expect(panel().textContent).toContain("Основная");
  expect(panel().textContent).toContain("Небо");
  expect(panel().querySelector("input, button")).toBeNull();
  await click("Шрифты");
  expect(panel().querySelectorAll('[role="combobox"]:disabled')).toHaveLength(
    5,
  );
  expect(button("Сбросить всё").disabled).toBe(true);
  expect(button("Текст").textContent).toContain("Caveat");
  expect(
    document.documentElement.style.getPropertyValue("--font-mono"),
  ).toContain("Fira Code");
  await click("Форматирование SQL");
  expect(panel().querySelector("code")?.textContent).toContain("select region");
  await click("DuckDB");
  expect(panel().querySelector("code")?.textContent).toContain("SELECT region");
  expect(
    panel().querySelector(
      '[role="combobox"]:enabled, input[type="checkbox"]:enabled, input[type="number"]:enabled',
    ),
  ).toBeNull();
  expect(button("Сбросить").disabled).toBe(true);
  await click("Импорт и экспорт");
  expect(button("Импортировать").disabled).toBe(true);
  expect(button("Экспортировать").disabled).toBe(false);
  await act(async () => setProjectSettings({}));
  expect(button("Импортировать").disabled).toBe(false);
  await click("Шрифты");
  expect(button("Интерфейс").disabled).toBe(false);
  expect(readFonts()).toEqual(defaultFonts);
  expect(localStorage.length).toBe(0);
});

it("displays project text colors without enabling local edits", async () => {
  const board = defaultTextStyles.map((style, index) =>
    index === 1 ? { ...style, textColor: "role:accent" } : style);
  await act(async () => setProjectSettings({
    source: ".mir",
    settings: { ...settings, colorRoles: { accent: "#209aff" }, fonts: { ...fonts, textStyles: { board } } },
  }));
  await click("Шрифты");
  const body = button("Цвет текста стиля «Body»");
  expect(body.disabled).toBe(true);
  expect(body.textContent).toBe("#209AFF");
  expect(button("Цвет текста стиля «Small»").textContent).toBe("Авто");
  expect(localStorage.length).toBe(0);
});

it("explains project-only color roles during personal imports", async () => {
  await click("Импорт и экспорт");
  const colorRoles = { text: "#FFEECC" };
  await chooseFile(JSON.stringify({ version: 1, colorRoles }));
  expect(panel().querySelector('[role="alert"]')?.textContent).toContain("Роли цветов задаются в .mir");
  await chooseFile(JSON.stringify({ version: 1, palettes, colorRoles }));
  expect(panel().textContent).toContain("Роли цветов задаются в .mir");
  await click("Применить");
  expect(panel().textContent).toContain("Личные настройки обновлены");
});

it("previews a file before replacing personal preferences and rechecks locks during preview", async () => {
  await click("Импорт и экспорт");
  await chooseFile(JSON.stringify(settings));
  expect(panel().textContent).toContain("Fira Code");
  expect(panel().textContent).toContain("Палитр графиков — 1");
  await click("Отмена");
  expect(localStorage.length).toBe(0);
  await chooseFile(JSON.stringify(settings));
  await act(async () =>
    setProjectSettings({
      source: ".mir",
      settings: { version: 1, sqlFormat: {} },
    }),
  );
  expect(checkbox("Форматирование SQL").disabled).toBe(true);
  expect(checkbox("Форматирование SQL").checked).toBe(false);
  await act(async () => checkbox("Палитры и цвета").click());
  await click("Применить");
  expect(panel().textContent).toContain("Личные настройки обновлены");
  expect(localStorage.getItem(SQL_FORMAT_STORAGE_KEY)).toBeNull();
  expect(localStorage.getItem(SAVED_COLORS_STORAGE_KEY)).toBeNull();
  expect(readFonts()).toEqual(fonts);
  await click("Шрифты");
  expect(button("Интерфейс").textContent).toContain("Onest");
  expect(button("Интерфейс").disabled).toBe(false);
});

it("keeps local settings intact on invalid input and shows a project file error", async () => {
  await click("Импорт и экспорт");
  for (const text of [
    "{",
    JSON.stringify({ ...settings, fonts: { code: "unknown" } }),
  ]) {
    await chooseFile(text);
    expect(panel().querySelector('[role="alert"]')).toBeTruthy();
    expect(localStorage.length).toBe(0);
  }
  await act(async () =>
    setProjectSettings({ source: ".mir", error: "Ошибка JSON" }),
  );
  await click("Шрифты");
  expect(panel().textContent).toContain(".mir · Ошибка JSON");
  expect(button("Интерфейс").disabled).toBe(false);
});

it("downloads only selected preferences and excludes board, chart and query content", async () => {
  const content = {
    name: "Секретная доска",
    nodes: [{ title: "Тестовый график", data: [103] }],
  };
  localStorage.setItem("miracle:board-draft:local:id", JSON.stringify(content));
  localStorage.setItem(
    "miracle:query",
    "SELECT private_column FROM table_name",
  );
  localStorage.setItem(
    SAVED_PALETTES_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      palettes: [{ ...palettes.sets[0], chartId: "private", data: content }],
    }),
  );
  localStorage.setItem(
    SAVED_COLORS_STORAGE_KEY,
    JSON.stringify({ version: 1, colors: palettes.colors }),
  );
  await click("Импорт и экспорт");
  const create = vi.fn((_blob: Blob | MediaSource) => "blob:settings");
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    },
  );
  const clickLink = vi
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => {});
  await act(async () => checkbox("Форматирование SQL").click());
  await click("Экспортировать");
  expect(clickLink).toHaveBeenCalledOnce();
  const file = await (create.mock.calls[0][0] as Blob).text();
  expect(JSON.parse(file)).toEqual({
    version: 1,
    palettes,
    fonts: defaultFonts,
  });
  expect(() =>
    parseSharedSettings(JSON.stringify({ ...settings, boards: [content] })),
  ).toThrow();
  expect(() =>
    parseSharedSettings(
      JSON.stringify({
        ...settings,
        palettes: { ...palettes, charts: content.nodes },
      }),
    ),
  ).toThrow();
});

it("writes selected personal sections directly to .mir and skips locked sections on a later save", async () => {
  const post = vi.spyOn(client, "api");
  localStorage.setItem(
    SQL_FORMAT_STORAGE_KEY,
    JSON.stringify(sqlFormat.general),
  );
  localStorage.setItem(
    "miracle:board-draft:test:id",
    JSON.stringify({ title: "Тестовый график" }),
  );
  const initial = { version: 1, sqlFormat: { general: sqlFormat.general } };
  await click("Импорт и экспорт");
  await act(async () => checkbox("Палитры и цвета").click());
  await act(async () => checkbox("Шрифты").click());
  post.mockResolvedValueOnce({ source: ".mir", settings: initial });
  await click("Сохранить в .mir");
  expect(post).toHaveBeenCalledWith(
    "/api/settings/shared",
    expect.objectContaining({ method: "POST" }),
  );
  expect(JSON.parse(post.mock.calls[0][1]!.body as string)).toEqual(initial);
  expect(panel().textContent).toContain("Файл можно добавить в коммит");
  expect(button("Добавить в .mir").disabled).toBe(true);
  await act(async () => checkbox("Шрифты").click());
  post.mockResolvedValueOnce({
    source: ".mir",
    settings: { ...initial, fonts: defaultFonts },
  });
  await click("Добавить в .mir");
  expect(JSON.parse(post.mock.calls[1][1]!.body as string)).toEqual({
    version: 1,
    fonts: defaultFonts,
  });
  expect(localStorage.getItem(SQL_FORMAT_STORAGE_KEY)).toBe(
    JSON.stringify(sqlFormat.general),
  );
  await click("Шрифты");
  expect(button("Интерфейс").disabled).toBe(true);
});

it("keeps local edits available when a project save fails", async () => {
  vi.spyOn(client, "api").mockRejectedValueOnce(
    new Error("Файл изменился на диске"),
  );
  await click("Импорт и экспорт");
  await click("Сохранить в .mir");
  expect(panel().querySelector('[role="alert"]')?.textContent).toContain(
    "Файл изменился",
  );
  expect(button("Сохранить в .mir").disabled).toBe(false);
  await click("Шрифты");
  expect(button("Интерфейс").disabled).toBe(false);
});
