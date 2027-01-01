// @vitest-environment jsdom
import { ReactFlowProvider } from "@xyflow/react";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { PresentationSlide } from "../src/shared/types";
import SlideTools from "../src/client/board/SlideTools";

let dispose: () => void;
afterEach(async () => {
  await act(async () => dispose());
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

async function mount(initial: Partial<PresentationSlide> = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  const change = vi.fn<(patch: Partial<PresentationSlide>) => void>();
  function Editor() {
    const [slide, setSlide] = useState<PresentationSlide>({
      id: "s", title: "Заголовок", background: "#ffffff", ...initial,
    });
    return createElement(SlideTools, {
      slide,
      onChange(patch) {
        change(patch);
        setSlide(current => ({ ...current, ...patch }));
      },
    });
  }
  await act(async () => root.render(createElement(ReactFlowProvider, {
    initialWidth: 1000, initialHeight: 700, children: createElement(Editor),
  })));
  return change;
}

const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
async function key(target: HTMLElement, key: string) {
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}
async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps the legacy dimensions until a slide preset is selected", async () => {
  const change = await mount();
  const menu = field("Пропорции слайда");
  expect(menu.textContent).toBe("16:9");
  await key(menu, "ArrowDown");
  expect(field("Ширина слайда").value).toBe("1600");
  expect(field("Высота слайда").value).toBe("900");
  expect(change).not.toHaveBeenCalled();
  await key(field("4:3"), "Enter");
  expect(change).toHaveBeenCalledWith({ width: 1600, height: 1200 });
});

it("respects the slide limits for direct and proportional edits", async () => {
  const change = await mount({ width: 1280, height: 720, lockAspectRatio: true });
  await key(field("Пропорции слайда"), "ArrowDown");
  const width = field("Ширина слайда");
  const height = field("Высота слайда");
  expect(width.min).toBe("160");
  expect(height.max).toBe("8192");
  await type(width, "159");
  await key(width, "Enter");
  expect(change).not.toHaveBeenCalled();
  await type(height, "8000");
  await key(height, "Enter");
  expect(change).toHaveBeenCalledWith({ width: 8192, height: 4608 });
});

it("edits slide paint from the shared palette and remembers the gradient while toggling it", async () => {
  const change = await mount();
  await act(async () => field("Фон слайда").click());
  await act(async () => field("Базовый цвет #000000").click());
  expect(change).toHaveBeenLastCalledWith({ background: "#000000" });
  await act(async () => field("Закрыть выбор цвета").click());
  // Radix restores focus after the dialog unmounts. Opening another menu
  // before that callback runs lets it steal focus and dismiss the menu.
  await vi.waitFor(() => expect(document.activeElement).toBe(field("Фон слайда")));
  const gradient = field("Градиент фона");
  await act(async () => gradient.focus());
  await key(gradient, "ArrowDown");
  const toggle = document.querySelector<HTMLInputElement>(".slide-gradient-toggle input")!;
  await act(async () => toggle.click());
  expect(field("Второй цвет")).not.toBeNull();
  const angle = field("Угол градиента");
  await type(angle, "45");
  expect(change).toHaveBeenLastCalledWith({ backgroundGradient: { angle: 45, endColor: "#e0e7ff" } });
  await act(async () => toggle.click());
  expect(change).toHaveBeenLastCalledWith({ backgroundGradient: null });
  await act(async () => toggle.click());
  expect(field("Угол градиента").value).toBe("45");
});
