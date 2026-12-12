// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, createElement, Fragment } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createToolNode } from "../src/client/board/canvas-tools";
import TextBlockContent from "../src/client/board/TextBlockContent";
import ShapeContent from "../src/client/board/ShapeContent";
import {
  DeferredEditor,
  loadMonaco,
} from "../src/client/components/DeferredEditor";
import SettingsDialog from "../src/client/components/SettingsDialog";
import {
  defaultFonts,
  fontOptions,
  initializeFonts,
  readFonts,
  saveFonts,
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
