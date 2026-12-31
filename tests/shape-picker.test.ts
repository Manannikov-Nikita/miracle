// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import ShapePicker from "../src/client/board/ShapePicker";
import type { ShapeTool } from "../src/client/board/canvas-tools";

it("closes after picking a shape and repeats the last tool from the main button", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.useFakeTimers();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onSelect = vi.fn();
  const onOpenChange = vi.fn();
  function Picker({ open }: { open: boolean }) {
    const [selectedType, onSelectedTypeChange] = useState<ShapeTool>("rounded-rectangle");
    return createElement(ShapePicker, { open, disabled: false, onSelect, onOpenChange, selectedType, onSelectedTypeChange });
  }
  const render = (open: boolean) => act(async () => {
    root.render(createElement(Picker, { open }));
  });
  const item = (name: string) => document.querySelector<HTMLElement>(
    `[role="menuitem"][aria-label="${name}"]`,
  )!;
  const current = () => document.querySelector('[role="menuitem"][aria-current="true"]')?.getAttribute("data-tool");
  try {
    await render(true);
    expect(document.body.style.pointerEvents).not.toBe("none");
    expect(current()).toBe("rounded-rectangle");
    expect(item("Стрелка").textContent).toBe("");
    expect(item("Стрелка").getAttribute("aria-keyshortcuts")).toBe("A");
    expect(item("Фигурная стрелка").hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(item("Прямоугольник").getAttribute("aria-keyshortcuts")).toBe("R");
    expect(item("Фрейм").getAttribute("aria-keyshortcuts")).toBe("F");
    expect(item("Линия")).not.toBeNull();
    expect(item("Фигурная стрелка")).not.toBeNull();
    const click = (element: Element) => act(async () => {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    });
    await click(item("Горизонтальный цилиндр"));
    const chosen = { kind: "shape", shape: "horizontal-cylinder" };
    expect(onSelect).toHaveBeenLastCalledWith(chosen, true);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(current()).toBe("horizontal-cylinder");

    const editor = host.appendChild(document.createElement("textarea"));
    await render(false);
    editor.focus();
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(document.activeElement).toBe(editor);
    const main = host.querySelector('[aria-label="Добавить фигуру"]')!;
    expect(main.getAttribute("data-tool")).toBe("horizontal-cylinder");
    await click(main);
    expect(onSelect.mock.calls).toEqual([[chosen, true], [chosen, true]]);
    await render(true);
    expect(current()).toBe("horizontal-cylinder");
    onOpenChange.mockClear();
    await act(async () => {
      item("Ромб").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "shape", shape: "diamond" }, false);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
