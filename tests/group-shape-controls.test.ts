// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GroupShapeControls } from "../src/client/board/ShapeFormatControls";
import type { BoardNode } from "../src/shared/types";
import type { ShapeSpec } from "../src/shared/shapes";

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

async function render(...shapes: ShapeSpec[]) {
  const nodes: BoardNode[] = shapes.map((shape, index) => ({
    id: String(index), type: "artifact", position: { x: 0, y: 0 }, width: 300, height: 100 * (index + 1),
    data: { kind: "shape", title: "", shape },
  }));
  await act(async () => root.render(createElement(GroupShapeControls, {
    nodes, ink: () => "#111111", toolbar: createRef<HTMLDivElement>(), change,
  })));
}

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

async function open(label: string) {
  await act(async () => {
    const trigger = button(label)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
}

async function enter(label: string, value: string) {
  const input = field(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function switchFromFillToStroke() {
  await act(async () => button("Закрыть выбор цвета")!.click());
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Заливка")));
  await open("Стиль обводки");
  await act(async () => button("Обводка")!.click());
}

it("compares corner radii in pixels, limiting a shared value to the smallest rectangle", async () => {
  await render(
    { type: "rectangle", cornerRadius: 20, fill: "#fffaaa" },
    { type: "rounded-rectangle", cornerRadius: 10, fill: "transparent" },
  );
  expect(button("Тип фигуры")?.getAttribute("aria-description")).toBe("Разные типы");
  expect(button("Заливка")?.getAttribute("aria-description")).toBe("Разные цвета");
  await open("Скругление углов");
  expect(field("Скругление углов, px").value).toBe("20");
  expect(field("Скругление углов, px").max).toBe("50");
  await enter("Скругление углов, px", "51");
  expect(change).not.toHaveBeenCalled();
  await enter("Скругление углов, px", "25");
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "radius", pixels: 25 });
});

it("shows mixed per-corner values and edits only the chosen corner", async () => {
  await render(
    { type: "rectangle", cornerRadius: 20 },
    { type: "rectangle", cornerRadius: { topLeft: 10, topRight: 5, bottomLeft: 5, bottomRight: 10 } },
  );
  await open("Скругление углов");
  expect(field("Верхний левый угол, px").value).toBe("20");
  expect(field("Верхний правый угол, px").placeholder).toBe("—");
  await enter("Верхний правый угол, px", "15");
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "radius", pixels: 15, corner: "topRight" });
});

it("offers a shared type but no corner controls for a rectangle and an ellipse", async () => {
  await render({ type: "rectangle", cornerRadius: 20 }, { type: "ellipse", opacity: 0.6 });
  expect(button("Скругление углов")).toBeNull();
  await open("Тип фигуры");
  expect(document.querySelector('[role="menuitemradio"][aria-checked="true"]')).toBeNull();
  expect(document.querySelector('[aria-label="Линия"]')).toBeNull();
  await act(async () => document.querySelector<HTMLElement>('[aria-label="Прямоугольник"]')!.click());
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "shape", patch: { type: "rectangle" } });
});

it("edits mixed fill opacity independently of a common stroke opacity", async () => {
  await render(
    { type: "rectangle", opacity: 0.6 },
    { type: "ellipse", opacity: 0.6, fillOpacity: 0.3 },
  );
  expect(button("Непрозрачность")).toBeNull();
  await act(async () => button("Заливка")!.click());
  const picker = document.querySelector(".miracle-color-picker")!;
  expect(picker.querySelector('input[type="number"][aria-label="Непрозрачность, %"]')?.getAttribute("placeholder"))
    .toBe("—");
  expect(picker.querySelector('input[type="range"][aria-label="Непрозрачность"]')).not.toBeNull();
  await enter("Непрозрачность", "20");
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "shape", patch: { fillOpacity: 0.2 } });
  await switchFromFillToStroke();
  expect(field("Непрозрачность, %").value).toBe("60");
});

it("shows a common zero fill with mixed stroke opacity across new and legacy shapes", async () => {
  await render(
    { type: "rectangle", opacity: 0 },
    { type: "ellipse", fillOpacity: 0, strokeOpacity: 0.8 },
  );
  await act(async () => button("Заливка")!.click());
  expect(field("Непрозрачность, %").value).toBe("0");
  await switchFromFillToStroke();
  expect(field("Непрозрачность, %").placeholder).toBe("—");
  await enter("Непрозрачность, %", "35");
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "shape", patch: { strokeOpacity: 0.35 } });
});

it("limits mixed line and shape selections to the stroke menu, with opacity inside its palette", async () => {
  await render({ type: "line", strokeWidth: 4 }, { type: "ellipse", strokeStyle: "dotted" });
  expect(button("Тип фигуры")).toBeNull();
  expect(button("Заливка")).toBeNull();
  expect(button("Стрелка в конце линии")).toBeNull();
  expect(button("Непрозрачность")).toBeNull();
  await open("Стиль обводки");
  expect(button("Обводка")?.getAttribute("aria-description")).toBe("Разные цвета");
  expect(field("Толщина обводки").placeholder).toBe("—");
  expect(button("Сплошная")?.getAttribute("aria-pressed")).toBe("false");
  await act(async () => button("Пунктирная")!.click());
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "shape", patch: { strokeStyle: "dashed" } });
  await act(async () => button("Обводка")!.click());
  expect(field("Непрозрачность, %").value).toBe("100");
});

it("changes mixed arrowheads and opacity independently", async () => {
  await render({ type: "line", lineEnd: "arrow" }, { type: "line", opacity: 0.3 });
  expect(button("Стрелка в конце линии")?.getAttribute("aria-pressed")).toBe("mixed");
  await act(async () => button("Стрелка в конце линии")!.click());
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "shape", patch: { lineEnd: "arrow" } });
  expect(button("Заливка")).toBeNull();
  await open("Стиль обводки");
  await act(async () => button("Обводка")!.click());
  expect(field("Непрозрачность, %").closest(".miracle-color-picker")).not.toBeNull();
  expect(field("Непрозрачность, %").placeholder).toBe("—");
  await enter("Непрозрачность, %", "45.5");
  expect(change).toHaveBeenLastCalledWith({ kind: "shape", patch: { strokeOpacity: 0.455 } });
});
