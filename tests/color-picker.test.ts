// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import ColorPicker from "../src/client/colors/ColorPicker";
import { saveAppearance, useThemeInk } from "../src/client/appearance";
import { setProjectSettings } from "../src/client/project-settings";
import ChartColors from "../src/client/board/ChartColors";
import { SAVED_PALETTES_STORAGE_KEY } from "../src/client/colors/saved-palettes";
import { Modal } from "../src/client/components/UI";
import { chooseSelectOption } from "./helpers/select";

describe("color picker", () => {
  let host: HTMLDivElement;
  let root: Root;
  let changes: string[];
  let current: string;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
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
    vi.restoreAllMocks();
  });
  async function render(
    value = "#ff0000",
    options: {
      disabled?: boolean;
      allowTransparent?: boolean;
      beside?: { current: HTMLElement };
    } = {},
  ) {
    function Harness() {
      const [color, setColor] = useState(value);
      current = color;
      return createElement(ColorPicker, {
        value: color,
        label: "Цвет",
        ...options,
        onChange(next) {
          changes.push(next);
          setColor(next);
        },
      });
    }
    await act(async () => root.render(createElement(Harness)));
  }
  function element<T extends HTMLElement = HTMLElement>(label: string) {
    const target = document.querySelector<T>(`[aria-label="${label}"]`);
    expect(target, label).not.toBeNull();
    return target!;
  }
  async function click(label: string) {
    await act(async () => element<HTMLButtonElement>(label).click());
  }
  async function pointerDown(target: Element) {
    await act(async () => {
      const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
      Object.defineProperty(event, "pointerType", { value: "mouse" });
      target.dispatchEvent(event);
    });
  }
  async function key(target: string | Element, key: string, shiftKey = false) {
    await act(async () =>
      (typeof target === "string" ? element(target) : target).dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          shiftKey,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
  }
  async function input(label: string, value: string) {
    await act(async () => {
      const target = element<HTMLInputElement>(label);
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(target, value);
      target.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  async function mode(value: string) {
    await chooseSelectOption(element("Формат цвета"), value);
  }

  it("shows a saved description once and applies its HEX over an existing theme reference", async () => {
    try {
      await render("role:accent");
      await click("Цвет");
      await act(async () => { saveAppearance("material-light"); });
      expect(element("Цвет").title).toContain("Акцент · #6750A4");
      await act(async () => setProjectSettings({ settings: {
        version: 1,
        colorRoles: { themes: { "material-light": { accent: "#2266DD" } } },
        palettes: { colors: [{ id: "c", name: "Текст основной", color: "#2266DD" }], sets: [] },
      } }));
      expect(element("Цвет").title).toContain("Акцент · #2266DD");
      expect(changes).toEqual([]);
      expect(document.querySelector('[aria-label="Роли цветов"]')).toBeNull();
      const saved = element("Сохранённые цвета");
      expect(saved.querySelectorAll("button")).toHaveLength(1);
      await click("Текст основной · #2266DD");
      expect(current).toBe("#2266dd");
      await act(async () => { saveAppearance("miracle"); });
      expect(element("Цвет").title).toContain("#2266DD");
      expect(changes).toEqual(["#2266dd"]);
    } finally {
      await act(async () => { setProjectSettings({}); saveAppearance("miracle"); });
    }
  });

  it("starts with palette and base swatches and reveals custom controls in the same dialog", async () => {
    await render("#aabbcc");
    await click("Цвет");
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector('[aria-label="Роли цветов"]')).toBeNull();
    const disclosure = element("Свой цвет");
    const controls = document.getElementById(
      disclosure.getAttribute("aria-controls")!,
    )!;
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(controls.hasAttribute("inert")).toBe(true);
    expect(element("HEX").matches(":disabled")).toBe(true);
    expect(element("Насыщенность и яркость").tabIndex).toBe(-1);
    expect(dialog.querySelector('[aria-label="Сохранённые цвета"]')).toBeNull();
    expect(dialog.querySelector('[aria-label="Без заливки"]')).toBeNull();
    expect(
      dialog.querySelector('[role="group"]')?.getAttribute("aria-label"),
    ).toBe("Палитра «Стандартная»");
    await click("Стандартная · #82AAFF");
    expect(current).toBe("#82aaff");
    await click("Свой цвет");
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(controls.hasAttribute("inert")).toBe(false);
    expect(element<HTMLInputElement>("HEX").value).toBe("82AAFF");
    await input("HEX", "aa0022");
    await click("Свой цвет");
    expect(element("HEX").matches(":disabled")).toBe(true);
    expect(disclosure.textContent).toContain("#AA0022");
    expect(document.querySelector('[role="dialog"]')).toBe(dialog);
    await click("Свой цвет");
    await click("Закрыть выбор цвета");
    await click("Цвет");
    expect(element("Свой цвет").getAttribute("aria-expanded")).toBe("false");
    expect(current).toBe("#aa0022");
  });

  it("uses the first base swatch for automatic colors and keeps manual overrides across themes", async () => {
    let override: string | undefined;
    function Heading() {
      const { text } = useThemeInk();
      const [color, setColor] = useState<string>();
      override = color;
      return createElement(ColorPicker, {
        label: "Заголовок",
        value: color ?? text,
        onChange: setColor,
        defaultOption: {
          color: text,
          label: "Авто",
          selected: color === undefined,
          onSelect: () => setColor(undefined),
        },
      });
    }
    await act(async () => root.render(createElement(Heading)));
    await click("Заголовок");
    const base = element("Базовые цвета");
    const auto = element("Авто");
    expect(base.firstElementChild).toBe(auto);
    expect(base.children).toHaveLength(14);
    expect(auto.matches(".miracle-color-swatch")).toBe(true);
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    expect(auto.title).toContain("#EEEFF0");
    expect(document.querySelector(".miracle-color-no-fill")).toBeNull();
    await click("Базовый цвет #3B82F6");
    expect(auto.getAttribute("aria-pressed")).toBe("false");
    const palettes = new Set<string>();
    for (const theme of ["miracle", "blueprint", "material-dark", "material-light"] as const) {
      await act(async () => { saveAppearance(theme); });
      palettes.add([...base.children].slice(1).map(item => item.getAttribute("title")).join());
      expect(override).toBe("#3b82f6");
      expect(element("Палитра цветов").textContent).toBe("Стандартная");
    }
    expect(palettes.size).toBe(4);
    expect(auto.title).toContain("#1D1B20");
    await click("Авто");
    expect(override).toBeUndefined();
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { saveAppearance("miracle"); });
    expect(auto.title).toContain("#EEEFF0");
    expect(element("Свой цвет").textContent).toContain("#EEEFF0");
    expect(override).toBeUndefined();
  });

  it("offers user palettes first, skips empty ones and switches palettes without committing a color", async () => {
    localStorage.setItem(
      SAVED_PALETTES_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        palettes: [
          { id: "empty", name: "Пустая", colors: [] },
          { id: "live", name: "Моя", colors: ["#143456"] },
        ],
      }),
    );
    await render();
    await click("Цвет");
    const select = element("Палитра цветов");
    expect(select.textContent).toBe("Моя");
    await click("Моя · #143456");
    await key("Палитра цветов", "ArrowDown");
    const menu = document.querySelector('[role="listbox"]')!;
    expect(menu.textContent).not.toContain("Пустая");
    expect(
      [...menu.querySelectorAll(".select-group-label")].map(
        (el) => el.textContent,
      ),
    ).toEqual(["Моя палитра", "Встроенная палитра"]);
    expect(menu.closest(".miracle-color-picker")).toBeNull();
    await pointerDown(menu.querySelector('[role="option"]')!);
    expect(menu.isConnected).toBe(true);
    expect(select.isConnected).toBe(true);
    await key(menu, "Escape");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(select);
    await chooseSelectOption(select, "Холодная");
    expect(select.textContent).toBe("Холодная");
    expect(current).toBe("#143456");
    await click("Холодная · #75B9F2");
    expect(current).toBe("#75b9f2");
  });

  it("offers only the chart's embedded palette even after its library entry was removed", async () => {
    const onChange = vi.fn();
    await act(async () =>
      root.render(
        createElement(ChartColors, {
          result: {
            columns: [{ id: "count", name: "Продажи", type: "Int32" }],
          },
          spec: {
            kind: "bar",
            x: "date",
            y: ["count"],
            legend: true,
            customPalette: {
              id: "removed",
              name: "Отчёт",
              colors: ["#123abc", "#321cab"],
            },
          },
          disabled: false,
          onChange,
        }),
      ),
    );
    const section = host.querySelector<HTMLDetailsElement>(".board-chart-series-colors")!;
    await act(async () => {
      section.open = true;
      section.dispatchEvent(new Event("toggle"));
    });
    expect(element("Цвет · Продажи").title).toBe("#123ABC");
    await key("Цвет · Продажи", "ArrowDown");
    const items = [...document.querySelectorAll('[role="menuitemradio"]')];
    expect(items.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Отчёт · #123ABC",
      "Отчёт · #321CAB",
    ]);
    expect(items[0].getAttribute("aria-checked")).toBe("true");
    expect(items[0].closest('[role="menu"]')?.textContent).not.toContain("Отчёт");
    expect(document.querySelector('[aria-label="Палитра цветов"]')).toBeNull();
    expect(document.querySelector('[aria-label="Свой цвет"]')).toBeNull();
    expect(document.querySelector('[aria-label="HEX"]')).toBeNull();
    await click("Отчёт · #321CAB");
    expect(items[1].isConnected).toBe(true);
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0][0].seriesStyles).toEqual({
      '["count",null,null]': { color: "#321cab" },
    });
  });

  it("discards invalid drafts on collapse without changing the last valid color", async () => {
    await render("#123456");
    await click("Цвет");
    await click("Свой цвет");
    await input("HEX", "invalid");
    await key("HEX", "Enter");
    expect(element("HEX").getAttribute("aria-invalid")).toBe("true");
    await click("Свой цвет");
    expect(changes).toEqual([]);
    expect(current).toBe("#123456");
    await click("Свой цвет");
    expect(element<HTMLInputElement>("HEX").value).toBe("123456");
    expect(element("HEX").hasAttribute("aria-invalid")).toBe(false);
  });

  it("opens a custom dialog and commits only valid HEX drafts", async () => {
    await render();
    await click("Цвет");
    await click("Свой цвет");
    expect(document.querySelector('input[type="color"]')).toBeNull();
    await input("HEX", "#12");
    await key("HEX", "Enter");
    expect(changes).toEqual([]);
    expect(element("HEX").getAttribute("aria-invalid")).toBe("true");
    await input("HEX", "AbC");
    await key("HEX", "Enter");
    expect(current).toBe("#aabbcc");
  });

  it("validates RGB/HSL channels without treating empty as zero", async () => {
    await render();
    await click("Цвет");
    await click("Свой цвет");
    await mode("RGB");
    await input("Красный (R)", "");
    await key("Красный (R)", "Enter");
    expect(changes).toEqual([]);
    await input("Красный (R)", "256");
    await key("Красный (R)", "Enter");
    expect(changes).toEqual([]);
    await input("Красный (R)", "128");
    await key("Красный (R)", "Enter");
    expect(current).toBe("#800000");
    await mode("HSL");
    await input("Оттенок (H)", "120");
    await input("Насыщенность (S)", "100");
    await input("Светлота (L)", "50");
    await key("Светлота (L)", "Enter");
    expect(current).toBe("#00ff00");
  });

  it("retains a chosen hue and saturation while passing through black", async () => {
    await render("#0000ff");
    await click("Цвет");
    await click("Свой цвет");
    await key("Насыщенность и яркость", "End");
    expect(current).toBe("#000000");
    await input("Оттенок", "120");
    expect(current).toBe("#000000");
    await key("Насыщенность и яркость", "ArrowUp", true);
    expect(current).toBe("#001a00");
  });

  it("applies base and saved colors and saves the current color", async () => {
    await render("#123456");
    await click("Цвет");
    await click("Сохранить текущий цвет");
    const saved = document.querySelector<HTMLElement>(
      '[aria-label="Сохранённые цвета"]',
    );
    expect(saved?.querySelectorAll("button")).toHaveLength(1);
    await click("Базовый цвет #DBEAFE");
    expect(current).toBe("#dbeafe");
    await act(async () =>
      saved!.querySelector<HTMLButtonElement>("button")!.click(),
    );
    expect(current).toBe("#123456");
  });

  it("closes on an outside pointerdown even when the canvas stops propagation", async () => {
    await render();
    const canvas = host.appendChild(document.createElement("div"));
    const handlePress = vi.fn((event: Event) => event.stopPropagation());
    canvas.addEventListener("pointerdown", handlePress);
    await click("Цвет");
    await pointerDown(element("Свой цвет"));
    expect(document.querySelector(".miracle-color-picker")).not.toBeNull();
    await pointerDown(canvas);
    expect(handlePress).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".miracle-color-picker")).toBeNull();
    expect(element("Цвет").getAttribute("aria-expanded")).toBe("false");
    expect(changes).toEqual([]);
  });

  it("commits a focused short HEX value before closing on the first outside press", async () => {
    await render();
    await click("Цвет");
    await click("Свой цвет");
    await act(async () => element("HEX").focus());
    await input("HEX", "AbC");
    expect(changes).toEqual([]);
    await pointerDown(document.body);
    expect(document.querySelector(".miracle-color-picker")).toBeNull();
    expect(changes).toEqual(["#aabbcc"]);
  });

  it("restores trigger focus after Escape and isolates canvas shortcuts", async () => {
    const boardKey = vi.fn();
    document.addEventListener("keydown", boardKey);
    await render();
    await click("Цвет");
    await click("Свой цвет");
    await key("HEX", "Delete");
    document.removeEventListener("keydown", boardKey);
    expect(boardKey).not.toHaveBeenCalled();
    const boardMenu = vi.fn();
    document.addEventListener("contextmenu", boardMenu);
    await act(async () => {
      element("HEX").dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true }),
      );
    });
    document.removeEventListener("contextmenu", boardMenu);
    expect(boardMenu).not.toHaveBeenCalled();
    await key("HEX", "Escape");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(element("Цвет"));
  });

  it("allows transparency only when requested and honors disabled state", async () => {
    await render("#ff0000", { allowTransparent: true });
    await click("Цвет");
    const base = element("Базовые цвета");
    const clear = element("Без заливки");
    expect(base.firstElementChild).toBe(clear);
    expect(clear.title).toBe("Без заливки");
    expect(clear.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelector(".miracle-color-no-fill")).toBeNull();
    await click("Без заливки");
    expect(current).toBe("transparent");
    expect(clear.getAttribute("aria-pressed")).toBe("true");
    await click("Базовый цвет #FFFFFF");
    expect(current).toBe("#ffffff");
    expect(clear.getAttribute("aria-pressed")).toBe("false");
    await click("Закрыть выбор цвета");
    await render("#ff0000", { disabled: true });
    await click("Цвет");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(element<HTMLButtonElement>("Цвет").disabled).toBe(true);
  });

  it("hides unsupported eyedropper and does not report cancellation as an error", async () => {
    await render();
    await click("Цвет");
    await click("Свой цвет");
    expect(document.querySelector('[aria-label="Пипетка"]')).toBeNull();
    await click("Закрыть выбор цвета");
    vi.stubGlobal(
      "EyeDropper",
      class {
        open() {
          return Promise.reject(new DOMException("Cancelled", "AbortError"));
        }
      },
    );
    await click("Цвет");
    await click("Свой цвет");
    await click("Пипетка");
    expect(changes).toEqual([]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("restores the controlled color when the owner rejects a change", async () => {
    await act(async () =>
      root.render(
        createElement(ColorPicker, {
          value: "#123456",
          label: "Цвет",
          onChange: () => false,
        }),
      ),
    );
    await click("Цвет");
    await click("Свой цвет");
    await input("HEX", "abcdef");
    expect(element<HTMLInputElement>("HEX").value).toBe("123456");
    expect(
      document.querySelector('[aria-label="Текущий цвет #123456"]'),
    ).not.toBeNull();
    await click("Базовый цвет #DBEAFE");
    expect(
      document.querySelector('[aria-label="Текущий цвет #123456"]'),
    ).not.toBeNull();
  });

  it("retains HSL hue intent for gray before saturation is increased", async () => {
    await render("#808080");
    await click("Цвет");
    await click("Свой цвет");
    await mode("HSL");
    await input("Оттенок (H)", "120");
    await key("Насыщенность и яркость", "ArrowRight", true);
    expect(current).toBe("#738073");
  });

  it("clamps captured pointer drags and stops updating after pointer cancellation", async () => {
    await render();
    await click("Цвет");
    await click("Свой цвет");
    const surface = element("Насыщенность и яркость");
    surface.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 100,
      bottom: 100,
      width: 100,
      height: 100,
      x: 0,
      y: 0,
      toJSON() {},
    });
    const captures = new Set<number>();
    surface.setPointerCapture = (id) => {
      captures.add(id);
    };
    surface.hasPointerCapture = (id) => captures.has(id);
    surface.releasePointerCapture = (id) => {
      captures.delete(id);
    };
    const pointer = async (type: string, x: number, y: number) =>
      act(async () => {
        const event = new MouseEvent(type, {
          clientX: x,
          clientY: y,
          bubbles: true,
          cancelable: true,
          button: 0,
        });
        Object.defineProperty(event, "pointerId", { value: 7 });
        surface.dispatchEvent(event);
      });
    await pointer("pointerdown", 50, 50);
    expect(current).toBe("#804040");
    await pointer("pointermove", -100, 150);
    expect(current).toBe("#000000");
    await pointer("pointercancel", 50, 50);
    expect(captures.size).toBe(0);
    await pointer("pointermove", 100, 0);
    expect(current).toBe("#000000");
  });

  it("keeps the selected text visible beside a floating toolbar on either side", async () => {
    let toolbarX = 45;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this === host) return new DOMRect(toolbarX, 100, 415, 38);
        return this.classList.contains("miracle-color-picker")
          ? new DOMRect(0, 0, 258, 279)
          : new DOMRect(toolbarX + 350, 105, 28, 28);
      },
    );
    await render("#143a37", { beside: { current: host } });
    await click("Цвет");
    const panel = document.querySelector<HTMLElement>(".miracle-color-picker")!;
    expect(panel.style.left).toBe("468px");
    expect(panel.style.top).toBe("100px");
    toolbarX = 570;
    window.dispatchEvent(new Event("resize"));
    expect(panel.style.left).toBe("304px");
    expect(panel.style.top).toBe("100px");
  });

  it("keeps the same side of the trigger through expansion and clamps at the edge", async () => {
    let panelHeight = 170;
    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: () => void) {}
        observe(target: HTMLElement) {
          if (target.classList.contains("miracle-color-picker"))
            resize = this.callback;
        }
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains("miracle-color-picker")
          ? new DOMRect(0, 0, 258, panelHeight)
          : new DOMRect(850, 492, 30, 30);
      },
    );
    await render();
    await click("Цвет");
    const panel = document.querySelector<HTMLElement>(".miracle-color-picker")!;
    expect(panel.style.top).toBe("314px");
    await click("Свой цвет");
    for (panelHeight of [220, 260, 380, 520, 460, 315, 170]) {
      resize();
      expect(parseFloat(panel.style.top)).toBe(Math.max(8, 484 - panelHeight));
    }
  });

  it("anchors the panel on its first portal mount and clamps it inside the viewport", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const isPanel = this.classList.contains("miracle-color-picker");
        return {
          left: isPanel ? 0 : 1000,
          top: isPanel ? 0 : 600,
          right: isPanel ? 272 : 1030,
          bottom: isPanel ? 460 : 630,
          width: isPanel ? 272 : 30,
          height: isPanel ? 460 : 30,
          x: 0,
          y: 0,
          toJSON() {},
        };
      },
    );
    await render();
    await click("Цвет");
    const panel = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(panel.style.left).toBe("744px");
    expect(panel.style.top).toBe("132px");
  });

  it("closes only the picker inside a parent modal and restores its trigger", async () => {
    await act(async () =>
      root.render(
        createElement(Modal, {
          open: true,
          onOpenChange() {},
          title: "Настройки",
          children: createElement(ColorPicker, {
            value: "#123456",
            label: "Цвет",
            onChange() {},
          }),
        }),
      ),
    );
    await click("Цвет");
    await click("Свой цвет");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(2);
    await key("HEX", "Escape");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(document.activeElement).toBe(element("Цвет"));
  });

  it("ignores an eyedropper result received after the picker closes", async () => {
    let finish!: (value: { sRGBHex: string }) => void;
    vi.stubGlobal(
      "EyeDropper",
      class {
        open() {
          return new Promise<{ sRGBHex: string }>((resolve) => {
            finish = resolve;
          });
        }
      },
    );
    await render();
    await click("Цвет");
    await click("Свой цвет");
    await click("Пипетка");
    await click("Закрыть выбор цвета");
    await act(async () => {
      finish({ sRGBHex: "#123456" });
    });
    expect(changes).toEqual([]);
    expect(document.body.style.pointerEvents).toBe("");
  });

  it("retains HSL saturation intent at black until brightness increases", async () => {
    await render("#000000");
    await click("Цвет");
    await click("Свой цвет");
    await mode("HSL");
    await input("Оттенок (H)", "240");
    await input("Насыщенность (S)", "100");
    await key("Насыщенность и яркость", "ArrowUp", true);
    expect(current).toBe("#00001a");
  });
});
