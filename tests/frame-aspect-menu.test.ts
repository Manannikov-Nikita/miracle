// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import CanvasFormatBar from "../src/client/board/CanvasFormatBar";
import FrameAspectMenu from "../src/client/board/FrameAspectMenu";
import type { FrameSize } from "../src/client/board/frame-aspect";

let dispose: () => void;
afterEach(async () => {
  await act(async () => dispose());
  vi.unstubAllGlobals();
});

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

async function mount(initial = { width: 640, height: 360 }, initiallyLocked = false, disabled = false) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  dispose = () => { root.unmount(); host.remove(); };
  const resize = vi.fn<(size: FrameSize) => void>();
  const lock = vi.fn<(locked: boolean) => void>();
  function Editor() {
    const [size, setSize] = useState(initial);
    const [locked, setLocked] = useState(initiallyLocked);
    return createElement(CanvasFormatBar, null, createElement(FrameAspectMenu, {
      size, locked, disabled,
      onResize(next) { resize(next); setSize(next); },
      onLock(next) { lock(next); setLocked(next); },
    }));
  }
  await act(async () => root.render(createElement(Editor)));
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Пропорции фрейма"]')!;
  async function open() {
    await key(trigger, "ArrowDown");
    const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    const options = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const width = menu.querySelector<HTMLInputElement>('[aria-label="Ширина фрейма"]')!;
    const height = menu.querySelector<HTMLInputElement>('[aria-label="Высота фрейма"]')!;
    const checkbox = menu.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    return { menu, options, width, height, checkbox };
  }
  return { trigger, open, resize, lock };
}

it("navigates the frame presets as a grid and applies a ratio without changing the lock", async () => {
  const { trigger, open, resize, lock } = await mount();
  expect(trigger.textContent).toBe("16:9");
  const { menu, options } = await open();
  expect(trigger.closest('[role="toolbar"]')!.contains(menu)).toBe(false);
  expect(options.map(item => item.textContent)).toEqual([
    "Свой", "A4", "Letter", "16:9", "4:3", "1:1", "Телефон", "Планшет", "Браузер",
  ]);
  expect(options[3].getAttribute("aria-checked")).toBe("true");
  await act(async () => options[0].focus());
  await key(options[0], "ArrowDown");
  expect(document.activeElement).toBe(options[3]);
  await key(options[3], "ArrowRight");
  expect(document.activeElement).toBe(options[4]);
  await key(options[4], "Enter");
  expect(resize).toHaveBeenCalledOnce();
  expect(resize).toHaveBeenCalledWith({ width: 640, height: 480 });
  expect(lock).not.toHaveBeenCalled();
  expect(trigger.textContent).toBe("4:3");
});

it("commits once on Enter or blur and uses the checkbox for proportional edits", async () => {
  const { open, resize, lock } = await mount();
  const { width, height, checkbox } = await open();
  await act(async () => checkbox.click());
  expect(lock).toHaveBeenCalledWith(true);
  await type(width, "80");
  await type(width, "800");
  expect(resize).not.toHaveBeenCalled();
  await key(width, "Enter");
  expect(resize).toHaveBeenCalledOnce();
  expect(resize).toHaveBeenCalledWith({ width: 800, height: 450 });
  expect(height.value).toBe("450");
  await key(width, "Tab");
  expect(document.activeElement).toBe(height);
  await type(height, "540");
  await key(height, "Tab");
  expect(document.activeElement).toBe(checkbox);
  expect(resize).toHaveBeenCalledTimes(2);
  expect(resize).toHaveBeenLastCalledWith({ width: 960, height: 540 });
});

it("unlocks custom sizing without rounding the untouched dimension", async () => {
  const { open, resize, lock } = await mount({ width: 600.25, height: 350.75 }, true);
  const { options, width, height } = await open();
  await act(async () => options[0].click());
  expect(lock).toHaveBeenCalledWith(false);
  expect(document.activeElement).toBe(width);
  await key(width, "Tab");
  expect(resize).not.toHaveBeenCalled();
  await type(height, "350");
  await act(async () => height.blur());
  expect(resize).toHaveBeenCalledOnce();
  expect(resize).toHaveBeenCalledWith({ width: 600.25, height: 350 });
});

it("drops invalid and cancelled edits without resizing the frame", async () => {
  const { trigger, open, resize } = await mount();
  const { width, menu } = await open();
  await type(width, "");
  expect(width.getAttribute("aria-invalid")).toBe("true");
  await act(async () => width.blur());
  expect(width.value).toBe("640");
  await type(width, "760");
  await key(width, "Escape");
  expect(menu.isConnected).toBe(false);
  // Radix returns focus asynchronously. Reopening sooner can focus the
  // trigger outside the new portal and immediately dismiss it.
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(resize).not.toHaveBeenCalled();
  expect((await open()).width.value).toBe("640");
});

it("disables the trigger for a protected frame", async () => {
  const { trigger } = await mount(undefined, false, true);
  expect(trigger.disabled).toBe(true);
});
