// @vitest-environment jsdom
import { act, createElement, Fragment, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNotebookTabs } from "../src/client/jupyter/useNotebookTabs";
import WorkspaceSearch from "../src/client/components/WorkspaceSearch";
import { NotebookPane } from "../src/client/jupyter/NotebookPane";
import { type NotebookWorkspace } from "../src/client/jupyter/useJupyterNotebook";
import { api } from "../src/client/api";
import type { NotebookSearchNavigation } from "../src/shared/workspace-search";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
vi.mock("../src/client/canvas-workspace", () => ({
  useCanvasWorkspace: () => null,
}));
const path = "reports/sales.ipynb";
let tabs: ReturnType<typeof useNotebookTabs>;
let workspace: NotebookWorkspace;
let host: HTMLElement;
let root: Root;
const openTarget = vi.fn();
function Harness() {
  tabs = useNotebookTabs("test");
  workspace = tabs.workspace(tabs.selected[0]);
  const [open, setOpen] = useState(false);
  const [navigation, setNavigation] = useState<NotebookSearchNavigation>();
  return createElement(
    Fragment,
    null,
    tabs.controllers,
    createElement(NotebookPane, {
      key: workspace.document?.path,
      workspace,
      active: true,
      searchNavigation: navigation,
      onSearchHandled: () => setNavigation(undefined),
    }),
    createElement(WorkspaceSearch, {
      workspaceId: "test",
      open,
      onOpenChange: setOpen,
      onOpenFile: vi.fn(),
      onOpenQuery: vi.fn(),
      notebookContext: workspace.connection
        ? {
            connectionId: workspace.connection.id,
            host: "science",
            otherDocuments: [...tabs.editors.values()],
            document: workspace.document,
            cellKeys: workspace.cellKeys,
            dirty: workspace.dirty,
            directory: {
              connectionId: "c1",
              entries: [
                { path, name: "sales.ipynb" },
                { path: "reports/archive.ipynb", name: "archive.ipynb" },
              ],
            },
          }
        : undefined,
      onOpenNotebook: async (target) => {
        tabs.open(target.target.path, 0, false);
        openTarget(target);
        setNavigation(target);
      },
    }),
  );
}
beforeEach(async () => {
  openTarget.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  );
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (url, init) => {
      if (init?.method === "DELETE") return {};
      if (url === "/api/jupyter/connections")
        return { id: "c1", kernels: [{ name: "py", displayName: "Python" }] };
      if (url.startsWith("/api/jupyter/connections/c1/search?")) {
        const params = new URL(url, "http://local").searchParams;
        const hidden = {
          kind: "notebook",
          connectionId: "c1",
          path: "reports/archive.ipynb",
          cellId: "matched",
          cellIndex: 0,
          lastModified: "older",
          match: { start: 4, end: 9, text: "value", before: "old ", after: "" },
        };
        return {
          items:
            params.get("q") === "value"
              ? [
                  {
                    key: "remote",
                    group: "notebooks",
                    title: "archive.ipynb",
                    subtitle: "ячейка 1",
                    target: hidden,
                  },
                  {
                    key: "stale",
                    group: "notebooks",
                    title: "OLD SERVER CONTENT",
                    subtitle: "",
                    target: { ...hidden, path },
                  },
                ]
              : [],
          incomplete: false,
        };
      }
      if (url.includes("/contents?") && url.includes("archive.ipynb"))
        return {
          path: "reports/archive.ipynb",
          name: "archive.ipynb",
          type: "notebook",
          last_modified: "newer",
          content: {
            nbformat: 4,
            nbformat_minor: 5,
            metadata: {},
            cells: [
              {
                cell_type: "code",
                id: "inserted",
                metadata: {},
                source: "different cell",
              },
              {
                cell_type: "code",
                id: "matched",
                metadata: {},
                source: "old value",
              },
            ],
          },
        };
      if (url.includes("/contents?"))
        return {
          path,
          name: "sales.ipynb",
          type: "notebook",
          last_modified: "v1",
          content: {
            nbformat: 4,
            nbformat_minor: 5,
            metadata: {},
            cells: [
              {
                cell_type: "code",
                id: "py",
                metadata: {},
                source: "old content",
                outputs: [{ output_type: "stream", text: "hidden output" }],
              },
              {
                cell_type: "markdown",
                id: "md",
                metadata: {},
                source: ["# Отчёт\n", "🍏 свежая строка"],
              },
            ],
          },
        };
      if (url.startsWith("/api/search?"))
        return {
          query: new URL(url, "http://local").searchParams.get("q"),
          groups: [],
          incomplete: false,
        };
      throw new Error("Unexpected request " + url);
    });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Harness)));
  await act(async () => {
    await workspace.connect({
      sshHost: "science",
      baseUrl: "http://localhost:8888",
    });
  });
  await act(async () => {
    tabs.open(path, 0, false);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  for (const prop of ["getClientRects", "getBoundingClientRect"])
    Reflect.deleteProperty(Range.prototype, prop);
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

const article = (index: number) =>
  host.querySelectorAll<HTMLElement>("article")[index];
const code = () =>
  EditorView.findFromDOM(article(0).querySelector(".cm-content")!)!;
const input = () =>
  document.querySelector<HTMLInputElement>('[role="combobox"]')!;
async function key(key: string, extra: KeyboardEventInit = {}) {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...extra,
      }),
    );
  });
}
async function search(query: string) {
  expect(document.activeElement).toBe(input());
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input(), query);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(document.querySelector('[role="option"]')).toBeTruthy();
}
const options = () => [
  ...document.querySelectorAll<HTMLElement>('[role="option"]'),
];
async function choose(index: number) {
  await act(async () => options()[index].click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
}

it("opens Ctrl+K inside CodeMirror, searches the unsaved Python cell and selects the exact second occurrence", async () => {
  const saved = Promise.withResolvers<{ lastModified: string }>();
  const ordinaryApi = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation((url, init) =>
    init?.method === "PUT" && url.endsWith("/contents")
      ? saved.promise
      : ordinaryApi(url, init),
  );
  const view = code();
  const draft = "🍎 fresh then fresh";
  await act(async () => {
    view.focus();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: draft },
    });
  });
  await key("л", { code: "KeyK", ctrlKey: true });
  await search("fresh");
  expect(options()).toHaveLength(2);
  expect(
    options().every((item) => item.textContent?.includes("ячейка 1")),
  ).toBe(true);
  await choose(1);
  expect(openTarget).toHaveBeenCalledOnce();
  expect(workspace.dirty).toBe(true);
  expect(document.activeElement).toBe(view.contentDOM);
  expect(view.state.selection.main.from).toBe(draft.lastIndexOf("fresh"));
  expect(view.state.selection.main.to).toBe(draft.length);
  expect(
    vi
      .mocked(api)
      .mock.calls.filter(
        ([url, init]) =>
          (init?.method ?? "GET") === "GET" && url.includes("/contents?"),
      ),
  ).toHaveLength(1);
  await act(async () => saved.resolve({ lastModified: "v2" }));
});

it("opens Cmd+K from Markdown, restores the existing caret on Escape and reveals Markdown text by its UTF-16 range", async () => {
  await act(async () => article(1).focus());
  await key("Enter");
  const textarea = article(1).querySelector("textarea")!;
  expect(document.activeElement).toBe(textarea);
  textarea.setSelectionRange(2, 4);
  await key("k", { metaKey: true, code: "KeyK" });
  expect(document.activeElement).toBe(input());
  await key("Escape");
  await vi.waitFor(() => expect(document.activeElement).toBe(textarea));
  expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 4]);
  await key("k", { metaKey: true, code: "KeyK" });
  await search("свежая");
  await choose(0);
  const active = article(1).querySelector("textarea")!;
  expect(document.activeElement).toBe(active);
  expect(active.value.slice(active.selectionStart, active.selectionEnd)).toBe(
    "свежая",
  );
});

it("finds remote names once, skips cell outputs and preserves drafts when selecting a different file", async () => {
  await act(async () => {
    workspace.editCell(0, "local draft");
    article(0).focus();
  });
  await key("k", { metaKey: true, code: "KeyK" });
  await search("ipynb");
  expect(options()).toHaveLength(2);
  const archived = options().find((item) =>
    item.textContent?.includes("archive.ipynb"),
  )!;
  await act(async () => archived.click());
  await vi.waitFor(() =>
    expect(workspace.document?.path).toBe("reports/archive.ipynb"),
  );
  expect(openTarget).toHaveBeenCalledOnce();
  expect(tabs.workspace(path).document?.content.cells[0].source).toBe(
    "local draft",
  );
  await key("k", { metaKey: true, code: "KeyK" });
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input(), "hidden output");
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
  expect(document.body.textContent).toContain("Ничего не найдено");
  expect(options()).toHaveLength(0);
});

it("opens a closed remote result, finds its cell after reordering and excludes the active path from the remote scan", async () => {
  await act(async () => code().focus());
  await key("k", { metaKey: true, code: "KeyK" });
  await search("value");
  expect(options()).toHaveLength(1);
  expect(
    vi
      .mocked(api)
      .mock.calls.some(
        ([url]) =>
          url.includes("/c1/search?") &&
          new URL(url, "http://local").searchParams.get("excludePath") === path,
      ),
  ).toBe(true);
  await choose(0);
  expect(workspace.document?.path).toBe("reports/archive.ipynb");
  const editor = EditorView.findFromDOM(
    article(1).querySelector(".cm-content")!,
  )!;
  expect(document.activeElement).toBe(editor.contentDOM);
  expect(
    editor.state.sliceDoc(
      editor.state.selection.main.from,
      editor.state.selection.main.to,
    ),
  ).toBe("value");
});

it("cancels the old remote scan, keeps local matches available and labels partial results", async () => {
  const ordinaryApi = vi.mocked(api).getMockImplementation()!;
  const old = Promise.withResolvers<{ items: never[]; incomplete: boolean }>();
  let oldSignal: AbortSignal | undefined;
  vi.mocked(api).mockImplementation(async (url, init) => {
    if (url.includes("/c1/search?")) {
      if (new URL(url, "http://local").searchParams.get("q") === "old") {
        oldSignal = init?.signal as AbortSignal;
        return old.promise;
      }
      return { items: [], incomplete: true };
    }
    return ordinaryApi(url, init);
  });
  await act(async () => code().focus());
  await key("k", { metaKey: true, code: "KeyK" });
  await search("old");
  expect(oldSignal?.aborted).toBe(false);
  expect(options()[0].textContent).toContain("old content");
  await search("sales");
  expect(oldSignal?.aborted).toBe(true);
  await act(async () => old.resolve({ items: [], incomplete: false }));
  expect(options()).toHaveLength(1);
  expect(options()[0].textContent).toContain("sales.ipynb");
  expect(document.body.textContent).toContain("проверены частично");
});

it("limits repeated matches in a live draft and reports that the list is partial", async () => {
  await act(async () => {
    workspace.editCell(0, "match ".repeat(100));
    article(0).focus();
  });
  await key("k", { metaKey: true, code: "KeyK" });
  await search("match");
  expect(options()).toHaveLength(40);
  expect(document.body.textContent).toContain("Показаны первые 40");
});
