// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import {
  currentCompletions,
  startCompletion,
  selectedCompletion,
  completionStatus,
  acceptCompletion,
} from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { forceParsing } from "@codemirror/language";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  PythonCellEditor,
  type PythonCellProps,
} from "../src/client/jupyter/PythonCellEditor";
import { cursorIn } from "./helpers/cursor";

let host: HTMLDivElement;
let root: Root;
let props: PythonCellProps;
function view() {
  return EditorView.findFromDOM(host.querySelector(".cm-content")!)!;
}
async function render(overrides: Partial<PythonCellProps> = {}) {
  props = { ...props, ...overrides };
  await act(async () => root.render(createElement(PythonCellEditor, props)));
}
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
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  props = {
    value: "import pandas as pd",
    label: "Исходный текст ячейки 1",
    readOnly: false,
    onChange: vi.fn(),
    onRun: vi.fn(),
    onComplete: vi.fn(async () => null),
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.unstubAllGlobals();
});

it("highlights Python tokens and preserves the same editor, cursor and undo history through execution", async () => {
  await render();
  const editor = view();
  expect(editor.contentDOM.querySelector(".tok-keyword")?.textContent).toBe(
    "import",
  );
  expect(editor.contentDOM.getAttribute("aria-label")).toBe(props.label);
  editor.dispatch({
    changes: { from: editor.state.doc.length, insert: "\ndf = 1" },
    selection: { anchor: 22 },
    userEvent: "input.type",
  });
  const changed = editor.state.doc.toString();
  expect(props.onChange).toHaveBeenLastCalledWith(changed);
  await render({ value: changed, readOnly: true });
  await render({ readOnly: false });
  expect(view()).toBe(editor);
  expect(editor.state.selection.main.head).toBe(22);
  editor.contentDOM.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
    }),
  );
  expect(props.onRun).toHaveBeenCalledOnce();
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("import pandas as pd");
});

it("completes live object members at the kernel's UTF-16 replacement range", async () => {
  const value = "# 🐍\ndf.gro";
  await render({
    value,
    onComplete: vi.fn(async () => ({
      matches: ["groupby"],
      cursorStart: value.indexOf("gro"),
      cursorEnd: value.length,
    })),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(
      currentCompletions(editor.state).map((item) => item.label),
    ).toContain("groupby"),
  );
  expect(props.onComplete).toHaveBeenCalledWith(
    value,
    value.length,
    true,
    expect.any(AbortSignal),
  );
  await new Promise((resolve) => setTimeout(resolve, 90));
  expect(acceptCompletion(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("# 🐍\ndf.groupby");
});

it("offers builtins offline and runs the unmodified source with Shift+Enter while suggestions are visible", async () => {
  await render({
    value: "pri",
    onComplete: vi.fn(async () => {
      throw new Error("offline");
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 3 } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(
      currentCompletions(editor.state).map((item) => item.label),
    ).toContain("print"),
  );
  key(editor, "Enter", { shiftKey: true });
  expect(props.onRun).toHaveBeenCalledWith("next");
  expect(editor.state.doc.toString()).toBe("pri");
  expect(completionStatus(editor.state)).toBeNull();
});

function key(editor: EditorView, key: string, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  editor.contentDOM.dispatchEvent(event);
  return event;
}

it("offers only kernel members after a dot, keeps public members first and filters locally as the prefix grows", async () => {
  const request = vi.fn(async () => ({
    matches: ["_hidden", "height", "head", "height", "tail"],
    cursorStart: 6,
    cursorEnd: 6,
    items: [
      { text: "head", type: "function", signature: "(n=5)" },
      { text: "height", type: "instance" },
    ],
  }));
  await render({ value: "sales.", onComplete: request });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 6 } });
  startCompletion(editor);
  const options = () => currentCompletions(editor.state);
  await vi.waitFor(() =>
    expect(options().some((o) => o.label === "head")).toBe(true),
  );
  expect(options().map((o) => o.label)).toEqual([
    "height",
    "head",
    "tail",
    "_hidden",
  ]);
  expect(options().find((o) => o.label === "head")).toMatchObject({
    type: "function",
    detail: expect.stringContaining("(n=5)"),
  });
  expect(options().find((o) => o.label === "height")).toMatchObject({
    type: "property",
  });
  type(editor, "h");
  expect(options().map((o) => o.label)).toEqual(["height", "head"]);
  type(editor, "e");
  expect(options().map((o) => o.label)).toEqual(["height", "head"]);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([8, 11])(
  "completes midway through an identifier when the kernel replaces through offset %s",
  async (end) => {
    await render({
      value: "sales.hexyz()",
      onComplete: async () => ({
        matches: ["head"],
        cursorStart: 6,
        cursorEnd: end,
      }),
    });
    const editor = view();
    editor.focus();
    editor.dispatch({ selection: { anchor: 8 } });
    startCompletion(editor);
    await vi.waitFor(() =>
      expect(currentCompletions(editor.state).map((o) => o.label)).toContain(
        "head",
      ),
    );
    key(editor, "Tab");
    expect(editor.state.doc.toString()).toBe("sales.head()");
    expect(editor.state.selection.main.head).toBe(10);
  },
);

it("shows globals while a kernel is still pending, and dismisses that request on Escape", async () => {
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi.fn(async () => {
    await delay;
    return null;
  });
  await render({ value: "pri", onCommandMode: vi.fn(), onComplete: request });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 3 } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(
      currentCompletions(editor.state).some((o) => o.label === "print"),
    ).toBe(true),
  );
  const signal = vi.mocked(props.onComplete).mock.calls[0][3];
  key(editor, "Escape");
  release();
  expect(signal.aborted).toBe(true);
  expect(completionStatus(editor.state)).toBeNull();
  expect(props.onCommandMode).not.toHaveBeenCalled();
});

it("keeps live globals ahead of generic candidates without duplicating Python builtins", async () => {
  await render({
    value: "pri",
    onComplete: async () => ({
      matches: ["priority_frame", "print", "priority_frame"],
      cursorStart: 0,
      cursorEnd: 3,
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 3 } });
  startCompletion(editor);
  const labels = () => currentCompletions(editor.state).map((o) => o.label);
  await vi.waitFor(() => expect(labels()).toContain("priority_frame"));
  expect(labels().slice(0, 2)).toEqual(["priority_frame", "print"]);
  expect(labels().filter((item) => item === "print")).toHaveLength(1);
  expect(labels().filter((item) => item === "priority_frame")).toHaveLength(1);
});

it.each([
  {
    module: "pandas",
    prefix: "read_c",
    matches: ["read_clipboard", "read_csv"],
  },
  { module: "builtins", prefix: "pri", matches: ["print"] },
])(
  "selects an applicable kernel import from $module when the parser includes the unfinished name",
  async ({ module, prefix, matches }) => {
    const value = "from " + module + " import " + prefix;
    const loaded = Promise.withResolvers<void>();
    await render({
      value,
      onComplete: async () => {
        await loaded.promise;
        return {
          matches,
          cursorStart: value.lastIndexOf(prefix),
          cursorEnd: value.length,
        };
      },
    });
    const editor = view();
    editor.focus();
    editor.dispatch({ selection: { anchor: value.length } });
    startCompletion(editor);
    await vi.waitFor(() =>
      expect(selectedCompletion(editor.state)?.label).toBe(prefix),
    );
    loaded.resolve();
    await vi.waitFor(() =>
      expect(currentCompletions(editor.state).map((o) => o.label)).toEqual(
        matches,
      ),
    );
    expect(selectedCompletion(editor.state)?.label).toBe(matches[0]);
    key(editor, "Tab");
    expect(editor.state.doc.toString()).toBe(
      "from " + module + " import " + matches[0],
    );
  },
);

it("retains the kernel signature for an exact imported name", async () => {
  const value = "from analytics import read_c";
  await render({
    value,
    onComplete: async () => ({
      matches: ["read_c", "read_csv"],
      cursorStart: value.indexOf("read_c"),
      cursorEnd: value.length,
      items: [{ text: "read_c", type: "function", signature: "(file)" }],
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(selectedCompletion(editor.state)).toMatchObject({
      label: "read_c",
      detail: "(file)",
    }),
  );
});

it("upgrades the builtin to the actual kernel type and signature without a duplicate", async () => {
  await render({
    value: "pri",
    onComplete: async () => ({
      matches: ["print"],
      cursorStart: 0,
      cursorEnd: 3,
      items: [{ text: "print", type: "class", signature: "(destination)" }],
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 3 } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(
      currentCompletions(editor.state).filter((o) => o.label === "print"),
    ).toEqual([
      expect.objectContaining({ type: "class", detail: "(destination)" }),
    ]),
  );
});

it("reopens after Escape while an abandoned kernel startup is still resolving", async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi
    .fn()
    .mockImplementationOnce(async () => {
      await slow;
      return { matches: ["old"], cursorStart: 6, cursorEnd: 6 };
    })
    .mockResolvedValue({ matches: ["new"], cursorStart: 6, cursorEnd: 6 });
  await render({
    value: "sales.",
    onCommandMode: vi.fn(),
    onComplete: request,
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 6 } });
  startCompletion(editor);
  try {
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    key(editor, "Escape");
    startCompletion(editor);
    await vi.waitFor(() =>
      expect(currentCompletions(editor.state).map((o) => o.label)).toEqual([
        "new",
      ]),
    );
  } finally {
    release();
  }
});

it("shows the short member from a qualified kernel match and replaces its full token", async () => {
  await render({
    value: "sales.hez()",
    onComplete: async () => ({
      matches: ["sales.head"],
      cursorStart: 0,
      cursorEnd: 8,
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 8 } });
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(currentCompletions(editor.state).map((o) => o.label)).toEqual([
      "head",
    ]),
  );
  key(editor, "Enter");
  expect(editor.state.doc.toString()).toBe("sales.head()");
});

// jsdom does not implement native contenteditable typing. Feed a character through
// the same CodeMirror input handlers that receive browser DOM changes.
function type(editor: EditorView, text: string) {
  const { state } = editor;
  const { from, to } = state.selection.main;
  const defaultInsert = () =>
    state.update(state.replaceSelection(text), { userEvent: "input.type" });
  if (
    !state
      .facet(EditorView.inputHandler)
      .some((handler) => handler(editor, from, to, text, defaultInsert))
  )
    editor.dispatch(defaultInsert());
}

async function openAt(source: string) {
  const [value, position] = cursorIn(source);
  await render({ value });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: position } });
  return editor;
}

it.each([
  ["if True:|", "if True:\n    |"],
  ["if True:\n    if ready:|", "if True:\n    if ready:\n        |"],
  ["if True:\n    total = 2|", "if True:\n    total = 2\n    |"],
  ["items = [|]", "items = [\n    |\n]"],
  ["total = (|", "total = (\n    |"],
])(
  "indents Enter at %s and places the caret on the continuation line",
  async (source, expected) => {
    const editor = await openAt(source);
    // CodeMirror can defer the initial parse on a busy runner. Indentation
    // depends on the Python syntax tree, including any closing bracket.
    expect(forceParsing(editor, editor.state.doc.length, 1000)).toBe(true);
    expect(key(editor, "Enter").defaultPrevented).toBe(true);
    const [value, position] = cursorIn(expected);
    expect(editor.state.doc.toString()).toBe(value);
    expect(editor.state.selection.main.head).toBe(position);
    expect(props.onRun).not.toHaveBeenCalled();
  },
);

it("indents and dedents each selected line with Tab and Shift+Tab", async () => {
  const editor = await openAt("|first = 1\nsecond = 2");
  editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } });
  key(editor, "Tab");
  expect(editor.state.doc.toString()).toBe("    first = 1\n    second = 2");
  key(editor, "Tab", { shiftKey: true });
  expect(editor.state.doc.toString()).toBe("first = 1\nsecond = 2");
});

it.each([
  ["(", ")"],
  ["[", "]"],
  ["{", "}"],
  ["'", "'"],
  ['"', '"'],
])(
  "pairs %s, skips its generated closer and removes an empty pair together",
  async (open, close) => {
    const editor = await openAt("value = |");
    type(editor, open);
    expect(editor.state.doc.toString()).toBe("value = " + open + close);
    expect(editor.state.selection.main.head).toBe(9);
    expect(key(editor, "Backspace").defaultPrevented).toBe(true);
    expect(editor.state.doc.toString()).toBe("value = ");
    type(editor, open);
    type(editor, close);
    expect(editor.state.doc.toString()).toBe("value = " + open + close);
    expect(editor.state.selection.main.head).toBe(10);
  },
);

it("outdents an else clause completed inside the previous block", async () => {
  const editor = await openAt("if ready:\n    process()\n    else|");
  type(editor, ":");
  expect(editor.state.doc.toString()).toBe("if ready:\n    process()\nelse:");
  key(editor, "Enter");
  expect(editor.state.doc.toString()).toBe(
    "if ready:\n    process()\nelse:\n    ",
  );
});

it.each([
  ["/", "z"],
  [".", "я"],
])(
  "toggles Python comments and undoes/redoes them with the %s keyboard",
  async (slash, z) => {
    const editor = await openAt("|x = 1\ny = 2");
    editor.dispatch({
      selection: { anchor: 0, head: editor.state.doc.length },
    });
    key(editor, slash, { code: "Slash", ctrlKey: true });
    expect(editor.state.doc.toString()).toBe("# x = 1\n# y = 2");
    key(editor, z, { code: "KeyZ", ctrlKey: true });
    expect(editor.state.doc.toString()).toBe("x = 1\ny = 2");
    key(editor, z.toUpperCase(), {
      code: "KeyZ",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(editor.state.doc.toString()).toBe("# x = 1\n# y = 2");
    key(editor, slash, { code: "Slash", ctrlKey: true });
    expect(editor.state.doc.toString()).toBe("x = 1\ny = 2");
  },
);

it("inserts an IPython keyword parameter over the complete name and keeps its existing value", async () => {
  const value = "report(quaity=12)";
  const cursor = value.indexOf("ity");
  await render({
    value,
    onComplete: async () => ({
      matches: ["quarter", "quantity="], cursorStart: value.indexOf("qua"), cursorEnd: cursor,
      items: [{ text: "quantity=", type: "param" }],
    }),
  });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: cursor } });
  startCompletion(editor);
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("quantity="));
  expect(selectedCompletion(editor.state)?.detail).toBe("параметр");
  await new Promise(resolve => setTimeout(resolve, 90));
  expect(acceptCompletion(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe("report(quantity=12)");
  expect(editor.state.selection.main.head).toBe("report(quantity=".length);
});

it("opens kernel signature help only on Shift+Tab and updates the visible parameter locally", async () => {
  const inspect = vi.fn(async () => ({
    text: "Signature: sales.report(\n    region,\n    quantity: int = 1,\n    *,\n    currency='RUB',\n)\nDocstring: Build a report.",
  }));
  await render({ value: "sales.report", onInspect: inspect, onCommandMode: vi.fn() });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 12 } });
  type(editor, "(");
  const tip = () => document.querySelector(".miracle-python-signature");
  await new Promise(resolve => setTimeout(resolve, 180));
  expect(inspect).not.toHaveBeenCalled();
  expect(tip()).toBeNull();
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.querySelector("strong")?.textContent).toBe("region"));
  expect(inspect).toHaveBeenCalledWith("sales.report", 12, true, expect.any(AbortSignal));
  type(editor, "[1, 2], ");
  await vi.waitFor(() => expect(tip()?.querySelector("strong")?.textContent).toBe("quantity: int = 1"));
  type(editor, "currency=");
  await vi.waitFor(() => expect(tip()?.querySelector("strong")?.textContent).toBe("currency='RUB'"));
  expect(inspect).toHaveBeenCalledTimes(1);
  key(editor, "Escape");
  await vi.waitFor(() => expect(tip()).toBeNull());
  expect(props.onCommandMode).not.toHaveBeenCalled();
  type(editor, "'RUB'");
  await new Promise(resolve => setTimeout(resolve, 180));
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(tip()).toBeNull();
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.textContent).toContain("sales.report(region, quantity: int = 1, *, currency='RUB')"));
  expect(inspect).toHaveBeenLastCalledWith("sales.report", 12, true, expect.any(AbortSignal));
  editor.dispatch({ selection: { anchor: editor.state.doc.length } });
  await vi.waitFor(() => expect(tip()).toBeNull());
});

it("closes visible kernel signature help on Shift+Tab without inspecting again or changing the cell", async () => {
  const value = "    report()";
  const inspect = vi.fn(async () => ({ text: "Signature: report(region)" }));
  await render({ value, onInspect: inspect });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length - 1 } });
  const tip = () => document.querySelector(".miracle-python-signature");
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.textContent).toBe("report(region)"));

  expect(key(editor, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(tip()).toBeNull());
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(editor.state.doc.toString()).toBe(value);
  expect(editor.state.selection.main.head).toBe(value.length - 1);
  expect(editor.hasFocus).toBe(true);

  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.textContent).toBe("report(region)"));
  expect(inspect).toHaveBeenCalledTimes(2);
});

it("cancels a pending kernel inspection on Shift+Tab and ignores its late result", async () => {
  const value = "report()";
  const delayed = Promise.withResolvers<{ text: string }>();
  const inspect = vi.fn((_code: string, _cursor: number, _explicit: boolean, _signal: AbortSignal) => delayed.promise);
  await render({ value, onInspect: inspect });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length - 1 } });
  key(editor, "Tab", { shiftKey: true });
  const signal = inspect.mock.calls[0][3];

  expect(key(editor, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
  await act(async () => delayed.resolve({ text: "Signature: report(region)" }));
  expect(document.querySelector(".miracle-python-signature")).toBeNull();
  expect(signal.aborted).toBe(true);
  expect(inspect).toHaveBeenCalledTimes(1);
});

it("ignores a late nested signature when the cursor leaves and requires another Shift+Tab for the outer call", async () => {
  const delayed = Promise.withResolvers<{ text: string }>();
  const inspect = vi.fn(async (callee: string, _cursor: number, _detail: boolean, _signal: AbortSignal) => callee === "inner"
    ? delayed.promise : { text: "Signature: outer(a, b)" });
  await render({ value: "outer(1, inner())", onInspect: inspect });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: 15 } });
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(inspect).toHaveBeenCalledTimes(1));
  const signal = inspect.mock.calls[0][3];
  editor.dispatch({ selection: { anchor: 16 } });
  const tip = () => document.querySelector(".miracle-python-signature");
  delayed.resolve({ text: "Signature: inner(wrong)" });
  await new Promise(resolve => setTimeout(resolve, 180));
  expect(tip()).toBeNull();
  expect(inspect).toHaveBeenCalledTimes(1);
  expect(signal.aborted).toBe(true);
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.querySelector("strong")?.textContent).toBe("b"));
  expect(tip()?.textContent).toBe("outer(a, b)");
  editor.dispatch({ selection: { anchor: 15 } });
  await new Promise(resolve => setTimeout(resolve, 180));
  expect(tip()).toBeNull();
  expect(inspect).toHaveBeenCalledTimes(2);
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.textContent).toBe("inner(wrong)"));
  await render({ kernelGeneration: 1 });
  await vi.waitFor(() => expect(tip()).toBeNull());
});

it.each([
  ["def add(x, y: int = 2):\n    return x + y\nadd(1, )", "y: int = 2", "add(x, y: int = 2)"],
  ["class Basket:\n    def __init__(self, /, size=1, *, color='blue'): pass\nBasket(color=)", "color='blue'", "Basket(size=1, *, color='blue')"],
])("toggles help for the current cell's unexecuted definition without requesting a kernel signature", async (value, active, expected) => {
  const inspect = vi.fn(async () => null);
  await render({ value, onInspect: inspect });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length - 1 } });
  const tip = () => document.querySelector(".miracle-python-signature");
  expect(tip()).toBeNull();
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(tip()?.querySelector("strong")?.textContent).toBe(active));
  expect(tip()?.textContent).toBe(expected);
  expect(key(editor, "Tab", { shiftKey: true }).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(tip()).toBeNull());
  expect(inspect).not.toHaveBeenCalled();
});

it.each([
  ["Basket(", "Init signature: Basket(size=1, *, color='blue')", "size=1"],
  ["echo(", "Docstring:\nprint(value, ..., sep=' ', end='\\n', file=sys.stdout, flush=False)\nPrint objects.", "value"],
  ["range(1, 3, ", "Init signature: range(self, /, *args, **kwargs)\nDocstring:\nrange(stop) -> range object\nrange(start, stop[, step]) -> range object", "[step]"],
])("recognizes builtin or constructor signatures for %s", async (value, text, active) => {
  await render({ value, onInspect: async () => ({ text }) });
  const editor = view();
  editor.focus();
  editor.dispatch({ selection: { anchor: value.length } });
  key(editor, "Tab", { shiftKey: true });
  await vi.waitFor(() => expect(document.querySelector(".miracle-python-signature strong")?.textContent).toBe(active));
});

it.each(["# sales(", 'value = "sales(', "def sales(", "class Basket(", "factory().method("])(
  "leaves Shift+Tab to indentation outside an inspectable call: %s", async value => {
    const inspect = vi.fn(async () => null);
    await render({ value, onInspect: inspect });
    const editor = view();
    editor.focus();
    editor.dispatch({ selection: { anchor: value.length } });
    key(editor, "Tab", { shiftKey: true });
    await new Promise(resolve => setTimeout(resolve, 180));
    expect(inspect).not.toHaveBeenCalled();
    expect(document.querySelector(".miracle-python-signature")).toBeNull();
  },
);

it("highlights SQL in both triple quote styles, leaving text, comments and Python interpolations alone", async () => {
  const value = [
    '# """SELECT bogus"""',
    'message = "SELECT single_line"',
    "note = '''Everyday text with SELECT and FROM in it'''",
    "doc = '''Use this function to read the next query.'''",
    "doc = '''With this option enabled, include extra rows.'''",
    "q = r'''-- sample",
    "SELECT district, 42 FROM apartments'''",
    'q2 = f"""/* next */',
    "WITH top_sales AS (SELECT * FROM sales)",
    "SELECT {obj.name} FROM top_sales WHERE city = '{city}'",
    '"""',
  ].join("\n");
  await render({ value, readOnly: true });
  const editor = view();
  const tokens = (selector: string) => Array.from(
    editor.contentDOM.querySelectorAll(selector), el => el.textContent?.trim(),
  );
  expect(tokens(".tok-keyword")).toEqual([
    "SELECT", "FROM", "WITH", "AS", "SELECT", "FROM", "SELECT", "FROM", "WHERE",
  ]);
  expect(tokens(".tok-comment")).toContain("-- sample");
  expect(tokens(".tok-number")).toContain("42");
  expect(tokens(".tok-propertyName")).toContain("name");
  expect(tokens(".tok-sql-identifier")).toContain("district");
  expect(props.onChange).not.toHaveBeenCalled();
  expect(editor.state.doc.toString()).toBe(value);
});

it.each(['"""', 'f"""'])("renders SQL colors inside the Python string style for %s", async opener => {
  const table = opener.startsWith("f") ? "{table}" : "sales";
  const value = `q = ${opener}\nSELECT district, 42, 'city' -- sample\nFROM ${table}\n"""`;
  await render({ value });
  const content = view().contentDOM;
  for (const [style, text] of [
    ["tok-keyword", "SELECT"],
    ["tok-sql-identifier", "district"],
    ["tok-number", "42"],
    ["tok-comment", "-- sample"],
  ]) {
    const token = content.querySelector("." + style)!;
    expect(token.textContent?.trim()).toBe(text);
    // The innermost span paints the text. An outer SQL class would be
    // overridden by CodeMirror's string style, even with correct token ranges.
    expect(token.querySelector(".tok-string, .tok-string2")).toBeNull();
    expect(token.parentElement?.closest(".tok-string, .tok-string2")).not.toBeNull();
  }
});

it.each([
  { key: "l", ctrlKey: true },
  { key: "д", metaKey: true },
])("formats just the SQL at the caret in one undo step with $key", async ({ key: letter, ...modifier }) => {
  const source = 'q = f"""select id,price from sales_{year} where id|={item.id}"""\nprint(q)';
  const editor = await openAt(source);
  const event = key(editor, letter, { ...modifier, code: "KeyL", altKey: true });
  expect(event.defaultPrevented).toBe(true);
  const result = editor.state.doc.toString();
  expect(result).toContain("SELECT id,");
  expect(result).toContain("FROM sales_{year}");
  expect(result).toContain('WHERE id = {item.id}"""\nprint(q)');
  expect(editor.state.selection.main.head).toBe(result.indexOf("id =") + 2);
  expect(props.onRun).not.toHaveBeenCalled();
  expect(props.onComplete).not.toHaveBeenCalled();
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(cursorIn(source)[0]);
});

it("keeps the format command out of Python expressions and locked cells", async () => {
  const onSqlCommandChange = vi.fn();
  await render({ onSqlCommandChange });
  const editor = await openAt('query = f"""select {item.|id} from sales"""');
  const format = () => key(editor, "l", { ctrlKey: true, altKey: true, code: "KeyL" });
  format();
  expect(onSqlCommandChange).not.toHaveBeenCalled();
  editor.dispatch({ selection: { anchor: props.value.indexOf("sales") } });
  expect(onSqlCommandChange).toHaveBeenLastCalledWith({ run: expect.any(Function) });
  await render({ readOnly: true });
  expect(onSqlCommandChange).toHaveBeenLastCalledWith(null);
  format();
  expect(props.onChange).not.toHaveBeenCalled();
});

it("offers SQL automatically while starting a triple-quoted query and keeps Python after it", async () => {
  const editor = await openAt('query = """\nse|\n"""\npri');
  type(editor, "l");
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("SELECT"));
  expect(props.onComplete).not.toHaveBeenCalled();
  key(editor, "Tab");
  expect(editor.state.doc.toString()).toBe('query = """\nSELECT\n"""\npri');
  editor.dispatch({ selection: { anchor: editor.state.doc.length } });
  startCompletion(editor);
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("print"));
  expect(props.onComplete).toHaveBeenCalledOnce();
});

it("offers SQL on explicit completion before typing the first word of read_sql", async () => {
  const editor = await openAt('df = pd.read_sql("""\n|\n""", db)');
  startCompletion(editor);
  await vi.waitFor(() =>
    expect(currentCompletions(editor.state).map(item => item.label)).toContain("SELECT"),
  );
  expect(props.onComplete).not.toHaveBeenCalled();
});

it("uses the active SQL source cache after an alias and replaces only the current identifier", async () => {
  const source = '# 🐍\nquery = """\nSELECT t.di|str\nFROM apartments t\n"""';
  const editor = await openAt(source);
  const getTables = vi.fn(() => [{
    schema: "main", name: "apartments", columns: [{ name: "district", type: "VARCHAR" }],
  }]);
  await render({
    sqlSource: {
      connection: { id: "local", engine: "duckdb", schema: "main" },
      metadata: {
        getTables,
        getSnapshot: () => ({ status: "ready", schemas: [], complete: true, background: false }),
      },
    },
  });
  startCompletion(editor);
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("district"));
  expect(getTables).toHaveBeenCalledWith("local");
  expect(props.onComplete).not.toHaveBeenCalled();
  key(editor, "Tab");
  expect(editor.state.doc.toString()).toBe(source.replace("di|str", "district"));
  expect(undo(editor)).toBe(true);
  expect(editor.state.doc.toString()).toBe(cursorIn(source)[0]);
});

it("keeps Python completion within an f-string expression inside SQL", async () => {
  vi.mocked(props.onComplete).mockImplementation(async (_code, pos) => ({
    matches: ["print"], cursorStart: pos - 3, cursorEnd: pos,
  }));
  const editor = await openAt('q = fr"""\nSELECT {pri|} FROM sales\n"""');
  startCompletion(editor);
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("print"));
  expect(props.onComplete).toHaveBeenCalledOnce();
});

it.each([
  "text = '''\nSELECT 1\nWHER|",
  "text = '''\n-- query\nselect 1\nWHER|'''",
  'sql = f"""SELECT {obj["city"]} FROM data WHER|"""',
])("completes clauses in multiline SQL at %s", async source => {
  const editor = await openAt(source);
  startCompletion(editor);
  await vi.waitFor(() => expect(selectedCompletion(editor.state)?.label).toBe("WHERE"));
  expect(props.onComplete).not.toHaveBeenCalled();
  key(editor, "Tab");
  expect(editor.state.doc.toString()).toBe(source.replace("WHER|", "WHERE"));
});

it.each([
  'q = """SELECT 1 -- WHER|\n"""',
  'q = """SELECT \'WHER|\'\n"""',
  'q = """SELECT /* WHER| */ 1"""',
])("suppresses completions in SQL comments and literals at %s", async source => {
  const editor = await openAt(source);
  startCompletion(editor);
  await vi.waitFor(() => expect(completionStatus(editor.state)).toBeNull());
  expect(props.onComplete).not.toHaveBeenCalled();
});
