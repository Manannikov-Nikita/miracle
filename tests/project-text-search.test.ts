// @vitest-environment jsdom
import "./helpers/preload-monaco";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { URI } from "monaco-editor/base/common/uri.js";
import { Selection } from "monaco-editor/editor/common/core/selection.js";
import ProjectTextEditor from "../src/client/components/ProjectTextEditor";
import { findSearchMatch } from "../src/shared/workspace-search";

const harness = vi.hoisted(() => ({
  selection: vi.fn(),
  reveal: vi.fn(),
  focus: vi.fn(),
  addAction: vi.fn(),
  disposeAction: vi.fn(),
  editorOverrides: vi.fn(),
  modelPaths: [] as string[],
}));

// Keep Monaco's actual URI parser: it canonicalizes encoded path separators,
// unlike comparing the React path prop literally against model.uri.toString().
vi.mock("monaco-editor/editor/editor.api.js", async () => {
  const { URI } = await import("monaco-editor/base/common/uri.js");
  const { Range } = await import("monaco-editor/editor/common/core/range.js");
  const { Selection } = await import("monaco-editor/editor/common/core/selection.js");
  return {
    Uri: URI,
    Range,
    Selection,
    SelectionDirection: { LTR: 0, RTL: 1 },
    editor: { setModelLanguage() {} },
    KeyMod: { CtrlCmd: 1, Alt: 4 },
    KeyCode: { KeyS: 2, KeyL: 8 },
  };
});
vi.mock("@monaco-editor/react", async () => {
  const { useEffect, useRef, createElement } = await import("react");
  const { URI } = await import("monaco-editor/base/common/uri.js");
  return {
    default: (props: {
      path: string;
      value: string;
      onMount: (editor: unknown) => void;
    }) => {
      harness.modelPaths.push(props.path);
      const latest = useRef(props);
      latest.current = props;
      useEffect(() => {
        let disposed: (() => void) | undefined;
        props.onMount({
          getModel: () => ({
            uri: URI.parse(latest.current.path),
            getValue: () => latest.current.value,
            getLineCount: () => latest.current.value.split("\n").length,
            getLineMaxColumn: (line: number) => latest.current.value.split("\n")[line - 1].length + 1,
            getPositionAt: (offset: number) => {
              const lines = latest.current.value.slice(0, offset).split("\n");
              return {
                lineNumber: lines.length,
                column: lines.at(-1)!.length + 1,
              };
            },
          }),
          setSelection: harness.selection,
          revealRangeInCenter: harness.reveal,
          focus: harness.focus,
          addAction: harness.addAction,
          onDidDispose: (callback: () => void) => {
            disposed = callback;
          },
          getPosition: () => ({ lineNumber: 1, column: 1 }),
          onDidChangeCursorPosition: () => ({ dispose() {} }),
          onDidChangeModel: () => ({ dispose() {} }),
          ...harness.editorOverrides(),
        });
        return () => disposed?.();
      }, []);
      return createElement("textarea", { value: props.value, readOnly: true });
    },
  };
});
vi.mock("../src/client/file-highlighting", () => ({
  ensureFileLanguage: async () => {},
}));

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  harness.addAction.mockReturnValue({ dispose: harness.disposeAction });
  harness.modelPaths = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

it("keeps the same Monaco model when the open file moves to another folder", async () => {
  const props: ComponentProps<typeof ProjectTextEditor> = {
    workspaceId: "moving-project",
    file: {
      id: "stable-file-id",
      path: "settings.json",
      name: "settings.json",
      content: "dirty",
      savedContent: "saved",
      revision: "disk-v1",
      size: 5,
      updatedAt: "now",
    },
    saving: false,
    onChange: vi.fn(),
    onSave: vi.fn(),
  };
  await act(async () => root.render(createElement(ProjectTextEditor, props)));
  const modelPath = harness.modelPaths.at(-1);
  await act(async () =>
    root.render(
      createElement(ProjectTextEditor, {
        ...props,
        file: { ...props.file, path: "docs/settings.json" },
      }),
    ),
  );
  expect(harness.modelPaths.at(-1)).toBe(modelPath);
  expect(container.querySelector("textarea")?.value).toBe("dirty");
  expect(container.querySelector(".project-file-path")?.textContent).toBe(
    "docs/settings.json",
  );
  expect(harness.addAction).toHaveBeenCalledWith(
    expect.objectContaining({ keybindings: [3] }),
  );
  harness.addAction.mock.calls[0][0].run();
  expect(props.onSave).toHaveBeenCalledOnce();
  await act(async () => root.render(null));
  expect(harness.disposeAction).toHaveBeenCalledOnce();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("formats SQL as one Monaco edit in a Python draft and cancels a stale selection", async () => {
  const content = 'rows = db.sql("""select id from sales""")  # keep';
  const modelPath = "miracle-query://qa/report.py";
  let value = content;
  const model = {
    uri: URI.parse(modelPath),
    getValue: () => value,
    getVersionId: () => 1,
    getOffsetAt: ({ column }: { column: number }) => column - 1,
    getPositionAt: (offset: number) => {
      const lines = value.slice(0, offset).split("\n");
      return { lineNumber: lines.length, column: lines.at(-1)!.length + 1 };
    },
  };
  const column = content.indexOf("sales") + 1;
  let selection = new Selection(1, column, 1, column);
  const pushUndoStop = vi.fn();
  const executeEdits = vi.fn((_id, [edit], after) => {
    value = value.slice(0, edit.range.startColumn - 1) + edit.text +
      value.slice(edit.range.endColumn - 1);
    [selection] = after();
    return true;
  });
  harness.editorOverrides.mockReturnValueOnce({
    getModel: () => model,
    getSelection: () => selection,
    getSelections: () => [selection],
    executeEdits,
    pushUndoStop,
    revealPositionInCenterIfOutsideViewport: vi.fn(),
  });
  const props: ComponentProps<typeof ProjectTextEditor> = {
    workspaceId: "qa", modelPath,
    file: { id: "draft", path: "report.py", name: "report.py", content,
      savedContent: content, revision: "v1", size: content.length, updatedAt: "now" },
    saving: false, onChange: vi.fn(), onSave: vi.fn(),
    sqlFormatting: { engine: "duckdb", onNotify: vi.fn() },
  };
  await act(async () => root.render(createElement(ProjectTextEditor, props)));
  const [action] = harness.addAction.mock.calls.find(([a]) => a.id === "miracle.formatPythonSql")!;
  expect(action.keybindings).toEqual([1 | 4 | 8]);
  const stale = action.run();
  selection = new Selection(1, column + 1, 1, column + 1);
  await stale;
  expect(executeEdits).not.toHaveBeenCalled();
  await action.run();
  expect(executeEdits).toHaveBeenCalledOnce();
  expect(pushUndoStop).toHaveBeenCalledTimes(2);
  expect(value).toBe('rows = db.sql("""SELECT id\n                 FROM sales""")  # keep');
  expect(selection.positionLineNumber).toBe(2);
  expect(props.sqlFormatting!.onNotify).not.toHaveBeenCalled();
  expect(props.onSave).not.toHaveBeenCalled();
  await act(async () => root.render(createElement(ProjectTextEditor, { ...props, readOnly: true })));
  expect(container.querySelector<HTMLButtonElement>('[aria-label^="Форматировать SQL"]')?.disabled).toBe(true);
  expect(harness.disposeAction).toHaveBeenCalled();
});

it("selects a linked line in the open draft and reports a line that no longer exists", async () => {
  const props: ComponentProps<typeof ProjectTextEditor> = {
    workspaceId: "line-project", file: { id: "draft", path: "draft.txt", name: "draft.txt",
      content: "first\nunsaved line", savedContent: "first", revision: "v1", size: 5, updatedAt: "now" },
    saving: false, onChange: vi.fn(), onSave: vi.fn(), onRevealComplete: vi.fn(),
  };
  await act(async () => root.render(createElement(ProjectTextEditor, {
    ...props, revealRequest: { requestId: "valid", line: 2 },
  })));
  expect(harness.selection).toHaveBeenCalledWith(expect.objectContaining({
    startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 13,
  }));
  harness.focus.mockClear();
  await act(async () => root.render(createElement(ProjectTextEditor, {
    ...props, revealRequest: { requestId: "whole-file" },
  })));
  expect(harness.focus).toHaveBeenCalledOnce();
  expect(harness.selection).toHaveBeenCalledTimes(1);
  await act(async () => root.render(createElement(ProjectTextEditor, {
    ...props, revealRequest: { requestId: "stale", line: 3 },
  })));
  expect(props.onRevealComplete).toHaveBeenCalledWith("stale", false);
  expect(harness.selection).toHaveBeenCalledTimes(1);
});

it.each(["docs/settings.json", "данные/параметры.json"])(
  "reveals a match in a nested text file using the actual Monaco URI for %s",
  async (path) => {
    const content = '{\n  "message": "needle"\n}';
    const rawUri = `miracle-query://search-project/${encodeURIComponent(path)}.sql`;
    expect(URI.parse(rawUri).toString()).not.toBe(rawUri);
    const props: ComponentProps<typeof ProjectTextEditor> = {
      workspaceId: "search-project",
      file: {
        id: path,
        path,
        name: path.split("/").at(-1)!,
        content,
        savedContent: content,
        revision: "disk-v1",
        size: content.length,
        updatedAt: "now",
      },
      saving: false,
      onChange: vi.fn(),
      onSave: vi.fn(),
      revealRequest: {
        requestId: "nested-hit",
        match: findSearchMatch(content, "needle")!,
      },
      onRevealComplete: vi.fn(),
    };
    await act(async () => root.render(createElement(ProjectTextEditor, props)));
    expect(harness.selection).toHaveBeenCalledWith(
      expect.objectContaining({
        startLineNumber: 2,
        startColumn: 15,
        endLineNumber: 2,
        endColumn: 21,
      }),
    );
    expect(harness.reveal).toHaveBeenCalledOnce();
    expect(harness.focus).toHaveBeenCalledOnce();
    expect(props.onRevealComplete).toHaveBeenCalledWith("nested-hit", true);
    expect(props.onChange).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
  },
);
