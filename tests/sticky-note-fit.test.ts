// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import StickyNoteEditor from "../src/client/board/StickyNoteEditor";
import { observeNoteFit } from "../src/client/board/sticky-note-fit";

afterEach(() => vi.unstubAllGlobals());

it("measures styled lines, explicit breaks and trailing lines as displayed and edited", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe(target: HTMLElement) {
      if (!target.matches(".board-sticky-editor")) return;
      Object.defineProperties(target, {
        clientWidth: { value: 225, configurable: true },
        clientHeight: { value: 225, configurable: true },
      });
    }
    unobserve() {}
    disconnect() {}
  });
  const camera = document.body.appendChild(document.createElement("div"));
  camera.className = "react-flow__viewport";
  const root = createRoot(camera);
  const props = {
    value: "Слово\nПривет\n",
    textStyle: { fontSize: 33 },
    textRuns: [{ start: 0, end: 5, fontSize: 18 }],
    onChange: vi.fn(),
  };
  try {
    for (const active of [false, true]) {
      await act(async () => root.render(createElement(StickyNoteEditor, {
        ...props, active, readOnly: !active,
      })));
      const mirror = camera.querySelector<HTMLElement>(".board-note-measure")!;
      const content = camera.querySelector<HTMLElement>(active ? ".board-text-editor" : ".board-text-value")!;
      expect(content.textContent).toBe(props.value);
      expect(mirror.style.fontSize).toBe("18px");
      expect(mirror.innerHTML).toBe(content.innerHTML);
      expect(mirror.querySelector("br")?.style.fontSize).toBe("33px");
    }
    await act(async () => root.render(createElement(StickyNoteEditor, {
      ...props, value: "Привет\n", textRuns: undefined, readOnly: true,
    })));
    const mirror = camera.querySelector<HTMLElement>(".board-note-measure")!;
    expect(mirror.style.fontSize).toBe("33px");
    expect(mirror.innerHTML).toBe("Привет\n<br>");
    expect(props.onChange).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    camera.remove();
  }
});

it("fits whole words before allowing a last letter to wrap", async () => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const camera = document.createElement("div");
  camera.className = "react-flow__viewport";
  const box = camera.appendChild(document.createElement("div"));
  const mirror = box.appendChild(document.createElement("div"));
  Object.defineProperties(box, {
    clientWidth: { value: 225 },
    clientHeight: { value: 225 },
  });
  // Simulate 185px of usable text width. A 56px "Привет" could fit across
  // two lines by itself, which used to leave its last letter on a second line.
  const font = () => parseFloat(mirror.style.fontSize);
  const width = () => mirror.textContent!.length * font() * 0.6;
  Object.defineProperties(mirror, {
    scrollWidth: { get: () => mirror.style.overflowWrap === "normal" ? Math.max(185, width()) : 185 },
    scrollHeight: { get: () => 1.25 * font() *
      (mirror.style.overflowWrap === "normal" ? 1 : Math.ceil(width() / 185)) },
  });
  async function fit(text: string, limit?: number) {
    mirror.textContent = text;
    const apply = vi.fn();
    const stop = observeNoteFit(box, mirror, apply, { limit });
    await Promise.resolve();
    stop();
    expect(apply).toHaveBeenCalledOnce();
    return apply.mock.calls[0][0];
  }
  expect(await fit("Приве")).toMatchObject({ fontSize: 56, overflow: false });
  expect(await fit("Привет")).toMatchObject({ fontSize: 51, overflow: false });
  expect(await fit("Привет", 24)).toMatchObject({ fontSize: 24, overflow: false });
  // If a word cannot fit even at the minimum, use the available lines.
  expect(await fit("а".repeat(36))).toMatchObject({ fontSize: 34, overflow: false });
  expect(await fit("Привет")).toMatchObject({ fontSize: 51, overflow: false });
});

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
    stopFirst();
    boxHeight = 160;
    stopFirst = observeNoteFit(first, a, firstFit, { autoScale: true });
    await Promise.resolve();
    expect(firstFit).toHaveBeenLastCalledWith({ fontSize: 12, height: 120, overflow: false });
  } finally {
    stopFirst();
    stopSecond();
  }
});
