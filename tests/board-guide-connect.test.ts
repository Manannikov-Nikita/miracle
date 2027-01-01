// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import BoardGuideConnect from "../src/client/board/BoardGuideConnect";

let host: HTMLDivElement;
let root: Root;
let source: HTMLButtonElement;
let target: HTMLButtonElement;
const onComplete = vi.fn();

async function render(active: boolean) {
  await act(async () => root.render(createElement(BoardGuideConnect, { active, onComplete })));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render(true);
  [source, target] = host.querySelectorAll("button");
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onComplete.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("offers two-step activation with Escape and keeps completed work across pages", async () => {
  expect(source.tabIndex).toBe(0);
  expect(target.tabIndex).toBe(-1);
  await act(async () => source.click());
  expect(target.tabIndex).toBe(0);
  await act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(document.activeElement).toBe(source);
  await act(async () => target.click());
  expect(onComplete).not.toHaveBeenCalled();
  await act(async () => source.click());
  await act(async () => target.click());
  await render(false);
  await render(true);
  expect(host.querySelector(".guide-connect-done")).not.toBeNull();
  await act(async () => source.click());
  await act(async () => target.click());
  expect(onComplete).toHaveBeenCalledTimes(1);
});

it.each(["touch", "mouse"])("only completes a %s drag released over the chart", async pointerType => {
  Object.defineProperty(source, "setPointerCapture", { value: vi.fn() });
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(340, 48, 160, 104));
  vi.spyOn(source.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 500, 200));
  const fire = async (type: string, x: number) => {
    await act(async () => {
      source.dispatchEvent(new PointerEvent(type, {
        bubbles: true, pointerId: 7, isPrimary: true, pointerType, clientX: x, clientY: 100,
      }));
    });
  };
  await fire("pointerdown", 160);
  await fire("pointermove", 240);
  expect(host.querySelector(".guide-connect-line circle")?.getAttribute("cx")).toBe("240");
  await fire("pointerup", 250);
  expect(onComplete).not.toHaveBeenCalled();
  await fire("pointerdown", 160);
  await fire("pointermove", 390);
  expect(onComplete).not.toHaveBeenCalled();
  await fire("pointerup", 390);
  expect(onComplete).toHaveBeenCalledTimes(1);
});
