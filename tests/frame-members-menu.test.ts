// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FrameMembersMenu from "../src/client/board/FrameMembersMenu";
import type { BoardFrame } from "../src/shared/board-frames";
import type { BoardNode } from "../src/shared/types";

const frame: BoardFrame = {
  layout: "free", childIds: ["a", "b"], gap: 12, padding: 18, background: "#123456", cornerRadius: 8,
};
const nodes: BoardNode[] = ["a", "b", "c"].map(id => ({
  id, type: "artifact", position: { x: 0, y: 0 }, data: { kind: "note", title: id },
}));
let root: Root;
let host: HTMLDivElement;
let current: BoardFrame;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function render(initial: BoardFrame, canEdit = (_id: string) => true) {
  function Toolbar() {
    const [value, change] = useState(initial);
    current = value;
    return createElement(FrameMembersMenu, {
      node: {
        id: "frame", type: "artifact", position: { x: 0, y: 0 },
        data: { kind: "frame", title: "Результаты", frame: value },
      },
      nodes, disabled: false, change, canEdit,
    });
  }
  return act(async () => root.render(createElement(Toolbar)));
}

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
async function open() {
  await act(async () => {
    const trigger = button("Блоки во фрейме");
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
  expect(document.querySelector('[aria-label="Добавить блок во фрейм"]')).toBeNull();
  expect(document.querySelector('[aria-label="Раскладка фрейма"]')).toBeNull();
}

it("offers only explicit frame members and respects locks when detaching", async () => {
  await render(frame, id => id !== "a");
  await open();
  expect(button("Вынести из фрейма: a").disabled).toBe(true);
  expect(button("Вынести из фрейма: c")).toBeNull();
  expect(button("Переместить выше: b")).toBeNull();
  expect(document.querySelector('[aria-label="Между блоками, px"]')).toBeNull();
  await act(async () => button("Вынести из фрейма: b").click());
  expect(current).toEqual({ ...frame, childIds: ["a"] });
});

it("hides the menu once the last explicit member is detached", async () => {
  await render({ ...frame, childIds: ["a"] });
  await open();
  await act(async () => button("Вынести из фрейма: a").click());
  expect(current).toEqual({ ...frame, childIds: [] });
  expect(button("Блоки во фрейме")).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it.each(["row", "column"] as const)("preserves legacy %s layout while changing order and gap", async layout => {
  await render({ ...frame, layout });
  await open();
  expect(button("Переместить выше: a").disabled).toBe(true);
  expect(button("Переместить ниже: b").disabled).toBe(true);
  await act(async () => button("Переместить выше: b").click());
  const gap = document.querySelector<HTMLInputElement>('input[aria-label="Между блоками, px"]')!;
  expect(gap.value).toBe("12");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(gap, "28");
    gap.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(current).toEqual({ ...frame, layout, childIds: ["b", "a"], gap: 28 });
});
