// @vitest-environment jsdom
import "./helpers/preload-monaco";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import SqlWorkspace from "../src/client/components/SqlWorkspace";
import { createMetadataStore } from "../src/client/metadata-store";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import type { EditorDocument } from "../src/shared/agents";
import type { editor as Monaco } from "monaco-editor/editor/editor.api.js";

const harness = vi.hoisted(() => ({
  value: "",
  readOnly: false,
  selection: {
    startLineNumber: 2,
    startColumn: 4,
    endLineNumber: 2,
    endColumn: 4,
  },
  scroll: 184,
  rejectedEdits: 0,
  reveals: 0,
  focuses: 0,
  modelAvailable: true,
  decorations: [] as Monaco.IModelDeltaDecoration[][],
  markers: [] as Array<{
    message: string;
    startLineNumber: number;
    startColumn: number;
    endLineNumber: number;
    endColumn: number;
  }>,
  undo: () => {},
  type: (_value: string) => {},
  moveCursor: (_column: number) => {},
  showLine: (_line: number) => {},
}));

// Model lifetime and readOnly match Monaco: defaultValue is initial-only, editor
// edits are rejected while locked, but authoritative model edits still work.
vi.mock("@monaco-editor/react", async () => {
  const { useEffect, useRef, useState } = await import("react");
  return {
    loader: { config() {} },
    default: (props: {
      defaultValue: string;
      path: string;
      onMount: (editor: unknown) => void;
      onChange: (value: string) => void;
      options: { readOnly: boolean };
    }) => {
      const latest = useRef(props);
      latest.current = props;
      const [, redraw] = useState(0);
      const initial = useRef(false);
      if (!initial.current) {
        initial.current = true;
        harness.value = props.defaultValue;
      }
      useEffect(() => {
        harness.readOnly = props.options.readOnly;
      }, [props.options]);
      useEffect(() => {
        type Edit = { range: typeof harness.selection; text: string };
        const undo: string[] = [];
        const contentListeners = new Set<() => void>();
        const modelListeners = new Set<() => void>();
        const disposeListeners = new Set<() => void>();
        const scrollListeners = new Set<() => void>();
        let visibleLine = 1;
        let disposed = false;
        const listen = (listeners: Set<() => void>, callback: () => void) => {
          listeners.add(callback);
          return { dispose: () => listeners.delete(callback) };
        };
        const offset = (lineNumber: number, column: number) =>
          harness.value
            .split("\n")
            .slice(0, lineNumber - 1)
            .reduce((n, line) => n + line.length + 1, 0) +
          column -
          1;
        const changed = () => {
          for (const listener of contentListeners) listener();
          latest.current.onChange(harness.value);
          redraw((n) => n + 1);
        };
        const apply = (edits: Edit[]) => {
          undo.push(harness.value);
          for (const { range, text } of [...edits].reverse()) {
            const start = offset(range.startLineNumber, range.startColumn);
            const end = offset(range.endLineNumber, range.endColumn);
            harness.value =
              harness.value.slice(0, start) + text + harness.value.slice(end);
          }
          changed();
        };
        const model = {
          uri: { toString: () => latest.current.path },
          isDisposed: () => disposed,
          getValue: () => harness.value,
          getValueInRange: () => "",
          getOffsetAt: (position: { lineNumber: number; column: number }) =>
            offset(position.lineNumber, position.column),
          getPositionAt: (index: number) => {
            const lines = harness.value.slice(0, index).split("\n");
            return {
              lineNumber: lines.length,
              column: lines.at(-1)!.length + 1,
            };
          },
          pushStackElement() {},
          pushEditOperations: (
            _before: unknown,
            edits: Edit[],
            compute: () => unknown,
          ) => {
            apply(edits);
            return compute();
          },
        };
        harness.undo = () => {
          if (harness.readOnly || !undo.length) return;
          harness.value = undo.pop()!;
          changed();
        };
        harness.type = (value) => {
          if (harness.readOnly) return;
          harness.value = value;
          changed();
        };
        harness.showLine = (line) => {
          visibleLine = line;
          for (const listener of scrollListeners) listener();
        };
        props.onMount({
          createDecorationsCollection() {
            const items: Monaco.IModelDeltaDecoration[] = [];
            harness.decorations.push(items);
            return {
              set(next: Monaco.IModelDeltaDecoration[]) {
                items.splice(0, items.length, ...next);
              },
              clear() { items.length = 0; },
            };
          },
          getModel: () => (harness.modelAvailable && !disposed ? model : null),
          getSelection: () => harness.selection,
          getSelections: () => [harness.selection],
          setSelection: (selection: typeof harness.selection) => {
            harness.selection = selection;
          },
          getScrollTop: () => harness.scroll,
          setScrollTop: (scroll: number) => {
            harness.scroll = scroll;
          },
          getPosition: () => ({ lineNumber: 2, column: 4 }),
          setPosition() {},
          revealRangeInCenter() {
            harness.reveals++;
          },
          revealRangeInCenterIfOutsideViewport() {
            harness.reveals++;
          },
          focus() {
            harness.focuses++;
          },
          addCommand() {},
          addAction() {
            return { dispose() {} };
          },
          onDidChangeCursorPosition(
            fn: (event: {
              position: { lineNumber: number; column: number };
            }) => void,
          ) {
            harness.moveCursor = (column) =>
              fn({ position: { lineNumber: 1, column } });
          },
          onDidChangeCursorSelection() {},
          onDidChangeModel: (callback: () => void) =>
            listen(modelListeners, callback),
          onDidChangeModelContent: (callback: () => void) =>
            listen(contentListeners, callback),
          onDidDispose: (callback: () => void) =>
            listen(disposeListeners, callback),
          getVisibleRanges: () => [{
            getStartPosition: () => ({ lineNumber: visibleLine, column: 1 }),
            getEndPosition: () => ({
              lineNumber: visibleLine,
              column: harness.value.split("\n")[visibleLine - 1].length + 1,
            }),
          }],
          onDidScrollChange: (callback: (event: { scrollTop: number }) => void) =>
            listen(scrollListeners, () => callback({ scrollTop: harness.scroll })),
          onDidLayoutChange: () => ({ dispose() {} }),
          pushUndoStop: () => !harness.readOnly,
          executeEdits: (_source: string, edits: Edit[]) => {
            if (harness.readOnly) {
              harness.rejectedEdits++;
              return false;
            }
            apply(edits);
            return true;
          },
        });
        return () => {
          for (const listener of disposeListeners) listener();
          disposed = true;
          contentListeners.clear();
          modelListeners.clear();
          scrollListeners.clear();
          disposeListeners.clear();
        };
      }, []);
      return createElement("textarea", {
        "aria-label": "Monaco model",
        value: harness.value,
        readOnly: true,
      });
    },
  };
});
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  Range: class {
    constructor(
      public startLineNumber: number,
      public startColumn: number,
      public endLineNumber: number,
      public endColumn: number,
    ) {}
  },
  editor: {
    defineTheme() {},
    setModelLanguage() {},
    setModelMarkers: (
      _model: unknown,
      _owner: string,
      markers: typeof harness.markers,
    ) => {
      harness.markers = markers;
    },
  },
  MarkerSeverity: { Error: 8, Warning: 4 },
  KeyMod: { CtrlCmd: 1, Alt: 2 },
  KeyCode: { Enter: 3, KeyL: 4, KeyS: 5 },
  languages: {
    register() {},
    setMonarchTokensProvider() {},
    setLanguageConfiguration() {},
    registerCompletionItemProvider: () => ({ dispose() {} }),
  },
}));
vi.mock("monaco-editor/languages/definitions/sql/register.js", () => ({}));
vi.mock(
  "monaco-editor/editor/contrib/suggest/browser/suggestController.js",
  () => ({}),
);
vi.mock(
  "monaco-editor/editor/contrib/snippet/browser/snippetController2.js",
  () => ({}),
);
vi.mock("monaco-editor/features/wordOperations/register.js", () => ({}));
vi.mock("monaco-editor/features/hover/register.js", () => ({}));
vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({
  default: class {},
}));

const workspaceId = "agent-monaco-refresh";
const original = "SELECT 1 AS value;\nSELECT 9 AS unchanged;";
let document: EditorDocument;
let project: ProjectSync;
let container: HTMLDivElement;
let root: Root;
let props: ComponentProps<typeof SqlWorkspace>;
let writes: unknown[];

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value() {},
  });
  const storage = new Map([[`miracle:sql-tabs:${workspaceId}:imported`, "1"]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  document = {
    id: "editor",
    name: "query.sql",
    connectionId: "c",
    sql: original,
    queryId: "saved-query",
    queryRevision: 1,
    revision: 1,
    updatedAt: "now",
  };
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      if (path === "/api/editor-documents/query" && options.method === "POST") {
        const input = JSON.parse(String(options.body));
        return Response.json({
          ...input,
          revision: 1,
          queryId: "other-query",
          queryRevision: 1,
          projectPath: "queries/other.sql",
        });
      }
      if (path === "/api/editor-documents" && !options.method)
        return new Response(JSON.stringify([document]));
      if (
        path === "/api/editor-documents/editor" &&
        options.method === "PATCH"
      ) {
        const body = JSON.parse(options.body as string);
        writes.push(body);
        document = { ...document, ...body, revision: document.revision + 1 };
        return new Response(JSON.stringify(document));
      }
      throw new Error(`Unexpected request ${path}`);
    }),
  );
  harness.value = "";
  harness.readOnly = false;
  harness.scroll = 184;
  harness.rejectedEdits = 0;
  harness.reveals = 0;
  harness.focuses = 0;
  harness.modelAvailable = true;
  harness.decorations = [];
  harness.markers = [];
  harness.selection = {
    startLineNumber: 2,
    startColumn: 4,
    endLineNumber: 2,
    endColumn: 4,
  };
  project = new ProjectSync();
  props = {
    workspaceId,
    connections: [
      {
        id: "c",
        name: "ClickHouse",
        engine: "clickhouse",
        url: "http://db",
        username: "reader",
        hasPassword: false,
      },
    ],
    activeConnectionId: "c",
    metadata: createMetadataStore(
      async <T>(path: string) =>
        (path.endsWith("/functions")
          ? { functions: [], aggregateCombinators: [] }
          : path.includes("/columns?schema=demo&table=sales")
            ? { items: [{ table: "sales", name: "amount", type: "Int32", position: 1 }] }
          : { items: [] }) as T,
    ),
    onConnectionChange: vi.fn(),
    onSourceConsumed: vi.fn(),
    onSavedConsumed: vi.fn(),
    onQueriesChanged: vi.fn(),
    onNotify: vi.fn(),
    onOpenConnections: vi.fn(),
    onMaximize: vi.fn(),
    onCollapse: vi.fn(),
  };
  container = window.document.createElement("div");
  window.document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, props),
      ),
    ),
  );
  expect(container.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(
    original,
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  props.metadata.dispose();
  container.remove();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("reconciles an editor closed after the initial list was read but before the SQL workspace subscribed", async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
  project = new ProjectSync();
  const fetch = vi.mocked(globalThis.fetch);
  fetch.mockClear();
  fetch
    .mockImplementationOnce(async () => {
      project.emit({
        id: 5,
        type: "editor.deleted",
        entityId: document.id,
        data: { id: document.id },
      });
      return Response.json([document]);
    })
    .mockResolvedValueOnce(Response.json([]));
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, props),
      ),
    ),
  );
  expect(
    fetch.mock.calls.filter(([url]) => url === "/api/editor-documents"),
  ).toHaveLength(2);
  expect(project.editorTabs()).toEqual([]);
  expect(container.querySelector("textarea")).toBeNull();
});

async function claim() {
  await act(async () =>
    project.receiveWorkSnapshot({
      revision: 1,
      locks: [
        {
          target: { kind: "editor", id: "editor" },
          turnId: "turn",
          chatId: "chat",
          startedAt: "now",
        },
      ],
    }),
  );
  expect(harness.readOnly).toBe(true);
}
async function receive(sql: string, revision: number) {
  document = { ...document, sql, revision };
  await act(async () =>
    project.emit({
      id: revision + 1,
      type: "editor.updated",
      entityId: document.id,
      data: document,
    }),
  );
}
async function release() {
  await act(async () =>
    project.receiveWorkSnapshot({ revision: 10, locks: [] }),
  );
  expect(harness.readOnly).toBe(false);
}
const visibleSql = () =>
  container.querySelector<HTMLTextAreaElement>("textarea")!.value;

it.each(["clickhouse", "trino"] as const)(
  "finds and cycles through occurrences in the active %s editor",
  async (engine) => {
    await act(async () => {
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(SqlWorkspace, {
            ...props,
            connections: [{ ...props.connections[0], engine }],
          }),
        ),
      );
    });
    const key = async (
      target: Element,
      name: string,
      modifiers: KeyboardEventInit = {},
    ) => {
      await act(async () =>
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: name,
            bubbles: true,
            cancelable: true,
            ...modifiers,
          }),
        ),
      );
    };
    if (engine === "clickhouse") {
      await key(container.querySelector("textarea")!, "f", { metaKey: true });
    } else {
      await key(
        container.querySelector('[aria-label="Действия SQL"]')!,
        "Enter",
      );
      const item = [
        ...window.document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].find((el) => el.textContent?.includes("Найти в SQL"))!;
      await act(async () => item.click());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    }
    const input = container.querySelector<HTMLInputElement>(
      '[aria-label="Найти в SQL"]',
    )!;
    expect(window.document.activeElement).toBe(input);
    // The search bar must not resize the split between code and results.
    expect(container.querySelector(".editor-area")?.contains(input)).toBe(true);
    const style = window.document.createElement("style");
    style.textContent = readFileSync("src/client/components/document-find.css", "utf8");
    container.append(style);
    const bar = input.closest('[role="search"]')!;
    const layout = getComputedStyle(bar);
    expect(layout.position).toBe("absolute");
    expect(layout.width).toBe("max-content");
    expect(layout.minWidth).toContain("205px");
    expect(layout.maxWidth).toBe("calc(100% - 8px)");
    expect(getComputedStyle(input).getPropertyValue("field-sizing")).toBe("content");
    expect(layout.right).toBe("4px");
    expect(layout.top).toBe("4px");
    expect(getComputedStyle(bar.parentElement!).height).toBe("0px");
    await act(async () => container.querySelector("textarea")!.focus());
    await key(container.querySelector("textarea")!, "а", { code: "KeyF", ctrlKey: true });
    expect(window.document.activeElement).toBe(input);
    const search = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const highlights = () => harness.decorations.flat()
      .filter(({ options }) => options.inlineClassName?.includes("document-find-match"))
      .map(({ range, options }) => [
        range.startLineNumber, range.startColumn, range.endColumn,
        options.inlineClassName?.includes("document-find-current"),
      ]);
    const count = () =>
      container.querySelector('[role="search"] [role="status"]')?.textContent;
    await search("lec");
    expect(count()).toBe("1/2");
    expect(bar.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("1 из 2");
    expect(highlights()).toEqual([[1, 3, 6, true], [2, 3, 6, false]]);
    expect(harness.selection).toMatchObject({
      startLineNumber: 1,
      startColumn: 3,
      endColumn: 6,
    });
    await key(input, "Enter", { shiftKey: true });
    expect(count()).toBe("2/2");
    expect(highlights()).toEqual([[1, 3, 6, false], [2, 3, 6, true]]);
    expect(harness.selection.startLineNumber).toBe(2);
    await key(input, "Enter");
    expect(count()).toBe("1/2");
    await search("select 9");
    expect(highlights()).toEqual([[2, 1, 9, true]]);
    await search("select 0");
    expect(count()).toBe("0/0");
    expect(bar.querySelector('[role="status"]')?.getAttribute("aria-label")).toBe("Нет совпадений");
    expect(highlights()).toEqual([]);
    expect(visibleSql()).toBe(original);
    await search("lec");
    await act(async () => harness.type("SELECT unique"));
    expect(count()).toBe("1/1");
    expect(highlights()).toEqual([[1, 3, 6, true]]);
    await act(async () => {
      container.querySelector("textarea")!.focus();
      harness.selection = {
        startLineNumber: 1,
        endLineNumber: 1,
        startColumn: 14,
        endColumn: 14,
      };
      harness.type("SELECT unique_value");
    });
    expect(harness.selection.startColumn).toBe(14);
    await act(async () => input.focus());
    await key(input, "Enter");
    expect(harness.selection.startColumn).toBe(3);
    if (engine === "clickhouse") {
      await act(async () => harness.type("lec ".repeat(12_000)));
      expect(count()).toBe("1/12000");
      expect(highlights().length).toBeLessThan(12_000);
      await key(input, "Enter", { shiftKey: true });
      expect(highlights()).toContainEqual([1, 47997, 48000, true]);
      await key(input, "Enter");
      await act(async () => harness.type("SELECT 1;\n".repeat(12_000)));
      expect(count()).toBe("1/12000");
      expect(highlights()).toEqual([[1, 3, 6, true]]);
      await act(async () => harness.showLine(11_500));
      expect(highlights()).toEqual([[11_500, 3, 6, false]]);
    }
    await key(input, "Escape");
    expect(container.querySelector('[role="search"]')).toBeNull();
    expect(highlights()).toEqual([]);
    expect(harness.focuses).toBeGreaterThan(0);
  },
);

it("moves the SQL cursor without reading persisted panel sizes", async () => {
  const reads = vi.spyOn(localStorage, "getItem");
  for (let i = 0; i < 30; i++) {
    await act(async () => harness.moveCursor(i % 12 + 1));
  }
  expect(
    reads.mock.calls.filter(([key]) => key.startsWith("miracle:editor-layout:")),
  ).toHaveLength(0);
});

it("prevalidates typed SQL without running it and clears diagnostics after correction", async () => {
  const invalid = "SELECT city, sum(amount) FROM sales;";
  await act(async () => harness.type(invalid));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        message: expect.stringContaining("GROUP BY"),
        startLineNumber: 1,
        startColumn: 8,
        endColumn: 12,
      }),
    ]),
  );
  expect(visibleSql()).toBe(invalid);
  expect(
    container.querySelector<HTMLButtonElement>(".run-button")?.disabled,
  ).toBe(false);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.some(([path]) => String(path).includes("/query-runs")),
  ).toBe(false);
  const corrected = "SELECT city, sum(amount) FROM sales GROUP BY city;";
  await act(async () => harness.type(corrected));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual([]);
  expect(visibleSql()).toBe(corrected);
});

it("rechecks an existing buffer after column metadata loads without executing it", async () => {
  const invalid = "SELECT s.amunt FROM demo.sales s";
  await act(async () => harness.type(invalid));
  await act(async () => vi.advanceTimersByTimeAsync(25));
  expect(harness.markers).toEqual([]);
  await act(async () => props.metadata.loadColumns("c", { schema: "demo", name: "sales" }));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual([
    expect.objectContaining({
      message: expect.stringContaining("amunt"),
      startColumn: 10,
      endColumn: 15,
    }),
  ]);
  expect(visibleSql()).toBe(invalid);
  await act(async () => harness.type("SELECT s.amount FROM demo.sales s"));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual([]);
  expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("/query-runs"))).toBe(false);
});

it("uses the active database when checking the unqualified source in 01-monthly.sql", async () => {
  const sql =
    "SELECT month, count(*) AS deals, sum(sale_rubs), round(median(sale_rub / area_m2)) AS rub_per_m2\nFROM apartments GROUP BY month ORDER BY month;";
  await act(async () => {
    await props.metadata.loadTables("c", { schema: "demo" });
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, {
          ...props,
          connections: [{ ...props.connections[0], database: "demo" }],
        }),
      ),
    );
  });
  await act(async () => harness.type(sql));
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual([
    expect.objectContaining({
      message: expect.stringMatching(/apartments.*demo/),
      startLineNumber: 2,
      startColumn: 6,
      endColumn: 16,
    }),
  ]);
});

it("refreshes diagnostics after remote agent edits while the editor stays read-only", async () => {
  await claim();
  await receive("SELECT city, sum(amount) FROM sales;", 2);
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(
    harness.markers.some((marker) => marker.message.includes("GROUP BY")),
  ).toBe(true);
  expect(harness.readOnly).toBe(true);
  await receive("SELECT city, sum(amount) FROM sales GROUP BY city;", 3);
  await act(async () => vi.advanceTimersByTimeAsync(350));
  expect(harness.markers).toEqual([]);
  expect(harness.readOnly).toBe(true);
  expect(writes).toEqual([]);
});

it("updates the existing read-only Monaco model while the agent owns the editor, retaining view and undo", async () => {
  const selection = { ...harness.selection };
  await claim();
  const updated = original.replace("SELECT 1", "SELECT 42");
  await receive(updated, 2);
  expect(visibleSql()).toBe(updated);
  expect(harness.readOnly).toBe(true);
  expect(harness.selection).toEqual(selection);
  expect(harness.scroll).toBe(184);
  await release();
  expect(visibleSql()).toBe(updated);
  await act(async () => vi.advanceTimersByTimeAsync(600));
  expect(writes).toEqual([]);
  await act(async () => harness.undo());
  expect(visibleSql()).toBe(original);
});

it("keeps the latest agent text after unlock and does not replay a stale revision over subsequent typing", async () => {
  await claim();
  await receive("SELECT 2;", 2);
  await receive("SELECT 3;", 3);
  await release();
  expect(visibleSql()).toBe("SELECT 3;");
  await act(async () => harness.type("SELECT 3; -- local draft"));
  await act(async () =>
    project.emit({
      id: 20,
      type: "editor.updated",
      entityId: document.id,
      data: { ...document, revision: 2, sql: "SELECT 2;" },
    }),
  );
  expect(visibleSql()).toBe("SELECT 3; -- local draft");
});

async function revealSavedQuery(requestId: string, text = "unchanged") {
  const start = original.indexOf(text);
  props = {
    ...props,
    searchNavigation: {
      requestId,
      target: {
        kind: "query",
        id: "saved-query",
        revision: 1,
        match: {
          start,
          end: start + text.length,
          text,
          before: original.slice(Math.max(0, start - 24), start),
          after: original.slice(start + text.length, start + text.length + 24),
        },
      },
    },
    onSearchNavigationConsumed: vi.fn(),
  };
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, props),
      ),
    ),
  );
}

it("reveals a saved-query match without editing and can repeat the same navigation", async () => {
  await revealSavedQuery("first");
  expect(harness.selection).toEqual({
    startLineNumber: 2,
    startColumn: 13,
    endLineNumber: 2,
    endColumn: 22,
  });
  expect(harness.reveals).toBe(1);
  expect(harness.focuses).toBe(1);
  expect(visibleSql()).toBe(original);
  expect(writes).toEqual([]);
  expect(props.onSearchNavigationConsumed).toHaveBeenCalledWith("first");
  await revealSavedQuery("second");
  expect(harness.reveals).toBe(2);
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
});

it("keeps an open SQL draft and does not jump to a stale saved match", async () => {
  await act(async () => harness.type("SELECT local_draft;"));
  const selection = { ...harness.selection };
  await revealSavedQuery("changed");
  expect(visibleSql()).toBe("SELECT local_draft;");
  expect(harness.selection).toEqual(selection);
  expect(harness.reveals).toBe(0);
  expect(props.onNotify).toHaveBeenCalledWith(
    expect.stringContaining("сохранённой версии"),
    "info",
  );
});

it("reveals SQL after restoring a maximized result to half the window", async () => {
  const height = vi
    .spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute("data-panel")
        ? Number(this.style.flexGrow || 50) * 8
        : 0;
    });
  try {
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Развернуть результат"]',
        )!
        .click(),
    );
    expect(
      container.querySelector<HTMLElement>("#editor[data-panel]")!.style
        .flexGrow,
    ).toBe("0");
    await revealSavedQuery("maximized");
    expect(
      container.querySelector<HTMLElement>("#editor[data-panel]")!.style
        .flexGrow,
    ).toBe("50");
    expect(
      container.querySelector<HTMLElement>("#results[data-panel]")!.style
        .flexGrow,
    ).toBe("50");
    expect(harness.reveals).toBe(1);
  } finally {
    height.mockRestore();
  }
});

it("cancels a pending reveal when the user switches to another SQL tab", async () => {
  props.sourceToOpen = {
    source: { connectionId: "c", sql: "select 2" },
    name: "other.sql",
  };
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, { ...props }),
      ),
    ),
  );
  props.sourceToOpen = null;
  harness.modelAvailable = false;
  await revealSavedQuery("pending");
  expect(harness.reveals).toBe(0);
  expect(props.onSearchNavigationConsumed).not.toHaveBeenCalled();
  await act(async () =>
    [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
      .find((tab) => tab.textContent === "other.sql")!
      .click(),
  );
  expect(props.onSearchNavigationConsumed).toHaveBeenCalledWith("pending");
  harness.modelAvailable = true;
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(SqlWorkspace, { ...props }),
      ),
    ),
  );
  expect(harness.reveals).toBe(0);
  expect(harness.focuses).toBe(0);
});
