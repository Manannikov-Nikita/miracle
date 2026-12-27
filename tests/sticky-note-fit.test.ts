// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { observeNoteFit } from "../src/client/board/sticky-note-fit";

afterEach(() => vi.unstubAllGlobals());

it("fits notes together after a gesture and recomputes for new dimensions or text", async () => {
  let resize: ResizeObserverCallback;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: ResizeObserverCallback) { resize = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const camera = document.createElement("div");
  camera.className = "react-flow__viewport board-camera-moving";
  const first = document.createElement("div"), second = document.createElement("div");
  const a = document.createElement("div"), b = document.createElement("div");
  camera.append(first, second);
  first.append(a);
  second.append(b);
  let boxHeight = 130, lines = 3;
  for (const box of [first, second]) {
    Object.defineProperty(box, "clientWidth", { value: 240 });
    Object.defineProperty(box, "clientHeight", { get: () => boxHeight });
  }
  const reads: string[] = [];
  Object.defineProperty(a, "scrollHeight", { get() {
    reads.push(b.style.fontSize);
    return lines * parseInt(a.style.fontSize);
  } });
  Object.defineProperty(b, "scrollHeight", { get: () => parseInt(b.style.fontSize) });
  const firstFit = vi.fn(), secondFit = vi.fn();
  let stopFirst = observeNoteFit(first, a, firstFit);
  const stopSecond = observeNoteFit(second, b, secondFit);
  try {
    await Promise.resolve();
    expect(reads).toHaveLength(0);
    camera.classList.remove("board-camera-moving");
    await Promise.resolve();
    expect(reads[0]).toBe("56px");
    expect(firstFit).toHaveBeenLastCalledWith({ fontSize: 30, height: 90, overflow: false });
    expect(secondFit).toHaveBeenLastCalledWith({ fontSize: 56, height: 58, overflow: false });
    const resized = () => resize([{ target: first } as ResizeObserverEntry], {} as ResizeObserver);
    resized();
    await Promise.resolve();
    expect(firstFit).toHaveBeenCalledTimes(1);
    boxHeight = 100;
    resized();
    await Promise.resolve();
    expect(firstFit).toHaveBeenLastCalledWith({ fontSize: 20, height: 60, overflow: false });
    // At 56px the line still fits vertically but spans 224px of a 200px text area.
    Object.defineProperty(b, "scrollWidth", { get: () => 4 * parseInt(b.style.fontSize) });
    resize([{ target: second } as ResizeObserverEntry], {} as ResizeObserver);
    await Promise.resolve();
    expect(secondFit).toHaveBeenLastCalledWith({ fontSize: 50, height: 52, overflow: false });
    camera.classList.add("board-camera-moving");
    stopFirst();
    lines = 10;
    stopFirst = observeNoteFit(first, a, firstFit);
    await Promise.resolve();
    expect(firstFit).toHaveBeenCalledTimes(2);
    camera.classList.remove("board-camera-moving");
    await Promise.resolve();
    expect(firstFit).toHaveBeenLastCalledWith({ fontSize: 14, height: 60, overflow: true });
  } finally {
    stopFirst();
    stopSecond();
  }
});
