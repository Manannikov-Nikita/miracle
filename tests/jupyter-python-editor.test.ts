// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import {
  currentCompletions,
  startCompletion,
  closeCompletion,
  acceptCompletion,
} from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import {
  PythonCellEditor,
  type PythonCellProps,
} from "../src/client/jupyter/PythonCellEditor";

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

it("offers builtins when kernel completion is unavailable", async () => {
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
  closeCompletion(editor);
});
