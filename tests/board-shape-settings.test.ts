// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import Inspector from "../src/client/board/Inspector";
import type { BoardNode } from "../src/shared/types";

const styledShape = {
  type: "rounded-rectangle" as const,
  fill: "#fef3c7",
  stroke: "#dc2626",
  strokeWidth: 4,
  strokeStyle: "dashed" as const,
  opacity: 0.7,
  cornerRadius: 22,
  textColor: "#172033",
  fontFamily: "serif" as const,
  fontSize: 30,
  bold: true,
  italic: true,
  underline: true,
  textAlign: "right" as const,
  verticalAlign: "bottom" as const,
};

describe("shape inspector", () => {
  let host: HTMLDivElement;
  let root: Root;
  let current: BoardNode;
  let changes: BoardNode[];

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    changes = [];
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
  });

  async function render(
    editable = true,
    presentation = false,
    shape: BoardNode["data"]["shape"] = styledShape,
    convertShape?: (id: string) => void,
  ) {
    function Board() {
      const [node, setNode] = useState<BoardNode>({
        id: "shape-1",
        type: "artifact",
        position: { x: 15, y: 30 },
        width: 240,
        height: 160,
        data: {
          title: "План",
          kind: "shape",
          text: "Первый шаг\nПродолжение",
          shape,
        },
      });
      current = node;
      return createElement(Inspector, {
        node,
        editable,
        presentation,
        canvasInk: "#eeeff0",
        presentationBackground: presentation ? "#808080" : undefined,
        convertShape,
        change(next) {
          changes.push(next);
          setNode(next);
        },
        close() {},
        openSource() {},
      });
    }
    await act(async () => root.render(createElement(Board)));
  }

  function field(label: string) {
    const input = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `input[aria-label="${label}"], textarea[aria-label="${label}"]`,
    );
    expect(input, label).not.toBeNull();
    return input!;
  }

  function button(label: string) {
    const result = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
    expect(result, label).not.toBeNull();
    return result!;
  }

  async function setValue(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const prototype =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
        target,
        value,
      );
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  function input(label: string, value: string) {
    return setValue(field(label), value);
  }

  async function click(label: string) {
    await act(async () => button(label).click());
  }

  async function openOpacity(label: "Заливка" | "Обводка") {
    await click(`Цвет · ${label}`);
    const picker = document.querySelector(".miracle-color-picker")!;
    expect(picker.querySelector('[aria-label="Свой цвет"]')?.getAttribute("aria-expanded")).toBe("false");
    const percent = picker.querySelector<HTMLInputElement>('input[type="number"][aria-label="Непрозрачность, %"]')!;
    const slider = picker.querySelector<HTMLInputElement>('input[type="range"][aria-label="Непрозрачность"]')!;
    expect(slider.min).toBe("0");
    expect(slider.max).toBe("100");
    return {
      percent,
      slider,
      close: () => act(async () => picker.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!.click()),
    };
  }

  async function customColor(label: string, value: string) {
    await click(`Цвет · ${label}`);
    const picker = document.querySelector('[role="dialog"]')!;
    const action = (name: string) => picker.querySelector<HTMLButtonElement>(
      `button[aria-label="${name}"]`,
    )!;
    await act(async () => action("Свой цвет").click());
    const hex = picker.querySelector<HTMLInputElement>('input[aria-label="HEX"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex, value);
      hex.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => action("Закрыть выбор цвета").click());
  }

  async function choose(label: string, optionLabel: string) {
    await act(async () => {
      button(label).focus();
      button(label).dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent?.trim() === optionLabel);
    expect(option, optionLabel).toBeDefined();
    await act(async () => {
      option!.focus();
      option!.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  }

  it.each([false, true])(
    "preserves inline text when changing font size on presentation=%s",
    async (presentation) => {
      await render(true, presentation);
      expect(host.querySelector("textarea")).toBeNull();
      await input("Размер текста", "36");
      expect(current.data.text).toBe("Первый шаг\nПродолжение");
      expect(current.data.shape).toEqual({ ...styledShape, fontSize: 36 });
      expect(current.id).toBe("shape-1");
      expect(current.position).toEqual({ x: 15, y: 30 });
      expect(current.data.title).toBe("План");
    },
  );

  it("edits each shape's styling without changing its type, title or text", async () => {
    for (const type of [
      "rectangle",
      "rounded-rectangle",
      "ellipse",
      "triangle",
      "diamond",
      "hexagon",
      "arrow",
    ] as const) {
      await render(true, false, { ...styledShape, type });
      expect(host.querySelector('[aria-label="Непрозрачность, %"]')).toBeNull();
      const fill = await openOpacity("Заливка");
      expect(fill.percent.value).toBe("70");
      await setValue(fill.slider, "50");
      expect(fill.percent.value).toBe("50");
      await fill.close();
      expect(current.data.shape).toEqual({
        ...styledShape,
        type,
        fillOpacity: 0.5,
      });
      expect(current.data.title).toBe("План");
      expect(current.data.text).toBe("Первый шаг\nПродолжение");
      expect(Boolean(host.querySelector('[aria-label="Скругление, %"]'))).toBe(
        type === "rectangle" || type === "rounded-rectangle",
      );
    }
  });

  it.each(["arrow", "line"] as const)("offers conversion of a %s to a native edge", async (type) => {
    const convert = vi.fn();
    await render(true, false, { type }, convert);
    const action = host.querySelector<HTMLButtonElement>(".shape-convert-connector button")!;
    expect(action.textContent).toContain("Превратить в связь");
    await act(async () => action.click());
    expect(convert).toHaveBeenCalledWith(current.id);
    expect(changes).toHaveLength(0);
    await render(false, true, { type }, convert);
    expect(host.querySelector<HTMLButtonElement>(".shape-convert-connector button")?.disabled).toBe(true);
  });

  async function clearFill() {
    await click("Цвет · Заливка");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Без заливки"]')!
        .click(),
    );
    const closePicker = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Закрыть выбор цвета"]',
    );
    if (closePicker) await act(async () => closePicker.click());
  }

  it.each([
    { presentation: false, stroke: "#eeeff0" },
    { presentation: true, stroke: "#20252b" },
  ])("keeps the outline when adding a fill on presentation=$presentation", async ({ presentation, stroke }) => {
    const shape = { type: "ellipse", fill: "transparent", strokeStyle: "dashed", strokeWidth: 3 } as const;
    await render(true, presentation, shape);
    const outline = () => button("Цвет · Обводка").getAttribute("aria-description");
    expect(outline()).toBe("Авто");
    await click("Цвет · Обводка");
    const first = document.querySelector<HTMLElement>('[aria-label="Базовые цвета"] button')!;
    expect(first.getAttribute("aria-label")).toBe("Авто");
    expect(first.title).toContain(stroke.toUpperCase());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!.click());
    await customColor("Заливка", "#abcdef");
    expect(current.data.shape).toEqual({ ...shape, fill: "#abcdef", stroke });
    expect(outline()).toBe(stroke.toUpperCase());
    await clearFill();
    expect(current.data.shape).toEqual({ ...shape, stroke });
  });

  it("keeps the legacy blue outline when clearing a fill", async () => {
    await render(true, false, { type: "rectangle", fill: "#abcdef" });
    await clearFill();
    expect(current.data.shape).toEqual({ type: "rectangle", fill: "transparent", stroke: "#3b82f6" });
  });

  it("keeps a disabled outline when filling a shape", async () => {
    const shape = { type: "triangle", fill: "transparent", stroke: "transparent", strokeWidth: 0 } as const;
    await render(true, false, shape);
    await customColor("Заливка", "#abcdef");
    expect(current.data.shape).toEqual({ ...shape, fill: "#abcdef" });
  });

  it("uses legacy opacity independently for fill and stroke until each is edited", async () => {
    await render();
    await clearFill();
    expect(current.data.shape).toEqual({ ...styledShape, fill: "transparent" });
    await customColor("Заливка", "#abcdef");
    await customColor("Обводка", "#102030");
    await input("Толщина обводки", "0");
    await choose("Стиль обводки", "Точечная");
    const stroke = await openOpacity("Обводка");
    expect(stroke.percent.value).toBe("70");
    await setValue(stroke.percent, "45.5");
    expect(stroke.percent.value).toBe("45.5");
    await stroke.close();
    const fill = await openOpacity("Заливка");
    expect(fill.percent.value).toBe("70");
    await setValue(fill.slider, "25");
    await fill.close();
    const reopened = await openOpacity("Обводка");
    expect(reopened.percent.value).toBe("45.5");
    await reopened.close();
    await input("Скругление, %", "50");
    expect(current.data.shape).toEqual({
      ...styledShape,
      fill: "#abcdef",
      stroke: "#102030",
      strokeWidth: 0,
      strokeStyle: "dotted",
      strokeOpacity: 0.455,
      fillOpacity: 0.25,
      cornerRadius: 50,
    });
  });

  it("keeps a zero fill opacity and never adds legacy opacity to a new slide shape", async () => {
    const shape = { type: "ellipse", fillOpacity: 0, strokeOpacity: 0.9 } as const;
    await render(true, true, shape);
    const fill = await openOpacity("Заливка");
    expect(fill.percent.value).toBe("0");
    await fill.close();
    const stroke = await openOpacity("Обводка");
    expect(stroke.percent.value).toBe("90");
    await setValue(stroke.percent, "60");
    await stroke.close();
    expect(current.data.shape).toEqual({ ...shape, strokeOpacity: 0.6 });
    expect(current.data.shape).not.toHaveProperty("opacity");
    expect(current.data.text).toBe("Первый шаг\nПродолжение");
  });

  it("keeps all three colors together and can remove only the outline", async () => {
    await render();
    expect([...host.querySelectorAll(".shape-colors button")].map(b => b.getAttribute("aria-label")))
      .toEqual(["Цвет · Заливка", "Цвет · Обводка", "Цвет · Текст"]);
    for (const label of ["Заливка", "Обводка", "Текст"]) {
      const trigger = button(`Цвет · ${label}`);
      expect(trigger.textContent).toBe(label);
      expect(trigger.querySelector(".miracle-color-chip")).toBeTruthy();
    }
    expect(host.querySelector(".shape-color-hex")).toBeNull();
    await click("Цвет · Обводка");
    const clear = document.querySelector<HTMLButtonElement>('[aria-label="Без обводки"]')!;
    expect(document.querySelector('[aria-label="Базовые цвета"]')?.firstElementChild).toBe(clear);
    await act(async () => clear.click());
    expect(current.data.shape).toEqual({ ...styledShape, stroke: "transparent" });
    expect(clear.getAttribute("aria-pressed")).toBe("true");
    expect(button("Цвет · Обводка").getAttribute("aria-description")).toBe("Без обводки");
  });

  it("edits line arrowheads while retaining legacy direction, rotation and styling", async () => {
    const lineShape = {
      ...styledShape,
      type: "line" as const,
      lineDirection: "diagonal-up" as const,
      rotation: 37,
    };
    await render(true, false, lineShape);
    expect(host.querySelector('[aria-label="Текст фигуры"]')).toBeNull();
    expect(host.querySelector('[aria-label="Цвет · Заливка"]')).toBeNull();
    expect(host.querySelector(".shape-color-hex")).toBeNull();
    await choose("Конец линии", "Стрелка");
    await choose("Начало линии", "Стрелка");
    expect(current.data.kind).toBe("shape");
    expect(current.data.shape).toEqual({
      ...lineShape,
      lineStart: "arrow",
      lineEnd: "arrow",
    });
    expect(current.position).toEqual({ x: 15, y: 30 });
    await choose("Конец линии", "Без стрелки");
    expect(current.data.shape).toEqual({
      ...lineShape,
      lineStart: "arrow",
      lineEnd: "none",
    });
    expect(current.data.title).toBe("План");
    expect(current.data.text).toBe("Первый шаг\nПродолжение");
    const stroke = await openOpacity("Обводка");
    await setValue(stroke.slider, "0");
    expect(current.data.shape).toEqual({ ...lineShape, lineStart: "arrow", lineEnd: "none", strokeOpacity: 0 });
  });

  it("opens the shared color picker instead of a system color input", async () => {
    await render();
    expect(host.querySelector('input[type="color"]')).toBeNull();
    await click("Цвет · Текст");
    const picker = document.querySelector('[role="dialog"]')!;
    expect(picker.querySelector('[aria-label="Палитра цветов"]')).toBeTruthy();
    expect(picker.querySelector('[aria-label="Непрозрачность, %"]')).toBeNull();
    expect(picker.querySelector('[aria-label="Непрозрачность"]')).toBeNull();
    expect(picker.textContent).toContain("Базовые цвета");
    expect(picker.textContent).not.toContain("Сохранённые цвета");
    expect(picker.querySelector('[aria-label="Свой цвет"]')?.getAttribute("aria-expanded")).toBe("false");
  });

  it("updates text formatting and both alignments without dropping shape styling", async () => {
    await render();
    await choose("Шрифт", "JetBrains Mono");
    await input("Размер текста", "42");
    await customColor("Текст", "#112233");
    await click("Жирный");
    await click("Курсив");
    await click("Подчёркнутый");
    const groups = [
      [
        "Выравнивание текста по горизонтали",
        ["Текст по левому краю", "Текст по центру", "Текст по правому краю"],
      ],
      [
        "Выравнивание текста по вертикали",
        ["Текст сверху", "Текст посередине", "Текст снизу"],
      ],
    ] as const;
    const [horizontal, vertical] = groups.map(([name, labels]) => {
      const group = host.querySelector<HTMLElement>(
        `[role="group"][aria-label="${name}"]`,
      )!;
      const buttons = [...group.querySelectorAll("button")];
      expect(
        buttons.map((button) => button.getAttribute("aria-label")),
      ).toEqual(labels);
      for (const button of buttons) {
        expect(button.title).toBe(button.getAttribute("aria-label"));
        expect(["true", "false"]).toContain(
          button.getAttribute("aria-pressed"),
        );
        expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(button.textContent?.trim()).toBe("");
      }
      return group;
    });
    expect(horizontal.parentElement).toBe(vertical.parentElement);
    const pressed = () =>
      [horizontal, vertical].map((group) =>
        [...group.querySelectorAll('button[aria-pressed="true"]')].map(
          (button) => button.getAttribute("aria-label"),
        ),
      );
    expect(pressed()).toEqual([["Текст по правому краю"], ["Текст снизу"]]);
    await click("Текст по левому краю");
    expect(pressed()).toEqual([["Текст по левому краю"], ["Текст снизу"]]);
    await click("Текст сверху");
    expect(pressed()).toEqual([["Текст по левому краю"], ["Текст сверху"]]);
    expect(current.data.shape).toEqual({
      ...styledShape,
      fontFamily: "mono",
      fontSize: 42,
      textColor: "#112233",
      bold: false,
      italic: false,
      underline: false,
      textAlign: "left",
      verticalAlign: "top",
    });
  });

  it("keeps invalid colors and numeric drafts out of saved data", async () => {
    await render();
    await customColor("Заливка", "#zzzzzz");
    await input("Толщина обводки", "13");
    const fill = await openOpacity("Заливка");
    await setValue(fill.percent, "101");
    await fill.close();
    await input("Скругление, %", "51");
    await input("Размер текста", "7");
    await input("Размер текста", "");
    expect(changes).toHaveLength(0);
    expect(current.data.shape).toEqual(styledShape);
  });

  it("blocks changes to locked shape formatting", async () => {
    await render(false);
    for (const target of host.querySelectorAll<
      HTMLButtonElement | HTMLInputElement
    >(".shape-settings button, .shape-settings input"))
      expect(target.disabled).toBe(true);
    await click("Жирный");
    await click("Цвет · Заливка");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await input("Размер текста", "36");
    expect(changes).toHaveLength(0);
    expect(current.data.title).toBe("План");
    expect(current.data.shape).toEqual(styledShape);
    expect(current.data.text).toBe("Первый шаг\nПродолжение");
  });

  it("keeps keyboard and clipboard events in shape controls", async () => {
    await render();
    const keys = vi.fn();
    const paste = vi.fn();
    document.addEventListener("keydown", keys);
    document.addEventListener("paste", paste);
    const target = field("Размер текста");
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
    );
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true }),
    );
    target.dispatchEvent(new Event("paste", { bubbles: true }));
    expect(keys).not.toHaveBeenCalled();
    expect(paste).not.toHaveBeenCalled();
    document.removeEventListener("keydown", keys);
    document.removeEventListener("paste", paste);
  });
});
