// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import GroupTextControls from "../src/client/board/GroupTextControls";
import type { BoardNode, BoardNodeData } from "../src/shared/types";

const text: BoardNodeData = { kind: "text", title: "", text: "abc", textStyle: { fontSize: 24 } };
const note: BoardNodeData = { kind: "note", title: "", text: "abc" };
const shape: BoardNodeData = { kind: "shape", title: "", shape: { type: "ellipse", fontSize: 24 } };
const change = vi.fn();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  change.mockClear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render(...items: BoardNodeData[]) {
  const nodes: BoardNode[] = items.map((data, index) => ({
    id: String(index), type: "artifact", position: { x: 0, y: 0 }, data,
  }));
  await act(async () => root.render(createElement(GroupTextControls, {
    nodes, ink: () => "#111111", toolbar: createRef<HTMLDivElement>(), change,
  })));
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
async function open(label: string) {
  await act(async () => {
    const trigger = button(label)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
}

it("shows mixed inline and block values and emits just the selected attribute", async () => {
  await render(shape, {
    ...text, textRuns: [{ start: 0, end: 1, bold: true, textColor: "#012345", lineHeight: 1.5 }],
  });
  expect(button("Размер текста")?.getAttribute("aria-description")).toBe("24 px");
  expect(button("Цвет текста")?.getAttribute("aria-description")).toBe("Разные цвета");
  expect(button("Межстрочный интервал")?.getAttribute("aria-description")).toBe("Разные");
  expect(button("Жирный")?.getAttribute("aria-pressed")).toBe("mixed");
  expect(button("Курсив")?.getAttribute("aria-pressed")).toBe("false");
  await act(async () => button("Жирный")!.click());
  expect(change.mock.calls).toStrictEqual([[{ kind: "text", patch: { bold: true } }]]);
});

it("offers only horizontal alignment for selections containing board Markdown", async () => {
  await render(text, shape, { kind: "markdown", title: "md" });
  expect(button("Жирный")).toBeNull();
  expect(button("Подчёркнутый")).toBeNull();
  expect(button("Межстрочный интервал")).toBeNull();
  expect(button("Размер текста")?.textContent).toBe("Разные");
  expect(button("Цвет текста")).toBeTruthy();
  await open("Выравнивание текста");
  expect(document.querySelector('[aria-label="Текст сверху"]')).toBeNull();
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Текст по центру"]')!.click());
  expect(change.mock.calls).toStrictEqual([[{ kind: "text", patch: { textAlign: "center" } }]]);
});

it("limits automatic font size to groups of sticky notes", async () => {
  await render(note, text);
  expect(button("Выравнивание текста")).toBeNull();
  expect(button("Межстрочный интервал")?.getAttribute("aria-description")).toBe("Авто");
  expect(button("Размер текста")?.textContent).toBe("Разные");
  await render(note, note);
  expect(button("Размер текста")?.textContent).toBe("Авто");
  await render(note, { ...note, textRuns: [{ start: 0, end: 1, fontSize: 30 }] });
  expect(button("Размер текста")?.textContent).toBe("Разные");
  await open("Размер текста");
  const auto = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
    .find(item => item.textContent?.trim() === "Авто");
  await act(async () => auto!.click());
  expect(change.mock.calls).toStrictEqual([[{ kind: "text", patch: { fontSize: undefined } }]]);
});

it("does not partially format a selection with a line or an empty note", async () => {
  await render(text, { ...shape, shape: { type: "line" } });
  expect(host.childElementCount).toBe(0);
  await render(text, { ...note, text: "" });
  expect(host.childElementCount).toBe(0);
});
