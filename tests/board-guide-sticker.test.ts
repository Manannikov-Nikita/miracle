// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import BoardGuideSticker from "../src/client/board/BoardGuideSticker";

it("requires a corner resize and new text, keeps the result between lessons and resets on replay", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onComplete = vi.fn();
  const render = (active: boolean, key = 0) => act(async () => {
    root.render(createElement(BoardGuideSticker, { active, onComplete, key }));
  });
  const handle = () => host.querySelector<HTMLElement>('[role="slider"]')!;
  const note = () => host.querySelector<HTMLButtonElement>(".practice-sticker-open")!;
  const setText = (value: string) => act(async () => {
    const textarea = host.querySelector("textarea")!;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await render(true);
    const target = host.querySelector(".practice-sticker-target")!;
    target.getBoundingClientRect = () => new DOMRect(0, 0, 200, 200);
    handle().setPointerCapture = vi.fn();
    const pointer = (type: string, clientX: number) => act(async () => {
      const event = new MouseEvent(type, { bubbles: true, clientX, button: 0 });
      Object.defineProperty(event, "pointerId", { value: 1 });
      handle().dispatchEvent(event);
    });
    await pointer("pointerdown", 112);
    await pointer("pointermove", 180);
    expect(handle().getAttribute("aria-valuenow")).toBe("90");
    await pointer("pointercancel", 180);
    expect(handle().getAttribute("aria-valuenow")).toBe("56");
    await pointer("pointerdown", 112);
    await pointer("pointerup", 200);
    expect(handle()).toBeNull();
    await act(async () => note().click());
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    await setText("");
    await setText("Март");
    expect(onComplete).not.toHaveBeenCalled();
    await setText("Рост");
    await setText("Рост продаж");
    await render(false);
    await render(true);
    expect(note().textContent).toBe("Рост продаж");
    expect(onComplete).toHaveBeenCalledTimes(1);
    await render(true, 1);
    expect(handle().getAttribute("aria-valuenow")).toBe("56");
    await act(async () => {
      handle().dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(document.activeElement).toBe(note());
    expect(note().textContent).toBe("Март");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
