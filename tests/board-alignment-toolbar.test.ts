// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AlignmentToolbar } from "../src/client/board/AlignmentToolbar";

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(count: number, grouped = false) {
  const onAlign = vi.fn();
  await act(async () => root.render(createElement(AlignmentToolbar, {
    count, onAlign, canGroup: !grouped, canUngroup: grouped, locked: false, onGroup: vi.fn(),
  })));
  return onAlign;
}

const trigger = () => host.querySelector<HTMLButtonElement>('button[aria-label="Выравнивание"]');
const menu = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Выравнивание"]');
async function press(element: HTMLElement, key: string) {
  await act(async () => {
    element.focus();
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}
async function openMenu() {
  const button = trigger();
  expect(button).not.toBeNull();
  expect(menu()).toBeNull();
  await press(button!, "Enter");
  expect(button!.getAttribute("aria-expanded")).toBe("true");
  expect(menu()).not.toBeNull();
  return [...menu()!.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

it.each([
  [2, "Выровнять по левому краю", "left"],
  [3, "Распределить с равными интервалами по горизонтали", "distribute-x"],
] as const)("keeps the eight alignment commands in a dropdown for %i blocks", async (count, label, action) => {
  const onAlign = await render(count);
  expect(host.querySelector('[role="toolbar"]')?.textContent).not.toContain("Выбрано");
  expect(host.querySelector('button[aria-label^="Выровнять"]')).toBeNull();
  const items = await openMenu();
  expect(menu()!.getAttribute("aria-orientation")).toBe("horizontal");
  expect(items).toHaveLength(8);
  for (const item of items) {
    expect(item.querySelector("svg")).not.toBeNull();
    expect(item.textContent?.trim()).toBe("");
    expect(item.getAttribute("aria-label")).toBeTruthy();
    expect(item.title).toBe(item.getAttribute("aria-label"));
  }
  const distribution = items.filter(item => item.getAttribute("aria-label")?.startsWith("Распределить"));
  expect(distribution).toHaveLength(2);
  for (const item of distribution)
    expect(item.getAttribute("aria-disabled") === "true").toBe(count < 3);
  await act(async () => items.find(item => item.getAttribute("aria-label") === label)!.click());
  expect(onAlign).toHaveBeenCalledExactlyOnceWith(action);
  expect(menu()).toBeNull();
});

it("moves horizontally and skips disabled distribution commands in both directions", async () => {
  const onAlign = await render(2);
  const items = await openMenu();
  await press(items[0], "ArrowRight");
  expect(document.activeElement).toBe(items[1]);
  await press(items[0], "ArrowLeft");
  expect(document.activeElement).toBe(items[5]);
  await press(items[5], "ArrowRight");
  expect(document.activeElement).toBe(items[0]);
  expect(onAlign).not.toHaveBeenCalled();
});

it("returns focus to the alignment button on Escape without applying a command", async () => {
  const onAlign = await render(3);
  const items = await openMenu();
  await press(items[0], "Escape");
  expect(menu()).toBeNull();
  expect(onAlign).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(document.activeElement).toBe(trigger()));
});

it("keeps alignment hidden for an existing group", async () => {
  await render(3);
  expect(host.querySelector('button[aria-label="Сгруппировать"]')?.getAttribute("data-shortcut")).toBe("Mod+G");
  await render(3, true);
  expect(host.querySelector('button[aria-label="Разгруппировать"]')?.getAttribute("data-shortcut")).toBe("Mod+Shift+G");
  expect(trigger()).toBeNull();
  expect(host.querySelector('button[aria-label^="Выровнять"]')).toBeNull();
});
