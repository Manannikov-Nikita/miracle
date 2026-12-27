// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { requestCanvasTextEdit } from "../src/client/board/canvas-text-edit";
import TextBlockContent from "../src/client/board/TextBlockContent";
import TextBlockSettings from "../src/client/board/TextBlockSettings";
import type { TextStyleRun, TextStyleSpec } from "../src/shared/text-style";
import BoardFlow from "../src/client/board/BoardFlow";
import ArtifactNode, { BoardActions } from "../src/client/board/ArtifactNode";
import { chooseSelectOption } from "./helpers/select";

const nodeTypes = { artifact: ArtifactNode };
const textEditor = '.board-text-editor[contenteditable="true"]';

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
  let current: { text: string; textStyle: TextStyleSpec; textRuns?: TextStyleRun[] };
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

  async function render(settings = false, editable = true, textRuns?: TextStyleRun[]) {
    function Canvas() {
      const [value, setValue] = useState<typeof current>({
        text: "<b>Заголовок</b>\nВторая строка",
        textStyle: style,
        textRuns,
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
            onChange: (patch) => setValue((previous) => ({ ...previous, ...patch })),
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

  async function openSelectionStyles() {
    const trigger = document.querySelector<HTMLButtonElement>(
      '[role="toolbar"] button[aria-label="Стиль выделенного текста"]',
    )!;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
  }

  async function openStyleSubmenu(name: string) {
    await openSelectionStyles();
    const sub = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find(item => (item.getAttribute("aria-label") ?? item.textContent?.trim()) === name)!;
    await act(async () => {
      sub.focus();
      sub.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    return sub;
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

  it("keeps the selected substring through focus changes and saves only its formatting", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    expect(editor).not.toBeNull();
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 3, editor.firstChild!, 12);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const toolbar = document.querySelector<HTMLElement>('[role="toolbar"]')!;
    await openStyleSubmenu("Свой размер");
    const size = document.querySelector<HTMLInputElement>('[aria-label="Свой размер текста"]')!;
    await act(async () => size.focus());
    await input(size, "58");
    await act(async () => size.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await vi.waitFor(() => expect(document.activeElement).toBe(editor));
    const bold = toolbar.querySelector<HTMLButtonElement>('[aria-label="Жирный шрифт выделения"]')!;
    await act(async () => bold.click());
    expect(current.textRuns).toEqual([{ start: 3, end: 12, fontSize: 58, bold: false }]);
    expect(current.textStyle).toEqual(style);
    expect(current.text).toBe("<b>Заголовок</b>\nВторая строка");
    await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(document.querySelector('[role="toolbar"]')).toBeNull();
    const styled = host.querySelector<HTMLElement>(".board-text-value span")!;
    expect(styled.textContent).toBe("Заголовок");
    expect(styled.style.fontSize).toBe("58px");
    expect(styled.style.fontWeight).toBe("400");
    expect(host.querySelector(".board-text-value")!.textContent).toBe(current.text);
    await edit();
    expect(host.querySelector(textEditor)!.textContent).toBe(current.text);
  });

  it("preserves the base font on color-only spans and the background when editing", async () => {
    await act(async () => root.render(createElement(TextBlockContent, {
      text: "Образец",
      textStyle: { ...style, background: "#abcdef", padding: 12 },
      textRuns: [{ start: 0, end: 3, textColor: "#556677" }],
      editable: true,
      onChange: vi.fn(),
    })));
    const block = host.querySelector<HTMLElement>(".board-text-content")!;
    const preview = block.querySelector("span")!.style.cssText;
    expect(block.querySelector<HTMLElement>(".board-text-value")!.style.padding).toBe("12px");
    await edit();
    expect(block.querySelector<HTMLElement>(textEditor)!.style.padding).toBe("12px");
    expect(block.querySelector("span")!.style.cssText).toBe(preview);
    expect(block.style.fontFamily).toContain("Georgia");
    expect(block.style.backgroundColor).toBe("rgb(171, 205, 239)");
  });

  it("uses the actual line sizes in preview and editing, including unselected breaks", async () => {
    const text = "Ценность\nзвук\nБольшой\n";
    const textRuns = [
      { start: 0, end: 8, fontSize: 18 },
      { start: 9, end: 13, fontSize: 20 },
    ];
    await act(async () => root.render(createElement(TextBlockContent, {
      text,
      textStyle: { fontSize: 96 },
      textRuns,
      editable: true,
      onChange: vi.fn(),
    })));
    for (const selector of [".board-text-value", textEditor]) {
      if (selector === textEditor) await edit();
      const value = host.querySelector<HTMLElement>(selector)!;
      expect(value.style.fontSize).toBe("18px");
      expect(value.textContent).toBe(text);
      expect([...value.querySelectorAll("span")].map((span) =>
        [span.textContent, span.style.fontSize],
      )).toEqual([
        ["Ценность", "18px"], ["\n", "18px"],
        ["звук", "20px"], ["\n", "20px"], ["Большой\n", "96px"],
      ]);
      expect(value.querySelector("br")?.style.fontSize).toBe("96px");
    }
    expect(textRuns[0].end).toBe(8);
  });

  it("applies a named size to just the selection and keeps the inherited family", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 3, editor.firstChild!, 12);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await openSelectionStyles();
    const large = document.querySelector<HTMLElement>('[role="menuitemradio"][aria-label="Extra large 48"]')!;
    await act(async () => large.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(editor));
    expect(current.textRuns).toEqual([{ start: 3, end: 12, fontSize: 48 }]);
    expect(current.textStyle).toEqual(style);
    expect(document.querySelector(".text-style-trigger")?.textContent).toContain("Extra large");
  });

  it("keeps a backward selection across the font popup, toggles inherited marks and resets only that selection", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 12, editor.firstChild!, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const button = (label: string) =>
      document.querySelector<HTMLButtonElement>(`[role="toolbar"] button[aria-label="${label}"]`)!;
    const family = await openStyleSubmenu("Шрифт выделенного текста");
    expect(family.textContent).toContain("Georgia");
    const option = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')]
      .find((item) => item.textContent?.trim() === "Marck Script")!;
    await act(async () => option.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(editor));
    for (const label of ["Курсив", "Подчёркнутый", "Зачёркнутый"]) {
      await act(async () => button(label).click());
    }
    expect(current.textRuns).toEqual([
      { start: 3, end: 12, fontFamily: "marck", italic: false, underline: false, strikethrough: true },
    ]);
    expect(current.textStyle).toEqual(style);
    expect(editor.parentElement!.style.textDecoration).toBe("none");
    const spans = editor.querySelectorAll("span");
    expect(spans[0].style.textDecoration).toBe("underline");
    expect(spans[1].textContent).toBe("Заголовок");
    expect(spans[1].style.fontFamily).toContain("Marck Script");
    expect(spans[1].style.fontStyle).toBe("normal");
    expect(spans[1].style.textDecoration).toBe("line-through");
    expect(spans[2].style.textDecoration).toBe("underline");
    await act(async () => {
      editor.focus();
      document.getSelection()!.setBaseAndExtent(spans[1].firstChild!, 3, spans[1].firstChild!, 6);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await act(async () => button("Сбросить форматирование").click());
    expect(current.textRuns?.map(({ start, end }) => [start, end])).toEqual([[3, 6], [9, 12]]);
    expect(document.getSelection()!.toString()).toBe("оло");
    expect(button("Сбросить форматирование").getAttribute("aria-disabled")).toBe("true");
    await act(async () => editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    const preview = host.querySelector<HTMLElement>(".board-text-value")!;
    expect(preview.textContent).toBe(current.text);
    expect(preview.querySelectorAll("span")[1].style.textDecoration).toBe("line-through");
  });

  it("uses keyboard formatting on mixed runs without invoking browser or canvas shortcuts", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    const select = async (all = false) => act(async () => {
      const selection = document.getSelection()!;
      if (all) selection.selectAllChildren(editor);
      else selection.setBaseAndExtent(editor.firstChild!, 3, editor.firstChild!, 12);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const key = async (code: string, shiftKey = false) => {
      const event = new KeyboardEvent("keydown", { code, shiftKey, ctrlKey: true, cancelable: true, bubbles: true });
      await act(async () => { editor.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
    };
    await select();
    await key("KeyI");
    await key("KeyU");
    await key("KeyX", true);
    expect(current.textRuns?.[0]).toMatchObject({ italic: false, underline: false, strikethrough: true });
    await select(true);
    expect(document.querySelector('[aria-label="Курсив"]')?.getAttribute("aria-pressed")).toBe("mixed");
    await key("KeyI");
    expect(current.textRuns?.every((run) => run.italic)).toBe(true);
    await key("Backslash");
    expect(current.textRuns).toBeUndefined();
    expect(current.textStyle).toEqual(style);
    expect(document.getSelection()!.toString()).toBe(current.text);
  });

  it("applies palette and custom colors immediately to the same selection", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 3, editor.firstChild!, 12);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Цвет выделенного текста"]')!;
    await act(async () => {
      // Some browsers blur the editor on mousedown without focusing the button.
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      if (trigger.dispatchEvent(down)) editor.blur();
    });
    await act(async () => trigger.click());
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    const title = document.getElementById(dialog.getAttribute("aria-labelledby")!)!;
    expect(title.hidden).toBe(true);
    expect(title.textContent).toBe("Цвет выделенного текста");
    expect(dialog.textContent).not.toMatch(/Отмена|Применить/);
    const palette = dialog.querySelector<HTMLElement>('[aria-label="Палитра цветов"]')!;
    await chooseSelectOption(palette, "Холодная");
    await vi.waitFor(() => expect(document.activeElement).toBe(palette));
    await act(async () => palette.blur());
    expect(dialog.isConnected).toBe(true);
    const swatch = dialog.querySelector<HTMLButtonElement>('[aria-label="Холодная · #75B9F2"]')!;
    await act(async () => swatch.click());
    expect(swatch.getAttribute("aria-pressed")).toBe("true");
    expect(current.textRuns).toEqual([{ start: 3, end: 12, textColor: "#75b9f2" }]);
    expect(editor.querySelector("span")?.textContent).toBe("Заголовок");
    expect(dialog.isConnected).toBe(true);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Свой цвет"]')!.click());
    await input(dialog.querySelector<HTMLInputElement>('[aria-label="HEX"]')!, "abcdef");
    expect(current.textRuns).toEqual([{ start: 3, end: 12, textColor: "#abcdef" }]);
    expect(editor.querySelector("span")?.style.color).toBe("rgb(171, 205, 239)");
    expect(dialog.isConnected).toBe(true);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    await act(async () => trigger.blur());
    expect(host.querySelector(textEditor)).toBeNull();
    expect(current.textRuns).toEqual([{ start: 3, end: 12, textColor: "#abcdef" }]);
  });

  it("restores only the block color inside a formatted selection", async () => {
    const formatting = { bold: false, strikethrough: true };
    const colored = { ...formatting, textColor: "#22c55e" };
    await render(false, true, [{ start: 3, end: 12, ...colored }]);
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    const text = editor.querySelector("span")!.firstChild!;
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(text, 3, text, 6);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Цвет выделенного текста"]')!;
    await act(async () => trigger.click());
    const auto = document.querySelector<HTMLButtonElement>('[aria-label="Базовые цвета"] button:first-child')!;
    expect(auto.getAttribute("aria-label")).toBe("Авто");
    expect(auto.style.backgroundColor).toBe("rgb(18, 52, 86)");
    expect(auto.getAttribute("aria-pressed")).toBe("false");
    await act(async () => auto.click());
    expect(auto.getAttribute("aria-pressed")).toBe("true");
    expect(current.textRuns).toEqual([
      { start: 3, end: 6, ...colored },
      { start: 6, end: 9, ...formatting },
      { start: 9, end: 12, ...colored },
    ]);
    expect(current.textStyle).toEqual(style);
  });

  it("can apply the first letter's color to a mixed selection", async () => {
    await render(false, true, [{ start: 0, end: 1, textColor: "#22c55e" }]);
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    await act(async () => {
      document.getSelection()!.selectAllChildren(editor);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Цвет выделенного текста"]')!;
    await act(async () => trigger.click());
    const swatch = document.querySelector<HTMLButtonElement>('[aria-label="Базовый цвет #22C55E"]')!;
    expect(swatch.getAttribute("aria-pressed")).toBe("false");
    await act(async () => swatch.click());
    expect(current.textRuns).toEqual([{ start: 0, end: current.text.length, textColor: "#22c55e" }]);
    expect(swatch.getAttribute("aria-pressed")).toBe("true");
  });

  it("preserves offsets when applying a color then pasting literal multiline text", async () => {
    await render();
    await edit();
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    await act(async () => {
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 12, editor.firstChild!, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Цвет выделенного текста"]')!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Базовый цвет #22C55E"]')!.click());
    expect(current.textRuns).toEqual([{ start: 3, end: 12, textColor: "#22c55e" }]);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="Закрыть выбор цвета"]')!.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(host.querySelector(textEditor)).toBe(editor);

    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: (type: string) => type === "text/plain" ? "<em>\r\n</em>" : "<strong>rich</strong>" },
    });
    await act(async () => {
      editor.focus();
      document.getSelection()!.setBaseAndExtent(editor.firstChild!, 0, editor.firstChild!, 0);
      editor.dispatchEvent(paste);
    });
    expect(paste.defaultPrevented).toBe(true);
    expect(current.text).toBe("<em>\n</em><b>Заголовок</b>\nВторая строка");
    expect(current.textRuns).toEqual([{ start: 13, end: 22, textColor: "#22c55e" }]);
    expect(editor.querySelector("em,strong")).toBeNull();
    await act(async () => lock());
    expect(host.querySelector(textEditor)).toBeNull();
    expect(host.querySelector(".board-text-value span")?.textContent).toBe("Заголовок");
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
    const editor = host.querySelector<HTMLElement>(textEditor)!;
    expect(document.activeElement).toBe(editor);
    await act(async () => {
      editor.textContent = "Новый текст\nПродолжение";
      editor.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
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
    expect(host.querySelector(textEditor)).toBeNull();
    expect(host.textContent).toBe(current.text);
  });

  it("finishes inline editing when focus or edit permission is lost", async () => {
    await render();
    await edit();
    await act(async () =>
      host.querySelector<HTMLElement>(textEditor)!.blur(),
    );
    expect(host.querySelector(textEditor)).toBeNull();
    await edit();
    await act(async () => lock());
    expect(host.querySelector(textEditor)).toBeNull();
    await edit();
    expect(host.querySelector(textEditor)).toBeNull();
  });

  it("renders read-only presentations without an editable input", async () => {
    await render(false, false);
    await edit();
    expect(host.querySelector(textEditor)).toBeNull();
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
      await edit();
      expect(document.activeElement).toBe(host.querySelector(textEditor));
      await act(async () => host.querySelector<HTMLElement>(textEditor)!.blur());
      if (presentation) {
        const entry = host.querySelector<HTMLElement>("[data-editable-text]")!;
        await act(async () => {
          content.dispatchEvent(new MouseEvent("pointerdown", { button: 2, bubbles: true }));
          // Exercise the browser focus transition even if a host makes the body focusable.
          entry.tabIndex = -1;
          entry.focus();
          content.dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }));
        });
        expect(host.querySelector(textEditor)).toBeNull();
        const command = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
          .find(item => item.textContent === "Редактировать текст")!;
        expect(command).toBeDefined();
        await act(async () => command.click());
      } else {
        await act(async () => { requestCanvasTextEdit(host); });
      }
      await vi.waitFor(() => expect(host.querySelector(textEditor)).not.toBeNull());
      const input = host.querySelector(textEditor)!;
      expect(document.activeElement).toBe(input);
      const context = new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true });
      await act(async () => { input.dispatchEvent(context); });
      expect(context.defaultPrevented).toBe(false);
      expect(document.querySelector('[role="menu"]')).toBeNull();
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
    await act(async () => { entry.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    if (kind !== "note") {
      expect(entry.hasAttribute("data-text-editing")).toBe(false);
      await act(async () => { entry.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
    }
    const control = entry.querySelector<HTMLElement>('textarea,[contenteditable="true"]')!;
    expect(document.activeElement).toBe(control);
    if (control instanceof HTMLTextAreaElement) {
      await input(control, "One\nTwo");
      expect(update).toHaveBeenCalledWith("block", { text: "One\nTwo" });
    }
    if (kind === "note" || kind === "shape") {
      expect(control.getAttribute("aria-label")).toBe(kind === "note" ? "Текст заметки" : "Текст фигуры");
      await act(async () => {
        document.getSelection()!.setBaseAndExtent(control.firstChild!, 0, control.firstChild!, 2);
        document.dispatchEvent(new Event("selectionchange"));
      });
      const bold = document.querySelector<HTMLButtonElement>('[aria-label="Жирный шрифт выделения"]')!;
      await act(async () => bold.focus());
      await act(async () => bold.click());
      expect(update).toHaveBeenCalledWith("block", {
        textRuns: [{ start: 0, end: 2, bold: true }],
      });
    }
    await act(async () => { control.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    expect(entry.hasAttribute("data-text-editing")).toBe(false);
    await act(async () => { requestCanvasTextEdit(host); });
    expect(entry.hasAttribute("data-text-editing")).toBe(true);
    await draw(false);
    expect(host.querySelector("[data-editable-text]")).toBeNull();
    expect(host.querySelector('textarea:not([readonly]),[contenteditable="true"]')).toBeNull();
  });

  it("changes the sizing mode and can remove a block background", async () => {
    await render(true);
    const sizing = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Размер блока"] button')];
    expect(sizing[1].getAttribute("aria-pressed")).toBe("true");
    await act(async () => sizing[0].click());
    await input(host.querySelector<HTMLInputElement>('[aria-label="HEX · Подложка"]')!, "#ABCDEF");
    const padding = host.querySelector<HTMLInputElement>('[aria-label="Отступ, пикс."]')!;
    expect(padding.value).toBe("0");
    await input(padding, "12");
    await input(padding, "65");
    expect(current.textStyle).toEqual({ ...style, sizing: "auto", background: "#abcdef", padding: 12 });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Цвет · Подложка"]')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Без заливки"]')!.click());
    expect(current.textStyle.background).toBe("transparent");
  });

  it("edits four independent sides without losing values when toggling the shared field", async () => {
    await render(true);
    const field = (name: string) => host.querySelector<HTMLInputElement>(`[aria-label="${name}, пикс."]`)!;
    const toggle = () => act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Отступы по сторонам"]')!.click());
    await input(field("Отступ"), "12");
    await toggle();
    for (const side of ["слева", "справа", "сверху", "снизу"]) {
      const control = field(`Отступ ${side}`);
      const label = control.labels![0];
      expect(control.value).toBe("12");
      expect(label.title.toLowerCase()).toContain(side);
      expect(label.textContent?.trim()).toBe("");
      expect(label.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    }
    await input(field("Отступ слева"), "23");
    await input(field("Отступ сверху"), "17");
    await input(field("Отступ снизу"), "0");
    await toggle();
    expect(field("Отступ").value).toBe("");
    expect(current.textStyle.padding).toEqual({ top: 17, right: 12, bottom: 0, left: 23 });
    await input(field("Отступ"), "9");
    expect(current.textStyle.padding).toBe(9);
  });

  it("formats the text without duplicating the canvas editor", async () => {
    await render(true);
    expect(host.querySelector(textEditor)).toBeNull();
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
    expect(host.querySelector(textEditor)).toBeNull();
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
