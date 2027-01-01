// @vitest-environment jsdom
import { pendingDeletes } from "../src/client/components/deferred-delete";
import { expireDeletes, startDeleteClock } from "./delete-clock";
import { act, createElement, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PresentationSlides from "../src/client/board/PresentationSlides";
import { PRESENTATION_MAX_SLIDES } from "../src/shared/presentation";
import { createFunctionPlot } from "../src/shared/function-plot";
import PresentationScene from "../src/client/board/PresentationScene";
import type { BoardDocument, PresentationSlide } from "../src/shared/types";

const slides: PresentationSlide[] = [
  { id: "first", title: "Итоги", background: "#ffffff" },
  { id: "second", title: "План", background: "#f6efda" },
];
const initialDocument: BoardDocument = {
  schemaVersion: 1,
  kind: "presentation",
  slides,
  nodes: slides.map((slide, index) => ({
    id: `note-${slide.id}`,
    type: "artifact",
    slideId: slide.id,
    position: { x: 50, y: 50 },
    width: 400,
    height: 250,
    data: {
      kind: "note",
      title: "Заметка",
      text: index === 0 ? "Рост продаж" : "Обновить прогноз",
    },
  })),
  edges: [],
};

let host: HTMLDivElement;
let root: Root;
const onSelect = vi.fn();
const observations = new Map<Element, IntersectionObserverCallback>();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        observations.set(target, this.callback);
      }
      disconnect() {
        for (const [target, callback] of observations) {
          if (callback === this.callback) observations.delete(target);
        }
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(112);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(112);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(63);
  host = document.createElement("div");
  host.className = "board-workspace";
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onSelect.mockClear();
  observations.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type SlideProps = ComponentProps<typeof PresentationSlides>;
function SlideList(props: Omit<SlideProps, "selected" | "onSelect">) {
  const slides = props.document.slides!;
  const [id, setId] = useState(slides[0].id);
  return createElement(PresentationSlides, {
    ...props,
    selected: slides.find((slide) => slide.id === id) ?? slides[0],
    onSelect: (target) => {
      onSelect(target);
      setId(target);
    },
  });
}
async function render(
  document = initialDocument,
  onUpdate = vi.fn(),
  overrides: Partial<SlideProps> = {},
) {
  const noop = () => {};
  await act(async () =>
    root.render(
      createElement(SlideList, {
        boardId: "deck",
        document,
        structureEditable: true,
        metadataEditable: true,
        deletionEditable: true,
        onAdd: noop,
        onDuplicate: noop,
        onUpdate,
        onRemove: noop,
        onReorder: noop,
        ...overrides,
      }),
    ),
  );
}

async function setVisible(title: string, isIntersecting: boolean) {
  await act(async () => {
    for (const [target, callback] of observations) {
      if (!target.closest("li")?.querySelector(`button[title="${title}"]`))
        continue;
      callback(
        [{ target, isIntersecting } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    }
  });
}

const previewTexts = () =>
  [...host.querySelectorAll(".board-note-text")].map((note) => note.textContent);

it("keeps slide contents readable without card controls or keyboard tab stops", async () => {
  await act(async () =>
    root.render(
      createElement(PresentationScene, {
        document: initialDocument,
        boardId: "deck",
        slide: slides[0],
      }),
    ),
  );
  const article = host.querySelector("article")!;
  const text = article.querySelector<HTMLElement>(".board-note-text")!;
  expect(text.textContent).toBe("Рост продаж");
  expect(text.querySelector("[contenteditable=true]")).toBeNull();
  expect(text.tabIndex).toBe(-1);
  expect(text.closest("[inert],[aria-hidden=true]")).toBeNull();
  expect(article.querySelector(".board-node-header")).toBeNull();
  expect(article.style.getPropertyValue("--board-text")).toBe("#20252b");

  await act(async () =>
    root.render(
      createElement(PresentationScene, {
        document: initialDocument,
        boardId: "deck",
        slide: { ...slides[0], background: "#202225" },
      }),
    ),
  );
  expect(article.style.getPropertyValue("--board-text")).toBe("#eeeff0");
});

it("renders visible equations as SVG in thumbnails and the static presentation scene", async () => {
  const plot = createFunctionPlot();
  plot.functions.push({ ...plot.functions[0], id: "hidden", visible: false, expression: "x^3" });
  const doc: BoardDocument = {
    ...initialDocument,
    nodes: [{
      ...initialDocument.nodes[0],
      data: { kind: "function-plot", title: "График", functionPlot: plot },
    }],
  };
  await render(doc);
  await setVisible("Итоги", true);
  const thumbnail = host.querySelector(".presentation-thumbnail-frame .function-plot")!;
  expect(thumbnail.querySelectorAll(".function-plot-curves path")).toHaveLength(1);
  expect(thumbnail.querySelector(".function-plot-curves path")?.getAttribute("d")).toMatch(/^M/);
  await act(async () => root.render(createElement(PresentationScene, {
    document: doc, boardId: "deck", slide: slides[0],
  })));
  const graph = host.querySelector(".presentation-readonly-flow .function-plot")!;
  expect(graph.querySelector(".function-plot-legend")?.textContent).toContain(plot.functions[0].expression);
  expect(graph.textContent).not.toContain("x^3");
  expect(graph.querySelector("input,button,[contenteditable=true]")).toBeNull();
});

it("rotates the local image frame in slide thumbnails and reflects angle edits", async () => {
  const picture = (rotation: number): BoardDocument => ({
    ...initialDocument,
    nodes: [{
      ...initialDocument.nodes[0],
      data: {
        kind: "image",
        title: "Снимок",
        rotation,
        image: { id: "b".repeat(64), name: "view.png", mimeType: "image/png", size: 12 },
      },
    }],
  });
  await render(picture(90));
  await setVisible("Итоги", true);
  const frame = () => host.querySelector<HTMLElement>(
    ".presentation-thumbnail-frame .board-artifact-image",
  )!;
  expect(frame().style.transform).toBe("rotate(90deg)");
  expect(frame().style.width).toBe("400px");
  expect(frame().style.height).toBe("250px");
  await render(picture(37.5));
  expect(frame().style.transform).toBe("rotate(37.5deg)");
  await render(picture(0));
  expect(frame().style.transform).toBe("");
});

it("marks a claimed slide without moving selection or painting the slide contents", async () => {
  const claim = (boardId: string, id: string) => ({
    target: { kind: "board-slide" as const, boardId, id },
    chatId: "chat",
    turnId: "turn",
    startedAt: "now",
  });
  await render(initialDocument, vi.fn(), {
    agentLocks: [claim("other", "first"), claim("deck", "second")],
  });
  await setVisible("План", true);
  expect(thumbnail("Итоги").getAttribute("aria-current")).toBe("true");
  expect(thumbnail("Итоги").matches(".agent-work-active")).toBe(false);
  expect(thumbnail("План").matches(".agent-work-active")).toBe(true);
  expect(thumbnail("План").querySelector(".agent-emblem")).not.toBeNull();
  expect(thumbnail("Итоги").querySelector(".agent-emblem")).toBeNull();
  expect(
    host.querySelector(".presentation-thumbnail-frame .agent-work-active"),
  ).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  await render();
  expect(host.querySelector(".agent-work-active")).toBeNull();
});

it("fits landscape and portrait previews into the same strip without stretching", async () => {
  await render({
    ...initialDocument,
    slides: [slides[0], { ...slides[1], width: 720, height: 1280 }],
  });
  await setVisible("Итоги", true);
  await setVisible("План", true);
  const [wide, tall] = host.querySelectorAll<HTMLElement>(".presentation-thumbnail-frame");
  expect(parseFloat(wide.style.width)).toBeCloseTo(112);
  expect(parseFloat(wide.style.height)).toBeCloseTo(63);
  expect(parseFloat(tall.style.width)).toBeCloseTo(63 * 9 / 16);
  expect(parseFloat(tall.style.height)).toBeCloseTo(63);
});

it("keeps the closing strip painted until its thumbnails leave view", async () => {
  await render();
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Компактная панель слайдов"]')!;
  await act(async () => toggle.click());
  try {
    const index = host.querySelector<HTMLButtonElement>(".presentation-compact-index")!;
    await act(async () => index.click());
    await setVisible("План", true);
    expect(previewTexts()).toEqual(["Обновить прогноз"]);
    await act(async () => thumbnail("План").click());
    expect(index.getAttribute("aria-expanded")).toBe("false");
    expect(previewTexts()).toEqual(["Обновить прогноз"]);
    await setVisible("План", false);
    expect(previewTexts()).toEqual([]);
  } finally {
    localStorage.removeItem("miracle.presentation.compactSlides");
  }
});

it("renders slide content only while its thumbnail is visible, including live edits", async () => {
  await render();
  expect(previewTexts()).toEqual([]);

  await setVisible("План", true);
  expect(previewTexts()).toEqual(["Обновить прогноз"]);

  await render({
    ...initialDocument,
    nodes: initialDocument.nodes.map((node) =>
      node.slideId === "second"
        ? { ...node, data: { ...node.data, text: "Прогноз обновлён" } }
        : node,
    ),
  });
  expect(previewTexts()).toEqual(["Прогноз обновлён"]);

  await setVisible("План", false);
  expect(previewTexts()).toEqual([]);
});

function thumbnail(title: string) {
  const button = [
    ...host.querySelectorAll<HTMLButtonElement>(
      ".presentation-slide-thumbnail",
    ),
  ].find(
    (item) =>
      item.title === title || item.title === title + " · Пропущен при показе",
  );
  expect(button, title).toBeDefined();
  return button!;
}
async function openSlideMenu(
  title: string,
  method: "mouse" | "Shift+F10" | "ContextMenu" = "mouse",
) {
  const trigger = thumbnail(title);
  await act(async () => {
    if (method === "mouse") {
      trigger.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: 48,
          clientY: 72,
        }),
      );
    } else {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: method === "Shift+F10" ? "F10" : method,
          shiftKey: method === "Shift+F10",
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  });
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).not.toBeNull();
  return menu!;
}
function slideCommand(text: string) {
  const item = [
    ...document.querySelectorAll<HTMLElement>(
      '[role="menu"] [role="menuitem"]',
    ),
  ].find((command) => command.textContent?.trim() === text);
  expect(item, text).toBeDefined();
  return item!;
}
async function clickSlideCommand(text: string) {
  await act(async () => slideCommand(text).click());
}
async function openSlideSettings() {
  await openSlideMenu("Итоги");
  await clickSlideCommand("Название и фон");
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}

it("offers the slide actions on each thumbnail and returns keyboard focus on Escape", async () => {
  const onUpdate = vi.fn();
  await render(initialDocument, onUpdate);
  expect(
    host.querySelector('button[aria-label="Действия со слайдом"]'),
  ).toBeNull();
  const menu = await openSlideMenu("План", "Shift+F10");
  expect(menu.textContent).not.toContain("Добавить по макету");
  expect(
    [...menu.querySelectorAll('[role="menuitem"]')]
      .map((item) => item.textContent?.trim())
      .sort(),
  ).toEqual(
    [
      "Название и фон",
      "Заметки докладчика",
      "Пропустить при показе",
      "Дублировать слайд",
      "Переместить раньше",
      "Переместить позже",
      "Удалить слайд",
    ].sort(),
  );
  expect(thumbnail("План").getAttribute("aria-current")).toBe("true");
  await act(async () =>
    menu.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(thumbnail("План")),
  );
  expect(onUpdate).not.toHaveBeenCalled();
  await openSlideMenu("Итоги", "ContextMenu");
  expect(slideCommand("Переместить раньше").getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(slideCommand("Переместить позже").hasAttribute("aria-disabled")).toBe(
    false,
  );
});

it("targets the thumbnail under the pointer for duplicate, visibility, reorder and confirmed deletion", async () => {
  const onDuplicate = vi.fn(),
    onUpdate = vi.fn(),
    onReorder = vi.fn(),
    onRemove = vi.fn();
  const doc = {
    ...initialDocument,
    slides: [slides[0], { ...slides[1], skipped: true }],
  };
  await render(doc, onUpdate, { onDuplicate, onReorder, onRemove });
  await openSlideMenu("План");
  await clickSlideCommand("Дублировать слайд");
  expect(onDuplicate).toHaveBeenCalledExactlyOnceWith("second");
  await openSlideMenu("План");
  await clickSlideCommand("Включить в показ");
  expect(onUpdate).toHaveBeenCalledExactlyOnceWith("second", {
    skipped: false,
  });
  await openSlideMenu("План");
  expect(slideCommand("Переместить позже").getAttribute("aria-disabled")).toBe(
    "true",
  );
  await clickSlideCommand("Переместить раньше");
  expect(onReorder).toHaveBeenCalledExactlyOnceWith("second", "first");
  await openSlideMenu("План");
  expect(slideCommand("Удалить слайд").querySelector("svg")).toBeNull();
  startDeleteClock();
  await clickSlideCommand("Удалить слайд");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(slideCommand("Отменить").querySelector(".delete-undo-fill")).toBeTruthy();
  await clickSlideCommand("Отменить");
  await expireDeletes();
  expect(onRemove).not.toHaveBeenCalled();
  await clickSlideCommand("Удалить слайд");
  await act(async () => {
    slideCommand("Отменить").dispatchEvent(new KeyboardEvent("keydown", {
      key: "Escape", bubbles: true, cancelable: true,
    }));
  });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(onRemove).not.toHaveBeenCalled();
  await expireDeletes();
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("second");
});

it("delays Backspace only on the focused, selected and removable slide thumbnail", async () => {
  const onRemove = vi.fn();
  const backspace = async (target: HTMLElement) => {
    const key = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
    await act(async () => target.dispatchEvent(key));
    return key.defaultPrevented;
  };
  await render({ ...initialDocument, slides: [slides[0]] });
  thumbnail("Итоги").focus();
  expect(await backspace(thumbnail("Итоги"))).toBe(false);
  await render(initialDocument, vi.fn(), { deletionEditable: false });
  expect(await backspace(thumbnail("Итоги"))).toBe(false);
  await render(initialDocument, vi.fn(), { onRemove });
  const second = thumbnail("План");
  second.focus();
  expect(await backspace(second)).toBe(false);
  expect(await backspace(thumbnail("Итоги"))).toBe(false);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => second.click());
  startDeleteClock();
  expect(await backspace(second)).toBe(true);
  expect(await backspace(second)).toBe(true);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(pendingDeletes()).toMatchObject([{ id: "second", label: "Слайд «План»" }]);
  expect(onRemove).not.toHaveBeenCalled();
  await expireDeletes();
  expect(onRemove).toHaveBeenCalledExactlyOnceWith("second");
});

it("enforces the one-slide and slide-count limits and keeps protected slides' notes readable", async () => {
  await render({ ...initialDocument, slides: [slides[0]] });
  await openSlideMenu("Итоги");
  for (const command of [
    "Удалить слайд",
    "Переместить раньше",
    "Переместить позже",
  ])
    expect(slideCommand(command).getAttribute("aria-disabled")).toBe("true");
  const full = {
    ...initialDocument,
    slides: Array.from({ length: PRESENTATION_MAX_SLIDES }, (_, index) => ({
      ...slides[0],
      id: String(index),
      title: String(index + 1),
    })),
  };
  await render(full);
  await openSlideMenu("2");
  expect(slideCommand("Дублировать слайд").getAttribute("aria-disabled")).toBe("true");
  await render(initialDocument, vi.fn(), {
    structureEditable: false,
    metadataEditable: false,
    deletionEditable: false,
  });
  await openSlideMenu("План");
  for (const command of [
    "Название и фон",
    "Пропустить при показе",
    "Удалить слайд",
    "Переместить раньше",
    "Дублировать слайд",
  ])
    expect(slideCommand(command).getAttribute("aria-disabled")).toBe("true");
  await clickSlideCommand("Заметки докладчика");
  const notes = host.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="Заметки докладчика"]',
  );
  expect(notes?.readOnly).toBe(true);
});

it("validates the typed background color before saving slide settings", async () => {
  const onUpdate = vi.fn();
  await render(initialDocument, onUpdate);
  const dialog = await openSlideSettings();
  const input = [...dialog.querySelectorAll("label")].find(
    (label) => label.textContent?.trim() === "Код цвета фона",
  )?.control as HTMLInputElement | undefined;
  expect(input?.value).toBe("#ffffff");
  const picker = dialog.querySelector<HTMLButtonElement>(
    'button[aria-label="Цвет фона"]',
  )!;
  expect(picker).not.toBeNull();
  expect(dialog.querySelector('input[type="color"]')).toBeNull();
  const save = dialog.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  )!;
  const write = async (field: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  await write(input!, "#123");
  expect(save.disabled).toBe(true);
  expect(input!.getAttribute("aria-invalid")).toBe("true");
  expect(dialog.textContent).toContain("Введите цвет в формате #RRGGBB.");
  await act(async () =>
    save.form!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  expect(onUpdate).not.toHaveBeenCalled();

  await act(async () => picker.click());
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Свой цвет"]')!.click(),
  );
  const pickerHex = document.querySelector<HTMLInputElement>(
    'input[aria-label="HEX"]',
  )!;
  await write(pickerHex, "#08bbaa");
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        'button[aria-label="Закрыть выбор цвета"]',
      )!
      .click(),
  );
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  await vi.waitFor(() => expect(document.activeElement).toBe(picker));
  expect(input!.value).toBe("#08bbaa");

  await write(input!, "#90B4AE");
  expect(picker.matches(".is-compact")).toBe(true);
  expect(picker.getAttribute("aria-description")).toBe("#90B4AE");
  expect(picker.querySelector<HTMLElement>(".miracle-color-chip")?.style.backgroundColor)
    .toBe("rgb(144, 180, 174)");
  expect(save.disabled).toBe(false);
  await act(async () => save.click());
  expect(onUpdate).toHaveBeenCalledWith("first", {
    title: "Итоги",
    background: "#90B4AE",
  });
  const gradientDialog = await openSlideSettings();
  const gradientToggle = gradientDialog.querySelector<HTMLInputElement>(
    'input[type="checkbox"][aria-label="Двухцветный градиент"]',
  )!;
  await act(async () => gradientToggle.click());
  const endColor = gradientDialog.querySelector<HTMLInputElement>(
    'input[aria-label="Код второго цвета"]',
  )!;
  const angle = gradientDialog.querySelector<HTMLInputElement>(
    'input[aria-label="Угол градиента"]',
  )!;
  const gradientSave = gradientDialog.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  )!;
  await write(endColor, "#123");
  expect(gradientSave.disabled).toBe(true);
  await write(endColor, "#aabbcc");
  await write(angle, "360");
  expect(gradientSave.disabled).toBe(true);
  await write(angle, "90");
  expect(gradientSave.disabled).toBe(false);
  await act(async () => gradientSave.click());
  expect(onUpdate).toHaveBeenLastCalledWith("first", {
    title: "Итоги",
    background: "#ffffff",
    backgroundGradient: { endColor: "#aabbcc", angle: 90 },
  });
});

it("renders an empty slide gradient and removes it explicitly in slide settings", async () => {
  const gradient = { endColor: "#aabbcc" };
  const display = {
    ...initialDocument,
    slides: [{ ...slides[0], backgroundGradient: gradient }],
    nodes: [],
  };
  const onUpdate = vi.fn();
  await render(display, onUpdate);
  expect(
    host.querySelector<HTMLElement>(".presentation-thumbnail-frame")?.style
      .backgroundImage,
  ).toBe("linear-gradient(135deg, rgb(255, 255, 255), rgb(170, 187, 204))");

  const dialog = await openSlideSettings();
  const toggle = dialog.querySelector<HTMLInputElement>(
    'input[type="checkbox"][aria-label="Двухцветный градиент"]',
  )!;
  expect(toggle.checked).toBe(true);
  await act(async () => toggle.click());
  await act(async () =>
    dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
  );
  expect(onUpdate).toHaveBeenLastCalledWith("first", {
    title: "Итоги",
    background: "#ffffff",
    backgroundGradient: null,
  });
});

it("keeps slide selection separate from the inert read-only miniature", async () => {
  await render();
  await setVisible("План", true);

  const note = host.querySelector<HTMLElement>(".board-note-text")!;
  expect(note).not.toBeNull();
  expect(note.querySelector("[contenteditable=true]")).toBeNull();
  expect(note.closest("[inert]")).not.toBeNull();

  const button = host.querySelector<HTMLButtonElement>('button[title="План"]')!;
  expect(button.contains(note)).toBe(false);
  await act(async () => button.click());
  expect(onSelect).toHaveBeenCalledWith("second");
});

it("fits eight full thumbnails and half of the ninth independently of the scroll position", async () => {
  let resizeStrip!: () => void;
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: () => void) {}
    observe(target: Element) {
      if (target.matches(".presentation-slide-switcher")) resizeStrip = this.callback;
    }
    disconnect() {}
  });
  await render({
    ...initialDocument,
    slides: Array.from({ length: 20 }, (_, i) => ({ ...slides[0], id: String(i) })),
  });
  const strip = host.querySelector("nav")!;
  const list = strip.querySelector("ol")!;
  const top = 16;
  vi.spyOn(list, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, top - strip.scrollTop, 152, 1600));
  const thumbnailHeight = () => parseFloat(strip.style.getPropertyValue("--slide-thumbnail-height"));
  for (const paneHeight of [732, 864, 919, 1044, 1404]) {
    Object.defineProperty(strip, "clientHeight", { configurable: true, value: paneHeight });
    resizeStrip();
    const height = thumbnailHeight();
    expect(height).toBeGreaterThan(74);
    expect(top + 8 * (height + 8) + height / 2).toBeCloseTo(paneHeight, 2);
    strip.scrollTop = 137;
    resizeStrip();
    expect(thumbnailHeight()).toBe(height);
    expect(strip.scrollTop).toBe(137);
  }
  Object.defineProperty(strip, "clientHeight", { configurable: true, value: 684 });
  resizeStrip();
  expect(top + 7 * (thumbnailHeight() + 8) + thumbnailHeight() / 2).toBeCloseTo(684, 2);
});

it("limits previews to the visible scroll range without IntersectionObserver", async () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  let scrolled = false;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.tagName === "NAV") return new DOMRect(0, 0, 112, 63);
      if (this.tagName === "LI") {
        const second = this.querySelector('button[title="План"]') !== null;
        return new DOMRect(0, second === scrolled ? 0 : 70, 112, 63);
      }
      return new DOMRect(0, 0, 112, 63);
    },
  );

  await render();
  expect(previewTexts()).toEqual(["Рост продаж"]);

  scrolled = true;
  await act(async () =>
    host.querySelector("nav")!.dispatchEvent(new Event("scroll")),
  );
  expect(previewTexts()).toEqual(["Обновить прогноз"]);
});
