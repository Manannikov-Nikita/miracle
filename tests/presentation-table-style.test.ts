// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { BoardNode } from "../src/shared/types";
import { createEmptyVisualTable } from "../src/shared/visual-table";
import { contrastRatio } from "../src/client/board/chart-surface";
import Inspector from "../src/client/board/Inspector";
import { presentationTableStyle } from "../src/client/board/presentation-table-style";

it.each([
  ["#ffffff", undefined],
  ["#172033", undefined],
  ["#777777", undefined],
  ["#123441", "#f0ffff"],
])("keeps all text readable on %s and %s", (background, end) => {
  const { appearance, fill, alternateColor, lowContrast } =
    presentationTableStyle(undefined, undefined, background, end);
  expect(appearance).toMatchObject({
    headerFontSize: 22,
    rowFontSize: 20,
    verticalLines: false,
    horizontalLines: true,
    striped: true,
  });
  if (end || background === "#777777") expect(fill).toBeDefined();
  else expect(fill).toBe(background);
  expect(
    contrastRatio(appearance.rowColor, fill ?? background),
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(appearance.headerColor, appearance.headerBackground),
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(alternateColor, appearance.alternateBackground),
  ).toBeGreaterThanOrEqual(4.5);
  expect(lowContrast).toBe(false);
});

it("keeps an opaque matching surface in Auto mode even with no inset", () => {
  const style = presentationTableStyle(
    { alternateBackground: "#d0e4ff" },
    { mode: "auto", padding: 0 },
    "#e1efff",
  );
  expect(style.fill).toBe("#e1efff");
  expect(style.appearance.alternateBackground).toBe("#d0e4ff");
});

it("keeps dark text on both row fills of a medium-gray custom surface", () => {
  const style = presentationTableStyle(
    undefined,
    { mode: "solid", color: "#777777" },
    "#ffffff",
  );
  expect(style.appearance.rowColor).toBe(style.alternateColor);
  expect(style.lowContrast).toBe(false);
});

it("keeps manually selected medium-gray ink readable in auto mode", () => {
  const style = presentationTableStyle(
    { headerColor: "#777777", rowColor: "#777777" },
    undefined,
    "#777777",
  );
  expect(style.appearance.rowColor).toBe("#777777");
  expect(style.lowContrast).toBe(false);
});

it("preserves authored settings and resolves light and dark rows separately", () => {
  const saved = {
    rowFontSize: 12,
    rowBackground: "#ffffff",
    alternateBackground: "#111111",
    headerBackground: "#000000",
    headerColor: "#888888",
    verticalLines: true,
    horizontalLines: false,
  };
  const style = presentationTableStyle(
    saved,
    { mode: "solid", color: "#005577" },
    "#ffffff",
  );
  expect(style.fill).toBe("#005577");
  expect(style.appearance).toMatchObject(saved);
  expect(
    contrastRatio(style.appearance.rowColor, saved.rowBackground),
  ).toBeGreaterThanOrEqual(4.5);
  expect(
    contrastRatio(style.alternateColor, saved.alternateBackground),
  ).toBeGreaterThanOrEqual(4.5);
  expect(saved).not.toHaveProperty("rowColor");
});

it("keeps a gradient visible in transparent mode and flags contrast risks", () => {
  const style = presentationTableStyle(
    undefined,
    { mode: "transparent", padding: 20 },
    "#000000",
    "#ffffff",
  );
  expect(style.fill).toBeUndefined();
  expect(style.padding).toBe(0);
  expect(style.appearance.rowBackground).toBeUndefined();
  expect(style.appearance.headerBackground).toMatch(/^#[a-f0-9]{8}$/);
  expect(style.appearance.alternateBackground).toMatch(/^#[a-f0-9]{8}$/);
  expect(style.lowContrast).toBe(true);
});

it("shows slide defaults without saving inferred settings and resets only appearance", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const initial: BoardNode = {
    id: "n",
    type: "artifact",
    slideId: "s",
    position: { x: 40, y: 30 },
    data: {
      kind: "table",
      title: "",
      visualTable: createEmptyVisualTable(),
      slideTable: { offset: 4, limit: 6 },
    },
  };
  let current = initial;
  function Wrapper({ presentation }: { presentation: boolean }) {
    const [node, change] = useState(initial);
    current = node;
    return createElement(Inspector, {
      node,
      change,
      presentation,
      editable: true,
      close() {},
      openSource() {},
    });
  }
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find(
      (item) => item.textContent === text,
    )!;
  const checkbox = (text: string) =>
    [...host.querySelectorAll("label")]
      .find((item) => item.textContent === text)!
      .querySelector("input")!;
  const size = () =>
    host.querySelector<HTMLInputElement>('[aria-label="Размер текста строк"]')!
      .value;
  const surface = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Цвет подложки"]');
  const padding = () =>
    host.querySelector<HTMLInputElement>('[aria-label="Отступ, пикс."]');
  const edit = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!
        .set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  try {
    await act(async () =>
      root.render(createElement(Wrapper, { presentation: true })),
    );
    await act(async () => button("Вид").click());
    expect(surface()?.classList.contains("is-compact")).toBe(true);
    expect(padding()?.value).toBe("0");
    expect(current.data.slideTable).toEqual({ offset: 4, limit: 6 });
    await edit(padding()!, "12");
    expect(current.data.slideTable).toEqual({
      offset: 4,
      limit: 6,
      surface: { mode: "auto", padding: 12 },
    });
    expect(size()).toBe("20");
    expect(checkbox("Вертикальные линии").checked).toBe(false);
    expect(checkbox("Чередовать фон строк").checked).toBe(true);
    await act(async () => surface()!.click());
    const picker = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const pick = (label: string) =>
      act(async () => {
        const target = picker.querySelector<HTMLButtonElement>(
          `button[aria-label="${label}"]`,
        );
        expect(target, label).not.toBeNull();
        target!.click();
      });
    const auto = picker.querySelector('[aria-label="Базовые цвета"] button')!;
    expect(auto.getAttribute("aria-label")).toBe("Авто");
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    await pick("Базовый цвет #FFFFFF");
    expect(current.data.slideTable).toEqual({
      offset: 4,
      limit: 6,
      surface: { mode: "solid", color: "#ffffff", padding: 12 },
    });
    expect(auto.getAttribute("aria-pressed")).toBe("false");
    expect(padding()?.value).toBe("12");
    await pick("Свой цвет");
    await edit(
      picker.querySelector<HTMLInputElement>('[aria-label="HEX"]')!,
      "123ABC",
    );
    const custom = { color: "#123abc", padding: 12 };
    expect(current.data.slideTable?.surface).toEqual({
      mode: "solid",
      ...custom,
    });
    await pick("Без подложки");
    expect(padding()).toBeNull();
    expect(current.data.slideTable?.surface).toEqual({
      mode: "transparent",
      ...custom,
    });
    await pick("Авто");
    expect(current.data.slideTable?.surface).toEqual({ mode: "auto", ...custom });
    expect(padding()?.value).toBe("12");
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    await pick("Закрыть выбор цвета");
    expect(current.data.table).toBeUndefined();
    await act(async () => checkbox("Чередовать фон строк").click());
    expect(current.data.table?.appearance).toEqual({ striped: false });
    await act(async () => button("Сбросить оформление").click());
    expect(current.data.table?.appearance).toBeUndefined();
    expect(current.data.slideTable).toEqual({ offset: 4, limit: 6 });
    await act(async () =>
      root.render(createElement(Wrapper, { presentation: false })),
    );
    expect(surface()).toBeNull();
    expect(size()).toBe("12");
    expect(checkbox("Вертикальные линии").checked).toBe(true);
    expect(checkbox("Чередовать фон строк").checked).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  }
});
