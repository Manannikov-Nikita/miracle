// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as client from "../src/client/api";
import SettingsDialog from "../src/client/components/SettingsDialog";

let host: HTMLDivElement;
let root: Root;

function Harness() {
  const [open, setOpen] = useState(true);
  return createElement(
    "div",
    {},
    createElement("button", { onClick: () => setOpen(true) }, "Открыть настройки"),
    createElement(SettingsDialog, { open, onOpenChange: setOpen }),
  );
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(client, "api").mockRejectedValue(new Error("Нет подключения"));
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Harness)));
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function field() {
  return document.querySelector<HTMLInputElement>('input[aria-label="Поиск настроек"]')!;
}

function tabs() {
  return Array.from(
    document.querySelectorAll<HTMLButtonElement>(
      '[role="tablist"][aria-label="Разделы настроек"] [role="tab"]',
    ),
  ).filter((tab) => !tab.closest("[hidden]"));
}

function selected() {
  const active = tabs().filter((tab) => tab.getAttribute("aria-selected") === "true");
  expect(active).toHaveLength(1);
  const panel = document.getElementById(active[0].getAttribute("aria-controls")!);
  expect(panel?.hidden).toBe(false);
  expect(panel?.getAttribute("aria-labelledby")).toBe(active[0].id);
  return active[0];
}

async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function search(query: string) {
  return fill(field(), query);
}

async function key(target: HTMLElement, value: string) {
  await act(async () => {
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }),
    );
  });
}

async function click(label: string) {
  await act(async () =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click(),
  );
}

it("filters by section, heading and field without fetching data from hidden panels", async () => {
  expect(field().matches(".search-field > input")).toBe(true);
  expect(tabs()).toHaveLength(11);
  await search("Оформление");
  expect(selected().textContent).toBe("Оформление");
  expect(tabs().some((tab) => tab.textContent === "Хранилище")).toBe(false);
  await search("Надписи в фигурах");
  expect(selected().textContent).toBe("Шрифты");
  await search("Цвет текста презентации");
  expect(selected().textContent).toBe("Шрифты");
  expect(document.querySelector('.font-style-scopes [aria-pressed="true"]')?.textContent).toBe("Презентация");
  expect(document.querySelectorAll(".font-style-color")).toHaveLength(5);
  await search("  ЦВЕТА   сохраненные ");
  expect(selected().textContent).toBe("Палитра");
  await search("интерфейса тема");
  expect(selected().textContent).toBe("Оформление");
  await search("даты алиас");
  expect(selected().textContent).toBe("SQL-редактор");
  expect(client.api).not.toHaveBeenCalled();

  await search("Кэш снимков DuckDB");
  expect(selected().textContent).toBe("Хранилище");
  expect(client.api).toHaveBeenCalledTimes(1);
  expect(vi.mocked(client.api).mock.calls[0][0]).toBe("/api/settings/storage");
});

it("selects the first match when necessary and retains a matching section as results expand", async () => {
  await search("Оформление");
  await search("SQL");
  expect(selected()).toBe(tabs()[0]);
  await search("case then");
  expect(selected().textContent).toBe("Форматирование SQL");
  await search("SQL");
  expect(tabs().some((tab) => tab.textContent === "SQL-редактор")).toBe(true);
  expect(selected().textContent).toBe("Форматирование SQL");
});

it("moves focus and selection through visible tabs only, including wraparound", async () => {
  await search("Jupyter");
  const matches = tabs().map((tab) => tab.textContent);
  expect(matches.length).toBeGreaterThan(1);
  expect(matches.length).toBeLessThan(11);
  const last = matches.length - 1;
  for (const [action, position] of [
    ["Home", 0],
    ["ArrowDown", 1],
    ["ArrowUp", 0],
    ["ArrowUp", last],
    ["ArrowDown", 0],
    ["End", last],
  ] as const) {
    await key(selected(), action);
    expect(selected().textContent).toBe(matches[position]);
    expect(document.activeElement).toBe(selected());
  }
});

it("recovers from no results and clears the focused search on Escape without closing settings", async () => {
  await search("несуществующийпараметр");
  expect(tabs()).toHaveLength(0);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Ничего не найдено");
  await click("Очистить поиск настроек");
  expect(field().value).toBe("");
  expect(tabs()).toHaveLength(11);
  await search("Шрифты");
  await key(field(), "Escape");
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  expect(field().value).toBe("");
  expect(tabs()).toHaveLength(11);
});

it("resets the filter when reopening the same settings dialog", async () => {
  await search("Надписи в фигурах");
  await click("Закрыть");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => host.querySelector("button")!.click());
  expect(field().value).toBe("");
  expect(tabs()).toHaveLength(11);
});

it("preserves unsaved values when a query temporarily hides a form", async () => {
  const alias = () => document.querySelector<HTMLInputElement>(".date-alias-setting input")!;
  await search("алиас даты");
  await fill(alias(), "draft_date");
  await search("комментарий");
  expect(alias().closest("[hidden]")).not.toBeNull();
  await search("несуществующийпараметр");
  await search("алиас даты");
  expect(alias().closest("[hidden]")).toBeNull();
  expect(alias().value).toBe("draft_date");
  await click("Закрыть");
  await act(async () => host.querySelector("button")!.click());
  await search("алиас даты");
  expect(alias().value).not.toBe("draft_date");
});

it("keeps the active SQL dialect while typing a rule and switches for explicit dialects", async () => {
  const scope = () =>
    document.querySelector('[role="tabpanel"]:not([hidden]) button[aria-pressed="true"]')
      ?.textContent;
  await search("DuckDB длина строки");
  expect(scope()).toBe("DuckDB");
  for (const word of ["c", "ca", "case", "case then"]) {
    await search(word);
    expect(scope()).toBe("DuckDB");
  }
  await search("Общие длина строки");
  expect(scope()).toBe("Общие");
});
