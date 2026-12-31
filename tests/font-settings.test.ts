// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import CanvasToolPreview from "../src/client/board/CanvasToolPreview";
import { resetBlockText } from "../src/client/board/text-format";
import TextBlockContent from "../src/client/board/TextBlockContent";
import ShapeContent from "../src/client/board/ShapeContent";
import { tableAppearanceProps } from "../src/client/board/table-appearance";
import { unavailableBoardFonts } from "../src/client/local-fonts";
import { defaultTextStyles } from "../src/shared/font-preferences";
import type { BoardNode } from "../src/shared/types";
import {
  DeferredEditor,
  loadMonaco,
} from "../src/client/components/DeferredEditor";
import SettingsDialog from "../src/client/components/SettingsDialog";
import {
  bodyTextStyle,
  defaultFonts,
  FONTS_STORAGE_KEY,
  fontOptions,
  initializeFonts,
  readFonts,
  saveFonts,
  textStylesFor,
  withTextStyles,
} from "../src/client/font-preferences";

vi.mock("../src/client/configured-monaco", () => ({ monaco: {} }));
vi.mock("@monaco-editor/react", () => ({
  default: ({ options }: { options: { fontFamily: string } }) =>
    createElement("textarea", { style: { fontFamily: options.fontFamily } }),
}));

let host: HTMLDivElement;
let root: Root;
let stopFonts: () => void;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  localStorage.clear();
  stopFonts = initializeFonts();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  stopFonts();
  host.remove();
  localStorage.clear();
  document.documentElement.removeAttribute("style");
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.textContent?.trim() === name,
  )!;
}
async function key(target: HTMLElement, key: string) {
  await act(async () => {
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}
async function choose(label: string, value: string) {
  await key(button(label), "ArrowDown");
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  await key(
    options.find((item) => item.textContent?.trim() === value)!,
    "Enter",
  );
}
async function openSettings() {
  await act(async () =>
    root.render(
      createElement(SettingsDialog, { open: true, onOpenChange: vi.fn() }),
    ),
  );
  await act(async () => button("Шрифты").click());
}

it("previews changes, restores saved fonts on startup and resets individual roles or all fonts", async () => {
  await openSettings();
  expect(document.querySelectorAll(".font-setting")).toHaveLength(5);
  expect(button("Сбросить всё").disabled).toBe(true);
  await choose("Интерфейс", "PT Sans");
  await choose("Код в SQL и Jupyter", "Fira Code");
  await choose("Текст", "Marck Script");
  await choose("Надписи в фигурах", "Caveat");
  await choose("Таблицы", "Roboto Condensed");
  const style = document.documentElement.style;
  expect(style.getPropertyValue("--font-sans")).toContain("PT Sans");
  expect(style.getPropertyValue("--font-mono")).toContain("Fira Code");
  expect(style.getPropertyValue("--font-table")).toContain("Roboto Condensed");
  expect(
    document.querySelector<HTMLElement>('[data-font="marck"]')!.style
      .fontFamily,
  ).toContain("Marck Script");
  stopFonts();
  await act(async () => {
    stopFonts = initializeFonts();
  });
  expect(readFonts()).toMatchObject({
    text: "marck",
    shape: "caveat",
    code: "fira",
  });
  await act(async () => button("Сбросить шрифт — Интерфейс").click());
  expect(readFonts()).toMatchObject({ interface: "sans", code: "fira" });
  await act(async () => button("Сбросить всё").click());
  expect(readFonts()).toEqual(defaultFonts);
  expect(localStorage.getItem("miracle.fonts")).toBeNull();
});

it("starts boards and slides with the same five sizes and applies Body to new labels", () => {
  const center = { x: 0, y: 0 };
  for (const slideId of [undefined, "slide"]) {
    expect(textStylesFor(readFonts(), !!slideId)).toEqual([
      { name: "Small", fontSize: 14 },
      { name: "Body", fontSize: 16 },
      { name: "Large", fontSize: 28 },
      { name: "Extra large", fontSize: 48 },
      { name: "Huge", fontSize: 96 },
    ]);
    const options = { id: "new", slideId };
    expect(createToolNode({ kind: "text" }, center, options).data.textStyle?.fontSize).toBe(16);
    expect(createToolNode({ kind: "shape", shape: "rectangle" }, center, options).data.shape?.fontSize).toBe(16);
    for (const shape of ["line", "connector"] as const) {
      expect(createToolNode({ kind: "shape", shape }, center, options).data.shape?.fontSize).toBeUndefined();
    }
  }
});

it("saves a color-only style change, keeps slide colors separate and restores Auto", async () => {
  await openSettings();
  const color = () => button("Цвет текста стиля «Body»");
  const click = async (item: HTMLElement) => act(async () => item.click());
  const swatch = (label: string) => document.querySelector<HTMLButtonElement>(
    `.miracle-color-picker [aria-label="${label}"]`,
  )!;
  expect(document.querySelectorAll(".font-styles .font-style-color")).toHaveLength(5);
  expect(color().textContent).toBe("Авто");
  await click(color());
  await click(swatch("Базовый цвет #FFFFFF"));
  await click(swatch("Закрыть выбор цвета"));
  expect(color().textContent).toBe("#FFFFFF");
  expect(button("Сбросить стили доски").disabled).toBe(false);
  await click(button("Презентация"));
  expect(color().textContent).toBe("Авто");
  await click(color());
  await click(swatch("Базовый цвет #000000"));
  await click(swatch("Закрыть выбор цвета"));
  stopFonts();
  await act(async () => { stopFonts = initializeFonts(); });
  expect(textStylesFor(readFonts())[1].textColor).toBe("#ffffff");
  expect(textStylesFor(readFonts(), true)[1].textColor).toBe("#000000");
  await click(color());
  await click(swatch("Авто"));
  await click(swatch("Закрыть выбор цвета"));
  expect(readFonts().textStyles?.presentation).toBeUndefined();
  await click(button("Доска"));
  expect(color().textContent).toBe("#FFFFFF");
  await click(button("Сбросить стили доски"));
  expect(color().textContent).toBe("Авто");
  expect(localStorage.getItem(FONTS_STORAGE_KEY)).toBeNull();
});

it("uses the Body color for new text, previews, shape labels and reset before falling back to slide ink", async () => {
  const point = { x: 10, y: 20 };
  for (const [scope, textColor] of [["board", "#112233"], ["presentation", "#445566"]] as const) {
    const options = { id: "new", slideId: scope === "presentation" ? "slide" : undefined, textColor: "#20252b" };
    const original = createToolNode({ kind: "text" }, point, options);
    const styles = defaultTextStyles.map((style, i) => i === 1 ? { ...style, textColor } : style);
    await act(async () => { saveFonts(withTextStyles(readFonts(), scope, styles)); });
    expect(original.data.textStyle?.textColor).toBe(options.slideId ? options.textColor : undefined);
    const node = createToolNode({ kind: "text" }, point, options);
    expect(node.data.textStyle?.textColor).toBe(textColor);
    expect(createToolNode({ kind: "shape", shape: "rectangle" }, point, options).data.shape?.textColor).toBe(textColor);
    expect(resetBlockText(original.data, bodyTextStyle(readFonts(), "text", !!options.slideId)))
      .toMatchObject({ textStyle: { textColor } });
    await act(async () => root.render(createElement(CanvasToolPreview, {
      node, point, presentation: !!options.slideId, zoom: 1,
    })));
    expect(document.querySelector<HTMLElement>(".canvas-tool-preview .board-text-content")?.style.color)
      .toBe(options.slideId ? "rgb(68, 85, 102)" : "rgb(17, 34, 51)");
  }
});

it("restores and resets each text scale independently, even when only presets changed", () => {
  const board = defaultTextStyles.map((style, index) =>
    index === 1 ? { name: "Подпись", fontSize: 18 } : style,
  );
  const presentation = defaultTextStyles.map((style, index) =>
    index === 1 ? { name: "Основной", fontSize: 36, fontFamily: "local:Моя гарнитура" as const } : style,
  );
  expect(saveFonts(withTextStyles(readFonts(), "board", board))).toBe(true);
  expect(textStylesFor(readFonts(), true)).toEqual(defaultTextStyles);
  expect(saveFonts(withTextStyles(readFonts(), "presentation", presentation))).toBe(true);
  stopFonts();
  stopFonts = initializeFonts();
  expect(textStylesFor(readFonts())).toEqual(board);
  expect(textStylesFor(readFonts(), true)).toEqual(presentation);

  const center = { x: 0, y: 0 };
  for (const [slideId, expected] of [
    [undefined, { fontSize: 18, fontFamily: "sans" }],
    ["slide", { fontSize: 36, fontFamily: "local:Моя гарнитура" }],
  ] as const) {
    const options = { id: "new", slideId };
    expect(createToolNode({ kind: "text" }, center, options).data.textStyle).toMatchObject(expected);
    expect(createToolNode({ kind: "shape", shape: "ellipse" }, center, options).data.shape).toMatchObject(expected);
    const body = bodyTextStyle(readFonts(), "text", !!slideId);
    expect(resetBlockText({
      kind: "text", title: "", textStyle: { bold: true, fontSize: 64, padding: 9 },
    }, body)).toMatchObject({ textStyle: { ...expected, padding: 9, verticalAlign: "top" } });
    expect(resetBlockText({
      kind: "shape", title: "", shape: { type: "ellipse", fill: "#336699", italic: true },
    }, bodyTextStyle(readFonts(), "shape", !!slideId))).toEqual({
      shape: { type: "ellipse", fill: "#336699", ...expected }, textRuns: undefined,
    });
  }
  saveFonts(withTextStyles(readFonts(), "board", defaultTextStyles));
  expect(readFonts().textStyles).toEqual({ presentation });
  saveFonts(withTextStyles(readFonts(), "presentation", defaultTextStyles));
  expect(readFonts()).toStrictEqual(defaultFonts);
  expect(localStorage.getItem(FONTS_STORAGE_KEY)).toBeNull();
});

it("ignores a damaged local scale without losing the other scale or font families", () => {
  const presentation = defaultTextStyles.map(style => ({ ...style, fontSize: style.fontSize + 1 }));
  localStorage.setItem(FONTS_STORAGE_KEY, JSON.stringify({
    text: "marck",
    textStyles: { board: defaultTextStyles.slice(1), presentation },
  }));
  window.dispatchEvent(new StorageEvent("storage", { key: FONTS_STORAGE_KEY }));
  expect(readFonts()).toEqual({ ...defaultFonts, text: "marck", textStyles: { presentation } });
  expect(textStylesFor(readFonts())).toEqual(defaultTextStyles);
});

it("retains the editor model and only accepts known monospace code families across tabs", async () => {
  await loadMonaco();
  await act(async () =>
    root.render(createElement(DeferredEditor, { language: "sql" })),
  );
  const editor = host.querySelector("textarea")!;
  editor.value = "SELECT 42";
  async function storage(raw: string) {
    localStorage.setItem("miracle.fonts", raw);
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "miracle.fonts" }),
      );
    });
  }
  await storage(JSON.stringify({ code: "robotoMono", text: "not-a-font" }));
  expect(host.querySelector("textarea")).toBe(editor);
  expect(editor.style.fontFamily).toContain("Roboto Mono");
  expect(editor.value).toBe("SELECT 42");
  expect(readFonts().text).toBe("sans");
  await storage(
    JSON.stringify({
      code: "caveat",
      interface: "url(external)",
      shape: "marck",
    }),
  );
  expect(editor.style.fontFamily).toContain("JetBrains Mono");
  expect(readFonts()).toEqual({ ...defaultFonts, shape: "marck" });
  await storage("{");
  expect(readFonts()).toEqual(defaultFonts);
});

it("applies defaults to new blocks and inherited text without overriding authored families or runs", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        Fragment,
        {},
        createElement(TextBlockContent, {
          text: "Привет",
          editable: false,
          onChange,
          textRuns: [{ start: 0, end: 3, fontFamily: "mono" }],
        }),
        createElement(TextBlockContent, {
          text: "Стиль",
          textStyle: { fontFamily: "sans" },
          editable: false,
          onChange,
        }),
        createElement(ShapeContent, {
          text: "Схема",
          editable: false,
          width: 120,
          height: 48,
          onChange,
        }),
        createElement(ShapeContent, {
          text: "Схема",
          editable: false,
          width: 120,
          height: 48,
          onChange,
          shape: { type: "rectangle", fontFamily: "humanist" },
        }),
      ),
    ),
  );
  await act(async () => {
    saveFonts({ ...defaultFonts, text: "marck", shape: "caveat" });
  });
  const [plain, authored] = host.querySelectorAll<HTMLElement>(
    ".board-text-content",
  );
  expect(plain.style.fontFamily).toContain("Marck Script");
  expect(plain.querySelector("span")!.style.fontFamily).toContain(
    "JetBrains Mono",
  );
  expect(authored.style.fontFamily).toContain("Inter");
  const [shape, styled] = host.querySelectorAll<HTMLElement>(
    ".board-shape-text-area",
  );
  expect(shape.style.fontFamily).toContain("Caveat");
  expect(styled.style.fontFamily).toContain("PT Sans");
  expect(onChange).not.toHaveBeenCalled();
  const center = { x: 0, y: 0 };
  for (const slideId of [undefined, "slide"]) {
    const options = { id: "new", slideId };
    expect(
      createToolNode({ kind: "text" }, center, options).data.textStyle
        ?.fontFamily,
    ).toBe("marck");
    expect(
      createToolNode({ kind: "shape", shape: "ellipse" }, center, options).data
        .shape?.fontFamily,
    ).toBe("caveat");
    expect(
      createToolNode({ kind: "shape", shape: "line" }, center, options).data
        .shape?.fontFamily,
    ).toBeUndefined();
  }
});

it("shows a storage error without applying a failed edit", async () => {
  await openSettings();
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("Blocked");
  });
  await choose("Текст", "Rubik Pixels");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "сохранить",
  );
  expect(readFonts()).toEqual(defaultFonts);
});

it("bundles licensed Cyrillic faces for all three code options", () => {
  const main = readFileSync("src/client/main.tsx", "utf8");
  expect(fontOptions.code.map((option) => option.label)).toEqual([
    "JetBrains Mono",
    "Fira Code",
    "Roboto Mono",
  ]);
  for (const name of ["jetbrains-mono", "fira-code", "roboto-mono"]) {
    const pkg = "@fontsource/" + name;
    expect(main).toContain(pkg + "/400.css");
    expect(readFileSync("node_modules/" + pkg + "/400.css", "utf8")).toContain(
      "cyrillic-400-normal.woff2",
    );
    expect(readFileSync("node_modules/" + pkg + "/LICENSE", "utf8")).toContain(
      "SIL Open Font License",
    );
  }
});

it("offers built-in Onest and named system fonts without requesting an inventory", async () => {
  vi.stubGlobal("queryLocalFonts", undefined);
  await openSettings();
  expect(button("Показать системные шрифты")).toBeUndefined();
  await key(button("Интерфейс"), "ArrowDown");
  expect(
    Array.from(
      document.querySelectorAll(".select-group-label"),
      (n) => n.textContent,
    ),
  ).toEqual(["Встроенные", "На компьютере"]);
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  expect(options.map((o) => o.textContent)).toEqual(
    expect.arrayContaining([
      "Onest",
      "Arial",
      "Arial Black",
      "Helvetica Neue",
      "Georgia",
    ]),
  );
  await key(
    options.find((o) => o.textContent === "Onest")!,
    "Enter",
  );
  await choose("Текст", "Arial Black");
  await choose("Надписи в фигурах", "Helvetica Neue");
  await choose("Таблицы", "Arial");
  expect(
    document.documentElement.style.getPropertyValue("--font-sans"),
  ).toContain("Onest Variable");
  expect(readFonts()).toMatchObject({
    interface: "onest",
    text: "arialBlack",
    shape: "helveticaNeue",
    table: "arial",
  });
  expect(
    readFileSync("node_modules/@fontsource-variable/onest/wght.css", "utf8"),
  ).toContain("onest-cyrillic-wght-normal.woff2");
});

it("deduplicates authorized local families and saves only the chosen name", async () => {
  const blob = vi.fn();
  const query = vi.fn().mockResolvedValue([
    { family: "Test Serif", blob },
    { family: "Test Serif", blob },
    { family: "ARIAL", blob },
    { family: 'Bad"; color:red', blob },
    ...Array.from({ length: 60 }, (_, i) => ({
      family: "Семейство " + i,
      blob,
    })),
  ]);
  vi.stubGlobal("queryLocalFonts", query);
  await openSettings();
  expect(query).not.toHaveBeenCalled();
  await act(async () => button("Показать системные шрифты").click());
  expect(query).toHaveBeenCalledTimes(1);
  await key(button("Текст"), "ArrowDown");
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  expect(options.filter((o) => o.textContent === "Test Serif")).toHaveLength(1);
  expect(
    options.filter((o) => o.textContent?.toLowerCase() === "arial"),
  ).toHaveLength(1);
  expect(options.some((o) => o.textContent?.includes("color:red"))).toBe(false);
  await key(
    options.find((o) => o.textContent === "Test Serif")!,
    "Enter",
  );
  expect(button("Текст").textContent).toContain("Test Serif");
  await choose("Интерфейс", "Семейство 59");
  expect(readFonts().text).toBe("local:Test Serif");
  expect(localStorage.getItem("miracle.fonts")).not.toContain("Семейство 12");
  expect(blob).not.toHaveBeenCalled();
  expect(query).toHaveBeenCalledTimes(1);
  // Revoking permission removes the inventory but retains authored names.
  query.mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
  await act(async () => button("Обновить список").click());
  expect(
    document.querySelector(".font-local-access [role=status]")?.textContent,
  ).toContain("не дал доступ");
  expect(button("Текст").textContent).toContain("Test Serif");
  expect(readFonts().text).toBe("local:Test Serif");
});

it("restores local names without enumeration and rejects malformed CSS or a local code font", async () => {
  const query = vi.fn();
  vi.stubGlobal("queryLocalFonts", query);
  stopFonts();
  localStorage.setItem(
    "miracle.fonts",
    JSON.stringify({
      interface: "local:Пример Sans",
      text: 'local:Name", cursive',
      table: "onest",
      shape: "local:Shape",
      code: "local:Shape",
    }),
  );
  stopFonts = initializeFonts();
  expect(readFonts()).toEqual({
    ...defaultFonts,
    interface: "local:Пример Sans",
    table: "onest",
    shape: "local:Shape",
  });
  expect(
    document.documentElement.style.getPropertyValue("--font-sans"),
  ).toContain('"Пример Sans"');
  const { style } = tableAppearanceProps({
    headerFontFamily: "arialBlack",
    rowFontFamily: "local:Моя гарнитура",
  });
  expect(style).toMatchObject({
    "--table-header-font-family": expect.stringContaining("Arial Black"),
    "--table-row-font-family": expect.stringContaining('"Моя гарнитура"'),
  });
  expect(query).not.toHaveBeenCalled();
});

it("reports missing table fonts once across header, column and cell formatting", async () => {
  const load = vi.fn().mockRejectedValue(new DOMException("Missing"));
  vi.stubGlobal("FontFace", class { load = load; });
  const table = createToolNode({ kind: "table" }, { x: 0, y: 0 }, { id: "table" });
  const grid = table.data.visualTable!;
  const columnId = grid.columns[0].id;
  grid.formatting = [
    { target: { kind: "header" }, style: { fontFamily: "onest" } },
    { target: { kind: "column", columnId }, style: { fontFamily: "local:Missing Grid" } },
    {
      target: { kind: "cell", columnId, rowId: grid.rows![0].id },
      style: { fontFamily: "local:Missing Grid" },
    },
  ];
  expect(await unavailableBoardFonts([table])).toEqual(["Missing Grid"]);
  expect(load).toHaveBeenCalledTimes(1);
});

it("warns about a missing family once per document without changing its text or runs", async () => {
  const load = vi.fn().mockRejectedValue(new DOMException("Missing"));
  vi.stubGlobal(
    "FontFace",
    class {
      load = load;
    },
  );
  const nodes: BoardNode[] = [
    {
      id: "n",
      type: "artifact",
      position: { x: 0, y: 0 },
      data: {
        kind: "text",
        title: "",
        text: "Привет",
        textStyle: { fontFamily: "onest" },
        textRuns: [
          { start: 0, end: 3, fontFamily: "local:Lost Font" },
          { start: 4, end: 6, fontFamily: "local:Lost Font" },
        ],
      },
    },
  ];
  const before = structuredClone(nodes);
  expect(await unavailableBoardFonts(nodes)).toEqual(["Lost Font"]);
  expect(nodes).toEqual(before);
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () =>
    root.render(
      createElement(TextBlockContent, {
        text: nodes[0].data.text!,
        textStyle: nodes[0].data.textStyle,
        textRuns: nodes[0].data.textRuns,
        editable: false,
        onChange: vi.fn(),
      }),
    ),
  );
  expect(
    host.querySelector<HTMLElement>(".board-text-content")!.style.fontFamily,
  ).toContain("Onest Variable");
  expect(
    host.querySelector<HTMLElement>(".board-text-content span")!.style
      .fontFamily,
  ).toContain('"Lost Font", "Inter Variable"');
});
