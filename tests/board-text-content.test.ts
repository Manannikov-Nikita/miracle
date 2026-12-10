// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { requestCanvasTextEdit } from "../src/client/board/canvas-text-edit";
import TextBlockContent from "../src/client/board/TextBlockContent";
import TextBlockSettings from "../src/client/board/TextBlockSettings";
import type { TextStyleSpec } from "../src/shared/text-style";
import BoardFlow from "../src/client/board/BoardFlow";
import ArtifactNode, { BoardActions } from "../src/client/board/ArtifactNode";

const nodeTypes = { artifact: ArtifactNode };

const style: TextStyleSpec = {
  fontFamily: "serif",
  fontSize: 42,
  textColor: "#123456",
  bold: true,
  italic: true,
  underline: true,
  textAlign: "right",
  verticalAlign: "bottom",
};

describe("standalone text content", () => {
  let host: HTMLDivElement;
  let root: Root;
  let current: { text: string; textStyle: TextStyleSpec };
  let lock: () => void;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    vi.stubGlobal(
      "DOMMatrixReadOnly",
      class {
        m22 = 1;
      },
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host.appendChild(document.createElement("div")));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function render(settings = false, editable = true) {
    function Canvas() {
      const [value, setValue] = useState({
        text: "<b>Заголовок</b>\nВторая строка",
        textStyle: style,
      });
      const [canEdit, setCanEdit] = useState(editable);
      current = value;
      lock = () => setCanEdit(false);
      return settings
        ? createElement(TextBlockSettings, {
            textStyle: value.textStyle,
            disabled: !canEdit,
            onChange: (textStyle) =>
              setValue((previous) => ({ ...previous, textStyle })),
          })
        : createElement(TextBlockContent, {
            ...value,
            editable: canEdit,
            onChange: (text) => setValue((previous) => ({ ...previous, text })),
          });
    }
    await act(async () => root.render(createElement(Canvas)));
  }

  async function edit() {
    await act(async () =>
      host
        .querySelector(".board-text-content")!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
  }

  async function input(
    target: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) {
    const prototype =
      target instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(
        target,
        value,
      );
      target.dispatchEvent(new Event("input", { bubbles: true }));
      target.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }

  it("renders literal multiline text with saved typography and no geometry", async () => {
    await render();
    const content = host.querySelector<HTMLElement>(".board-text-content")!;
    expect(content.textContent).toBe(current.text);
    expect(host.querySelector("b, svg, textarea")).toBeNull();
    expect(content.style.color).toBe("rgb(18, 52, 86)");
    expect(content.style.fontSize).toBe("42px");
    expect(content.style.fontFamily).toContain("Georgia");
    expect(content.style.fontWeight).toBe("700");
    expect(content.style.fontStyle).toBe("italic");
    expect(content.style.textDecoration).toBe("underline");
    expect(content.style.textAlign).toBe("right");
    expect(content.style.justifyContent).toBe("flex-end");
  });

  it("keeps text edits and canvas shortcuts separate, and finishes with Escape", async () => {
    await render();
    const keys = vi.fn();
    const clipboard = vi.fn();
    const pointer = vi.fn();
    host.addEventListener("keydown", keys);
    host.addEventListener("paste", clipboard);
    host.addEventListener("pointerdown", pointer);
    host
      .querySelector(".board-text-content")!
      .dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(pointer).toHaveBeenCalledTimes(1);
    await edit();
    const editor = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(document.activeElement).toBe(editor);
    await input(editor, "Новый текст\nПродолжение");
    for (const key of ["Delete", "Backspace", "z", "c", "v"])
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key, metaKey: true, bubbles: true }),
      );
    editor.dispatchEvent(new Event("paste", { bubbles: true }));
    editor.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(keys).not.toHaveBeenCalled();
    expect(clipboard).not.toHaveBeenCalled();
    expect(pointer).toHaveBeenCalledTimes(1);
    expect(current.text).toBe("Новый текст\nПродолжение");
    expect(current.textStyle).toEqual(style);
    await act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toBe(current.text);
  });

  it("finishes inline editing when focus or edit permission is lost", async () => {
    await render();
    await edit();
    await act(async () =>
      host.querySelector<HTMLTextAreaElement>("textarea")!.blur(),
    );
    expect(host.querySelector("textarea")).toBeNull();
    await edit();
    await act(async () => lock());
    expect(host.querySelector("textarea")).toBeNull();
    await edit();
    expect(host.querySelector("textarea")).toBeNull();
  });

  it("renders read-only presentations without an editable input", async () => {
    await render(false, false);
    await edit();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toBe(current.text);
  });

  it.each([false, true])(
    "renders text artifacts without a card header on presentation=%s",
    async (presentation) => {
      vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) {
        return this.matches(".board-text-value") ? 100 : 0;
      });
      vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) {
        return this.matches(".board-text-content") ? 35 : 0;
      });
      await act(async () =>
        root.render(
          createElement(
            BoardActions.Provider,
            {
              value: {
                boardId: "text-board",
                editable: true,
                presentation,
                slideBackground: "#ffffff",
                update() {},
                remove() {},
                refresh() {},
                openSource() {},
                inspect() {},
                metadata() {},
                resizeStart() {},
                resize() {},
                busy: {},
              },
            },
            createElement(BoardFlow, {
              width: 1000,
              height: 800,
              nodeTypes,
              nodes: [
                {
                  id: "text",
                  type: "artifact",
                  position: { x: 0, y: 0 },
                  width: 360,
                  height: 96,
                  data: { kind: "text", title: "Заголовок", text: "Надпись" },
                },
              ],
            }),
          ),
        ),
      );
      expect(
        host.querySelector(".board-artifact-text")?.getAttribute("aria-label"),
      ).toBe("Заголовок");
      expect(host.querySelector(".board-node-header")).toBeNull();
      expect(
        host.querySelector(".board-node-body")?.classList.contains("nodrag"),
      ).toBe(false);
      const content = host.querySelector<HTMLElement>(".board-text-content")!;
      expect(content.textContent).toBe("Надпись");
      expect(content.style.color).toBe("var(--board-text)");
      expect(content.style.fontSize).toBe("32px");
      expect(!!host.querySelector('[aria-label^="Текст не помещается"]')).toBe(presentation);
      if (presentation) {
        await edit();
        expect(document.activeElement).toBe(host.querySelector("textarea"));
        await act(async () => host.querySelector("textarea")!.blur());
        const entry = host.querySelector<HTMLElement>("[data-editable-text]")!;
        await act(async () => {
          content.dispatchEvent(new MouseEvent("pointerdown", { button: 2, bubbles: true }));
          // Exercise the browser focus transition even if a host makes the body focusable.
          entry.tabIndex = -1;
          entry.focus();
          content.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }));
        });
        expect(host.querySelector("textarea")).toBeNull();
        const command = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          .find(item => item.textContent === "Редактировать текст")!;
        expect(command).toBeDefined();
        await act(async () => command.click());
        await vi.waitFor(() => expect(host.querySelector("textarea")).not.toBeNull());
        const input = host.querySelector("textarea")!;
        expect(document.activeElement).toBe(input);
        const context = new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true });
        await act(async () => { input.dispatchEvent(context); });
        expect(context.defaultPrevented).toBe(false);
        expect(document.querySelector('[role="menu"]')).toBeNull();
      }
    },
  );

  it.each(["shape", "note", "markdown"] as const)("edits slide %s content and closes on Escape or a claim", async (kind) => {
    const update = vi.fn();
    const draw = async (editable: boolean) => {
      await act(async () => root.render(createElement(BoardActions.Provider, {
        value: {
          boardId: "deck", presentation: true, editable: true, canEditNode: () => editable,
          update, remove() {}, openSource() {}, inspect() {}, metadata() {}, resizeStart() {}, resize() {},
        },
      }, createElement(BoardFlow, {
        width: 800, height: 600, nodeTypes,
        nodes: [{ id: "block", type: "artifact", position: { x: 0, y: 0 }, width: 320, height: 160,
          data: { kind, title: "", text: "One", ...(kind === "shape" && { shape: { type: "rectangle" } }) },
        }],
      }))));
    };
    await draw(true);
    const entry = host.querySelector<HTMLElement>("[data-editable-text]")!;
    await act(async () => { entry.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    const control = entry.querySelector<HTMLElement>('textarea,[contenteditable="true"]')!;
    expect(document.activeElement).toBe(control);
    if (control instanceof HTMLTextAreaElement) {
      await input(control, "One\nTwo");
      expect(update).toHaveBeenCalledWith("block", { text: "One\nTwo" });
    }
    await act(async () => { control.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(entry.hasAttribute("data-text-editing")).toBe(false);
    await act(async () => { requestCanvasTextEdit(host); });
    expect(entry.hasAttribute("data-text-editing")).toBe(true);
    await draw(false);
    expect(host.querySelector("[data-editable-text]")).toBeNull();
    expect(host.querySelector('textarea:not([readonly]),[contenteditable="true"]')).toBeNull();
  });

  it("formats the text without duplicating the canvas editor", async () => {
    await render(true);
    expect(host.querySelector("textarea")).toBeNull();
    const size = host.querySelector<HTMLInputElement>('input[aria-label="Размер текста"]')!;
    const originalText = current.text;
    await input(size, "64");
    await input(
      host.querySelector<HTMLInputElement>('input[aria-label="HEX · Текст"]')!,
      "#abcdef",
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Жирный"]')!
        .click(),
    );
    for (const label of ["Текст по центру", "Текст посередине"]) {
      const button = host.querySelector<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      )!;
      await act(async () => button.click());
    }
    expect(current.text).toBe(originalText);
    expect(current.textStyle).toEqual({
      ...style,
      fontSize: 64,
      textColor: "#abcdef",
      bold: false,
      textAlign: "center",
      verticalAlign: "middle",
    });
    expect(
      host.querySelector(
        '[aria-label="Вид фигуры"], [aria-label="Заливка"], [aria-label="Обводка"]',
      ),
    ).toBeNull();
    const keys = vi.fn();
    host.addEventListener("keydown", keys);
    size.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
    );
    expect(keys).not.toHaveBeenCalled();
  });

  it("shows abbreviated text roles and applies each preset without changing the text or other styles", async () => {
    await render(true);
    const buttons = [
      ...host.querySelectorAll<HTMLButtonElement>(
        ".text-block-settings fieldset:first-child .shape-settings-segments button",
      ),
    ];
    expect(buttons.map((button) => button.textContent)).toEqual(["H1", "H2", "P", "Cap"]);
    const originalText = current.text;
    for (const [index, [name, fontFamily, fontSize, bold]] of [
      ["Заголовок первого уровня", "display", 64, true],
      ["Заголовок второго уровня", "display", 48, true],
      ["Основной текст", "humanist", 32, false],
      ["Подпись", "humanist", 20, false],
    ].entries()) {
      const button = buttons[index];
      expect(button.title).toBe(name);
      expect(button.getAttribute("aria-label")).toBe(`${button.textContent} — ${name}`);
      await act(async () => button.click());
      expect(buttons.filter((other) => other.getAttribute("aria-pressed") === "true")).toEqual([button]);
      expect(current.textStyle).toEqual({ ...style, fontFamily, fontSize, bold });
      expect(current.text).toBe(originalText);
    }
  });

  it("supports changing a preset's font separately", async () => {
    await render(true);
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="H1 — Заголовок первого уровня"]')!
        .click(),
    );
    expect(current.textStyle).toEqual({
      ...style,
      fontFamily: "display",
      fontSize: 64,
      bold: true,
    });

    const fonts = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Шрифт"]',
    )!;
    await act(async () => fonts.click());
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((item) => item.textContent?.trim() === "PT Sans")!;
    await act(async () => option.click());
    expect(current.textStyle).toMatchObject({
      fontFamily: "humanist",
      fontSize: 64,
      bold: true,
    });
  });

  it("keeps locked settings readable while preventing text and style changes", async () => {
    await render(true, false);
    expect(host.querySelector("textarea")).toBeNull();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[aria-label="Жирный"]')!
        .click(),
    );
    expect(current.text).toBe("<b>Заголовок</b>\nВторая строка");
    expect(current.textStyle).toEqual(style);
    for (const control of host.querySelectorAll<
      HTMLInputElement | HTMLButtonElement
    >("input, button"))
      expect(control.disabled).toBe(true);
  });
});
