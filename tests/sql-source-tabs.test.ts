// @vitest-environment jsdom
import "./helpers/preload-monaco";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chooseSelectOption } from "./helpers/select";
import { setImmediate as yieldIO } from "node:timers/promises";
import { readFileSync } from "node:fs";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { saveAutosaveInterval } from "../src/client/autosave-preferences";
import { setMemoryPressure } from "../src/client/memory-pressure";
import { saveSqlFormatPreferences } from "../src/client/sql-format-preferences";
import SqlWorkspace, {
  SQL_TAB_DRAG_TYPE,
  type SqlColumnId,
  type SqlDocumentDrop,
  type SqlSourceRequest,
} from "../src/client/components/SqlWorkspace";
import { editorApi } from "./helpers/editor-api";
import * as DeferredEditor from "../src/client/components/DeferredEditor";
import type { SqlExplorerEditor } from "../src/client/components/sql-workspace-types";
import type {
  Connection,
  QueryRun,
  QuerySource,
  ResultSet,
} from "../src/shared/types";
import { createMetadataStore } from "../src/client/metadata-store";
import type {
  ProjectFileDeleter,
  ProjectFileDraft,
  ProjectFileMover,
} from "../src/client/project-file-drafts";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";

// Monaco requires a browser worker/layout engine. Keep the actual workspace and
// its tab/context controls, replacing only the editor with an editable textarea.
vi.mock("@monaco-editor/react", () => ({
  loader: { config() {} },
  default: (p: {
    path?: string;
    value?: string;
    defaultValue?: string;
    onChange: (value: string) => void;
    options?: { readOnly?: boolean; rulers?: number[] };
  }) =>
    createElement("textarea", {
      "aria-label": "Test SQL editor",
      "data-model-path": p.path,
      "data-rulers": p.options?.rulers?.join(","),
      value: p.value ?? p.defaultValue ?? "",
      readOnly: p.options?.readOnly,
      onChange: (event: { target: { value: string } }) =>
        p.onChange(event.target.value),
    }),
}));
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  editor: { defineTheme() {} },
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

vi.mock("../src/client/file-highlighting", () => ({
  ensureFileLanguage: async () => {},
}));

const storage = "miracle:sql-tabs:source-tab-test";
const source: QuerySource = {
  connectionId: "trino",
  sql: "select revenue from monthly_sales",
  catalog: "analytics",
  schema: "finance",
};
const connections: Connection[] = [
  {
    id: "trino",
    name: "Trino",
    engine: "trino",
    url: "http://trino",
    username: "reader",
    hasPassword: false,
  },
  {
    id: "clickhouse",
    name: "ClickHouse",
    engine: "clickhouse",
    url: "http://clickhouse",
    username: "reader",
    hasPassword: false,
  },
];

describe("chart source SQL tabs", () => {
  let container: HTMLDivElement;
  let root: Root;
  let props: ComponentProps<typeof SqlWorkspace>;
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => {
        stored.set(key, value);
      },
      removeItem: (key: string) => {
        stored.delete(key);
      },
      clear: () => stored.clear(),
    });
    localStorage.clear();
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
      "fetch",
      vi.fn(
        editorApi(
          async () => new Response("[]", { status: 200 }),
          () => props.workspaceId,
          () => props.savedToOpen,
        ),
      ),
    );
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
    // jsdom has no layout API for ranges; CodeMirror measures them in its RAF.
    Object.defineProperty(Range.prototype, "getClientRects", {
      configurable: true,
      value: () => [],
    });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", {
      configurable: true,
      value: () => new DOMRect(),
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    props = {
      workspaceId: "source-tab-test",
      connections,
      activeConnectionId: "trino",
      metadata: createMetadataStore(
        async <T>(path: string) =>
          (path.endsWith("/functions")
            ? { functions: [], aggregateCombinators: [] }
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
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    props.metadata.dispose();
    container.remove();
    localStorage.clear();
    sessionStorage.clear();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    vi.unstubAllGlobals();
  });
  async function renderPane(sync?: ProjectSync) {
    await act(async () => {
      const workspace = createElement(SqlWorkspace, props);
      root.render(
        sync
          ? createElement(
              ProjectSyncContext.Provider,
              { value: sync },
              workspace,
            )
          : workspace,
      );
    });
  }
  async function render(request?: SqlSourceRequest) {
    const consumeCalls = vi.mocked(props.onSourceConsumed).mock.calls.length;
    props = { ...props, sourceToOpen: request ?? null };
    await renderPane();
    if (request) {
      await vi.waitFor(
        async () => {
          await act(async () => {
            await yieldIO();
          });
          expect(props.onSourceConsumed).toHaveBeenCalledTimes(
            consumeCalls + 1,
          );
        },
        { timeout: 5000 },
      );
    }
    if (!request && !tabs().length) {
      await vi.waitFor(async () => {
        await act(async () => {
          await yieldIO();
        });
        expect(
          container.querySelector('[aria-label="Новый SQL-файл"]'),
        ).toBeTruthy();
      });
      if (!tabs().length) {
        const add = container.querySelector<HTMLButtonElement>(
          '[aria-label="Новый SQL-файл"]',
        )!;
        await act(async () => add.click());
      }
    }
    await readyEditor();
  }
  function closeButton(name: string) {
    return container.querySelector<HTMLButtonElement>(
      `[aria-label="Закрыть вкладку ${name}"]`,
    )!;
  }

  it("exports the SQL that produced the displayed result after the editor changes", async () => {
    const run: QueryRun = {
      id: "completed-query",
      source,
      status: "completed",
      resultSetId: "previous-result",
      startedAt: "2026-12-04T00:00:00.000Z",
    };
    const result: ResultSet = {
      id: run.resultSetId!,
      columns: [{ id: "revenue", name: "revenue", type: "integer" }],
      rowCount: 1,
      byteCount: 1,
      createdAt: run.startedAt,
      source,
    };
    const refresh = vi.spyOn(props.metadata, "refresh");
    props.onProjectFileSaved = vi.fn();
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url) => {
          if (url === "/api/query-runs/completed-query")
            return Response.json(run);
          if (url === "/api/result-sets/previous-result")
            return Response.json(result);
          if (url.startsWith("/api/result-sets/previous-result/rows?"))
            return Response.json({ result, rows: [[7]], offset: 0, total: 1 });
          if (url === "/api/query-exports")
            return Response.json({
              path: "exports/sales.parquet",
              rowCount: 1,
            });
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );

    await render({ source, name: "sales.sql", run });
    await editSql("select new_value from recent_sales");
    const exportFromResult = () =>
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Сохранить снимок результата в Parquet"]',
      );
    await vi.waitFor(() => expect(exportFromResult()).toBeTruthy());
    await act(async () => exportFromResult()!.click());
    const mode = container.querySelector<HTMLButtonElement>(
      '.sql-query-export [role="combobox"][aria-label="Данные для экспорта"]',
    )!;
    expect(mode.textContent).toBe("Сохранённый снимок");
    await chooseSelectOption(mode, "Повторить SQL-запрос");
    expect(mode.textContent).toBe("Повторить SQL-запрос");
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => url === "/api/query-exports"),
    ).toBe(false);
    await act(async () =>
      container
        .querySelector<HTMLFormElement>(".sql-query-export form")!
        .requestSubmit(),
    );
    const call = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => url === "/api/query-exports");
    expect(call?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      source,
      path: "sales.parquet",
    });
    expect(props.onProjectFileSaved).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("exports/sales.parquet");
  });

  it("keeps scratch editors separate from same-named cards and files and reuses their drafts", async () => {
    const boardSource = { kind: "board", boardId: "report", nodeId: "a", resultSetId: "original" } as const;
    const request = { name: "sales.sql", source, boardSource };
    const savedResult = {
      id: boardSource.resultSetId, columns: [], rowCount: 0, byteCount: 0,
      source, createdAt: "now",
    };
    vi.mocked(fetch).mockImplementation(editorApi(async (path) =>
      Response.json(path.includes("/rows?") ? { rows: [], total: 0, offset: 0 } : savedResult),
      () => props.workspaceId,
    ));
    await render({ name: request.name, source: { ...source, sql: "select 1" } });
    await render(request);
    await editSql("select sum(revenue) from monthly_sales");
    const draftPath = editor().dataset.modelPath;
    await render({ ...request, boardSource: { ...boardSource, nodeId: "b" } });
    expect(editorValue()).toBe(source.sql);
    expect(editor().dataset.modelPath).not.toBe(draftPath);
    await render({ ...request });
    expect(editor().dataset.modelPath).toBe(draftPath);
    expect(editorValue()).toBe("select sum(revenue) from monthly_sales");
    expect(tabs()).toHaveLength(3);
    const creates = vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/editor-documents/query");
    expect(creates).toHaveLength(1);
    expect(props.onQueriesChanged).toHaveBeenCalledOnce();
  });

  it("asks before discarding an unapplied board query, including empty SQL after autosave", async () => {
    const boardSource = { kind: "board", boardId: "report", nodeId: "a", resultSetId: "original" } as const;
    const request = { name: "Оборот", source, boardSource };
    const result = { id: "original", columns: [], rowCount: 0, byteCount: 0, source, createdAt: "now" };
    vi.mocked(fetch).mockImplementation(editorApi(async path => Response.json(
      path.includes("/rows?") ? { rows: [], total: 0, offset: 0 } : result,
    ), () => props.workspaceId));
    const close = () => act(async () => closeButton(request.name).click());
    const action = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
      .find(button => button.textContent === name);
    const dot = () => container.querySelector(".query-tab .unsaved-dot");
    const deletes = () => vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === "DELETE");
    await render(request);
    expect(dot()).toBeNull();
    await editSql("select 200");
    expect(dot()?.getAttribute("title")).toContain("не применены");
    await close();
    expect(deletes()).toHaveLength(0);
    expect(action("Сохранить и закрыть")).toBeUndefined();
    await act(async () => action("Отмена")!.click());
    expect(editorValue()).toBe("select 200");
    await editSql(source.sql);
    expect(dot()).toBeNull();
    await close();
    expect(tabs()).toHaveLength(0);
    expect(deletes()).toHaveLength(1);
    await render({ ...request });
    vi.useFakeTimers();
    try {
      await editSql("");
      await act(async () => vi.advanceTimersByTimeAsync(600));
      const docs = await (await fetch("/api/editor-documents")).json();
      expect(docs).toMatchObject([{ sql: "", boardSource }]);
    } finally {
      vi.useRealTimers();
    }
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(dot()?.getAttribute("title")).toContain("не применены");
    await close();
    expect(deletes()).toHaveLength(1);
    await act(async () => action("Закрыть без сохранения")!.click());
    expect(deletes()).toHaveLength(2);
    expect(tabs()).toHaveLength(0);
    expect(props.onQueriesChanged).not.toHaveBeenCalled();
  });

  it("retains a hidden SQL model and releases its URI when the tab closes", async () => {
    const dispose = vi.spyOn(DeferredEditor, "disposeEditorModel");
    try {
      await render();
      const path = editor().dataset.modelPath;
      expect(path).toBeTruthy();
      props.visible = false;
      await renderPane();
      props.visible = true;
      await renderPane();
      expect(dispose).not.toHaveBeenCalledWith(path);
      await act(async () => closeButton("query_1.sql").click());
      expect(dispose).toHaveBeenCalledWith(path);
    } finally {
      dispose.mockRestore();
    }
  });

  it.each(["hidden pane", "inactive tab"])("releases a clean model under memory pressure (%s)", async kind => {
    let path: string | undefined;
    const model = {
      isAttachedToEditor: () => false,
      canUndo: () => false,
      canRedo: () => false,
      getValue: () => source.sql,
      dispose: vi.fn(),
    };
    const lookup = vi.spyOn(DeferredEditor, "getEditorModel").mockImplementation(uri =>
      uri === path ? model as NonNullable<ReturnType<typeof DeferredEditor.getEditorModel>> : undefined,
    );
    try {
      await render({ source, name: "sales.sql" });
      path = editor().dataset.modelPath;
      if (kind === "hidden pane") {
        props.visible = false;
        await renderPane();
      } else {
        await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Новый SQL-файл"]')!.click());
        expect(editor().dataset.modelPath).not.toBe(path);
      }
      expect(model.dispose).not.toHaveBeenCalled();
      await act(async () => setMemoryPressure(true));
      await vi.waitFor(async () => {
        await act(async () => { await yieldIO(); });
        expect(model.dispose).toHaveBeenCalledOnce();
      });
      if (kind === "hidden pane") {
        expect(editor()).toBeNull();
        props.visible = true;
        await render();
      } else {
        await clickTab("sales.sql");
      }
      expect(editor().dataset.modelPath).toBe(path);
      expect(editorValue()).toBe(source.sql);
    } finally {
      lookup.mockRestore();
      await act(async () => setMemoryPressure(false));
    }
  });

  it("keeps a fresh pane empty and leaves it empty after closing, changing visibility and reloading", async () => {
    await renderPane();
    expect(tabs()).toHaveLength(0);
    expect(editor()).toBeNull();
    const add = container.querySelector<HTMLButtonElement>(
      '[aria-label="Новый SQL-файл"]',
    );
    expect(add).toBeTruthy();
    await act(async () => add!.click());
    await readyEditor();
    expect(activeTab()).toBe("query_1.sql");
    await editSql("select new_query");
    await act(async () => closeButton("query_1.sql").click());
    expect(tabs()).toHaveLength(0);
    expect(props.onCollapse).not.toHaveBeenCalled();
    props.visible = false;
    await renderPane();
    props.visible = true;
    await renderPane();
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderPane();
    expect(editor()).toBeNull();
    expect(tabs()).toHaveLength(0);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => url === "/api/editor-documents/query"),
    ).toHaveLength(1);
  });

  it("retries a lost creation response with the same id and saves directly to that file", async () => {
    const backend = vi.mocked(fetch).getMockImplementation()!;
    const createdIds: string[] = [];
    vi.mocked(fetch).mockImplementation(async (path, options) => {
      const result = await backend(path, options);
      if (path === "/api/editor-documents/query") {
        createdIds.push(JSON.parse(String(options?.body)).id);
        if (createdIds.length === 1) throw new TypeError("Connection lost");
      }
      return result;
    });
    await renderPane();
    const add = container.querySelector<HTMLButtonElement>(
      '[aria-label="Новый SQL-файл"]',
    )!;
    await act(async () => add.click());
    expect(tabs()).toHaveLength(0);
    expect(props.onNotify).toHaveBeenCalledWith(expect.any(String), "error");
    await act(async () => add.click());
    expect(createdIds).toHaveLength(2);
    expect(createdIds[0]).toBe(createdIds[1]);
    await readyEditor();
    expect(tabs()[0].title).toBe("queries/query_1.sql");
    await editSql("select 42");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    const saved = await (await backend("/api/editor-documents")).json();
    expect(saved).toEqual([
      expect.objectContaining({
        id: createdIds[0],
        projectPath: "queries/query_1.sql",
        sql: "select 42",
      }),
    ]);
  });

  it.each(["EDITOR_CLOSED", "MUTATION_CONFLICT"])(
    "starts a new creation after a terminal %s response",
    async (code) => {
      const backend = vi.mocked(fetch).getMockImplementation()!;
      const ids: string[] = [];
      vi.mocked(fetch).mockImplementation(async (path, options) => {
        if (path === "/api/editor-documents/query") {
          ids.push(JSON.parse(String(options?.body)).id);
          if (ids.length === 1)
            return Response.json({ code, error: "Closed" }, { status: 409 });
        }
        return backend(path, options);
      });
      await renderPane();
      const add = container.querySelector<HTMLButtonElement>(
        '[aria-label="Новый SQL-файл"]',
      )!;
      await act(async () => add.click());
      expect(tabs()).toHaveLength(0);
      await act(async () => add.click());
      await readyEditor();
      expect(ids).toHaveLength(2);
      expect(ids[0]).not.toBe(ids[1]);
    },
  );

  it("imports selected SQL files into the query folder from the actions menu", async () => {
    await render();
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"]')!;
    const pick = vi.spyOn(input, "click").mockImplementation(() => {});
    const actions = container.querySelector('[aria-label="Действия SQL"]')!;
    await act(async () =>
      actions.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    const menu = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    await act(async () =>
      menu.find((item) => item.textContent?.includes("Открыть .sql"))!.click(),
    );
    expect(pick).toHaveBeenCalledOnce();
    Object.defineProperty(input, "files", {
      value: [
        {
          name: "report.sql",
          size: 8,
          text: async () => "select 3",
        },
      ],
    });
    await act(async () =>
      input.dispatchEvent(new Event("change", { bubbles: true })),
    );
    expect(activeTab()).toBe("report.sql");
    expect(editorValue()).toBe("select 3");
    expect(tabs().find((tab) => tab.textContent === "report.sql")?.title).toBe(
      "queries/report.sql",
    );
  });

  it("keeps documents and their drafts when the pane is collapsed manually", async () => {
    await render();
    await editSql("select keep_me");
    const model = editor().dataset.modelPath;
    props.visible = false;
    await renderPane();
    props.visible = true;
    await render();
    expect(tabs()).toHaveLength(1);
    expect(editorValue()).toBe("select keep_me");
    expect(editor().dataset.modelPath).toBe(model);
    expect(props.onCollapse).not.toHaveBeenCalled();
  });

  it("selects the remaining Markdown tab after closing SQL and confirms discarding its dirty draft", async () => {
    await render();
    await openProjectFile("notes.md", "# Saved");
    await editSql("# Draft");
    await clickTab("query_1.sql");
    await act(async () => closeButton("query_1.sql").click());
    expect(tabs()).toHaveLength(1);
    expect(activeTab()).toBe("notes.md");
    expect(editorValue()).toBe("# Draft");
    expect(props.onCollapse).not.toHaveBeenCalled();

    await act(async () => closeButton("notes.md").click());
    const dialog = document.querySelector('[role="dialog"]')!;
    const buttons = [...dialog.querySelectorAll("button")];
    await act(async () =>
      buttons.find((button) => button.textContent === "Отмена")!.click(),
    );
    expect(editorValue()).toBe("# Draft");
    expect(props.onCollapse).not.toHaveBeenCalled();
    await act(async () => closeButton("notes.md").click());
    const discard = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === "Закрыть без сохранения");
    await act(async () => discard!.click());
    expect(tabs()).toHaveLength(0);
    expect(props.onCollapse).not.toHaveBeenCalled();
  });

  it.each(["source", "saved query", "file", "search hit"])(
    "reopens a hidden empty editor directly to a %s",
    async (kind) => {
      props.visible = false;
      const sync = new ProjectSync();
      await renderPane(sync);
      expect(tabs()).toHaveLength(0);
      expect(sync.context()).toEqual({});
      expect(sync.editorTabs()).toEqual([]);
      const name = "requested.sql";
      if (kind === "source") props.sourceToOpen = { source, name };
      if (kind === "saved query") {
        props.savedToOpen = {
          ...source,
          name,
          id: "saved-query",
          revision: 1,
          updatedAt: "now",
        };
      }
      if (kind === "file" || kind === "search hit") {
        props.fileToOpen = projectFile(name, source.sql);
        if (kind === "search hit")
          props.searchNavigation = {
            requestId: "file-hit",
            target: { kind: "file", path: name, revision: "disk-v1" },
          };
      }
      props.visible = true;
      await renderPane(sync);
      await readyEditor();
      expect(tabs().map((tab) => tab.textContent)).toEqual([name]);
      if (kind === "source" || kind === "saved query") {
        expect(tabs()[0].title).toBe("queries/" + name);
        const writes = vi
          .mocked(fetch)
          .mock.calls.filter(([url]) => url === "/api/editor-documents/query");
        expect(writes).toHaveLength(1);
        expect(JSON.parse(String(writes[0][1]?.body))).toMatchObject(
          kind === "source" ? { ...source, name } : { queryId: "saved-query" },
        );
      }
      expect(editorValue()).toBe(source.sql);
      expect(props.onCollapse).not.toHaveBeenCalled();
    },
  );
  it("reopens the requested query when a double close is still deleting that tab", async () => {
    const requested = {
      ...source,
      name: "requested.sql",
      id: "saved-query",
      revision: 1,
      updatedAt: "now",
    };
    props.savedToOpen = requested;
    const sync = new ProjectSync();
    await renderPane(sync);
    await readyEditor();
    await act(async () => {
      await sync.prepare();
    });
    const oldId = sync.context().editorDocumentId;
    const backend = vi.mocked(fetch).getMockImplementation()!;
    let finishClose!: () => void;
    const closing = new Promise<void>((resolve) => {
      finishClose = resolve;
    });
    let deletes = 0;
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (
        url === `/api/editor-documents/${oldId}` &&
        options?.method === "DELETE"
      ) {
        deletes++;
        await closing;
      }
      return backend(url, options);
    });
    props.savedToOpen = null;
    await renderPane(sync);
    await act(async () => {
      closeButton(requested.name).click();
      closeButton(requested.name).click();
    });
    expect(deletes).toBe(1);
    props.visible = false;
    await renderPane(sync);
    props.visible = true;
    props.savedToOpen = { ...requested };
    await renderPane(sync);
    await act(async () => finishClose());
    expect(tabs().map((tab) => tab.textContent)).toEqual([requested.name]);
    expect(editorValue()).toBe(source.sql);
    expect(props.onSavedConsumed).toHaveBeenCalledTimes(2);
    expect(props.onNotify).not.toHaveBeenCalled();
    expect(props.onCollapse).not.toHaveBeenCalled();
  });

  it("keeps the dirty last native SQL tab open after a failed close", async () => {
    props.fileToOpen = projectFile("notes.sql", "select saved");
    const sync = new ProjectSync();
    await renderPane(sync);
    await readyEditor();
    await act(async () => {
      await sync.prepare({ editorDocumentId: sync.editorTabs()[0].id });
    });
    await editSql("select dirty");
    const backend = vi.mocked(fetch).getMockImplementation()!;
    let rejectClose = true;
    vi.mocked(fetch).mockImplementation(async (url, options) =>
      rejectClose &&
      String(url).startsWith("/api/editor-documents/") &&
      options?.method === "DELETE"
        ? Response.json({ error: "Close conflict" }, { status: 409 })
        : backend(url, options),
    );
    await act(async () => closeButton("notes.sql").click());
    const discard = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent === "Закрыть без сохранения");
    await act(async () => discard!.click());
    expect(props.onNotify).toHaveBeenCalledWith("Close conflict", "error");
    expect(tabs().map((tab) => tab.textContent)).toEqual(["notes.sql"]);
    expect(editorValue()).toBe("select dirty");
    expect(props.onCollapse).not.toHaveBeenCalled();
    rejectClose = false;
    await act(async () => discard!.click());
    expect(tabs()).toHaveLength(0);
    expect(projectDrafts()).toEqual([]);
    expect(props.onCollapse).not.toHaveBeenCalled();
  });

  it("leaves the pane empty when the requested file cannot be opened", async () => {
    props.visible = false;
    await renderPane();
    props.visible = true;
    props.fileToOpen = projectFile("oversized.sql", "x".repeat(1_000_001));
    props.onFileConsumed = vi.fn();
    await renderPane();
    expect(props.onFileConsumed).toHaveBeenCalledOnce();
    expect(props.onNotify).toHaveBeenCalledWith(
      expect.stringContaining("превышает лимит"),
      "error",
    );
    expect(props.onCollapse).not.toHaveBeenCalled();
    expect(tabs()).toHaveLength(0);
  });

  it("closes a query tab while the agent still owns the saved query", async () => {
    seed("draft.sql", { queryId: "saved-query", revision: 1 });
    const sync = new ProjectSync();
    await renderPane(sync);
    await readyEditor();
    await clickTab("draft.sql");
    await act(async () => sync.receiveWorkSnapshot({
      revision: 1, locks: [{
        target: { kind: "query", id: "saved-query" }, turnId: "turn", chatId: "chat", startedAt: "now",
      }],
    }));
    expect(closeButton("draft.sql").disabled).toBe(false);
    await act(async () => closeButton("draft.sql").click());
    expect(closeButton("draft.sql")).toBeNull();
    expect(closeButton("other.sql")).not.toBeNull();
    expect(sync.workSnapshot().locks).toHaveLength(1);
    const shared = await (await fetch("/api/editor-documents")).json();
    expect(shared).toContainEqual(expect.objectContaining({ id: "existing" }));
    await act(async () => root.unmount());
    root = createRoot(container);
    await renderPane(sync);
    await readyEditor();
    expect(closeButton("draft.sql")).toBeNull();
    expect(closeButton("other.sql")).not.toBeNull();
    await act(async () => sync.receiveWorkSnapshot({ revision: 2, locks: [] }));
    expect(closeButton("draft.sql")).toBeNull();
  });

  it.each(["notes.md", "report.sql"])("allows closing a native %s opened during an agent edit", async (name) => {
    const sync = new ProjectSync();
    const path = "docs/" + name;
    sync.receiveWorkSnapshot({
      revision: 1, locks: [{
        target: { kind: "file", id: path }, turnId: "turn", chatId: "chat", startedAt: "now",
      }],
    });
    await openProjectFile(path, "example", sync);
    expect(closeButton(name).disabled).toBe(false);
    await act(async () => closeButton(name).click());
    expect(closeButton(name)).toBeNull();
    expect(sync.workSnapshot().locks).toHaveLength(1);
  });

  it("locks a linked saved query without blocking navigation to another SQL tab", async () => {
    seed("draft.sql", { queryId: "saved-query", revision: 1 });
    const sync = new ProjectSync();
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: sync },
          createElement(SqlWorkspace, props),
        ),
      ),
    );
    await readyEditor();
    await clickTab("draft.sql");
    await act(async () =>
      sync.receiveWorkSnapshot({
        revision: 1,
        locks: [
          {
            target: { kind: "query", id: "saved-query" },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      }),
    );
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
    await openContextDialog();
    expect(
      document.querySelector<HTMLInputElement>('[aria-label="База запроса"]')
        ?.disabled,
    ).toBe(true);
    await closeContextDialog();
    expect(container.querySelector(".agent-work-indicator")?.textContent).toBe(
      "Агент работает",
    );
    await clickTab("other.sql");
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(false);
    await act(async () => tabs()[0].click());
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(true);
    await act(async () => sync.receiveWorkSnapshot({ revision: 2, locks: [] }));
    expect((editor() as HTMLTextAreaElement).readOnly).toBe(false);
  });
  it("preserves SQL input queued in the same turn as an agent update", async () => {
    seed("draft.sql");
    const sync = new ProjectSync();
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: sync },
          createElement(SqlWorkspace, props),
        ),
      ),
    );
    await readyEditor();
    await clickTab("draft.sql");
    const editingModel = editor().dataset.modelPath;
    const documents = await (await fetch("/api/editor-documents")).json();
    const current = documents.find(
      (doc: { id: string }) => doc.id === "existing",
    );
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(editor(), "select queued_input");
      editor().dispatchEvent(new Event("input", { bubbles: true }));
      sync.emit({
        id: 1,
        type: "editor.updated",
        data: {
          ...current,
          revision: current.revision + 1,
          sql: "select agent_update",
        },
      });
    });
    expect(editorValue()).toBe("select queued_input");
    expect(editor().dataset.modelPath).toBe(editingModel);
    const draftId = sync.context().editorDocumentId;
    expect(draftId).toBeTruthy();
    expect(draftId).not.toBe("existing");
    await act(async () => {
      await sync.prepare({ editorDocumentId: draftId });
    });
    expect(container.textContent).not.toContain("Разрешите конфликт SQL");
    expect(container.textContent).not.toContain("Загрузить серверную версию");
    await clickTab("draft.sql");
    expect(editorValue()).toBe("select agent_update");
    expect(editor().dataset.modelPath).not.toBe(editingModel);
  });
  it("follows the active draft when preparing an editor during reconnect", async () => {
    seed("draft.sql");
    const sync = new ProjectSync();
    await renderPane(sync);
    await readyEditor();
    await clickTab("draft.sql");
    await editSql("select during_reconnect");
    const backend = vi.mocked(fetch).getMockImplementation()!;
    const docs = await (await fetch("/api/editor-documents")).json();
    const remote = docs.find((doc: { id: string }) => doc.id === "existing");
    let finishRefresh!: () => void;
    const refreshing = new Promise<void>((resolve) => {
      finishRefresh = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (url === "/api/editor-documents" && !options?.method) {
        await refreshing;
        return Response.json([
          { ...remote, revision: remote.revision + 1, sql: "select elsewhere" },
        ]);
      }
      return backend(url, options);
    });
    await act(async () => {
      sync.rehydrate();
      const prepared = sync.prepare({ editorDocumentId: "existing" });
      finishRefresh();
      const target = await prepared;
      expect(target.editorDocumentId).toBeTruthy();
      expect(target.editorDocumentId).not.toBe("existing");
    });
    expect(editorValue()).toBe("select during_reconnect");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps an ongoing native file save bound to the local SQL after an external edit", async () => {
    const sync = new ProjectSync();
    const path = "docs/example.sql";
    await openProjectFile(path, "select original", sync);
    const originalId = sync.editorTabs().find((t) => t.path === path)!.id;
    await act(async () => {
      await sync.prepare({ editorDocumentId: originalId });
    });
    await editSql("select mine");
    const backend = vi.mocked(fetch).getMockImplementation()!;
    const docs = await (await fetch("/api/editor-documents")).json();
    const remote = docs.find((doc: { id: string }) => doc.id === originalId);
    let finishFileSave!: () => void;
    const saving = new Promise<void>((resolve) => {
      finishFileSave = resolve;
    });
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (
        String(url).startsWith("/api/project/file?") &&
        options?.method === "PUT"
      ) {
        const { content } = JSON.parse(String(options.body));
        expect(content).toBe("select mine");
        await saving;
        return Response.json({
          ...projectFile(path, content),
          revision: "disk-v2",
        });
      }
      return backend(url, options);
    });
    let save!: Promise<unknown>;
    await act(async () => {
      save = sync.prepare({ filePaths: [path] });
      sync.emit({
        id: 4,
        type: "editor.updated",
        data: {
          ...remote,
          revision: remote.revision + 1,
          sql: "select elsewhere",
        },
      });
    });
    const native = sync.editorTabs().find((t) => t.path === path);
    expect(native?.id).not.toBe(originalId);
    expect(editorValue()).toBe("select mine");
    await act(async () => {
      finishFileSave();
      await save;
    });
    expect(projectDrafts()).toContainEqual(
      expect.objectContaining({
        id: native!.id,
        content: "select mine",
        savedContent: "select mine",
        revision: "disk-v2",
      }),
    );
    expect(
      sync.editorTabs().find((t) => t.id === originalId)?.path,
    ).toBeUndefined();
  });
  it("pauses a pending SQL autosave and an open save dialog until the claim is released", async () => {
    seed("draft.sql", { queryId: "saved-query", revision: 1 });
    const sync = new ProjectSync();
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: sync },
          createElement(SqlWorkspace, props),
        ),
      ),
    );
    await readyEditor();
    await clickTab("draft.sql");
    vi.useFakeTimers();
    try {
      await editSql("select paused_draft");
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
          )!
          .click(),
      );
      vi.mocked(fetch).mockClear();
      await act(async () =>
        sync.receiveWorkSnapshot({
          revision: 1,
          locks: [
            {
              target: { kind: "query", id: "saved-query" },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        }),
      );
      await act(async () => vi.advanceTimersByTimeAsync(600));
      await act(async () =>
        document
          .querySelector('[role="dialog"] form')!
          .dispatchEvent(
            new Event("submit", { bubbles: true, cancelable: true }),
          ),
      );
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(
            ([, options]) =>
              options?.method === "PATCH" || options?.method === "POST",
          ),
      ).toHaveLength(0);
      expect(editorValue()).toBe("select paused_draft");
      expect(
        localStorage.getItem("miracle:sql-recovery:source-tab-test"),
      ).toContain("select paused_draft");
      await act(async () =>
        sync.receiveWorkSnapshot({ revision: 2, locks: [] }),
      );
      const docs = await (await fetch("/api/editor-documents")).json();
      expect(
        docs.find((doc: { id: string }) => doc.id === "existing").sql,
      ).toBe("select paused_draft");
      expect(editorValue()).toBe("select paused_draft");
    } finally {
      vi.useRealTimers();
    }
  });
  async function readyEditor() {
    // Legacy migration hashes batches with native WebCrypto before loading the
    // editor. Wait for the real rendered state, including in fake-timer tests.
    // On loaded CI, async act can exceed waitFor's default 1 s real-time budget.
    await vi.waitFor(
      async () => {
        await act(async () => {
          await yieldIO();
        });
        expect(
          editor(),
          container.textContent || "SQL editor not ready",
        ).not.toBeNull();
      },
      { timeout: 5000 },
    );
  }
  function tabs() {
    return [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  }
  function activeTab() {
    return container.querySelector('[role="tab"][aria-selected="true"]')
      ?.textContent;
  }
  function editor() {
    return container.querySelector<HTMLElement>(
      '[aria-label="Test SQL editor"], .cm-content',
    )!;
  }
  function markdownView() {
    const host = container.querySelector<HTMLElement>(".cm-editor");
    return host ? EditorView.findFromDOM(host) : undefined;
  }
  function editorValue() {
    return (
      markdownView()?.state.doc.toString() ??
      (editor() as HTMLTextAreaElement).value
    );
  }
  it.each([
    {},
    { editor: 0, results: 0 },
    { editor: 40 },
    { editor: -5, results: 105 },
  ])(
    "recovers a visible SQL editor from an invalid saved panel layout %j",
    async (invalid) => {
      localStorage.setItem(
        "miracle:editor-layout:source-tab-test",
        JSON.stringify(invalid),
      );
      await render();
      expect(
        container.querySelector<HTMLElement>("#editor[data-panel]")?.style
          .flexGrow,
      ).toBe("55");
      expect(
        container.querySelector<HTMLElement>("#results[data-panel]")?.style
          .flexGrow,
      ).toBe("45");
    },
  );
  function panelLayout() {
    return Object.fromEntries(
      ["editor", "results"].map((id) => [
        id,
        Number(
          container.querySelector<HTMLElement>(`#${id}[data-panel]`)?.style
            .flexGrow,
        ),
      ]),
    );
  }
  async function clickResultLayout(label: string) {
    const button = container.querySelector<HTMLButtonElement>(
      `.results-heading [aria-label="${label}"]`,
    );
    expect(button, label).not.toBeNull();
    await act(async () => button!.click());
  }
  async function withMeasuredPanels(check: () => Promise<void>, groupHeight?: () => number) {
    // jsdom has no layout. Give the real resizable panels a non-zero canvas so
    // their public resize actions are not deferred as if the group were hidden.
    const height = vi
      .spyOn(HTMLElement.prototype, "offsetHeight", "get")
      .mockImplementation(function (this: HTMLElement) {
        if (!this.hasAttribute("data-panel")) return 0;
        const content = groupHeight ? groupHeight() - 5 : 800; // horizontal separator
        return Math.round(Number(this.style.flexGrow || 50) * content / 100);
      });
    try {
      await check();
    } finally {
      height.mockRestore();
    }
  }
  it("keeps the query and results visible when switching tabs briefly squeezes the SQL group", async () => {
    const style = document.createElement("style");
    style.textContent = readFileSync("src/client/styles.css", "utf8");
    document.head.append(style);
    let available = 805;
    let resize: () => void;
    vi.stubGlobal("ResizeObserver", class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        if (target.matches(".editor-results-group"))
          resize = () => this.callback([{ target } as ResizeObserverEntry], this);
      }
      unobserve() {}
      disconnect() {}
    });
    try {
      await withMeasuredPanels(async () => {
        await render();
        await act(async () => { available = 40; resize(); });
        await act(async () => { available = 805; resize(); });
        expect(panelLayout()).toEqual({ editor: 55, results: 45 });
      }, () => {
        const group = container.querySelector(".editor-results-group")!;
        return Math.max(available, parseFloat(getComputedStyle(group).minHeight) || 0);
      });
    } finally {
      style.remove();
    }
  });
  it("expands the result and restores the query and result on the second click", async () => {
    await withMeasuredPanels(async () => {
      await render();
      await clickResultLayout("Развернуть результат");
      expect(panelLayout()).toEqual({ editor: 0, results: 100 });
      await clickResultLayout("Восстановить запрос и результат");
      expect(panelLayout()).toEqual({ editor: 50, results: 50 });
      expect(
        container.querySelector('[aria-label="Развернуть результат"]'),
      ).not.toBeNull();
    });
  });
  it("restores a persisted maximized result and follows layout reset", async () => {
    await withMeasuredPanels(async () => {
      localStorage.setItem(
        "miracle:editor-layout:source-tab-test",
        JSON.stringify({ editor: 0, results: 100 }),
      );
      await render();
      expect(panelLayout()).toEqual({ editor: 0, results: 100 });
      await clickResultLayout("Восстановить запрос и результат");
      expect(panelLayout()).toEqual({ editor: 50, results: 50 });
      await clickResultLayout("Развернуть результат");
      expect(panelLayout()).toEqual({ editor: 0, results: 100 });
      await act(async () =>
        window.dispatchEvent(new Event("miracle:reset-layout")),
      );
      expect(panelLayout()).toEqual({ editor: 55, results: 45 });
      await clickResultLayout("Развернуть результат");
      expect(panelLayout()).toEqual({ editor: 0, results: 100 });
    });
  });
  it("restores the latest SQL panel sizes after visiting a Markdown tab", async () => {
    await withMeasuredPanels(async () => {
      await render();
      await clickResultLayout("Развернуть результат");
      await openProjectFile("notes.md", "# Notes");
      await clickTab("query_1.sql");
      expect(panelLayout()).toEqual({ editor: 0, results: 100 });
    });
  });
  it("uses the current project's own SQL panel sizes", async () => {
    localStorage.setItem(
      "miracle:editor-layout:source-tab-test",
      JSON.stringify({ editor: 70, results: 30 }),
    );
    localStorage.setItem(
      "miracle:editor-layout:another-project",
      JSON.stringify({ editor: 35, results: 65 }),
    );
    await render();
    expect(panelLayout()).toEqual({ editor: 70, results: 30 });
    props = { ...props, workspaceId: "another-project" };
    await render();
    expect(panelLayout()).toEqual({ editor: 35, results: 65 });
  });
  const projectFile = (path: string, content = "# Notes") => ({
    path,
    name: path.split("/").pop()!,
    content,
    revision: "disk-v1",
    size: content.length,
    updatedAt: "2026-11-04T00:00:00Z",
  });
  async function openProjectFile(
    path: string,
    content?: string,
    sync?: ProjectSync,
  ) {
    props = {
      ...props,
      fileToOpen: projectFile(path, content),
      onFileConsumed: vi.fn(),
    };
    await act(async () =>
      root.render(
        sync
          ? createElement(
              ProjectSyncContext.Provider,
              { value: sync },
              createElement(SqlWorkspace, props),
            )
          : createElement(SqlWorkspace, props),
      ),
    );
    await readyEditor();
  }
  function twoColumns(project?: ProjectSync) {
    const right = document.createElement("div");
    container.after(right);
    let drop: SqlDocumentDrop | null = null;
    const focus = (column: SqlColumnId) => {
      if (props.columns!.focused === column) return;
      props = { ...props, columns: { ...props.columns!, focused: column } };
      const workspace = createElement(SqlWorkspace, props);
      root.render(
        project
          ? createElement(
              ProjectSyncContext.Provider,
              { value: project },
              workspace,
            )
          : workspace,
      );
    };
    props.columns = {
      focused: 0,
      hosts: [null, right],
      visible: [true, true],
      onFocus: focus,
      onOpenBeside: focus,
      onRegisterDocumentDrop: (handler) => {
        drop = handler;
      },
    };
    const active = (node: HTMLElement) =>
      node.querySelector("[role=tab][aria-selected=true]")?.textContent;
    const move = async (node: HTMLElement, name: string, to: SqlColumnId) => {
      const tab = [
        ...node.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
      ].find((button) => button.textContent === name);
      expect(tab?.draggable).toBe(true);
      const data = new Map<string, string>();
      const drag = new Event("dragstart", { bubbles: true });
      Object.defineProperty(drag, "dataTransfer", {
        value: { setData: (key: string, value: string) => data.set(key, value) },
      });
      tab!.dispatchEvent(drag);
      const payload = JSON.parse(data.get(SQL_TAB_DRAG_TYPE)!);
      expect(payload).toMatchObject({
        workspaceId: props.workspaceId,
        group: to === 1 ? 0 : 1,
      });
      await act(async () => expect(drop?.(payload.id, to)).toBe(true));
    };
    return { right, active, move };
  }
  it("keeps all four SQL and file hosts independent through moves, replacement and recovery", async () => {
    const hosts = [container, ...Array.from({ length: 3 }, () => document.createElement("div"))];
    const headers = hosts.map(() => document.createElement("div"));
    container.after(...hosts.slice(1), ...headers);
    const counts = new Map<number, number>();
    localStorage.setItem("miracle:editor-layout:source-tab-test:tertiary", JSON.stringify({ editor: 65, results: 35 }));
    localStorage.setItem("miracle:editor-layout:source-tab-test:quaternary", JSON.stringify({ editor: 45, results: 55 }));
    let explorer!: SqlExplorerEditor;
    let drop!: SqlDocumentDrop;
    props.onExplorerEditorChange = value => { if (value) explorer = value; };
    props.columns = {
      hosts: [null, hosts[1], hosts[2], hosts[3]], tabHosts: headers,
      focused: 3, visible: [true, true, true, true],
      onRegisterDocumentDrop: value => { if (value) drop = value; },
      onDocumentCountChange: (group, count) => counts.set(group, count),
      onFocus: vi.fn(), onOpenBeside: vi.fn(),
    };
    const selected = () => headers.map(header => header.querySelector('[role="tab"][aria-selected="true"]')?.textContent);
    const open = async (path: string, group: SqlColumnId, replaceId?: string, signal?: AbortSignal) => {
      let id: string | undefined;
      await act(async () => {
        id = await explorer.open({ file: projectFile(path, "select " + group) }, group, signal, replaceId);
      });
      return id;
    };
    try {
      await renderPane();
      const names = ["left.sql", "right.sql", "lower.sql", "last.sql"];
      for (const group of [0, 1, 2, 3] as const) await open(names[group], group);
      await readyEditor();
      expect(selected()).toEqual(names);
      expect(hosts.map(host => host.querySelector("textarea")?.value)).toEqual([
        "select 0", "select 1", "select 2", "select 3",
      ]);
      const panes = [...document.querySelectorAll("[data-panel]")];
      expect(new Set(panes.map(el => el.id)).size).toBe(8);
      expect(hosts.map(host => host.querySelector<HTMLElement>("[data-panel]")?.style.flexGrow))
        .toEqual(["55", "55", "65", "45"]);
      const notes = (await open("notes.md", 2))!;
      expect(explorer.active(2)).toBe(notes);
      await act(async () => expect(drop(notes, 3)).toBe(true));
      expect(explorer.select(notes, 2)).toBe(false);
      expect(explorer.active(3)).toBe(notes);
      expect(selected()).toEqual(["left.sql", "right.sql", "lower.sql", "notes.md"]);
      expect([0, 1, 2, 3].map(group => counts.get(group))).toEqual([1, 1, 1, 2]);
      expect(explorer.windows().find(file => file.id === notes)?.column).toBe(3);
      const abort = new AbortController();
      abort.abort();
      expect(await open("stale.md", 3, notes, abort.signal)).toBeUndefined();
      expect(await explorer.close(notes, 2)).toBe(false);
      expect(explorer.active(3)).toBe(notes);
      await open("draft.txt", 3, notes);
      expect(explorer.windows().some(file => file.id === notes)).toBe(false);
      const expected = ["left.sql", "right.sql", "lower.sql", "draft.txt"];
      expect(selected()).toEqual(expected);
      props.columns = { ...props.columns, notebookActive: [false, false, true, false] };
      await renderPane();
      expect(explorer.active(2)).toBeUndefined();
      expect(selected()).toEqual(["left.sql", "right.sql", undefined, "draft.txt"]);
      await act(async () => root.unmount());
      root = createRoot(container);
      props.columns = { ...props.columns, notebookActive: undefined };
      await renderPane();
      await readyEditor();
      expect(selected()).toEqual(expected);
    } finally {
      for (const el of [...hosts.slice(1), ...headers]) el.remove();
    }
  });

  it("binds a fresh browser to the existing shared SQL document without duplicating its unsaved text", async () => {
    const id = crypto.randomUUID();
    vi.mocked(fetch).mockImplementationOnce(
      async () =>
        new Response(
          JSON.stringify([
            {
              id,
              name: "sales.sql",
              sql: "select unsaved_edit",
              connectionId: "trino",
              revision: 2,
              updatedAt: "now",
            },
          ]),
        ),
    );
    props.fileToOpen = {
      ...projectFile("reports/sales.sql", "select disk_value"),
      editorId: id,
    };
    await renderPane();
    await readyEditor();
    expect(tabs()).toHaveLength(1);
    expect(editorValue()).toBe("select unsaved_edit");
    expect(tabs()[0].title).toBe("reports/sales.sql");
    props.fileToOpen = { ...props.fileToOpen };
    await renderPane();
    expect(tabs()).toHaveLength(1);
    expect(editorValue()).toBe("select unsaved_edit");
  });
  it("follows a shared file identity after a move and preserves the draft when the same path is replaced", async () => {
    const first = crypto.randomUUID();
    const open = async (path: string, editorId: string) => {
      props.fileToOpen = { ...projectFile(path, "select original"), editorId };
      await renderPane();
      await readyEditor();
    };
    await open("draft.sql", first);
    await editSql("select unsaved_edit");
    await open("archive/draft.sql", first);
    expect(tabs()).toHaveLength(1);
    expect(tabs()[0].title).toBe("archive/draft.sql");
    expect(editorValue()).toBe("select unsaved_edit");
    await open("archive/draft.sql", crypto.randomUUID());
    expect(tabs()).toHaveLength(2);
    expect(editorValue()).toBe("select original");
    const previous = tabs().find((tab) =>
      tab.textContent?.includes("(черновик)"),
    )!;
    await act(async () => previous.click());
    expect(editorValue()).toBe("select unsaved_edit");
  });
  it("waits for the SQL workspace, cancels stale navigation and opens a file once", async () => {
    let explorer!: SqlExplorerEditor;
    props.onExplorerEditorChange = (value) => {
      if (value) explorer = value;
    };
    let load!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          load = resolve;
        }),
    );
    await renderPane();
    expect(explorer.active(0)).toBeUndefined();
    const aborted = new AbortController();
    const obsolete = explorer.open(
      { file: projectFile("stale.sql") },
      0,
      aborted.signal,
    );
    aborted.abort();
    expect(await obsolete).toBeUndefined();
    const open = explorer.open(
      { file: projectFile("latest.sql", "select 1") },
      0,
    );
    await act(async () => load(Response.json([])));
    expect(await open).toBe(explorer.active(0));
    expect(tabs().map((tab) => tab.title)).toEqual(["latest.sql"]);
  });

  async function delayedQueryTabs(borrowedId?: string) {
    const sync = new ProjectSync();
    const { right } = twoColumns(sync);
    const counts = vi.fn();
    props.columns = {
      ...props.columns!,
      focused: 1,
      onDocumentCountChange: counts,
    };
    let explorer!: SqlExplorerEditor;
    props.onExplorerEditorChange = (value) => {
      if (value) explorer = value;
    };
    const saved = {
      ...source,
      name: "query_2.sql",
      id: "saved-2",
      revision: 1,
      updatedAt: "now",
    };
    const service = editorApi(
      async () => Response.json([]),
      () => props.workspaceId,
      () => saved,
    );
    const borrowed = {
      ...saved,
      id: borrowedId,
      queryId: saved.id,
      queryRevision: 1,
    };
    if (borrowedId) {
      await service("/api/editor-documents", {
        method: "POST",
        body: JSON.stringify(borrowed),
      });
    }
    const arrived = Promise.withResolvers<void>();
    const releasePost = Promise.withResolvers<void>();
    const deleteStarted = Promise.withResolvers<void>();
    const releaseDelete = Promise.withResolvers<void>();
    vi.mocked(fetch).mockImplementation(async (url, options) => {
      if (options?.method === "DELETE") {
        deleteStarted.resolve();
        await releaseDelete.promise;
      }
      if (
        url !== "/api/editor-documents/query" ||
        !JSON.parse(String(options?.body)).queryId
      )
        return service(String(url), options);
      const response = borrowedId
        ? Response.json({
            ...borrowed,
            projectPath: "queries/" + saved.name,
            revision: 2,
          })
        : await service(String(url), options);
      sync.emit({
        id: 1,
        type: "editor.updated",
        data: await response.clone().json(),
      });
      arrived.resolve();
      await releasePost.promise;
      return response;
    });
    await renderPane(sync);
    const titles = (host: HTMLElement) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].map(
        (tab) => tab.title,
      );
    return {
      get editor() {
        return explorer;
      },
      target: { queryId: saved.id },
      groups: () => [titles(container), titles(right)],
      counts,
      arrived,
      releasePost,
      deleteStarted,
      releaseDelete,
      dispose() {
        releasePost.resolve();
        releaseDelete.resolve();
        right.remove();
      },
    };
  }
  it("keeps a streamed replacement out of the empty left column and swaps the right tab before its DELETE returns", async () => {
    const fixture = await delayedQueryTabs();
    try {
      let old!: string;
      await act(async () => {
        old = (await fixture.editor.open({ source }, 1))!;
      });
      const original = fixture.groups();
      fixture.counts.mockClear();
      let opening!: Promise<string | undefined>;
      await act(async () => {
        opening = fixture.editor.open(fixture.target, 1, undefined, old);
        await fixture.arrived.promise;
      });
      expect(fixture.groups()).toEqual(original);
      expect(fixture.editor.active(0)).toBeUndefined();
      await act(async () => {
        fixture.releasePost.resolve();
        await Promise.race([opening, fixture.deleteStarted.promise]);
      });
      expect(fixture.groups()).toEqual([[], ["queries/query_2.sql"]]);
      await act(async () => {
        fixture.releaseDelete.resolve();
        await opening;
      });
      expect(fixture.groups()).toEqual([[], ["queries/query_2.sql"]]);
      expect(fixture.counts.mock.calls).toEqual([]);
    } finally {
      fixture.dispose();
    }
  });

  it("keeps a previously open editor in its own group when the server reuses its id for a cancelled open", async () => {
    const fixture = await delayedQueryTabs("shared-editor");
    try {
      expect(fixture.editor.active(0)).toBe("shared-editor");
      const abort = new AbortController();
      let opening!: Promise<string | undefined>;
      await act(async () => {
        opening = fixture.editor.open(fixture.target, 1, abort.signal);
        await fixture.arrived.promise;
      });
      expect(fixture.groups()).toEqual([["queries/query_2.sql"], []]);
      await act(async () => {
        abort.abort();
        fixture.releasePost.resolve();
        await opening;
      });
      expect(await opening).toBeUndefined();
      expect(fixture.editor.active(0)).toBe("shared-editor");
      expect(
        vi
          .mocked(fetch)
          .mock.calls.filter(([, options]) => options?.method === "DELETE"),
      ).toEqual([]);
    } finally {
      fixture.dispose();
    }
  });

  it.each([true, false])(
    "keeps a streamed query acquired by the second column when the first reply arrives (cancelled: %s)",
    async (cancelled) => {
      const fixture = await delayedQueryTabs();
      try {
        const abort = new AbortController();
        let first!: Promise<string | undefined>;
        await act(async () => {
          first = fixture.editor.open(fixture.target, 0, abort.signal);
          await fixture.arrived.promise;
        });
        await act(async () => {
          await fixture.editor.open(fixture.target, 1);
        });
        expect(fixture.groups()).toEqual([[], ["queries/query_2.sql"]]);
        await act(async () => {
          if (cancelled) abort.abort();
          fixture.releasePost.resolve();
          await first;
        });
        expect(await first).toBeUndefined();
        expect(fixture.groups()).toEqual([[], ["queries/query_2.sql"]]);
        expect(
          vi
            .mocked(fetch)
            .mock.calls.filter(([, options]) => options?.method === "DELETE"),
        ).toEqual([]);
      } finally {
        fixture.dispose();
      }
    },
  );
  it("reuses a saved query across groups and replaces a specific SQL tab at its original position", async () => {
    const { right } = twoColumns();
    const selected = vi.fn();
    const beside = vi.fn();
    props.columns = {
      ...props.columns!,
      onSelectFile: selected,
      onOpenBeside: beside,
    };
    let explorer!: SqlExplorerEditor;
    props.onExplorerEditorChange = (value) => {
      if (value) explorer = value;
    };
    const saved = {
      ...source,
      name: "saved.sql",
      id: "saved-query",
      revision: 1,
      updatedAt: "now",
    };
    const writes: string[] = [];
    const saveStarted = Promise.withResolvers<void>();
    const releaseSave = Promise.withResolvers<void>();
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (path, options) => {
          if (
            path === "/api/project/file?path=old.sql" &&
            options.method === "PUT"
          ) {
            const { content } = JSON.parse(String(options.body));
            writes.push(content);
            saveStarted.resolve();
            await releaseSave.promise;
            return Response.json({
              ...projectFile("old.sql", content),
              revision: "saved",
            });
          }
          return Response.json([]);
        },
        () => props.workspaceId,
        () => saved,
      ),
    );
    try {
      await renderPane();
      const open = async (...args: Parameters<SqlExplorerEditor["open"]>) => {
        let id: string | undefined;
        await act(async () => {
          id = await explorer.open(...args);
        });
        return id!;
      };
      const old = await open(
        { file: projectFile("old.sql", "select original") },
        0,
      );
      await editSql("select final_edit");
      const next = await open(
        { file: projectFile("keep.sql", "select keep") },
        0,
      );
      const query = await open({ queryId: saved.id }, 1);
      expect(explorer.active(0)).toBe(next);
      expect(explorer.active(1)).toBe(query);
      await act(async () => {
        expect(await explorer.close(old, 1, query)).toBe(false);
      });
      const abort = new AbortController();
      let replacing!: Promise<string | undefined>;
      await act(async () => {
        replacing = explorer.open({ queryId: saved.id }, 0, abort.signal, old);
        await saveStarted.promise;
      });
      expect(explorer.active(1)).toBeUndefined();
      expect(tabs().map((tab) => tab.title)).toEqual([
        "queries/saved.sql",
        "keep.sql",
      ]);
      await act(async () => {
        abort.abort();
        releaseSave.resolve();
        expect(await replacing).toBe(query);
      });
      expect(selected).not.toHaveBeenCalled();
      expect(beside).not.toHaveBeenCalled();
      expect(writes).toEqual(["select final_edit"]);
      expect(tabs().map((tab) => tab.title)).toEqual([
        "queries/saved.sql",
        "keep.sql",
      ]);
      expect(explorer.active(0)).toBe(query);
      const sourceId = await open({ source }, 1);
      expect(sourceId).toBe(explorer.active(1));
      expect(right.querySelector('[role="tab"]')?.getAttribute("title")).toBe(
        "queries/source.sql",
      );
      props.columns = { ...props.columns!, visible: [true, false] };
      await renderPane();
      expect(explorer.active(1)).toBeUndefined();
    } finally {
      releaseSave.resolve();
      right.remove();
    }
  });
  it("keeps the active editor after a failed open and flushes its last SQL edit before successful replacement", async () => {
    let explorer!: SqlExplorerEditor;
    props.onExplorerEditorChange = (value) => {
      if (value) explorer = value;
    };
    await renderPane();
    const open = async (...args: Parameters<SqlExplorerEditor["open"]>) => {
      let id: string | undefined;
      await act(async () => {
        id = await explorer.open(...args);
      });
      return id;
    };
    const id = (await open({ source }, 0))!;
    await editSql("select just_typed");
    const missing = await open({ queryId: "missing-query" }, 0);
    expect(missing).toBeUndefined();
    expect(explorer.active(0)).toBe(id);
    const replacement = await open(
      { file: projectFile("readme.md", "notes") },
      0,
    );
    await act(async () => {
      expect(await explorer.close(id, 0, replacement)).toBe(true);
    });
    const mutations = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => url === "/api/editor-documents/" + id);
    expect(mutations.map(([, options]) => options?.method)).toEqual([
      "PATCH",
      "DELETE",
    ]);
    expect(JSON.parse(String(mutations[0][1]?.body)).sql).toBe(
      "select just_typed",
    );
    expect(explorer.active(0)).toBe(replacement);
  });

  it("keeps a native text draft after a conflicting save during replacement", async () => {
    let explorer!: SqlExplorerEditor;
    props.onExplorerEditorChange = (value) => {
      if (value) explorer = value;
    };
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (path, options) => {
          if (path.includes("keep.md") && options.method === "PUT")
            return Response.json({ error: "conflict" }, { status: 409 });
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    await openProjectFile("keep.md", "old");
    const id = explorer.active(0)!;
    await editSql("my last typing");
    let newId: string | undefined;
    await act(async () => {
      newId = await explorer.open(
        { file: projectFile("other.md", "untouched") },
        0,
        undefined,
        id,
      );
    });
    expect(props.onNotify).toHaveBeenCalledWith(expect.stringContaining("черновик"), "error");
    expect(explorer.active(0)).toBe(newId);
    expect(projectDrafts().find((file) => file.id === id)?.content).toBe(
      "my last typing",
    );
    expect(tabs()).toHaveLength(2);
  });
  it("creates a SQL file in the requested hidden column from the shared tab menu after loading", async () => {
    const { right } = twoColumns();
    const headers = [
      document.createElement("div"),
      document.createElement("div"),
    ] as const;
    const select = vi.fn();
    const reveal = vi.fn();
    const consumed = vi.fn();
    props.visible = false;
    props.columns = {
      ...props.columns!,
      tabHosts: headers,
      focused: 0,
      visible: [false, false],
      onSelectFile: select,
      onOpenBeside: reveal,
    };
    props.createQueryRequest = { id: crypto.randomUUID(), column: 1 };
    props.onCreateQueryConsumed = consumed;
    let loaded!: (response: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          loaded = resolve;
        }),
    );
    try {
      await renderPane();
      expect(consumed).not.toHaveBeenCalled();
      await act(async () => loaded(Response.json([])));
      expect(
        headers[1].querySelector('[role="tab"]')?.getAttribute("title"),
      ).toBe("queries/query_1.sql");
      expect(headers[0].querySelector('[role="tab"]')).toBeNull();
      for (const header of headers)
        expect(
          header.querySelector('[aria-label="Новый SQL-файл"]'),
        ).toBeNull();
      expect(select).toHaveBeenCalledWith(1);
      expect(reveal).toHaveBeenCalledWith(1);
      expect(consumed).toHaveBeenCalledExactlyOnceWith(
        props.createQueryRequest.id,
      );
      props.createQueryRequest = { ...props.createQueryRequest };
      await renderPane();
      expect(consumed).toHaveBeenCalledTimes(1);
      const placeInWorkspace = vi.fn();
      select.mockClear();
      reveal.mockClear();
      props.createQueryRequest = {
        id: crypto.randomUUID(),
        column: 0,
        onOpen: placeInWorkspace,
      };
      await renderPane();
      expect(
        headers[0].querySelector('[role="tab"]')?.getAttribute("title"),
      ).toBe("queries/query_2.sql");
      expect(headers[1].querySelectorAll('[role="tab"]')).toHaveLength(1);
      expect(placeInWorkspace).toHaveBeenCalledOnce();
      expect(select).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
      expect(consumed).toHaveBeenLastCalledWith(props.createQueryRequest.id);
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ error: "Disk unavailable" }, { status: 503 }),
      );
      props.createQueryRequest = {
        id: crypto.randomUUID(),
        column: 1,
        onOpen: placeInWorkspace,
      };
      await renderPane();
      expect(placeInWorkspace).toHaveBeenCalledOnce();
      expect(select).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
      expect(headers[1].querySelectorAll('[role="tab"]')).toHaveLength(1);
      expect(consumed).toHaveBeenLastCalledWith(props.createQueryRequest.id);
      expect(props.onNotify).toHaveBeenCalledWith(
        expect.stringContaining("Disk unavailable"),
        "error",
      );
    } finally {
      right.remove();
    }
  });

  it("places each SQL and Markdown tab in its column header and activates files from beside a notebook", async () => {
    const { right, active, move } = twoColumns();
    const leftHeader = document.createElement("div");
    const rightHeader = document.createElement("div");
    container.before(leftHeader, rightHeader);
    const selectFile = vi.fn<(column: SqlColumnId) => void>();
    props.columns = {
      ...props.columns!,
      tabHosts: [leftHeader, rightHeader],
      notebookActive: [false, false],
      onSelectFile: selectFile,
    };
    try {
      await openProjectFile("query.sql", "select 7");
      await openProjectFile("notes.md", "# Notes");
      expect(active(leftHeader)).toBe("notes.md");
      expect(leftHeader.querySelectorAll('[role="tab"]')).toHaveLength(2);
      expect(container.querySelector(".sql-tabs-bar")).toBeNull();
      expect(
        leftHeader.querySelector('button[aria-label*="в соседней колонке"]'),
      ).toBeNull();
      await move(leftHeader, "notes.md", 1);
      expect(active(leftHeader)).toBe("query.sql");
      expect(active(rightHeader)).toBe("notes.md");
      props.columns = { ...props.columns!, notebookActive: [false, true] };
      await renderPane();
      expect(active(rightHeader)).toBeUndefined();
      selectFile.mockClear();
      await act(async () =>
        rightHeader.querySelector<HTMLButtonElement>('[role="tab"]')!.click(),
      );
      expect(selectFile).toHaveBeenLastCalledWith(1);
      expect(
        document.querySelectorAll('[role="tab"][title="notes.md"]'),
      ).toHaveLength(1);
    } finally {
      leftHeader.remove();
      rightHeader.remove();
      right.remove();
    }
  });
  it("keeps separate SQL and Markdown editors, routes native tab drops and restores the group and draft after remount", async () => {
    const { right, active, move } = twoColumns();
    try {
      await openProjectFile("older.sql", "select 9");
      await openProjectFile("sales.sql", "select 40");
      await editSql("select 42");
      await openProjectFile("notes.md", "# Initial");
      await move(container, "notes.md", 1);
      expect(active(container)).toBe("sales.sql");
      expect(active(right)).toBe("notes.md");
      expect(editorValue()).toBe("select 42");
      const markdown = EditorView.findFromDOM(
        right.querySelector(".cm-editor")!,
      )!;
      await act(async () =>
        markdown.dispatch({
          changes: {
            from: 0,
            to: markdown.state.doc.length,
            insert: "# Draft",
          },
        }),
      );
      const sqlPath = editor().getAttribute("data-model-path");
      await move(right, "notes.md", 0);
      expect(active(container)).toBe("notes.md");
      expect(active(right)).toBeUndefined();
      expect(editorValue()).toBe("# Draft");
      await move(container, "notes.md", 1);
      await act(async () => root.unmount());
      root = createRoot(container);
      props = { ...props, fileToOpen: null };
      await renderPane();
      await readyEditor();
      expect(active(container)).toBe("sales.sql");
      expect(editor().getAttribute("data-model-path")).toBe(sqlPath);
      expect(editorValue()).toBe("select 42");
      expect(active(right)).toBe("notes.md");
      expect(
        EditorView.findFromDOM(
          right.querySelector(".cm-editor")!,
        )?.state.doc.toString(),
      ).toBe("# Draft");
      expect(
        document.querySelectorAll('[role=tab][title="notes.md"]'),
      ).toHaveLength(1);
    } finally {
      right.remove();
    }
  });
  it("shows loading, failure and retry in the secondary host when it is the only visible editor", async () => {
    const { right } = twoColumns();
    props.visible = false;
    props.columns = { ...props.columns!, focused: 1, visible: [false, true] };
    let reply!: (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    try {
      await renderPane();
      expect(right.textContent).toContain("Загружаем SQL-документы");
      expect(container.textContent).not.toContain("Загружаем");
      await act(async () =>
        reply(
          new Response(
            JSON.stringify({ error: "Документы временно недоступны" }),
            { status: 503 },
          ),
        ),
      );
      expect(right.textContent).toContain("Документы временно недоступны");
      const retry = [...right.querySelectorAll("button")].find(
        (button) => button.textContent === "Повторить загрузку SQL",
      );
      await act(async () => retry!.click());
      expect(right.querySelector('[aria-label="Test SQL editor"]')).toBeNull();
      const create = right.querySelector<HTMLButtonElement>(
        '[aria-label="Новый SQL-файл"]',
      )!;
      await act(async () => create.click());
      expect(
        container.querySelector('[aria-label="Test SQL editor"]'),
      ).toBeNull();
      expect(
        right.querySelector('[aria-label="Test SQL editor"]'),
      ).not.toBeNull();
    } finally {
      right.remove();
    }
  });
  it("routes an explicit sidebar placement to the chosen group while an ordinary open keeps the existing tab and SQL draft", async () => {
    const { right, active } = twoColumns();
    try {
      await openProjectFile("first.sql", "select 1");
      await openProjectFile("second.sql", "select 2");
      await editSql("select unsaved");
      props.fileTargetColumn = 1;
      await openProjectFile("second.sql", "select from_disk");
      expect(active(container)).toBe("first.sql");
      expect(active(right)).toBe("second.sql");
      expect(right.querySelector("textarea")?.value).toBe("select unsaved");
      props.fileTargetColumn = undefined;
      await act(async () =>
        container.querySelector<HTMLElement>("[role=tab]")!.focus(),
      );
      expect(props.columns?.focused).toBe(0);
      await openProjectFile("second.sql", "select new_disk_copy");
      expect(props.columns?.focused).toBe(1);
      expect(right.querySelector("textarea")?.value).toBe("select unsaved");
      expect(active(container)).toBe("first.sql");
      expect(
        document.querySelectorAll('[role=tab][title="second.sql"]'),
      ).toHaveLength(1);
      expect(document.querySelectorAll("#editor")).toHaveLength(1);
      expect(right.querySelector("#secondary-editor")).not.toBeNull();
    } finally {
      right.remove();
    }
  });
  it("uses the focused SQL group for agent context and new query requests, with one shared editor synchronization", async () => {
    const project = new ProjectSync();
    const { right, active, move } = twoColumns(project);
    try {
      props.sourceToOpen = {
        source: { ...source, sql: "select 1" },
        name: "left.sql",
      };
      await renderPane(project);
      await readyEditor();
      const left = project.context().editorDocumentId;
      expect(left).toBeTruthy();
      props.sourceToOpen = {
        source: { ...source, sql: "select 2" },
        name: "right.sql",
      };
      await renderPane(project);
      const second = project.context().editorDocumentId;
      expect(second).toBeTruthy();
      expect(second).not.toBe(left);
      await move(container, "right.sql", 1);
      expect(active(container)).toBe("left.sql");
      expect(active(right)).toBe("right.sql");
      expect(project.context().editorDocumentId).toBe(second);
      const leftEditor = editor();
      await act(async () => leftEditor.focus());
      await editSql("select left_draft");
      expect(project.context().editorDocumentId).toBe(left);
      const rightEditor = right.querySelector("textarea")!;
      await act(async () => {
        rightEditor.focus();
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(rightEditor, "select right_draft");
        rightEditor.dispatchEvent(new Event("input", { bubbles: true }));
      });
      expect(project.context().editorDocumentId).toBe(second);
      expect((leftEditor as HTMLTextAreaElement).value).toBe(
        "select left_draft",
      );
      await act(async () => {
        await project.prepare({ editorDocumentId: second });
      });
      const docs = await (await fetch("/api/editor-documents")).json();
      expect(docs.find((doc: { id: string }) => doc.id === second)?.sql).toBe(
        "select right_draft",
      );
      props.sourceToOpen = {
        source: { ...source, sql: "select 3" },
        name: "third.sql",
      };
      await renderPane(project);
      expect(active(right)).toBe("third.sql");
      expect(active(container)).toBe("left.sql");
    } finally {
      right.remove();
    }
  });
  it("reveals a project-search hit in its owning column and leaves the other SQL editor selected", async () => {
    const { right, active, move } = twoColumns();
    try {
      await openProjectFile("keep.sql", "select 1");
      await openProjectFile("search.md", "Find needle");
      await move(container, "search.md", 1);
      const markdown = EditorView.findFromDOM(
        right.querySelector(".cm-editor")!,
      )!;
      await act(async () => {
        markdown.dispatch({ changes: { from: 0, insert: "Draft: " } });
        editor().focus();
      });
      expect(props.columns?.focused).toBe(0);
      props.searchNavigation = {
        requestId: "secondary-match",
        target: {
          kind: "file",
          path: "search.md",
          revision: "disk-v1",
          match: {
            start: 5,
            end: 11,
            text: "needle",
            before: "Find ",
            after: "",
          },
        },
      };
      props.onSearchNavigationConsumed = vi.fn();
      await openProjectFile("search.md", "Find needle");
      const selection = markdown.state.selection.main;
      expect(markdown.state.sliceDoc(selection.from, selection.to)).toBe(
        "needle",
      );
      expect(markdown.hasFocus).toBe(true);
      expect(props.columns?.focused).toBe(1);
      expect(active(container)).toBe("keep.sql");
      expect(props.onSearchNavigationConsumed).toHaveBeenCalledExactlyOnceWith(
        "secondary-match",
      );
    } finally {
      right.remove();
    }
  });
  it.each(["sql", "md"])(
    "moves an open dirty %s file without losing its identity or draft",
    async (extension) => {
      let move: ProjectFileMover | null = null;
      props.onFileMoverChange = (handler) => {
        move = handler;
      };
      const from = `draft.${extension}`,
        to = `docs/draft.${extension}`;
      const writes: { path: string; content: string; baseRevision: string }[] =
        [];
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url, options) => {
              if (url === "/api/project/file/move") {
                expect(JSON.parse(String(options.body))).toEqual({
                  path: from,
                  directory: "docs",
                });
                return new Response(
                  JSON.stringify({
                    from,
                    path: to,
                    name: `draft.${extension}`,
                  }),
                );
              }
              if (
                url.startsWith("/api/project/file?") &&
                options.method === "PUT"
              ) {
                const body = JSON.parse(String(options.body));
                writes.push({
                  path: new URL(url, "http://localhost").searchParams.get(
                    "path",
                  )!,
                  ...body,
                });
                return new Response(
                  JSON.stringify({
                    ...projectFile(to, body.content),
                    revision: "disk-v2",
                  }),
                );
              }
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      await openProjectFile(from, "saved content");
      await editSql("my unsaved draft");
      const before = JSON.parse(
        localStorage.getItem("miracle:project-files:source-tab-test")!,
      )[0];
      expect(move).toBeTypeOf("function");
      await act(async () => {
        await move!({ path: from, directory: "docs" });
      });
      expect(editorValue()).toBe("my unsaved draft");
      const after = JSON.parse(
        localStorage.getItem("miracle:project-files:source-tab-test")!,
      )[0];
      expect(after).toMatchObject({
        id: before.id,
        path: to,
        content: "my unsaved draft",
        savedContent: "saved content",
        revision: "disk-v1",
      });
      expect(container.querySelector(`[role=tab][title="${to}"]`)).toBeTruthy();
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>(
            `[aria-label="${extension === "sql" ? "Сохранить SQL-файл" : "Сохранить файл"} (⌘S / Ctrl+S)"]`,
          )!
          .click(),
      );
      expect(writes).toEqual([
        { path: to, content: "my unsaved draft", baseRevision: "disk-v1" },
      ]);
    },
  );

  it.each([false, true])(
    "ignores old-path refresh replies after a file move (failure: %s)",
    async (failure) => {
      let move: ProjectFileMover | null = null;
      props.onFileMoverChange = (handler) => {
        move = handler;
      };
      let reply!: (response: Response) => void;
      const sync = new ProjectSync();
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url) => {
              if (url === "/api/project/file/move")
                return new Response(
                  JSON.stringify({
                    from: "draft.sql",
                    path: "docs/draft.sql",
                    name: "draft.sql",
                  }),
                );
              if (url.startsWith("/api/project/file?"))
                return new Promise<Response>((resolve) => {
                  reply = resolve;
                });
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      await openProjectFile("draft.sql", "select 1", sync);
      await act(async () =>
        sync.receiveWorkSnapshot({
          revision: 1,
          locks: [
            {
              target: { kind: "file", id: "draft.sql" },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        }),
      );
      await act(async () =>
        sync.receiveWorkSnapshot({ revision: 2, locks: [] }),
      );
      expect(reply).toBeTypeOf("function");
      await act(async () => {
        await move!({ path: "draft.sql", directory: "docs" });
      });
      await act(async () =>
        reply(
          failure
            ? new Response(JSON.stringify({ error: "old-path error" }), {
                status: 404,
              })
            : new Response(
                JSON.stringify(projectFile("draft.sql", "stale response")),
              ),
        ),
      );
      expect(editorValue()).toBe("select 1");
      expect(
        container.querySelector('[role=tab][title="docs/draft.sql"]'),
      ).toBeTruthy();
      expect(container.textContent).not.toContain("old-path error");
    },
  );
  it("blocks moves during a save and retains the path after a rejected move", async () => {
    let move: ProjectFileMover | null = null;
    props.onFileMoverChange = (handler) => {
      move = handler;
    };
    let finishSave!: (response: Response) => void;
    let moves = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (url, options) => {
            if (url === "/api/project/file/move") {
              moves++;
              return new Response(
                JSON.stringify({ error: "Destination exists" }),
                { status: 409 },
              );
            }
            if (
              url.startsWith("/api/project/file?") &&
              options.method === "PUT"
            )
              return new Promise<Response>((resolve) => {
                finishSave = resolve;
              });
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("draft.sql", "select 1");
    await editSql("select 2");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    await expect(
      move!({ path: "draft.sql", directory: "docs" }),
    ).rejects.toThrow(/Дождитесь/);
    expect(moves).toBe(0);
    await act(async () =>
      finishSave(
        new Response(JSON.stringify(projectFile("draft.sql", "select 2"))),
      ),
    );
    await act(async () => {
      await expect(
        move!({ path: "draft.sql", directory: "docs" }),
      ).rejects.toThrow("Destination exists");
    });
    expect(
      container.querySelector('[role=tab][title="draft.sql"]'),
    ).toBeTruthy();
    expect(editorValue()).toBe("select 2");
  });

  it.each(["sql", "txt", "md"])(
    "keeps %s edits typed while moving and prevents saves to the old path",
    async (extension) => {
      let move: ProjectFileMover | null = null;
      props.onFileMoverChange = (handler) => {
        move = handler;
      };
      let finishMove!: (response: Response) => void;
      const writes: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url, options) => {
              if (url === "/api/project/file/move")
                return new Promise<Response>((resolve) => {
                  finishMove = resolve;
                });
              if (
                url.startsWith("/api/project/file?") &&
                options.method === "PUT"
              )
                writes.push(url);
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      const from = `draft.${extension}`,
        path = `docs/draft.${extension}`;
      await openProjectFile(from, "select 1");
      let moving!: ReturnType<ProjectFileMover>;
      await act(async () => {
        moving = move!({ path: from, directory: "docs" });
      });
      await editSql("select latest draft");
      const save = container.querySelector<HTMLButtonElement>(
        `[aria-label="${extension === "sql" ? "Сохранить SQL-файл" : "Сохранить файл"} (⌘S / Ctrl+S)"]`,
      )!;
      expect(save.disabled).toBe(true);
      await act(async () => save.click());
      expect(writes).toEqual([]);
      await act(async () => {
        finishMove(
          new Response(
            JSON.stringify({
              from,
              path,
              name: `draft.${extension}`,
            }),
          ),
        );
        await moving;
      });
      expect(editorValue()).toBe("select latest draft");
      const stored = JSON.parse(
        localStorage.getItem("miracle:project-files:source-tab-test")!,
      )[0];
      expect(stored).toMatchObject({
        path,
        content: "select latest draft",
        savedContent: "select 1",
      });
    },
  );
  function projectDrafts(): ProjectFileDraft[] {
    return JSON.parse(
      localStorage.getItem("miracle:project-files:source-tab-test")!,
    );
  }

  it("rebinds open descendants when moving a folder and leaves sibling paths alone", async () => {
    let move!: ProjectFileMover;
    props.onFileMoverChange = (handler) => {
      if (handler) move = handler;
    };
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url) => {
          if (url === "/api/project/file/move")
            return Response.json({
              from: "reports",
              path: "archive/reports",
              name: "reports",
            });
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    await openProjectFile("reports/monthly/query.sql", "select 1");
    await editSql("select draft_sql");
    await openProjectFile("reports-old/query.sql", "select 2");
    await openProjectFile("reports/notes.md", "# Saved");
    await editSql("# Draft notes");
    const before = projectDrafts();
    await act(async () => {
      await move({ path: "reports", directory: "archive" });
    });
    expect(projectDrafts()).toMatchObject([
      {
        id: before[0].id,
        path: "archive/reports/monthly/query.sql",
        content: "select draft_sql",
      },
      { id: before[1].id, path: "reports-old/query.sql", content: "select 2" },
      {
        id: before[2].id,
        path: "archive/reports/notes.md",
        content: "# Draft notes",
      },
    ]);
    await act(async () => {
      expect(undo(markdownView()!)).toBe(true);
    });
    expect(editorValue()).toBe("# Saved");
  });

  it.each([
    ["sql", "md"],
    ["md", "sql"],
    ["sql", "txt"],
    ["txt", "sql"],
  ])(
    "keeps current text and identity when renaming from %s to %s",
    async (beforeExtension, afterExtension) => {
      let move!: ProjectFileMover;
      props.onFileMoverChange = (handler) => {
        if (handler) move = handler;
      };
      const from = `reports/query.${beforeExtension}`;
      const path = `reports/renamed.${afterExtension}`;
      vi.mocked(fetch).mockImplementation(
        editorApi(
          async (url) => {
            if (url === "/api/project/file/move")
              return Response.json({
                from,
                path,
                name: `renamed.${afterExtension}`,
              });
            return Response.json([]);
          },
          () => props.workspaceId,
        ),
      );
      await openProjectFile(from, "select 1");
      await editSql("select dirty");
      const originalModel = editor().dataset.modelPath;
      const [{ id }] = projectDrafts();
      await act(async () => {
        await move({
          path: from,
          directory: "reports",
          name: `renamed.${afterExtension}`,
        });
      });
      await readyEditor();
      expect(
        tabs()
          .filter((tab) => tab.title.startsWith("reports/"))
          .map((tab) => tab.title),
      ).toEqual([path]);
      expect(activeTab()).toBe(`renamed.${afterExtension}`);
      expect(editorValue()).toBe("select dirty");
      if (originalModel && afterExtension !== "md")
        expect(editor().dataset.modelPath).toBe(originalModel);
      expect(projectDrafts()).toMatchObject([
        { id, path, content: "select dirty", savedContent: "select 1" },
      ]);
      await editSql("select after_rename");
      expect(projectDrafts()[0].content).toBe("select after_rename");
    },
  );

  it.each([false, true])(
    "rejects an oversized text-to-SQL rename before moving the file (dirty: %s)",
    async (dirty) => {
      let move!: ProjectFileMover;
      props.onFileMoverChange = (handler) => {
        if (handler) move = handler;
      };
      const content = "-".repeat(1_000_001);
      const savedContent = dirty ? "saved content" : content;
      const requests: string[] = [];
      vi.mocked(fetch).mockImplementation(
        editorApi(
          async (url) => {
            requests.push(url);
            if (url === "/api/project/file/move")
              return Response.json({
                from: "large.txt",
                path: "large.sql",
                name: "large.sql",
              });
            return Response.json([]);
          },
          () => props.workspaceId,
        ),
      );
      await openProjectFile("large.txt", savedContent);
      if (dirty) await editSql(content);
      const [{ id }] = projectDrafts();
      await act(async () => {
        await expect(
          move({ path: "large.txt", directory: "", name: "large.sql" }),
        ).rejects.toThrow("1 000 000");
      });
      expect(requests).not.toContain("/api/project/file/move");
      expect(tabs().map((tab) => tab.title)).toEqual(["large.txt"]);
      expect(projectDrafts()).toMatchObject([
        { id, path: "large.txt", content, savedContent },
      ]);
      expect(editorValue()).toBe(content);
      expect(
        JSON.parse(
          localStorage.getItem("miracle:sql-recovery:source-tab-test")!,
        ),
      ).toEqual([]);
    },
  );

  it.each([
    ["txt", false],
    ["md", false],
    ["txt", true],
    ["md", true],
  ])(
    "locks only the %s draft while its text-to-SQL rename is pending (failure: %s)",
    async (extension, failure) => {
      let move!: ProjectFileMover;
      props.onFileMoverChange = (handler) => {
        if (handler) move = handler;
      };
      let finishMove!: (response: Response) => void;
      vi.mocked(fetch).mockImplementation(
        editorApi(
          async (url) => {
            if (url === "/api/project/file/move")
              return new Promise<Response>((resolve) => {
                finishMove = resolve;
              });
            return Response.json([]);
          },
          () => props.workspaceId,
        ),
      );
      const from = `draft.${extension}`;
      await openProjectFile("other.txt", "other draft");
      await openProjectFile(from, "select saved");
      await editSql("select draft");
      let moving!: ReturnType<ProjectFileMover>;
      await act(async () => {
        moving = move({ path: from, directory: "", name: "draft.sql" });
      });
      expect(
        markdownView()?.state.readOnly ??
          (editor() as HTMLTextAreaElement).readOnly,
      ).toBe(true);
      // A queued change callback must also respect the lock, before rebinding.
      await editSql("-".repeat(1_000_001));
      expect(projectDrafts().find((file) => file.path === from)?.content).toBe(
        "select draft",
      );
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[role=tab][title="other.txt"]')!
          .click();
      });
      expect((editor() as HTMLTextAreaElement).readOnly).toBe(false);
      await editSql("other updated draft");
      await act(async () => {
        finishMove(
          failure
            ? Response.json({ error: "Destination exists" }, { status: 409 })
            : Response.json({ from, path: "draft.sql", name: "draft.sql" }),
        );
        if (failure) await expect(moving).rejects.toThrow("Destination exists");
        else await moving;
      });
      const path = failure ? from : "draft.sql";
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>(`[role=tab][title="${path}"]`)!
          .click();
      });
      expect(
        markdownView()?.state.readOnly ??
          (editor() as HTMLTextAreaElement).readOnly,
      ).toBe(false);
      expect(editorValue()).toBe("select draft");
      expect(projectDrafts()).toMatchObject([
        { path: "other.txt", content: "other updated draft" },
        { path, content: "select draft" },
      ]);
      await editSql("select after rename");
      expect(projectDrafts()[1].content).toBe("select after rename");
    },
  );

  it("accepts a text-to-SQL rename at the SQL character limit", async () => {
    let move!: ProjectFileMover;
    props.onFileMoverChange = (handler) => {
      if (handler) move = handler;
    };
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url) => {
          if (url === "/api/project/file/move")
            return Response.json({
              from: "large.txt",
              path: "large.sql",
              name: "large.sql",
            });
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    const content = "-".repeat(1_000_000);
    await openProjectFile("large.txt", content);
    await act(async () => {
      await move({ path: "large.txt", directory: "", name: "large.sql" });
    });
    expect(tabs().map((tab) => tab.title)).toEqual(["large.sql"]);
    expect(projectDrafts()[0]).toMatchObject({ path: "large.sql", content });
    expect(editorValue()).toBe(content);
  });

  it.each(["sql", "txt"])(
    "restores Markdown undo after a rename through %s and intervening edits",
    async (extension) => {
      let move!: ProjectFileMover;
      props.onFileMoverChange = (handler) => {
        if (handler) move = handler;
      };
      vi.mocked(fetch).mockImplementation(
        editorApi(
          async (url, options) => {
            if (url === "/api/project/file/move") {
              const { path: from, name } = JSON.parse(String(options.body));
              return Response.json({ from, path: `reports/${name}`, name });
            }
            return Response.json([]);
          },
          () => props.workspaceId,
        ),
      );
      await openProjectFile("reports/notes.md", "# Saved");
      await editSql("# Markdown draft");
      await act(async () => {
        await move({
          path: "reports/notes.md",
          directory: "reports",
          name: `notes.${extension}`,
        });
      });
      await readyEditor();
      await editSql("# Edited in the other editor");
      await act(async () => {
        await move({
          path: `reports/notes.${extension}`,
          directory: "reports",
          name: "notes.md",
        });
      });
      expect(editorValue()).toBe("# Edited in the other editor");
      await act(async () => {
        expect(undo(markdownView()!)).toBe(true);
      });
      expect(editorValue()).toBe("# Markdown draft");
      await act(async () => {
        expect(undo(markdownView()!)).toBe(true);
      });
      expect(editorValue()).toBe("# Saved");
    },
  );

  it("retains deleted folder drafts on reload and opens a replacement as a distinct document", async () => {
    let remove: ProjectFileDeleter | null = null;
    props.onFileDeleterChange = (handler) => {
      remove = handler;
    };
    const requests: string[] = [];
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url, options) => {
          if (
            url === "/api/project/entry?path=reports&expectedKind=directory" &&
            options.method === "DELETE"
          )
            return Response.json({ path: "reports" });
          if (url.startsWith("/api/project/file?")) requests.push(url);
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    const path = "reports/query.sql";
    await openProjectFile("reports/docs/notes.md", "# Saved");
    await editSql("# Unsaved notes");
    await openProjectFile(path, "select 1");
    await editSql("select dirty");
    const before = projectDrafts();
    expect(remove).toBeTypeOf("function");
    await act(async () => {
      await remove!({ path: "reports", expectedKind: "directory" });
    });
    expect(projectDrafts()).toMatchObject([
      { id: before[0].id, deleted: true, content: "# Unsaved notes" },
      { id: before[1].id, deleted: true, content: "select dirty" },
    ]);
    expect(container.textContent).toContain("Скачать мой черновик");
    expect(container.textContent).not.toContain("Загрузить с диска");
    const save = container.querySelector<HTMLButtonElement>(
      '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
    )!;
    expect(save.disabled).toBe(true);
    await act(async () => save.click());
    await clickTab("notes.md (черновик)");
    expect(
      container.querySelector<HTMLButtonElement>(
        '[aria-label="Сохранить файл (⌘S / Ctrl+S)"]',
      )?.disabled,
    ).toBe(true);
    await act(async () =>
      markdownView()!.contentDOM.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      ),
    );
    await clickTab("query.sql (черновик)");
    expect(requests).toEqual([]);
    await act(async () => root.unmount());
    root = createRoot(container);
    props.fileToOpen = null;
    await render();
    expect(editorValue()).toBe("select dirty");
    expect(container.textContent).toContain("Скачать мой черновик");
    await openProjectFile(path, "select replacement");
    expect(editorValue()).toBe("select replacement");
    expect(projectDrafts()[2]).toMatchObject({
      path,
      content: "select replacement",
    });
    expect(projectDrafts()[2].id).not.toBe(before[1].id);
    expect(projectDrafts()[1]).toMatchObject({
      path,
      deleted: true,
      content: "select dirty",
    });
  });

  it("blocks a folder move for a locked descendant even when its tab is closed", async () => {
    let move!: ProjectFileMover;
    props.onFileMoverChange = (handler) => {
      if (handler) move = handler;
    };
    const sync = new ProjectSync();
    await openProjectFile("unrelated.sql", "select 1", sync);
    await act(async () =>
      sync.receiveWorkSnapshot({
        revision: 1,
        locks: [
          {
            target: { kind: "file", id: "reports/monthly/query.sql" },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      }),
    );
    await expect(
      move({ path: "reports", directory: "archive" }),
    ).rejects.toThrow(/Дождитесь/);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => url === "/api/project/file/move"),
    ).toBe(false);
  });

  it("ignores a pending reload after deleting the file it was reading", async () => {
    let remove!: ProjectFileDeleter;
    let finishReload!: (reply: Response) => void;
    const path = "reports/report.sql";
    props.onFileDeleterChange = (handler) => {
      if (handler) remove = handler;
    };
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url, options) => {
          if (
            url === "/api/project/entry?path=reports" &&
            options.method === "DELETE"
          )
            return Response.json({ path: "reports" });
          if (url.startsWith("/api/project/file?")) {
            if (options.method === "PUT")
              return Response.json({ error: "conflict" }, { status: 409 });
            return new Promise<Response>((done) => {
              finishReload = done;
            });
          }
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    await openProjectFile(path, "select saved");
    await editSql("select draft");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    const reload = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Загрузить с диска",
    );
    expect(reload).toBeDefined();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      await act(async () => reload!.click());
    } finally {
      confirm.mockRestore();
    }
    expect(finishReload).toBeTypeOf("function");
    await act(async () => {
      await remove({ path: "reports" });
    });
    await act(async () =>
      finishReload(Response.json(projectFile(path, "select stale"))),
    );
    expect(editorValue()).toBe("select draft");
    expect(projectDrafts()[0]).toMatchObject({
      content: "select draft",
      deleted: true,
    });
  });

  it("blocks folder deletion while restoring a query run for an open descendant", async () => {
    let remove!: ProjectFileDeleter;
    props.onFileDeleterChange = (handler) => {
      if (handler) remove = handler;
    };
    const file = {
      ...projectFile("reports/report.sql", "select saved"),
      id: "report-editor",
      savedContent: "select saved",
    };
    localStorage.setItem(
      "miracle:project-files:source-tab-test",
      JSON.stringify([file]),
    );
    localStorage.setItem(
      "miracle:sql-recovery:source-tab-test",
      JSON.stringify([
        {
          id: file.id,
          name: file.name,
          sql: file.content,
          connectionId: "trino",
          runId: "running-report",
        },
      ]),
    );
    vi.mocked(fetch).mockImplementation(
      editorApi(
        async (url) => {
          if (url === "/api/query-runs/running-report")
            return new Promise<Response>(() => {});
          return Response.json([]);
        },
        () => props.workspaceId,
      ),
    );
    await render();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => url === "/api/query-runs/running-report"),
    ).toBe(true);
    await expect(remove({ path: "reports" })).rejects.toThrow(/Дождитесь/);
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([url]) => url === "/api/project/entry?path=reports"),
    ).toBe(false);
  });

  it("opens a saved Markdown search hit in the existing dirty tab and reanchors its selection", async () => {
    const saved = "# Notes\n\nA needle in saved text.\n";
    const path = "docs/search.md";
    await openProjectFile(path, saved);
    const start = saved.indexOf("needle");
    await act(async () =>
      markdownView()!.dispatch({
        changes: { from: 0, insert: "Draft prefix\n" },
      }),
    );
    const dirty = editorValue();
    props.searchNavigation = {
      requestId: "markdown-hit",
      target: {
        kind: "file",
        path,
        revision: "disk-v1",
        match: {
          start,
          end: start + 6,
          text: "needle",
          before: saved.slice(0, start),
          after: saved.slice(start + 6),
        },
      },
    };
    props.onSearchNavigationConsumed = vi.fn();
    await openProjectFile(path, saved);
    // Let CodeMirror's scheduled DOM measurement run before unmounting.
    await act(async () => {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    });
    expect(editorValue()).toBe(dirty);
    expect(tabs()).toHaveLength(1);
    expect(markdownView()!.state.selection.main.from).toBe(
      dirty.indexOf("needle"),
    );
    expect(markdownView()!.state.selection.main.to).toBe(
      dirty.indexOf("needle") + 6,
    );
    expect(props.onSearchNavigationConsumed).toHaveBeenCalledWith(
      "markdown-hit",
    );
    expect(props.onNotify).not.toHaveBeenCalled();
  });

  it("publishes exactly the open tab strip with file paths and live rename/close updates", async () => {
    seed("draft.sql");
    const sync = new ProjectSync();
    await openProjectFile("docs/notes.md", "# Notes", sync);
    await openProjectFile("sql/report.sql", "select report", sync);
    expect(sync.context()).toEqual({});
    expect(sync.editorTabs().map(({ name }) => name)).toEqual(
      tabs().map((tab) => tab.textContent),
    );
    expect(sync.editorTabs()).toEqual([
      { id: "existing", name: "draft.sql" },
      { id: "other", name: "other.sql" },
      { id: expect.any(String), name: "report.sql", path: "sql/report.sql" },
      { id: expect.any(String), name: "notes.md", path: "docs/notes.md" },
    ]);
    const documents = await (await fetch("/api/editor-documents")).json();
    const current = documents.find(
      (doc: { id: string }) => doc.id === "existing",
    );
    await act(async () =>
      sync.emit({
        id: 1,
        type: "editor.updated",
        data: {
          ...current,
          name: "renamed.sql",
          revision: current.revision + 1,
        },
      }),
    );
    expect(sync.editorTabs()[0].name).toBe("renamed.sql");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Закрыть вкладку notes.md"]',
        )!
        .click(),
    );
    expect(sync.editorTabs().map(({ name }) => name)).toEqual(
      tabs().map((tab) => tab.textContent),
    );
    expect(sync.editorTabs().some((tab) => tab.path === "docs/notes.md")).toBe(
      false,
    );
  });

  it("keeps a managed SQL file in recovery until its configured interval and stops the timer in manual mode", async () => {
    await renderPane();
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Новый SQL-файл"]')!.click());
    await readyEditor();
    const writes = () => vi.mocked(fetch).mock.calls.filter(([url, opts]) => String(url).startsWith("/api/editor-documents/") && opts?.method === "PATCH");
    vi.useFakeTimers();
    try {
      await editSql("select 123");
      await act(async () => vi.advanceTimersByTimeAsync(9_999));
      expect(writes()).toHaveLength(0);
      expect(container.querySelector('.query-tab .unsaved-dot')).toBeTruthy();
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(writes()).toHaveLength(1);
      expect(JSON.parse(String(writes()[0][1]?.body)).sql).toBe("select 123");
      expect(container.querySelector('.query-tab .unsaved-dot')).toBeNull();
      await editSql("select 456");
      await act(async () => { saveAutosaveInterval("files", null); });
      await act(async () => vi.advanceTimersByTimeAsync(15_000));
      expect(writes()).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });

  it("retries only the failed managed query while another file stays dirty in manual mode", async () => {
    saveAutosaveInterval("files", null);
    await renderPane();
    const add = () => container.querySelector<HTMLButtonElement>('[aria-label="Новый SQL-файл"]')!.click();
    await act(async () => add());
    await readyEditor();
    await editSql("other file draft");
    await act(async () => add());
    await readyEditor();
    await editSql("failed file draft");
    const backend = vi.mocked(fetch).getMockImplementation()!;
    const writes: string[] = [];
    vi.mocked(fetch).mockImplementation(async (url, opts) => {
      if (opts?.method === "PATCH") {
        writes.push(JSON.parse(String(opts.body)).sql);
        if (writes.length === 1) return Response.json({ error: "Disk full" }, { status: 500 });
      }
      return backend(url, opts);
    });
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]')!.click());
    const retry = [...container.querySelectorAll("button")].find(button => button.textContent === "Повторить сохранение");
    expect(retry).toBeTruthy();
    await act(async () => retry!.click());
    expect(writes).toEqual(["failed file draft", "failed file draft"]);
  });

  it("prepares the latest editable file for an agent when an autosave is already in flight", async () => {
    const sync = new ProjectSync();
    const path = "notes/long.md";
    const first = Promise.withResolvers<void>();
    const contents: string[] = [];
    vi.stubGlobal("fetch", vi.fn(editorApi(async (url, options) => {
      if (!url.startsWith("/api/project/file?") || options.method !== "PUT") return new Response("[]");
      const body = JSON.parse(String(options.body));
      contents.push(body.content);
      if (contents.length === 1) await first.promise;
      return Response.json({ ...projectFile(path, body.content), revision: "disk-v" + (contents.length + 1) });
    }, () => props.workspaceId)));
    await openProjectFile(path, "old", sync);
    vi.useFakeTimers();
    try {
      await act(async () => { saveAutosaveInterval("files", 1000); });
      await editSql("first edit");
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(contents).toEqual(["first edit"]);
      await editSql("last edit");
      await act(async () => {
        const ready = sync.prepare({ filePaths: [path] });
        first.resolve();
        await expect(ready).resolves.toMatchObject({ filePaths: [path] });
      });
      expect(contents).toEqual(["first edit", "last edit"]);
    } finally { first.resolve(); vi.useRealTimers(); }
  });

  it("autosaves inactive Markdown and SQL files once and keeps a conflicting draft for manual resolution", async () => {
    const writes: { path: string; content: string; baseRevision: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(editorApi(async (url, options) => {
      if (!url.startsWith("/api/project/file?") || options.method !== "PUT") return new Response("[]");
      const path = new URL(url, "http://localhost").searchParams.get("path")!;
      const body = JSON.parse(String(options.body));
      writes.push({ path, content: body.content, baseRevision: body.baseRevision });
      return path.endsWith(".md")
        ? new Response(JSON.stringify({ error: "Revision conflict" }), { status: 409 })
        : new Response(JSON.stringify({ ...projectFile(path, body.content), revision: "disk-v2" }));
    }, () => props.workspaceId)));
    await openProjectFile("notes/a.md", "old");
    await editSql("local markdown");
    await openProjectFile("notes/b.sql", "select 1");
    await editSql("select 2");
    vi.useFakeTimers();
    try {
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(writes).toEqual([]);
      await act(async () => { saveAutosaveInterval("files", 1000); });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(writes).toEqual([
        { path: "notes/a.md", baseRevision: "disk-v1", content: "local markdown" },
        { path: "notes/b.sql", baseRevision: "disk-v1", content: "select 2" },
      ]);
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(writes).toHaveLength(2);
      expect(projectDrafts().find(file => file.path === "notes/a.md")).toMatchObject({ content: "local markdown", savedContent: "old" });
    } finally { vi.useRealTimers(); }
  });

  it.each([
    { fail: false, extension: "sql" },
    { fail: true, extension: "sql" },
    { fail: false, extension: "md" },
  ])(
    "flushes only explicitly referenced dirty native files before agent context ($extension / $fail)",
    async ({ fail, extension }) => {
      const writes: { path: string; content: string }[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url, options) => {
              if (
                url.startsWith("/api/project/file?") &&
                options.method === "PUT"
              ) {
                const path = new URL(url, "http://localhost").searchParams.get(
                  "path",
                )!;
                const body = JSON.parse(String(options.body));
                writes.push({ path, content: body.content });
                return fail
                  ? new Response(
                      JSON.stringify({ error: "Revision conflict" }),
                      { status: 409 },
                    )
                  : new Response(
                      JSON.stringify({
                        ...projectFile(path, body.content),
                        revision: "disk-v2",
                      }),
                    );
              }
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      const sync = new ProjectSync();
      await openProjectFile("sql/unrelated.sql", "select original", sync);
      await editSql("select unrelated draft");
      const chosen = `sql/chosen.${extension}`;
      await openProjectFile(chosen, "select original", sync);
      await editSql("select latest chosen draft");
      await act(async () => {
        const pending = sync.prepare({ filePaths: [chosen] });
        if (fail) await expect(pending).rejects.toThrow(/сохранить/i);
        else
          await expect(pending).resolves.toMatchObject({ filePaths: [chosen] });
      });
      expect(writes).toEqual([
        { path: chosen, content: "select latest chosen draft" },
      ]);
      if (fail)
        expect(container.textContent).toContain("Файл изменён на диске");
    },
  );
  it.each([false, true])(
    "refreshes native agent file edits after release without losing a dirty draft (%s)",
    async (dirty) => {
      const sync = new ProjectSync();
      const path = "docs/notes.md";
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url) => {
              if (url.startsWith("/api/project/file?"))
                return new Response(
                  JSON.stringify({
                    ...projectFile(path, "# Agent version"),
                    revision: "disk-v2",
                  }),
                );
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      await openProjectFile(path, "# Original", sync);
      if (dirty) await editSql("# My draft");
      await act(async () =>
        sync.receiveWorkSnapshot({
          revision: 1,
          locks: [
            {
              target: { kind: "file", id: path },
              turnId: "turn",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        }),
      );
      expect(markdownView()?.contentDOM.getAttribute("contenteditable")).toBe(
        "false",
      );
      await act(async () =>
        sync.receiveWorkSnapshot({ revision: 2, locks: [] }),
      );
      expect(editorValue()).toBe(dirty ? "# My draft" : "# Agent version");
      if (dirty)
        expect(container.textContent).toContain("Ваш черновик сохранён");
    },
  );
  it.each(["before", "after"])(
    "refreshes restored Markdown once when the event stream opens %s the file subscription",
    async (timing) => {
      await openProjectFile("clean.md", "# Old");
      await openProjectFile("draft.md", "# Old");
      await editSql("# My draft");
      await act(async () => root.unmount());
      root = createRoot(container);
      props.fileToOpen = null;

      const reads: string[] = [];
      const updated = "# Fresh\n\n| Result |\n| --- |\n| 42 |";
      const backend = vi.mocked(fetch).getMockImplementation()!;
      vi.mocked(fetch).mockImplementation(async (url, options) => {
        if (String(url).startsWith("/api/project/file?")) {
          const path = new URL(String(url), "http://localhost").searchParams.get("path")!;
          reads.push(path);
          return Response.json({ ...projectFile(path, updated), revision: "disk-v2" });
        }
        return backend(url, options);
      });
      const sync = new ProjectSync();
      if (timing === "before") sync.rehydrate();
      await renderPane(sync);
      await readyEditor();
      if (timing === "after") await act(async () => sync.rehydrate());

      expect(editorValue()).toBe("# My draft");
      await clickTab("clean.md");
      expect(editorValue()).toBe(updated);
      expect(reads.sort()).toEqual(["clean.md", "draft.md"]);
      expect(projectDrafts().find((file) => file.path === "draft.md")).toMatchObject({
        content: "# My draft", savedContent: "# Old", revision: "disk-v1",
      });
    },
  );

  it.each(["clean", "dirty", "removed"])(
    "refreshes native files after a Git branch switch and preserves %s drafts",
    async (state) => {
      const sync = new ProjectSync();
      const path = "sql/branch.sql";
      const gitStateChanged =
        vi.fn<NonNullable<typeof props.onGitEditorStateChange>>();
      props.onGitEditorStateChange = gitStateChanged;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          editorApi(
            async (url) => {
              if (url.startsWith("/api/project/file?"))
                return state === "removed"
                  ? new Response(JSON.stringify({ error: "Файл не найден" }), {
                      status: 404,
                    })
                  : new Response(
                      JSON.stringify({
                        ...projectFile(path, "select new_branch"),
                        revision: "disk-v2",
                      }),
                    );
              return new Response("[]");
            },
            () => props.workspaceId,
          ),
        ),
      );
      await openProjectFile(path, "select original", sync);
      const cleanGitState = gitStateChanged.mock.lastCall![0]!;
      expect(cleanGitState.hasUnsavedFiles).toBe(false);
      if (state === "dirty") await editSql("select my_draft");
      expect(gitStateChanged.mock.lastCall![0]!.hasUnsavedFiles).toBe(
        state === "dirty",
      );
      // The project-level button retains this callback across editor renders.
      // Its final guard must still see edits made after the callback was captured.
      if (state === "dirty")
        await expect(cleanGitState.onBeforeMutation()).rejects.toThrow(
          "Сначала сохраните",
        );
      else
        await expect(cleanGitState.onBeforeMutation()).resolves.toBeUndefined();
      if (state === "clean") await act(() => cleanGitState.onBranchChanged());
      else
        await act(async () =>
          sync.emit({
            id: 10,
            type: "git.changed",
            data: { action: "switch" },
          }),
        );
      expect(editorValue()).toBe(
        state === "clean"
          ? "select new_branch"
          : state === "dirty"
            ? "select my_draft"
            : "select original",
      );
      if (state === "dirty")
        expect(container.textContent).toContain("Ваш черновик сохранён");
      if (state === "removed")
        expect(container.textContent).toContain("Файл не найден");
    },
  );
  it("refreshes an agent native edit after a pre-lock file save reply arrives late", async () => {
    const sync = new ProjectSync();
    const path = "docs/notes.md";
    let finishSave!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (url, options) => {
            if (url.startsWith("/api/project/file?")) {
              if (options.method === "PUT")
                return new Promise<Response>((done) => {
                  finishSave = done;
                });
              return new Response(
                JSON.stringify({
                  ...projectFile(path, "# Agent final"),
                  revision: "disk-v3",
                }),
              );
            }
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile(path, "# Original", sync);
    await editSql("# User save");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    await act(async () =>
      sync.receiveWorkSnapshot({
        revision: 1,
        locks: [
          {
            target: { kind: "file", id: path },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      }),
    );
    await act(async () => sync.receiveWorkSnapshot({ revision: 2, locks: [] }));
    await act(async () =>
      finishSave(
        new Response(
          JSON.stringify({
            ...projectFile(path, "# User save"),
            revision: "disk-v2",
          }),
        ),
      ),
    );
    expect(editorValue()).toBe("# Agent final");
  });
  it("opens text files without SQL actions or stale SQL agent targets and preserves dirty drafts on reopen", async () => {
    const sync = new ProjectSync();
    await openProjectFile("docs/notes.md", "# Notes", sync);
    expect(activeTab()).toBe("notes.md");
    expect(editorValue()).toBe("# Notes");
    expect(container.querySelector(".md-preview-h1")?.textContent).toBe(
      "Notes",
    );
    expect(
      container.querySelector('[aria-label="Test SQL editor"]'),
    ).toBeNull();
    expect(container.querySelector(".run-button")).toBeNull();
    expect(sync.context().editorDocumentId).toBeUndefined();
    await editSql("# My unsaved notes");
    await openProjectFile("docs/notes.md", "# External edit", sync);
    expect(editorValue()).toBe("# My unsaved notes");
    expect(tabs().filter((t) => t.textContent === "notes.md")).toHaveLength(1);
    const docs = await (await fetch("/api/editor-documents")).json();
    expect(
      docs.some(
        (d: { sql: string }) =>
          d.sql.includes("Notes") || d.sql.includes("notes"),
      ),
    ).toBe(false);
  });
  it("writes SQL project files to disk without creating a saved query", async () => {
    let saved: Record<string, unknown> | undefined;
    let queryWrites = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (path, options) => {
            if (
              path === "/api/project/file?path=sql%2Freport.sql" &&
              options.method === "PUT"
            ) {
              saved = JSON.parse(options.body as string);
              return new Response(
                JSON.stringify({
                  ...projectFile("sql/report.sql", saved!.content as string),
                  revision: "disk-v2",
                }),
              );
            }
            if (path.startsWith("/api/queries") && options.method)
              queryWrites++;
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("sql/report.sql", "select 1");
    expect(container.querySelector(".run-button")).not.toBeNull();
    await editSql("select 2");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(saved).toEqual({ content: "select 2", baseRevision: "disk-v1" });
    expect(queryWrites).toBe(0);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("retains text edits after a disk revision conflict", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (path, options) => {
            if (
              path.startsWith("/api/project/file?") &&
              options.method === "PUT"
            ) {
              return new Response(
                JSON.stringify({
                  error: {
                    code: "FILE_REVISION_CONFLICT",
                    message: "Файл изменён на диске",
                  },
                }),
                { status: 409 },
              );
            }
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("notes.md", "before");
    await editSql("my edits");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(editorValue()).toBe("my edits");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "диске",
    );
    expect(
      localStorage.getItem("miracle:project-files:source-tab-test"),
    ).toContain("my edits");
  });
  it("refreshes a clean SQL file on reopen while keeping one tab bound to the new revision", async () => {
    let saved: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (path, options) => {
            if (
              path.startsWith("/api/project/file?") &&
              options.method === "PUT"
            ) {
              saved = JSON.parse(options.body as string);
              return new Response(
                JSON.stringify({
                  ...projectFile("query.sql", saved!.content as string),
                  revision: "disk-v3",
                }),
              );
            }
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("query.sql", "select 1");
    props = {
      ...props,
      fileToOpen: {
        ...projectFile("query.sql", "select 2"),
        revision: "disk-v2",
      },
    };
    await act(async () => root.render(createElement(SqlWorkspace, props)));
    expect(editorValue()).toBe("select 2");
    expect(tabs().filter((t) => t.textContent === "query.sql")).toHaveLength(1);
    await editSql("select 3");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(saved).toEqual({ content: "select 3", baseRevision: "disk-v2" });
  });
  it("keeps edits made during a file save and advances only the disk revision", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (path, options) => {
            if (
              path.startsWith("/api/project/file?") &&
              options.method === "PUT"
            ) {
              const body = JSON.parse(options.body as string);
              writes.push(body);
              if (writes.length === 1) await pending;
              return new Response(
                JSON.stringify({
                  ...projectFile("notes.md", body.content),
                  revision: `disk-v${writes.length + 1}`,
                }),
              );
            }
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("notes.md", "old");
    await editSql("first save");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    await editSql("newer draft");
    await act(async () => release());
    expect(editorValue()).toBe("newer draft");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(writes).toEqual([
      { content: "first save", baseRevision: "disk-v1" },
      { content: "newer draft", baseRevision: "disk-v2" },
    ]);
  });
  it.each([false, true])(
    "reconciles native SQL closed in another window and after remount (disk draft %s)",
    async (dirty) => {
      const sync = new ProjectSync();
      await openProjectFile("standalone.sql", "select 1", sync);
      if (dirty) await editSql("select unsaved");
      await act(async () => {
        await sync.prepare();
      });
      const stale = projectDrafts();
      const [editor] = await (await fetch("/api/editor-documents")).json();
      const closed = await fetch("/api/editor-documents/" + editor.id, {
        method: "DELETE",
        body: JSON.stringify({ baseRevision: editor.revision }),
      });
      expect(closed.ok).toBe(true);
      await act(async () =>
        sync.emit({
          id: 2,
          type: "editor.deleted",
          entityId: editor.id,
          data: { id: editor.id },
        }),
      );
      expect(tabs()).toHaveLength(dirty ? 1 : 0);
      expect(projectDrafts()).toHaveLength(dirty ? 1 : 0);
      if (dirty) {
        expect(editorValue()).toBe("select unsaved");
        expect(projectDrafts()[0].id).not.toBe(editor.id);
      }
      await act(async () => root.unmount());
      // A disconnected window may retain only its original disk backup.
      localStorage.setItem(
        "miracle:project-files:source-tab-test",
        JSON.stringify(stale),
      );
      localStorage.setItem("miracle:sql-recovery:source-tab-test", "[]");
      props.fileToOpen = null;
      root = createRoot(container);
      await renderPane();
      expect(tabs()).toHaveLength(dirty ? 1 : 0);
      expect(projectDrafts()).toHaveLength(dirty ? 1 : 0);
      if (dirty) {
        expect(editorValue()).toBe("select unsaved");
        expect(projectDrafts()[0].id).not.toBe(editor.id);
      }
    },
  );

  it("restores a SQL disk binding and dirty draft across a workspace remount", async () => {
    let saved: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        editorApi(
          async (path, options) => {
            if (
              path.startsWith("/api/project/file?") &&
              options.method === "PUT"
            ) {
              saved = JSON.parse(options.body as string);
              return new Response(
                JSON.stringify({
                  ...projectFile("query.sql", saved!.content as string),
                  revision: "disk-v2",
                }),
              );
            }
            return new Response("[]");
          },
          () => props.workspaceId,
        ),
      ),
    );
    await openProjectFile("query.sql", "select 1");
    await editSql("select my_draft");
    await act(async () => root.unmount());
    root = createRoot(container);
    props = { ...props, fileToOpen: null };
    await act(async () => root.render(createElement(SqlWorkspace, props)));
    await readyEditor();
    expect(activeTab()).toBe("query.sql");
    expect(editorValue()).toBe("select my_draft");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    expect(saved).toEqual({
      content: "select my_draft",
      baseRevision: "disk-v1",
    });
  });
  it("persists the editor draft before publishing its saved query", async () => {
    let editorSqlAtQuerySave: string | undefined;
    const backend = editorApi(
      async (path, options) => {
        if (path === "/api/queries" && options.method === "POST") {
          const docs = await (await backend("/api/editor-documents")).json();
          editorSqlAtQuerySave = docs.find(
            (d: { id: string }) => d.id === "existing",
          )?.sql;
          return new Response(
            JSON.stringify({
              ...JSON.parse(options.body as string),
              id: "saved",
              revision: 1,
            }),
          );
        }
        return new Response("[]");
      },
      () => props.workspaceId,
    );
    vi.stubGlobal("fetch", vi.fn(backend));
    seed("draft.sql");
    await render();
    await clickTab("draft.sql");
    await editSql("select freshly_typed_sql");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    await act(async () =>
      document
        .querySelector('[role="dialog"] form')!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(editorSqlAtQuerySave).toBe("select freshly_typed_sql");
    expect(props.onQueriesChanged).toHaveBeenCalledOnce();
  });
  it("keeps a successful query association when its response arrives under an agent claim", async () => {
    const sync = new ProjectSync();
    let complete!: () => void;
    const backend = editorApi(
      async (path, options) => {
        if (path === "/api/queries" && options.method === "POST") {
          const saved = {
            ...JSON.parse(options.body as string),
            id: "saved-query",
            revision: 1,
          };
          return new Promise<Response>((resolve) => {
            complete = () => resolve(new Response(JSON.stringify(saved)));
          });
        }
        return new Response("[]");
      },
      () => props.workspaceId,
    );
    vi.stubGlobal("fetch", vi.fn(backend));
    seed("draft.sql");
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: sync },
          createElement(SqlWorkspace, props),
        ),
      ),
    );
    await readyEditor();
    await clickTab("draft.sql");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    await act(async () =>
      document
        .querySelector('[role="dialog"] form')!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    await act(async () =>
      sync.receiveWorkSnapshot({
        revision: 1,
        locks: [
          {
            target: { kind: "editor", id: "existing" },
            turnId: "turn",
            chatId: "chat",
            startedAt: "now",
          },
        ],
      }),
    );
    const docs = await (await backend("/api/editor-documents")).json();
    const current = docs.find((doc: { id: string }) => doc.id === "existing");
    const changed = await backend("/api/editor-documents/existing", {
      method: "PATCH",
      body: JSON.stringify({
        baseRevision: current.revision,
        name: "agent.sql",
        sql: "select agent_sql",
      }),
    });
    await act(async () =>
      sync.emit({ id: 2, type: "editor.updated", data: await changed.json() }),
    );
    await act(async () => complete());
    const recovery = JSON.parse(
      localStorage.getItem("miracle:sql-recovery:source-tab-test") || "[]",
    );
    expect(
      recovery.find((doc: { id: string }) => doc.id === "existing"),
    ).toMatchObject({
      queryId: "saved-query",
      revision: 1,
      name: "agent.sql",
      sql: "select agent_sql",
    });
    await act(async () => sync.receiveWorkSnapshot({ revision: 3, locks: [] }));
    const saved = await (await backend("/api/editor-documents")).json();
    expect(
      saved.find((doc: { id: string }) => doc.id === "existing"),
    ).toMatchObject({
      queryId: "saved-query",
      queryRevision: 1,
      name: "agent.sql",
      sql: "select agent_sql",
    });
  });
  it("saves the latest synchronized revision of the original tab after a pending flush", async () => {
    const sync = new ProjectSync();
    let releaseFlush!: () => void;
    const pendingFlush = new Promise<void>((resolve) => {
      releaseFlush = resolve;
    });
    let savedQuery: { path: string; body: Record<string, unknown> } | undefined;
    const backend = editorApi(
      async (path, options) => {
        if (path.startsWith("/api/queries/") && options.method === "PATCH") {
          const body = JSON.parse(options.body as string);
          savedQuery = { path, body };
          return new Response(
            JSON.stringify({ ...body, id: "saved-query", revision: 3 }),
          );
        }
        return new Response("[]");
      },
      () => props.workspaceId,
    );
    let holdFlush = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, options: RequestInit = {}) => {
        const response = await backend(path, options);
        if (
          holdFlush &&
          path === "/api/editor-documents/existing" &&
          options.method === "PATCH"
        ) {
          holdFlush = false;
          const saved = await response.clone().json();
          sync.emit({ id: 1, type: "editor.updated", data: saved });
          const changed = await backend(path, {
            method: "PATCH",
            body: JSON.stringify({
              baseRevision: saved.revision,
              sql: "select agent_update",
              queryRevision: 2,
            }),
          });
          sync.emit({
            id: 2,
            type: "editor.updated",
            data: await changed.json(),
          });
          await pendingFlush;
        }
        return response;
      }),
    );
    seed("draft.sql", { queryId: "saved-query", revision: 1 });
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: sync },
          createElement(SqlWorkspace, props),
        ),
      ),
    );
    await clickTab("draft.sql");
    await editSql("select local_edit");
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Сохранить SQL-файл (⌘S / Ctrl+S)"]',
        )!
        .click(),
    );
    holdFlush = true;
    await act(async () =>
      document
        .querySelector('[role="dialog"] form')!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(editorValue()).toBe("select agent_update");
    expect(savedQuery).toBeUndefined();
    await clickTab("other.sql");
    await act(async () => releaseFlush());
    expect(savedQuery).toMatchObject({
      path: "/api/queries/saved-query",
      body: { sql: "select agent_update", baseRevision: 2 },
    });
    expect(activeTab()).toBe("other.sql");
    expect(editorValue()).toBe("select 2");
    expect(props.onQueriesChanged).toHaveBeenCalledOnce();
  });
  async function openContextDialog() {
    const trigger = container.querySelector<HTMLButtonElement>(
      '[aria-label="Действия SQL"]',
    );
    expect(trigger).not.toBeNull();
    await act(async () =>
      trigger!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((entry) => entry.textContent?.trim() === "Контекст запроса");
    expect(item).toBeDefined();
    await act(async () => item!.click());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Контекст запроса",
    );
  }
  async function closeContextDialog() {
    const done = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((button) => button.textContent?.trim() === "Готово");
    expect(done).toBeDefined();
    await act(async () => done!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  }
  function context(label: string) {
    return document.querySelector<HTMLInputElement>(
      `[role="dialog"] [aria-label="${label}"]`,
    )?.value;
  }
  async function clickTab(name: string) {
    await readyEditor();
    const tab = tabs().find((tab) => tab.textContent === name);
    expect(tab, `tab ${name}`).toBeDefined();
    await act(async () => tab!.click());
  }
  async function editSql(value: string) {
    await act(async () => {
      const markdown = markdownView();
      if (markdown) {
        markdown.dispatch({
          changes: { from: 0, to: markdown.state.doc.length, insert: value },
        });
      } else {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(editor(), value);
        editor().dispatchEvent(new Event("input", { bubbles: true }));
      }
    });
  }
  function seed(name: string, saved?: { queryId: string; revision: number }) {
    localStorage.setItem(
      storage,
      JSON.stringify([
        {
          id: "existing",
          name,
          sql: "select unsaved_draft",
          connectionId: "clickhouse",
          database: "private_draft",
          ...saved,
        },
        {
          id: "other",
          name: "other.sql",
          sql: "select 2",
          connectionId: "trino",
        },
      ]),
    );
    localStorage.setItem(`${storage}:active`, "other");
  }

  it("opens a new SQL file on request and offers a source action when no connections exist", async () => {
    props.connections = [];
    props.activeConnectionId = "";
    await render();
    expect(editorValue()).toBe("");
    expect(tabs()).toHaveLength(1);
    expect(container.textContent).toContain("Подключите первый источник");
    const connect = [...container.querySelectorAll("button")].find((button) =>
      button.textContent?.includes("Подключить источник"),
    );
    expect(connect).toBeDefined();
    await act(async () => connect!.click());
    expect(props.onOpenConnections).toHaveBeenCalledOnce();
    expect(
      vi
        .mocked(fetch)
        .mock.calls.every(
          ([path, options]) =>
            String(path).startsWith("/api/editor-documents") ||
            (["/api/project/git", "/api/project/git/summary"].includes(String(path)) &&
              (options?.method ?? "GET") === "GET"),
        ),
    ).toBe(true);
    const add = container.querySelector<HTMLButtonElement>(
      '[aria-label="Новый SQL-файл"]',
    );
    expect(add).toBeTruthy();
  });

  it("recovers SQL edits after reopening and does not import another workspace's drafts", async () => {
    seed("draft.sql");
    await render();
    await clickTab("draft.sql");
    await editSql("select preserved_local_edit");
    await act(async () => new Promise((resolve) => setTimeout(resolve, 300)));
    await act(async () => root.unmount());
    root = createRoot(container);
    await render();
    expect(editorValue()).toBe("select preserved_local_edit");
    await act(async () => root.unmount());
    root = createRoot(container);
    props.workspaceId = "different-workspace";
    await renderPane();
    expect(editor()).toBeNull();
    expect(tabs()).toHaveLength(0);
    expect(
      localStorage.getItem("miracle:sql-recovery:source-tab-test"),
    ).toContain("select preserved_local_edit");
  });

  it("reopens the same saved copy when another window restores the same SQL draft", async () => {
    const recovery = `miracle:sql-recovery:${props.workspaceId}`;
    const draft = {
      id: crypto.randomUUID(),
      name: "query_1.sql",
      sql: "select recovered_text",
      connectionId: "trino",
      documentRevision: 2,
    };
    async function openRecoveredWindow() {
      localStorage.setItem(recovery, JSON.stringify([draft]));
      localStorage.setItem(`${recovery}:active`, draft.id);
      const sync = new ProjectSync();
      await renderPane(sync);
      await readyEditor();
      expect(editorValue()).toBe(draft.sql);
      await act(async () => {
        await sync.prepare();
      });
      return sync.context().editorDocumentId;
    }

    const first = await openRecoveredWindow();
    expect(first).toBeTruthy();
    await act(async () => root.unmount());
    root = createRoot(container);
    const reopened = await openRecoveredWindow();
    expect(tabs()).toHaveLength(1);
    expect(reopened).toBe(first);
    const saved = await (await fetch("/api/editor-documents")).json();
    expect(saved).toEqual([
      expect.objectContaining({ id: first, sql: draft.sql }),
    ]);
  });

  it("updates the SQL ruler with the active dialect and its line width", async () => {
    seed("events.sql");
    saveSqlFormatPreferences(undefined, { maxLineLength: 88 });
    await render();
    expect(editor().dataset.rulers).toBe("88");
    await act(async () => {
      saveSqlFormatPreferences("trino", { maxLineLength: 120 });
    });
    expect(editor().dataset.rulers).toBe("120");
    await act(async () => {
      saveSqlFormatPreferences("trino", { maxLineLength: 0 });
    });
    expect(editor().dataset.rulers).toBe("100");
    await clickTab("events.sql");
    expect(editor().dataset.rulers).toBe("88");
  });

  it("opens the literal chart title and its pinned SQL and query context", async () => {
    await render({ source, name: "Выручка / месяц" });
    expect(activeTab()).toBe("Выручка / месяц");
    expect(editorValue()).toBe(source.sql);
    expect(container.querySelector(".query-context")).toBeNull();
    await openContextDialog();
    expect(context("Каталог запроса")).toBe("analytics");
    expect(context("Схема запроса")).toBe("finance");
    await closeContextDialog();
    expect(props.onConnectionChange).toHaveBeenCalledWith("trino");
    expect(props.onSourceConsumed).toHaveBeenCalledOnce();
  });

  it("reactivates a chart tab after switching away and preserves edited SQL", async () => {
    await render();
    await render({ source, name: "Выручка" });
    await editSql("select my_unsaved_edit");
    expect(editorValue()).toBe("select my_unsaved_edit");
    await clickTab("query_1.sql");
    await render({
      source: { ...source, sql: "select changed_pinned_source" },
      name: "Выручка",
    });
    expect(activeTab()).toBe("Выручка");
    expect(editorValue()).toBe("select my_unsaved_edit");
    expect(tabs()).toHaveLength(2);
  });

  it("reuses an exact existing name across sources without replacing its draft or connection", async () => {
    seed("Выручка");
    await render({ source, name: "Выручка" });
    expect(activeTab()).toBe("Выручка");
    expect(tabs()).toHaveLength(2);
    expect(editorValue()).toBe("select unsaved_draft");
    await openContextDialog();
    expect(context("База запроса")).toBe("private_draft");
    await closeContextDialog();
    expect(props.onConnectionChange).toHaveBeenLastCalledWith("clickhouse");
  });

  it("keeps a literal .sql title and does not treat the unsuffixed title as the same name", async () => {
    seed("Выручка");
    await render({ source, name: "Выручка.sql" });
    expect(activeTab()).toBe("Выручка.sql");
    expect(tabs()).toHaveLength(3);
    expect(tabs().map((tab) => tab.textContent)).toContain("Выручка");
    expect(editorValue()).toBe(source.sql);
  });

  it("reuses the fallback name for repeated empty chart titles", async () => {
    await render();
    await render({ source, name: "" });
    expect(activeTab()).toBe("source.sql");
    await editSql("select fallback_draft");
    await clickTab("query_1.sql");
    await render({
      source: { ...source, sql: "select newer_source" },
      name: "",
    });
    expect(activeTab()).toBe("source.sql");
    expect(editorValue()).toBe("select fallback_draft");
    expect(tabs()).toHaveLength(2);
  });

  it("retains source.sql for unnamed source requests", async () => {
    await render({ source });
    expect(activeTab()).toBe("source.sql");
    expect(editorValue()).toBe(source.sql);
  });

  it("opens the saved file alongside an older linked editor with unsaved text", async () => {
    seed("renamed.sql");
    const savedTabs = JSON.parse(localStorage.getItem(storage)!);
    savedTabs[0].queryId = "saved-query";
    localStorage.setItem(storage, JSON.stringify(savedTabs));
    props.savedToOpen = {
      ...source,
      id: "saved-query",
      name: "server-name.sql",
      revision: 3,
      updatedAt: "2026-10-23T00:00:00Z",
    };
    await render();
    expect(activeTab()).toBe("server-name.sql");
    expect(editorValue()).toBe(source.sql);
    expect(tabs()).toHaveLength(3);
    await clickTab("renamed.sql");
    expect(editorValue()).toBe("select unsaved_draft");
    expect(props.onSavedConsumed).toHaveBeenCalledOnce();
  });
  it("restores an unsaved native file when its synchronized SQL changed while the window was closed", async () => {
    const path = "docs/native.sql";
    const id = "native-editor";
    const file = projectFile(path, "select my_file_text");
    localStorage.setItem(
      `miracle:project-files:${props.workspaceId}`,
      JSON.stringify([{ ...file, id, savedContent: "select disk" }]),
    );
    localStorage.setItem(`${storage}:imported`, "1");
    vi.mocked(fetch).mockResolvedValueOnce(
      Response.json([
        {
          id,
          name: "native.sql",
          sql: "select remote",
          connectionId: "trino",
          revision: 4,
          updatedAt: "now",
        },
      ]),
    );
    const sync = new ProjectSync();
    await renderPane(sync);
    await readyEditor();
    expect(editorValue()).toBe("select my_file_text");
    const native = sync.editorTabs().find((tab) => tab.path === path)!;
    expect(native.id).not.toBe(id);
    expect(sync.editorTabs().find((t) => t.id === id)?.path).toBeUndefined();
    expect(projectDrafts()).toContainEqual(
      expect.objectContaining({
        id: native.id,
        content: "select my_file_text",
        savedContent: "select disk",
      }),
    );
    expect(
      vi
        .mocked(fetch)
        .mock.calls.some(([, options]) => options?.method === "PUT"),
    ).toBe(false);
  });
  it("preserves recovered connection and context edits when a newer server document has identical SQL", async () => {
    const document = {
      id: "context-recovery",
      name: "server.sql",
      sql: "select 1",
      connectionId: "trino",
      catalog: "server",
      schema: "public",
      revision: 7,
      updatedAt: "now",
    };
    vi.mocked(fetch).mockResolvedValueOnce(
      new Response(JSON.stringify([document])),
    );
    localStorage.setItem(`${storage}:imported`, "1");
    localStorage.setItem(
      "miracle:sql-recovery:source-tab-test",
      JSON.stringify([
        {
          id: document.id,
          name: "my-name.sql",
          sql: "select 1",
          connectionId: "clickhouse",
          database: "my-draft-database",
          documentRevision: 5,
        },
      ]),
    );
    await render();
    expect(activeTab()).toContain("my-name.sql");
    await openContextDialog();
    expect(context("База запроса")).toBe("my-draft-database");
    await closeContextDialog();
    expect(container.textContent).not.toContain("Загрузить серверную версию");
    await clickTab("server.sql");
    expect(editorValue()).toBe(document.sql);
  });
});
