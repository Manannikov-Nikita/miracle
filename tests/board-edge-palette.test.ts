// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BoardEdgeToolbar from "../src/client/board/BoardEdgeToolbar";
import type { BoardEdgeAppearance } from "../src/shared/types";

describe("compact arrow color palette", () => {
  let host: HTMLDivElement;
  let root: Root;
  let changes: BoardEdgeAppearance[];
  const closeToolbar = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    changes = [];
    closeToolbar.mockClear();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  async function render() {
    function Harness() {
      const [appearance, setAppearance] = useState<BoardEdgeAppearance>({});
      return createElement(BoardEdgeToolbar, {
        appearance,
        onChange: (patch) => {
          changes.push(patch);
          setAppearance((old) => ({ ...old, ...patch }));
        },
        onEdit() {},
        onDelete() {},
        onClose: closeToolbar,
      });
    }
    await act(async () => root.render(createElement(Harness)));
  }
  const trigger = () =>
    host.querySelector<HTMLButtonElement>('button[aria-label="Цвет линии"]')!;
  function button(label: string) {
    const buttons = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button');
    return [...buttons].find(item =>
      (item.getAttribute("aria-label") ?? item.textContent?.trim()) === label,
    )!;
  }
  async function key(element: HTMLElement, value: string) {
    await act(async () => {
      element.dispatchEvent(
        new KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true }),
      );
    });
    await settle();
  }
  async function settle() {
    // Radix returns focus after its portal unmounts.
    await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
  }
  async function open() {
    await act(async () => trigger().click());
    return document.querySelector<HTMLElement>('[role="dialog"]')!;
  }
  async function choose(label: string) {
    await act(async () => button(label).click());
    await settle();
  }

  it("uses a compact theme chip and offers the shared picker without an extra close action", async () => {
    await render();
    expect(host.querySelector('[aria-label="Закрыть свойства стрелки"]')).toBeNull();
    expect(trigger().querySelector(".miracle-color-chip")).not.toBeNull();
    expect(trigger().getAttribute("aria-description")).toBe("По умолчанию");
    const dialog = await open();
    expect(dialog.querySelector('[aria-label="Палитра цветов"]')).not.toBeNull();
    expect(dialog.querySelector('[aria-label="Без заливки"]')).toBeNull();
    expect(button("По умолчанию").getAttribute("aria-pressed")).toBe("true");
    await choose("Применить");
    expect(changes).toEqual([]);
  });

  it("stages palette and custom colors in a single undo step and restores the theme", async () => {
    await render();
    const dialog = await open();
    await choose("Базовый цвет #3B82F6");
    expect(button("Базовый цвет #3B82F6").getAttribute("aria-pressed")).toBe("true");
    expect(button("По умолчанию").getAttribute("aria-pressed")).toBe("false");
    await choose("Свой цвет");
    const hex = dialog.querySelector<HTMLInputElement>('[aria-label="HEX"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(hex, "5C4E9A");
      hex.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(changes).toEqual([]);
    await choose("Применить");
    expect(changes).toEqual([{ color: "#5c4e9a" }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    await open();
    await choose("Применить");
    expect(changes).toHaveLength(1);
    await open();
    await choose("По умолчанию");
    expect(changes).toEqual([{ color: "#5c4e9a" }, { color: undefined }]);
    await open();
    expect(button("По умолчанию").getAttribute("aria-pressed")).toBe("true");
  });

  it("dismisses a draft first and then the toolbar on a second Escape", async () => {
    await render();
    await open();
    await choose("Базовый цвет #3B82F6");
    await key(button("Применить"), "Escape");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger());
    expect(closeToolbar).not.toHaveBeenCalled();
    expect(changes).toEqual([]);
    await key(trigger(), "Escape");
    expect(closeToolbar).toHaveBeenCalledTimes(1);
  });
});
