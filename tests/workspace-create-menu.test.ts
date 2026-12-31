// @vitest-environment jsdom
import "./helpers/preload-monaco";
import { act, createElement, Profiler, useLayoutEffect, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import App from "../src/client/App";
import { openAgentObjectLink } from "../src/client/agents/AgentWindowBridge";
import type { ReactElement } from "react";
import type { JupyterDirectory } from "../src/client/jupyter/JupyterDirectory";
import type Explorer from "../src/client/components/Explorer";
import type BoardFlow from "../src/client/board/BoardFlow";
import type { Board } from "../src/shared/types";
import type BoardWorkspace from "../src/client/board/BoardWorkspace";
import { useCanvasWorkspace, type CanvasHandle } from "../src/client/canvas-workspace";

import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import { recoveryKey } from "../src/client/agents/editor-recovery";
import { saveCanvasTabs } from "../src/client/canvas-tabs";
vi.mock("../src/client/terminal/ProjectTerminal", () => ({ default: () => createElement("section", { className: "project-terminal" }, createElement("textarea", { "aria-label": "Ввод в терминал" })) }));
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import { emptyPresentationDocument } from "../src/shared/presentation";
import { editorApi } from "./helpers/editor-api";

// Keep the real App, column menus, SQL editor lifecycle and document tabs.
// Geometry, Monaco workers and canvas drawing are outside this interaction.
let realCanvas = false;
let renderJupyterDirectory = false;
let explorer: ComponentProps<typeof Explorer>;
const flushCanvas = vi.fn(async () => {});
const mountCanvas = vi.fn();
let observeCommit: (() => void) | undefined;
let delayedCanvas:
  { id: string; ready: Promise<void>; mounted: () => void } | undefined;
vi.mock("../src/client/components/Explorer", () => ({
  default: (props: ComponentProps<typeof Explorer>) => {
    explorer = props;
    return renderJupyterDirectory ? props.remoteFiles?.("", 1) : null;
  },
}));
vi.mock("../src/client/agents/AgentAssistant", () => ({ default: () => null }));
vi.mock("../src/client/agents/ProjectSync", async (original) => ({
  ...(await original<typeof import("../src/client/agents/ProjectSync")>()),
  ProjectSyncProvider: ({ children }: { children: ReactNode }) => children,
}));
// Render the normalized canvas nodes without depending on browser geometry.
vi.mock("../src/client/board/BoardFlow", () => ({
  default: ({ nodes }: ComponentProps<typeof BoardFlow>) =>
    createElement("output", { "data-flow-nodes": nodes?.map((node) => node.id).join(" ") }),
}));
vi.mock("../src/client/board/BoardWorkspace", async (original) => {
  const { default: RealBoardWorkspace } = await original<typeof import("../src/client/board/BoardWorkspace")>();
  function StubWorkspace({ documentId, kind = "board" }: ComponentProps<typeof BoardWorkspace>) {
    const registry = useCanvasWorkspace();
    useLayoutEffect(() => {
      mountCanvas(documentId);
      if (!documentId) return;
      const pending = delayedCanvas?.id === documentId ? delayedCanvas : undefined;
      let ready = !pending;
      let loading = Boolean(pending);
      if (pending) {
        pending.mounted();
        const finish = (loaded: boolean) => {
          ready = loaded;
          loading = false;
          registry?.changed();
        };
        void pending.ready.then(() => finish(true), () => finish(false));
      }
      return registry?.register(kind, {
        ready: () => ready, loading: () => loading, active: () => false, flush: flushCanvas,
        destination: () => ready ? { kind, boardId: documentId } : null,
      } as CanvasHandle, documentId);
    }, [registry, kind, documentId]);
    return createElement("output", { "data-canvas-id": documentId });
  }
  return {
    default: (props: ComponentProps<typeof BoardWorkspace>) =>
      createElement(realCanvas ? RealBoardWorkspace : StubWorkspace, props),
  };
});
vi.mock("../src/client/file-highlighting", () => ({ ensureFileLanguage: async () => {} }));
vi.mock("@monaco-editor/react", () => ({
  default: () => createElement("textarea", { "aria-label": "SQL в редакторе" }),
  loader: { config() {} },
}));
vi.mock("monaco-editor/editor/editor.api.js", async () => {
  const { jupyterMonaco } = await import("./helpers/jupyter-monaco");
  return {
    ...jupyterMonaco,
    editor: { ...jupyterMonaco.editor, defineTheme() {}, getModel: () => undefined },
    languages: {
      register() {},
      setMonarchTokensProvider() {},
      setLanguageConfiguration() {},
      registerCompletionItemProvider: () => ({ dispose() {} }),
    },
  };
});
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

const workspaceId = "create-menu-workspace";
const initialBoard = {
  id: "original-board",
  name: "План",
  kind: "board",
  slot: "board",
} as const;
const nextBoard = { id: "next-board", name: "Расчёты", kind: "board" } as const;
const lastBoard = { id: "last-board", name: "Итоги", kind: "board" } as const;
let host: HTMLDivElement;
let root: Root;
const created: string[] = [];

beforeEach(async () => {
  flushCanvas.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("innerWidth", 1600);
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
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
    value: () => {},
  });
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem(
    `miracle:view:${workspaceId}`,
    JSON.stringify({
      paneMode: "split",
      focusedPane: "sql",
      explorer: "queries",
    }),
  );
  saveCanvasTabs(workspaceId, {
    tabs: [initialBoard],
    selected: { board: initialBoard.id, presentation: null },
    library: {},
  });
  const api = editorApi(
    async (url, options) => {
      if (url === "/api/session")
        return Response.json({ workspaceId, csrfToken: "test-token" });
      if (url === "/api/connections")
        return Response.json([
          { id: LOCAL_DUCKDB_ID, name: "DuckDB", engine: "duckdb" },
        ]);
      if (url === "/api/boards" && options.method === "POST") {
        const body = JSON.parse(String(options.body));
        const kind = body.kind ?? body.document?.kind ?? "board";
        created.push(kind);
        return Response.json({
          id: "created-" + kind,
          name: body.name,
          revision: 1,
          updatedAt: "now",
          document:
            kind === "presentation"
              ? emptyPresentationDocument()
              : { schemaVersion: 1, nodes: [], edges: [] },
        });
      }
      if (url === "/api/boards") return Response.json([initialBoard, nextBoard, lastBoard]);
      if (url === "/api/boards?kind=presentation")
        return Response.json([{ id: "deck", kind: "presentation", name: "Доклад" }]);
      return Response.json([]);
    },
    () => workspaceId,
  );
  await api("/api/editor-documents/query", {
    method: "POST",
    body: JSON.stringify({
      id: crypto.randomUUID(),
      name: "исходный.sql",
      sql: "select 1",
      connectionId: LOCAL_DUCKDB_ID,
    }),
  });
  vi.stubGlobal("fetch", (url: string, options: RequestInit = {}) => {
    if (url === "/api/editor-documents/query" && options.method === "POST")
      created.push("sql");
    return api(url, options);
  });
  created.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(
        Profiler,
        { id: "workspace", onRender: () => observeCommit?.() },
        createElement(App),
      ),
    ),
  );
  await act(() => vi.dynamicImportSettled());
  await vi.waitFor(() => expect(tabNames(0)).toEqual(["исходный.sql"]));
  expect(tabNames(1)).toEqual([initialBoard.name]);
});
afterEach(async () => {
  observeCommit = undefined;
  delayedCanvas = undefined;
  await act(async () => root.unmount());
  host.remove();
  realCanvas = false;
  renderJupyterDirectory = false;
  localStorage.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

function columns() {
  return [...host.querySelectorAll<HTMLElement>(".pane-host:not([inert])")];
}
function expectColumnDestination(active: number, destination = active) {
  const headers = columns().map((column) => column.querySelector(".column-heading"));
  expect(headers).toHaveLength(2);
  expect(host.querySelector(".column-file-destination")).toBeNull();
  expect([...host.querySelectorAll('[data-active-column="true"]')]).toEqual([headers[active]]);
  expect([...host.querySelectorAll("[data-file-destination]")]).toEqual([headers[destination]]);
  const status = (index: number) => headers[index]?.querySelector('[role="tablist"]')?.getAttribute("aria-description");
  expect(status(active)).toContain("Активная колонка");
  expect(status(destination)).toContain("Файлы откроются здесь");
}
function tabNames(column: number) {
  return [...columns()[column].querySelectorAll('[role="tab"]')].map((tab) =>
    tab.textContent?.trim(),
  );
}
function visibleCanvasIds(column: HTMLElement) {
  return [...column.querySelectorAll<HTMLElement>("[data-canvas-id]")]
    .filter((node) => !node.closest("[hidden],[inert]"))
    .map((node) => node.dataset.canvasId);
}
function hasVisibleSql(column: HTMLElement) {
  return [...column.querySelectorAll(".sql-toolbar, .editor-results-group")].some(
    (element) => !element.closest("[hidden],[inert]"),
  );
}

it("opens a linked Markdown line in a new tab and reuses it across columns with its draft intact", async () => {
  const file = { path: "docs/notes.md", name: "notes.md", content: "first\nsecond", revision: "r1", size: 12, updatedAt: "now" };
  const fallback = fetch;
  const reads = vi.fn(() => Response.json(file));
  vi.stubGlobal("CSS", { escape: (id: string) => id.replace(/[^\w-]/g, (char) => "\\" + char) });
  vi.stubGlobal("fetch", (path: string, options?: RequestInit) =>
    path === "/api/project/file?path=docs%2Fnotes.md" ? reads() : fallback(path, options));
  const rects = vi.spyOn(Element.prototype, "getClientRects").mockImplementation(() => [new DOMRect(0, 0, 500, 300)] as unknown as DOMRectList);
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  const follow = async (target: { line?: number } = { line: 2 }) => {
    let result!: Promise<void>;
    await act(async () => {
      result = openAgentObjectLink({ kind: "file", path: file.path, ...target });
      void result.catch(() => {});
    });
    await act(() => vi.dynamicImportSettled());
    await result;
  };
  try {
    await follow();
    expect(tabNames(0)).toEqual(["исходный.sql", "notes.md"]);
    expect(tabNames(1)).toEqual([initialBoard.name]);
    const view = EditorView.findFromDOM(columns()[0].querySelector<HTMLElement>(".cm-editor")!)!;
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("second");
    await act(async () => view.dispatch({ changes: { from: 6, to: 12, insert: "unsaved" } }));
    await click(named(columns()[1], '[role="tab"]', initialBoard.name));
    await follow();
    expect(tabNames(0)).toEqual(["исходный.sql", "notes.md"]);
    expect(tabNames(1)).toEqual([initialBoard.name]);
    expect(reads).toHaveBeenCalledOnce();
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("unsaved");
    expect(document.activeElement).toBe(view.contentDOM);
    const composer = document.createElement("button");
    composer.id = "agent-panel";
    host.append(composer);
    for (let click = 0; click < 2; click++) {
      await act(async () => composer.focus());
      await follow({});
      expect(document.activeElement).toBe(view.contentDOM);
      expect(view.state.doc.toString()).toBe("first\nunsaved");
    }
  } finally {
    rects.mockRestore();
    Reflect.deleteProperty(Range.prototype, "getClientRects");
    Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  }
});
function recordFrames<T>(read: () => T) {
  const frames = [read()];
  observeCommit = () => {
    const current = read();
    if (JSON.stringify(current) !== JSON.stringify(frames.at(-1)))
      frames.push(current);
  };
  return frames;
}
async function openBoardFromTree(id: string, append = false) {
  await act(async () => {
    void explorer.onOpenDocument?.(
      { kind: "board", id },
      false,
      new AbortController().signal,
      append,
    );
  });
}
function named(root: ParentNode, selector: string, text: string) {
  const match = [...root.querySelectorAll<HTMLElement>(selector)].find(
    (item) =>
      (item.getAttribute("aria-label") ?? item.textContent?.trim()) === text,
  );
  expect(match, text).toBeDefined();
  return match!;
}
function click(element: HTMLElement) {
  return act(async () => element.click());
}
function key(element: HTMLElement, value: string) {
  return act(async () => {
    element.focus();
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: value,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}
async function openMenu(column: number, withPointer = false) {
  const trigger = named(columns()[column], "button", "Создать документ");
  if (withPointer) {
    // jsdom places resize handles at (0, 0). Pick a point in the header.
    await act(async () => {
      const pointer = {
        clientX: 100,
        clientY: 28,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      trigger.dispatchEvent(
        new PointerEvent("pointerdown", { ...pointer, buttons: 1 }),
      );
      trigger.dispatchEvent(new PointerEvent("pointerup", pointer));
      trigger.click();
    });
  } else {
    await click(trigger);
  }
  const menu = document.querySelector<HTMLElement>('[role="dialog"].workspace-launcher');
  expect(menu).not.toBeNull();
  expect(menu!.querySelector('input[role="combobox"]')).not.toBeNull();
  for (const action of ["Создать SQL-запрос", "Создать доску", "Создать презентацию", "Открыть терминал"])
    named(menu!, "button", action);
  return menu!;
}
async function choose(column: number, label: string) {
  const menu = await openMenu(column);
  const actions: Record<string, string> = { "SQL-файл": "Создать SQL-запрос", "Доска": "Создать доску", "Презентация": "Создать презентацию" };
  await click(named(menu, "button", actions[label] ?? label));
}
function dialog() {
  const element = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(element).not.toBeNull();
  return element!;
}

it("keeps search, explorer and workspace controls on the rail after removing the pane shortcuts", async () => {
  const rail = host.querySelector<HTMLElement>('nav[aria-label="Рабочая область"]')!;
  const labels = [...rail.querySelectorAll<HTMLButtonElement>("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent?.trim(),
  );
  for (const removed of ["Редактор", "Доска", "Презентация"])
    expect(labels).not.toContain(removed);
  expect(labels).toEqual(expect.arrayContaining([
    "Вид и раскладка", "Источники данных", "Проводник проекта", "История запросов",
    "История чатов", "Git проекта", "Подключения", "Настройки", "Сочетания клавиш",
  ]));
  const search = named(rail, "button", "Поиск по проекту");
  expect(search.getAttribute("data-shortcut")).toBe("Mod+K");
  await click(search);
  expect(dialog().querySelector('input[aria-label="Поиск по проекту"]')).not.toBeNull();
});

it("shows numbered tab selection and closing in workspace shortcut help", async () => {
  await click(named(host, "button", "Сочетания клавиш"));
  const section = named(dialog(), "summary", "Рабочая область").closest("details")!;
  expect(section.open).toBe(true);
  for (const [action, keys] of [
    ["Открыть меню «+» в активной колонке", "⌘ / Ctrl + T"],
    ["Предыдущее / следующее окно", "⌘⇧[ / ⌘⇧]"],
    ["Выбрать вкладку по номеру в активной колонке", "⌘ / Ctrl + 1–9"],
    ["Закрыть активную вкладку", "⌘ / Ctrl + W"],
  ]) {
    const row = named(section, "span", action).parentElement!;
    expect(row.querySelector("kbd")?.textContent).toBe(keys);
  }
});

const emptyActions = [
  { kind: "sql", label: "Создать SQL-запрос", caption: "SQL-файл", name: "query_1.sql" },
  { kind: "board", label: "Создать доску", caption: "Доска", name: "Новая доска" },
  { kind: "presentation", label: "Создать презентацию", caption: "Слайды", name: "Новая презентация" },
] as const;
it.each(["saved secondary editor", "new project"] as const)(
  "restores the %s after the editor list arrives",
  async (scenario) => {
    const saved = scenario === "saved secondary editor";
    const [existing] = await (await fetch("/api/editor-documents")).json();
    await act(async () => root.unmount());
    mountCanvas.mockClear();
    localStorage.clear();
    if (saved) {
      localStorage.setItem(
        `miracle:view:${workspaceId}`,
        JSON.stringify({ paneMode: "editors", focusedPane: "secondary" }),
      );
      localStorage.setItem(
        recoveryKey(workspaceId) + ":active:columns",
        JSON.stringify({ secondary: [existing.id], selected: ["", existing.id] }),
      );
    }

    const requested = vi.fn();
    const list = Promise.withResolvers<void>();
    const previousFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
      if (path === "/api/editor-documents" && !options.method) {
        requested();
        await list.promise;
        return Response.json(saved ? [existing] : []);
      }
      if (!saved && path.startsWith("/api/boards")) return Response.json([]);
      return previousFetch(path, options);
    });
    root = createRoot(host);
    try {
      await act(async () => root.render(createElement(App)));
      await vi.waitFor(() => expect(requested).toHaveBeenCalled());
      if (saved) expect(host.querySelector(".workbench-empty")).toBeNull();
    } finally {
      await act(async () => list.resolve());
    }
    if (saved) {
      await vi.waitFor(() => expect(columns().map((el) => el.dataset.pane)).toEqual(["secondary"]));
      expect(tabNames(0)).toEqual([existing.name]);
      expect(named(columns()[0], '[role="tab"]', existing.name).getAttribute("aria-selected")).toBe("true");
      expect(hasVisibleSql(columns()[0])).toBe(true);
    } else {
      await vi.waitFor(() => expect(columns()).toHaveLength(0));
      const empty = host.querySelector<HTMLElement>(".workbench-empty")!;
      for (const action of emptyActions) named(empty, "button", action.label);
      expect(mountCanvas).not.toHaveBeenCalled();
    }
    expect(created).toEqual([]);
  },
);

it.each(emptyActions)(
  "opens a new $kind from the empty workspace",
  async ({ kind, label, name }) => {
    const closeSqlFirst = kind === "sql";
    const first = closeSqlFirst ? "исходный.sql" : initialBoard.name;
    const last = closeSqlFirst ? initialBoard.name : "исходный.sql";
    await click(named(host, "button", `Закрыть вкладку ${first}`));
    await vi.waitFor(() => expect(columns()).toHaveLength(1));
    expect(tabNames(0)).toEqual([last]);
    expect(named(columns()[0], '[role="tab"]', last).getAttribute("aria-selected")).toBe("true");
    if (closeSqlFirst) expect(visibleCanvasIds(columns()[0])).toEqual([initialBoard.id]);
    else expect(hasVisibleSql(columns()[0])).toBe(true);

    await click(named(columns()[0], "button", `Закрыть вкладку ${last}`));
    await vi.waitFor(() => expect(columns()).toHaveLength(0));
    expect(await (await fetch("/api/editor-documents")).json()).toEqual([]);
    expect(created).toEqual([]);
    if (closeSqlFirst) {
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      await vi.waitFor(() => expect(host.querySelector(".workbench-empty")).not.toBeNull());
      expect(columns()).toHaveLength(0);
      expect(created).toEqual([]);
    }

    const empty = host.querySelector<HTMLElement>(".workbench-empty")!;
    expect(empty.querySelectorAll('[role="combobox"]')).toHaveLength(1);
    const tiles = empty.querySelector<HTMLElement>('[role="group"][aria-label="Создать документ"]')!;
    expect(tiles.querySelectorAll("button")).toHaveLength(emptyActions.length + 2);
    expect(named(empty, "button", "Новый чат с агентом").textContent?.trim()).toBe("Агент");
    expect(named(empty, "button", "Открыть терминал").textContent?.trim()).toBe("Терминал");
    for (const action of emptyActions) {
      const button = named(empty, "button", action.label);
      expect(button.textContent?.trim()).toBe(action.caption);
      expect(button.closest('[hidden],[inert],:disabled,[aria-disabled="true"]')).toBeNull();
      expect(button.tabIndex).toBeGreaterThanOrEqual(0);
    }
    await click(named(empty, "button", label));
    if (kind !== "sql") await click(named(dialog(), "button", "Сохранить"));

    await vi.waitFor(() => expect(columns()).toHaveLength(1));
    const [column] = columns();
    expect(tabNames(0)).toEqual([name]);
    expect(named(column, '[role="tab"]', name).getAttribute("aria-selected")).toBe("true");
    if (kind === "sql") expect(hasVisibleSql(column)).toBe(true);
    else expect(visibleCanvasIds(column)).toEqual([`created-${kind}`]);
    expect(created).toEqual([kind]);
  },
);

it("counts single tabs independently in each pane, including SQL portals", async () => {
  const singleTabs = () => columns().map(column =>
    column.querySelector(".column-heading")!.hasAttribute("data-single-tab"),
  );
  expect(singleTabs()).toEqual([true, true]);
  await choose(1, "Новый чат с агентом");
  expect(singleTabs()).toEqual([true, false]);
  await choose(0, "SQL-файл");
  expect(singleTabs()).toEqual([false, false]);
  await pressTabShortcut(sqlInputIn(0), "w", "KeyW", "metaKey");
  expect(singleTabs()).toEqual([true, false]);
  await click(named(columns()[1], "button", "Закрыть вкладку Чат с агентом"));
  expect(singleTabs()).toEqual([true, true]);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expect(tabNames(1)).toEqual([initialBoard.name]);
});

it("auto-hides single tabs only in stacked columns, following swaps and close", async () => {
  const autoHide = () => columns().map(column =>
    !!column.querySelector(".workspace-cell[data-stacked] .column-heading[data-single-tab]"),
  );
  async function layout(name: string) {
    await key(named(host, "button", "Вид и раскладка"), "Enter");
    await click(named(document, '[role="menuitem"]', name));
  }
  expect(autoHide()).toEqual([false, false]);
  await layout("Три окна");
  expect(autoHide()).toEqual([false, true, false]);
  await choose(2, "Открыть терминал");
  expect(autoHide()).toEqual([false, true, true]);
  await choose(1, "Новый чат с агентом");
  expect(autoHide()).toEqual([false, false, true]);
  await layout("Поменять колонки местами");
  expect(autoHide()).toEqual([false, true, false]);
  await click(named(columns()[0], "button", "Закрыть вкладку Чат с агентом"));
  expect(autoHide()).toEqual([true, true, false]);
  await click(named(columns()[1], "button", "Закрыть вкладку Терминал"));
  expect(autoHide()).toEqual([false, false]);
});

it("closes a chat from its tab and leaves the other documents open", async () => {
  await choose(1, "Новый чат с агентом");
  expect(selectedTabName(1)).toBe("Чат с агентом");
  expect(tabNames(1)).toContain(initialBoard.name);
  await click(named(columns()[1], "button", "Закрыть вкладку Чат с агентом"));
  expect(selectedTabName(1)).toBe(initialBoard.name);
  expect(selectedTabName(0)).toBe("исходный.sql");
});

it("marks the focused chat column as the destination for explorer files", async () => {
  await choose(1, "Новый чат с агентом");
  await act(async () => sqlInputIn(0).focus());
  expectColumnDestination(0);
  await act(async () => {
    columns()[1].querySelector(".column-body")!.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true }),
    );
  });
  expectColumnDestination(1);
  await act(async () => explorer.onOpenFile!(localFile("справа.md"), false));
  await vi.waitFor(() => expect(selectedTabName(1)).toBe("справа.md"));
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expectColumnDestination(1);
});

it("keeps terminal sessions in the invoking column across document switches", async () => {
  await choose(1, "Открыть терминал");
  expect(selectedTabName(1)).toBe("Терминал");
  expect(tabNames(1)).toContain(initialBoard.name);
  const input = named(columns()[1], "textarea", "Ввод в терминал");
  await pressTabShortcut(input, "w", "KeyW", "ctrlKey");
  await pressTabShortcut(input, "k", "KeyK", "ctrlKey");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(selectedTabName(1)).toBe("Терминал");
  await choose(1, "Открыть терминал");
  expect(selectedTabName(1)).toBe("Терминал 2");
  await click(named(columns()[1], '[role="tab"]', "Терминал"));
  expect(selectedTabName(1)).toBe("Терминал");
  await click(named(columns()[1], "button", "Закрыть вкладку Терминал"));
  expect(selectedTabName(1)).toBe("Терминал 2");
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("appends mixed tabs at the right edge even when the first tab is selected", async () => {
  await choose(1, "Открыть терминал");
  await choose(1, "SQL-файл");
  await click(named(columns()[1], '[role="tab"]', initialBoard.name));
  await choose(1, "Открыть терминал");
  const expected = [initialBoard.name, "Терминал", "query_2.sql", "Терминал 2"];
  expect(tabNames(1)).toEqual(expected);
  expect(selectedTabName(1)).toBe("Терминал 2");
  await pressTabShortcut(named(columns()[1], '[role="tab"]', initialBoard.name), "3", "Digit3", "ctrlKey");
  expect(selectedTabName(1)).toBe("query_2.sql");
  expect(tabNames(1)).toEqual(expected);
  const active = named(columns()[1], '[role="tab"]', "query_2.sql");
  await click(named(columns()[1], "button", "Закрыть вкладку Терминал"));
  expect(tabNames(1)).toEqual([initialBoard.name, "query_2.sql", "Терминал 2"]);
  expect(named(columns()[1], '[role="tab"]', "query_2.sql")).toBe(active);
  await choose(1, "Открыть терминал");
  expect(tabNames(1)).toEqual([initialBoard.name, "query_2.sql", "Терминал 2", "Терминал 3"]);
  expect(named(columns()[1], '[role="tab"]', "query_2.sql")).toBe(active);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("offers the terminal, agent chat and document actions without empty search results", async () => {
  const menu = await openMenu(1);
  const actions = menu.querySelector('[role="group"]')!;
  expect([...actions.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual([
    "Открыть терминал", "Новый чат с агентом", "Создать SQL-запрос", "Создать доску", "Создать презентацию",
  ]);
  expect(menu.querySelector('[aria-label="Настройки"]')).toBeNull();
  expect(menu.querySelectorAll('[role="option"]')).toHaveLength(0);
  expect(menu.textContent).not.toContain("Открытые вкладки");
});

it("previews only the two latest closed documents and reopens beside the current tab", async () => {
  const fallback = fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url === "/api/project/file?path=notes.md"
      ? Response.json(localFile("notes.md"))
      : fallback(url, options),
  );
  for (const name of ["older.txt", "notes.md"]) {
    await act(async () => explorer.onOpenFile!(localFile(name), true));
    await click(named(columns()[0], "button", "Закрыть вкладку " + name));
  }
  await choose(1, "Открыть терминал");
  await click(named(columns()[1], "button", "Закрыть вкладку Терминал"));
  await act(async () => named(columns()[1], '[role="tab"]', initialBoard.name).focus());
  await openBoardFromTree(nextBoard.id, true);
  await vi.waitFor(() => expect(tabNames(1)).toContain(nextBoard.name));
  await click(named(columns()[1], "button", "Закрыть вкладку " + nextBoard.name));
  const names = (menu: HTMLElement) =>
    [...menu.querySelectorAll('[role="option"] strong')].map((item) => item.textContent);
  const menu = await openMenu(1);
  expect(names(menu)).toEqual([nextBoard.name, "notes.md"]);
  const field = menu.querySelector<HTMLInputElement>("input")!;
  await key(field, "ArrowDown");
  await key(field, "Enter");
  await vi.waitFor(() => expect(selectedTabName(1)).toBe("notes.md"));
  expect(tabNames(1)).toEqual([initialBoard.name, "notes.md"]);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  const next = await openMenu(0);
  expect(names(next)).toEqual([nextBoard.name, "older.txt"]);
  await click(next.querySelector<HTMLElement>('[role="option"]')!);
  await vi.waitFor(() => expect(selectedTabName(0)).toBe(nextBoard.name));
  expect(tabNames(0)).toContain("исходный.sql");
  expect(tabNames(1)).toEqual([initialBoard.name, "notes.md"]);
});

it("keeps the active pane and selected tabs when the other column's launcher receives pointer and keyboard focus", async () => {
  await choose(1, "SQL-файл");
  await act(async () => sqlInputIn(0).focus());
  function expectOriginalSelection() {
    expect(JSON.parse(localStorage.getItem(`miracle:view:${workspaceId}`)!).focusedPane).toBe("sql");
    expect(tabNames(0)).toEqual(["исходный.sql"]);
    expect(tabNames(1)).toEqual([initialBoard.name, "query_2.sql"]);
    expect(selectedTabName(0)).toBe("исходный.sql");
    expect(selectedTabName(1)).toBe("query_2.sql");
  }
  expectOriginalSelection();
  const trigger = named(columns()[1], "button", "Создать документ");
  await act(async () => trigger.focus());
  expectOriginalSelection();
  expectColumnDestination(0);
  const menu = await openMenu(1, true);
  const field = menu.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(document.activeElement).toBe(field);
  expectOriginalSelection();
  expectColumnDestination(0, 1);
  await click(field);
  expectOriginalSelection();
  await key(field, "Escape");
  expect(document.querySelector(".workspace-launcher")).toBeNull();
  expectOriginalSelection();
  expectColumnDestination(0);
});

it("opens a saved content match in the invoking column only after selecting the result", async () => {
  const file = { ...localFile("brief.txt"), content: "План закупок", size: 21 };
  const fallback = fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) => {
    if (url === "/api/search?q=" + encodeURIComponent("План"))
      return Response.json({
        query: "План", incomplete: false,
        groups: [{ type: "files", total: 1, items: [{
          key: file.path, group: "files", title: file.name, subtitle: file.path,
          snippet: { text: file.content, start: 0, end: 4 },
          target: { kind: "file", path: file.path, revision: file.revision },
        }] }],
      });
    if (url === "/api/project/file?path=brief.txt") return Response.json(file);
    return fallback(url, options);
  });
  await act(async () => sqlInputIn(0).focus());
  const menu = await openMenu(1, true);
  const field = menu.querySelector<HTMLInputElement>('[role="combobox"]')!;
  vi.useFakeTimers();
  try {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "План");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(menu.querySelector('[role="option"] mark')?.textContent).toBe("План");
    const options = [...menu.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options[0].querySelector("strong")?.textContent).toBe(file.name);
    expect(options.filter(option => option.hasAttribute("data-create"))).toHaveLength(5);
    expect(options[1].textContent).toContain("План.sql");
    expect(JSON.parse(localStorage.getItem(`miracle:view:${workspaceId}`)!).focusedPane).toBe("sql");
    expect(tabNames(0)).toEqual(["исходный.sql"]);
    expect(tabNames(1)).toEqual([initialBoard.name]);
    await click(options[0]);
    // Radix restores focus on a timer, then the search commits navigation on the next frame.
    await act(async () => vi.advanceTimersByTimeAsync(32));
    expect(selectedTabName(1)).toBe(file.name);
    expect(tabNames(1)).toEqual([initialBoard.name, file.name]);
    expect(tabNames(0)).toEqual(["исходный.sql"]);
    expect(selectedTabName(0)).toBe("исходный.sql");
  } finally {
    vi.useRealTimers();
  }
});

it("leaves both columns untouched on opening, dismissing or cancelling document creation", async () => {
  const menu = await openMenu(0, true);
  expect(created).toEqual([]);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expect(tabNames(1)).toEqual([initialBoard.name]);
  await key(menu, "Escape");
  expect(document.querySelector(".workspace-launcher")).toBeNull();
  expect(created).toEqual([]);

  await choose(1, "Презентация");
  expect(dialog().textContent).toContain("Новая презентация");
  expect(created).toEqual([]);
  await click(named(dialog(), "button", "Отмена"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await choose(0, "Доска");
  await key(dialog().querySelector("input")!, "Escape");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(created).toEqual([]);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expect(tabNames(1)).toEqual([initialBoard.name]);
});

it("creates SQL, board and presentation tabs in the invoking column across mixed pane types", async () => {
  await choose(1, "SQL-файл");
  expect(created).toEqual(["sql"]);
  const sql = named(columns()[1], '[role="tab"]', "query_2.sql");
  expect(sql.getAttribute("title")).toBe("queries/query_2.sql");
  expect(sql.getAttribute("aria-selected")).toBe("true");
  expect(tabNames(1)).toContain(initialBoard.name);
  expect(tabNames(0)).toEqual(["исходный.sql"]);

  await choose(0, "Доска");
  await click(named(dialog(), "button", "Сохранить"));
  expect(created).toEqual(["sql", "board"]);
  expect(tabNames(0)).toContain("исходный.sql");
  expect(
    named(columns()[0], '[role="tab"]', "Новая доска").getAttribute(
      "aria-selected",
    ),
  ).toBe("true");
  expect(tabNames(1)).toEqual(
    expect.arrayContaining([initialBoard.name, "query_2.sql"]),
  );

  await choose(1, "Презентация");
  await click(named(dialog(), "button", "Сохранить"));
  expect(created).toEqual(["sql", "board", "presentation"]);
  for (const [index, kind] of ["board", "presentation"].entries()) {
    const canvas = columns()[index].querySelector(
      `[data-canvas-id="created-${kind}"]`,
    );
    expect(canvas).not.toBeNull();
    expect(canvas!.closest("[hidden], [inert]")).toBeNull();
  }
  expect(
    named(columns()[1], '[role="tab"]', "Новая презентация").getAttribute(
      "aria-selected",
    ),
  ).toBe("true");
  expect(tabNames(1)).toEqual(
    expect.arrayContaining([initialBoard.name, "query_2.sql"]),
  );
  expect(tabNames(0)).toEqual(
    expect.arrayContaining(["исходный.sql", "Новая доска"]),
  );
  expect(
    host.querySelector('.workspace-tabs button[aria-label*="в соседней колонке"]'),
  ).toBeNull();
});

const localFile = (name: string) => ({
  path: name,
  name,
  content: "sample",
  revision: "v1",
  size: 6,
  updatedAt: "now",
});
async function pressTabShortcut(
  target: HTMLElement,
  key: string,
  code: string,
  modifier: "metaKey" | "ctrlKey",
  repeat = false,
) {
  const event = new KeyboardEvent("keydown", {
    key, code, [modifier]: true, repeat, bubbles: true, cancelable: true,
  });
  await act(async () => {
    target.focus();
    target.dispatchEvent(event);
  });
  return event;
}
function selectedTabName(column: number) {
  return columns()[column]
    .querySelector('[role="tab"][aria-selected="true"]')
    ?.textContent?.trim();
}
function sqlInputIn(column: number) {
  const inputs = columns()[column].querySelectorAll<HTMLTextAreaElement>(
    'textarea[aria-label="SQL в редакторе"]',
  );
  const input = [...inputs].find((item) => !item.closest("[inert],[hidden]"));
  expect(input).toBeDefined();
  return input!;
}

function typeInLauncher(field: HTMLInputElement, text: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("opens the plus with Cmd T in the active column and selects actions with arrows without losing focus", async () => {
  await choose(1, "SQL-файл");
  const shortcut = await pressTabShortcut(sqlInputIn(1), "е", "KeyT", "metaKey");
  expect(shortcut.defaultPrevented).toBe(true);
  const menu = dialog();
  const input = menu.querySelector<HTMLInputElement>('[role="combobox"]')!;
  expect(input).toBe(document.activeElement);
  expectColumnDestination(1);
  const active = () => menu.querySelector(".workspace-launcher-actions .is-active")?.textContent;
  expect(active()).toBe("Терминал");
  await key(input, "ArrowLeft");
  expect(active()).toBe("Слайды");
  await key(input, "ArrowRight");
  await key(input, "ArrowDown");
  expect(active()).toBe("Агент");
  await key(input, "ArrowRight");
  expect(active()).toBe("SQL-файл");
  expect(document.activeElement).toBe(input);
  await key(input, "Enter");
  await vi.waitFor(() => expect(selectedTabName(1)).toBe("query_3.sql"));
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("matches typed actions immediately with Ctrl T and cancels the launcher with Escape", async () => {
  await pressTabShortcut(sqlInputIn(0), "t", "KeyT", "ctrlKey");
  const field = dialog().querySelector("input")!;
  await typeInLauncher(field, "доск");
  expect(dialog().querySelector(".is-active")?.textContent).toBe("Доска");
  await key(field, "ArrowLeft");
  expect(dialog().querySelector(".is-active")?.textContent).toBe("Доска");
  await key(field, "Escape");
  expect(document.querySelector(".workspace-launcher")).toBeNull();
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  await pressTabShortcut(sqlInputIn(0), "t", "KeyT", "ctrlKey");
  const next = dialog().querySelector("input")!;
  await typeInLauncher(next, "SQL");
  await key(next, "Enter");
  await vi.waitFor(() => expect(selectedTabName(0)).toBe("query_2.sql"));
});

it("routes the native plus command once and never opens it over another modal", async () => {
  const nativeCommand = () => act(async () => {
    expect(window.dispatchEvent(new CustomEvent("miracle:open-launcher", { cancelable: true }))).toBe(false);
  });
  await act(async () => sqlInputIn(0).focus());
  await nativeCommand();
  const input = dialog().querySelector("input")!;
  await typeInLauncher(input, "чат");
  await nativeCommand();
  expect(input).toBe(document.activeElement);
  expect(input.value).toBe("чат");
  await key(input, "Escape");
  await click(named(host, "button", "Сочетания клавиш"));
  await nativeCommand();
  expect(document.querySelector(".workspace-launcher")).toBeNull();
});

it("keeps the typed plus action selected until arrows switch to a matching file", async () => {
  const fallback = fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url === "/api/search?q=sql" ? Response.json({
      query: "sql", incomplete: false,
      groups: [{ type: "files", total: 1, items: [{
        key: "sql.md", title: "sql.md", group: "files", subtitle: "sql.md",
        target: { kind: "file", path: "sql.md", revision: "r1" },
      }] }],
    }) : fallback(url, options),
  );
  await pressTabShortcut(sqlInputIn(0), "t", "KeyT", "metaKey");
  const input = dialog().querySelector("input")!;
  await typeInLauncher(input, "sql");
  await vi.waitFor(() => expect(dialog().querySelector('[role="option"]')).not.toBeNull());
  expect(dialog().querySelector(".is-active")?.textContent).toBe("SQL-файл");
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  await key(input, "ArrowDown");
  const file = dialog().querySelector('[role="option"][aria-selected="true"]')!;
  expect(file.textContent).toContain("sql.md");
  expect(input.getAttribute("aria-activedescendant")).toBe(file.id);
  expect(dialog().querySelectorAll(".is-active")).toHaveLength(1);
  await key(input, "ArrowUp");
  expect(dialog().querySelector(".is-active")?.textContent).toBe("SQL-файл");
  await key(input, "Escape");
  await vi.waitFor(() => expect(document.activeElement === sqlInputIn(0)).toBe(true));
});

it("focuses the single inline launcher with no tabs and creates the first document from the keyboard", async () => {
  await click(named(host, "button", "Закрыть вкладку " + initialBoard.name));
  await vi.waitFor(() => expect(columns()).toHaveLength(1));
  await click(named(host, "button", "Закрыть вкладку исходный.sql"));
  await vi.waitFor(() => expect(columns()).toHaveLength(0));
  const start = host.querySelector<HTMLElement>(".workbench-empty input")!;
  await pressTabShortcut(start, "t", "KeyT", "metaKey");
  expect(document.querySelector('[role="dialog"].workspace-launcher')).toBeNull();
  const input = start;
  expect(document.activeElement).toBe(input);
  await typeInLauncher(input, "sql");
  await key(input, "Enter");
  await vi.waitFor(() => expect(columns()).toHaveLength(1));
  expect(created).toEqual(["sql"]);
  expect(hasVisibleSql(columns()[0])).toBe(true);
});

it("opens the registered board by path without suggesting duplicate files", async () => {
  const fallback = fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url.startsWith("/api/search?") ? Response.json({
      query: "reports/daily", incomplete: false,
      groups: [{ type: "boards", total: 1, items: [{
        key: "report", group: "boards", title: "Дневной отчёт", subtitle: "reports/daily.board.json",
        target: { kind: "board", id: initialBoard.id, revision: 1 },
      }] }],
    }) : fallback(url, options));
  const menu = await openMenu(1);
  await typeInLauncher(menu.querySelector("input")!, "reports/daily");
  await vi.waitFor(() => expect(menu.querySelector('[role="option"]')?.textContent).toContain("Дневной отчёт"));
  expect(menu.querySelector("[data-create]")).toBeNull();
});

it.each(["keyboard", "mouse"])("creates a named file in the launcher's column by %s", async mode => {
  const fallback = fetch;
  const create = vi.fn();
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) => {
    if (url.startsWith("/api/search?"))
      return Response.json({ query: "reports/daily", groups: mode === "keyboard" ? [] : [
        { type: "files", total: 1, items: [{
          key: "notes", group: "files", title: "daily_old.sql", subtitle: "reports/daily_old.sql",
          snippet: { text: "daily", start: 0, end: 5 },
          target: { kind: "file", path: "reports/daily_old.sql", revision: "v1" },
        }] },
      ], incomplete: false });
    if (url === "/api/project/file" && options?.method === "POST") {
      create(JSON.parse(String(options.body)));
      return Response.json({ ...localFile("daily.md"), path: "reports/daily.md" });
    }
    return fallback(url, options);
  });
  const menu = await openMenu(1);
  const input = menu.querySelector("input")!;
  await typeInLauncher(input, "reports/daily");
  await vi.waitFor(() => expect(menu.querySelectorAll('[role="option"]')).toHaveLength(mode === "keyboard" ? 5 : 6));
  expect(create).not.toHaveBeenCalled();
  if (mode === "keyboard") {
    await key(input, "ArrowDown");
    expect(menu.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain("daily.md");
    await key(input, "Enter");
  } else await click(menu.querySelectorAll<HTMLElement>('[role="option"]')[1]);
  expect(create).toHaveBeenCalledExactlyOnceWith({ directory: "reports", name: "daily.md", createParents: true });
  await vi.waitFor(() => expect(selectedTabName(1)).toBe("daily.md"));
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

async function switchPane(keys: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key: "}", code: "BracketRight", metaKey: true, shiftKey: true,
    cancelable: true, bubbles: true, ...keys,
  });
  await act(async () => { document.activeElement!.dispatchEvent(event); });
  return event;
}

it("cycles actual focus between SQL and a terminal without changing selected tabs", async () => {
  await choose(1, "Открыть терминал");
  const sql = sqlInputIn(0);
  const terminal = named(columns()[1], "textarea", "Ввод в терминал");
  await act(async () => sql.focus());
  expect((await switchPane({ key: "Ъ" })).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(terminal);
  expectColumnDestination(1);
  expect((await switchPane({ key: "Х", code: "BracketLeft" })).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(sql);
  expectColumnDestination(0);
  expect(selectedTabName(1)).toBe("Терминал");
  expect(selectedTabName(0)).toBe("исходный.sql");
});

it("leaves other bracket shortcuts and modal focus alone", async () => {
  const sql = sqlInputIn(0);
  await act(async () => sql.focus());
  for (const keys of [
    { metaKey: false, ctrlKey: true }, { shiftKey: false }, { altKey: true },
    { isComposing: true }, { code: "KeyJ", key: "J" },
  ]) expect((await switchPane(keys)).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(sql);
  const menu = await openMenu(0);
  const input = menu.querySelector("input")!;
  await act(async () => input.focus());
  await switchPane();
  expect(document.activeElement).toBe(input);
  expectColumnDestination(0);
});

it("selects the exact numbered tab in the last active column with Cmd or Ctrl, including the ninth of ten tabs", async () => {
  await choose(1, "SQL-файл");
  for (let n = 1; n <= 8; n++) {
    await act(async () => explorer.onOpenFile!(localFile("file-" + n + ".txt"), true));
  }
  expect(tabNames(1)).toHaveLength(10);
  expect(tabNames(1)).toContain(initialBoard.name);
  await click(named(columns()[1], '[role="tab"]', "query_2.sql"));
  const eventsFromRail = named(host, "button", "Вид и раскладка");
  for (const n of [9, 1, 2, 3, 4, 5, 6, 7, 8]) {
    const expected = tabNames(1)[n - 1];
    const target = n === 9 ? sqlInputIn(1) : eventsFromRail;
    const event = await pressTabShortcut(
      target, String(n), "Digit" + n, n % 2 ? "metaKey" : "ctrlKey",
    );
    expect(selectedTabName(1)).toBe(expected);
    expect(event.defaultPrevented).toBe(true);
    expect(selectedTabName(0)).toBe("исходный.sql");
  }
});

it("closes only the current tab in the last active column with Cmd or Ctrl W", async () => {
  await choose(1, "SQL-файл");
  expect(selectedTabName(1)).toBe("query_2.sql");
  const fromEditor = await pressTabShortcut(sqlInputIn(1), "w", "KeyW", "ctrlKey");
  expect(tabNames(1)).toEqual([initialBoard.name]);
  expect(fromEditor.defaultPrevented).toBe(true);
  const menu = await openMenu(1);
  expect(menu.querySelector('[role="option"] strong')?.textContent).toBe("query_2.sql");
  await key(menu.querySelector("input")!, "Escape");
  expect(selectedTabName(0)).toBe("исходный.sql");
  const repeating = await pressTabShortcut(document.body, "w", "KeyW", "ctrlKey", true);
  expect(repeating.defaultPrevented).toBe(true);
  expect(tabNames(1)).toEqual([initialBoard.name]);
  expect(flushCanvas).not.toHaveBeenCalled();

  await act(async () => named(columns()[1], '[role="tab"]', initialBoard.name).focus());
  const fromRail = await pressTabShortcut(
    named(host, "button", "Вид и раскладка"), "w", "KeyW", "metaKey",
  );
  expect(columns()).toHaveLength(1);
  expect(fromRail.defaultPrevented).toBe(true);
  expect(flushCanvas).toHaveBeenCalledTimes(1);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("prompts before closing a modified Markdown file with Cmd W and keeps its edits on cancel", async () => {
  const name = "draft.md";
  await act(async () => explorer.onOpenFile!(localFile(name), true));
  const editor = EditorView.findFromDOM(columns()[0].querySelector<HTMLElement>(".cm-editor")!)!;
  const draft = "# Unsaved changes";
  await act(async () => editor.dispatch({
    changes: { from: 0, to: editor.state.doc.length, insert: draft },
  }));

  const event = await pressTabShortcut(editor.contentDOM, "w", "KeyW", "metaKey");
  expect(event.defaultPrevented).toBe(true);
  expect(dialog().textContent).toContain("Сохранить изменения?");
  expect(selectedTabName(0)).toBe(name);
  await click(named(dialog(), "button", "Отмена"));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(editor.state.doc.toString()).toBe(draft);
  expect(selectedTabName(0)).toBe(name);
  const menu = await openMenu(0);
  expect(menu.querySelector('[role="option"]')).toBeNull();
  await key(menu.querySelector("input")!, "Escape");

  await pressTabShortcut(editor.contentDOM, "w", "KeyW", "metaKey");
  await click(named(dialog(), "button", "Закрыть без сохранения"));
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expect(selectedTabName(1)).toBe(initialBoard.name);
});

it("leaves document tabs in place when their shortcuts are pressed inside a modal", async () => {
  await choose(1, "SQL-файл");
  const tabs = tabNames(1);
  await choose(1, "Доска");
  const input = dialog().querySelector("input")!;
  const boardIndex = tabs.indexOf(initialBoard.name) + 1;
  await pressTabShortcut(input, String(boardIndex), "Digit" + boardIndex, "metaKey");
  await pressTabShortcut(input, "w", "KeyW", "ctrlKey");
  expect(dialog().contains(input)).toBe(true);
  expect(tabNames(1)).toEqual(tabs);
  expect(selectedTabName(1)).toBe("query_2.sql");
  expect(selectedTabName(0)).toBe("исходный.sql");
});

it("replaces only the selected document in the last physical column across file types", async () => {
  async function openText(name: string, append = false) {
    await act(async () => {
      explorer.onOpenFile!(localFile(name), append);
    });
    await vi.waitFor(() =>
      expect(
        host.querySelector(
          `[role="tab"][title="${name}"][aria-selected="true"]`,
        ),
      ).not.toBeNull(),
    );
  }
  await openText("план.md");
  expect(tabNames(0)).toEqual(["план.md"]);
  expect(tabNames(1)).toEqual(["План"]);

  await openText("данные.json", true);
  expect(tabNames(0)).toEqual(["план.md", "данные.json"]);
  await act(async () => {
    void explorer.onOpenDocument?.(
      { kind: "presentation", id: "deck" },
      false,
      new AbortController().signal,
      false,
    );
  });
  await vi.waitFor(() => expect(tabNames(0)).toEqual(["план.md", "Доклад"]));
  expect(tabNames(1)).toEqual(["План"]);

  await act(async () => {
    columns()[1].querySelector<HTMLButtonElement>('[role="tab"]')!.focus();
  });
  expectColumnDestination(1);
  await openText("справа.py");
  await vi.waitFor(() => expect(tabNames(1)).toEqual(["справа.py"]));
  expectColumnDestination(1);
  expect(tabNames(0)).toEqual(["план.md", "Доклад"]);
  await openText("справа.py");
  expect(tabNames(1)).toEqual(["справа.py"]);
});

it("finishes saving the replaced tab when another file is clicked during its save", async () => {
  const saved = Promise.withResolvers<void>();
  flushCanvas.mockImplementationOnce(() => saved.promise);
  const controller = new AbortController();
  await act(async () => {
    columns()[1].querySelector<HTMLButtonElement>('[role="tab"]')!.focus();
  });
  await act(async () => {
    void explorer.onOpenDocument?.({ kind: "presentation", id: "deck" }, false, controller.signal, false);
  });
  await vi.waitFor(() => expect(flushCanvas).toHaveBeenCalledOnce());
  await act(async () => {
    controller.abort();
    explorer.onOpenFile!(localFile("последний.txt"), false);
    saved.resolve();
  });
  await vi.waitFor(() => expect(tabNames(1)).toEqual(["последний.txt"]));
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("coalesces sequential replacements in one column and keeps every additional tab", async () => {
  await act(async () => {
    explorer.onOpenFile!(localFile("первый.txt"), false);
    explorer.onOpenFile!(localFile("второй.txt"), false);
    explorer.onOpenFile!(localFile("третий.txt"), true);
  });
  await vi.waitFor(() =>
    expect(tabNames(0)).toEqual(["второй.txt", "третий.txt"]),
  );
  expect(tabNames(1)).toEqual(["План"]);
});

it.each([{ leftTabs: [] }, { leftTabs: ["заметки.md"] }])(
  "restores the moved board and only occupied columns with remaining tabs $leftTabs",
  async ({ leftTabs }) => {
    async function reload() {
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
    }
    const key = `miracle:view:${workspaceId}`;
    localStorage.setItem(
      key,
      JSON.stringify({
        ...JSON.parse(localStorage.getItem(key)!),
        reversed: true,
        focusedPane: "sql",
      }),
    );
    await reload();
    await vi.waitFor(() => expect(tabNames(1)).toEqual(["исходный.sql"]));
    expect(tabNames(0)).toEqual([initialBoard.name]);
    if (leftTabs.length) {
      await act(async () =>
        named(columns()[0], '[role="tab"]', initialBoard.name).focus(),
      );
      await act(async () => {
        explorer.onOpenFile!(localFile(leftTabs[0]), true);
      });
      await vi.waitFor(() => expect(tabNames(0)).toContain(leftTabs[0]));
      await click(named(columns()[0], '[role="tab"]', initialBoard.name));
      await act(async () =>
        named(columns()[1], '[role="tab"]', "исходный.sql").focus(),
      );
    }
    await act(async () => {
      void explorer.onOpenDocument?.(
        { kind: "board", id: initialBoard.id },
        false,
        new AbortController().signal,
        false,
      );
    });
    const expectMovedBoard = () => {
      const boardColumn = leftTabs.length ? 1 : 0;
      expect(columns()).toHaveLength(boardColumn + 1);
      if (leftTabs.length) expect(tabNames(0)).toEqual(leftTabs);
      expect(tabNames(boardColumn)).toEqual([initialBoard.name]);
      const board = columns()[boardColumn];
      expect(JSON.parse(localStorage.getItem(key)!).focusedPane).toBe(board.dataset.pane);
      expect(board.querySelector('[role="tab"][aria-selected="true"]')).not.toBeNull();
    };
    await vi.waitFor(expectMovedBoard);
    await reload();
    await vi.waitFor(expectMovedBoard);
  },
);

it("routes notebook saves from output, tabs and workspace focus to the owning column", async () => {
  const fallback = globalThis.fetch;
  const writes: string[] = [];
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (url === "/api/jupyter/connections" && options?.method === "POST")
      return Response.json({ id: "qa", kernels: [{ name: "python", displayName: "Python" }] });
    if (url === "/api/jupyter/connections/qa/contents" && options?.method === "PUT") {
      writes.push(JSON.parse(String(options.body)).path);
      return Response.json({ lastModified: String(writes.length) });
    }
    if (url.startsWith("/api/jupyter/connections/qa/contents?")) {
      const path = new URL(url, "http://local").searchParams.get("path")!;
      return Response.json({
        type: "notebook", name: path, path, last_modified: "initial",
        content: { nbformat: 4, metadata: {}, cells: [{
          cell_type: "code", source: "1", metadata: {}, outputs: [{ output_type: "stream", name: "stdout", text: "1" }],
        }] },
      });
    }
    return fallback(url, options);
  });
  const directory = () => (
    explorer.remoteFiles!("", 0) as ReactElement<ComponentProps<typeof JupyterDirectory>>
  ).props;
  await act(async () => { await directory().workspace.connect({ sshHost: "qa", baseUrl: "http://localhost:8888/" }); });
  await act(async () => { await directory().onOpenNotebook!("left.ipynb", true); });
  await act(async () => { directory().onOpenBeside!("right.ipynb"); });
  const notebook = (column: number) => columns()[column].querySelector<HTMLElement>(".jupyter-notebook")!;
  await vi.waitFor(() => expect(notebook(1)?.getAttribute("aria-label")).toBe("right.ipynb"));
  const dirty = (column: number) => click(notebook(column).querySelector<HTMLElement>(".jupyter-add-cell")!);
  await dirty(0);
  await dirty(1);
  const leftTab = named(columns()[0], '[role="tab"]', "left.ipynb");
  expect((await pressTabShortcut(leftTab, "ы", "KeyS", "metaKey")).defaultPrevented).toBe(true);
  expect(writes).toEqual(["left.ipynb"]);
  const output = notebook(1).querySelector<HTMLElement>(".notebook-output-list pre")!;
  output.addEventListener("keydown", (event) => event.stopPropagation(), { once: true });
  expect((await pressTabShortcut(output, "s", "KeyS", "ctrlKey")).defaultPrevented).toBe(true);
  expect(writes).toEqual(["left.ipynb", "right.ipynb"]);
  await dirty(1);
  const toolbar = notebook(1).querySelector<HTMLButtonElement>('[aria-label="Сочетания клавиш ноутбука"]')!;
  expect((await pressTabShortcut(toolbar, "s", "KeyS", "metaKey", true)).defaultPrevented).toBe(true);
  expect(writes).toHaveLength(2);
  expect((await pressTabShortcut(document.body, "s", "KeyS", "ctrlKey")).defaultPrevented).toBe(true);
  expect(writes).toEqual(["left.ipynb", "right.ipynb", "right.ipynb"]);
  await dirty(1);
  expect((await pressTabShortcut(toolbar, "s", "KeyS", "metaKey")).defaultPrevented).toBe(true);
  expect(writes).toHaveLength(4);
  await dirty(1);
  await click(named(columns()[0], '[role="tab"]', "исходный.sql"));
  await pressTabShortcut(sqlInputIn(0), "s", "KeyS", "ctrlKey");
  expect(writes).toHaveLength(4);
  await click(toolbar);
  const closeHelp = dialog().querySelector<HTMLButtonElement>("button")!;
  expect((await pressTabShortcut(closeHelp, "s", "KeyS", "metaKey")).defaultPrevented).toBe(false);
  expect(writes).toHaveLength(4);
});

it.each([
  { run: "Выполнить выбранную ячейку", finishBeforeRead: false },
  { run: "Выполнить все ячейки", finishBeforeRead: true },
])(
  "opens another notebook from the tree without replacing a running tab ($run)",
  async ({ run, finishBeforeRead }) => {
    renderJupyterDirectory = true;
    const fallback = globalThis.fetch;
    const execution = Promise.withResolvers<void>();
    const secondRead = Promise.withResolvers<void>();
    const secondKernel = Promise.withResolvers<void>();
    const base = "/api/jupyter/connections/qa";
    const paths = ["first.ipynb", "second.ipynb"];
    vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
      if (url === "/api/jupyter/connections" && options.method === "POST")
        return Response.json({ id: "qa", kernels: [{ name: "python", displayName: "Python" }] });
      if (url === base + "/kernels") {
        const { path } = JSON.parse(String(options.body));
        if (path === paths[1]) await secondKernel.promise;
        return Response.json({ id: path === paths[0] ? "first-kernel" : "second-kernel" });
      }
      if (url === base + "/kernels/first-kernel/execute" || url === base + "/kernels/second-kernel/execute") {
        const first = url.endsWith("/first-kernel/execute");
        if (first) await execution.promise;
        return Response.json({
          status: "ok", persisted: true, source: "1", executionCount: 1,
          previousCellId: "one", cellId: "one", previousLastModified: "initial",
          lastModified: "finished", outputs: [{ output_type: "stream", name: "stdout", text: first ? "first done" : "second done" }],
        });
      }
      if (url.startsWith(base + "/contents?")) {
        const path = new URL(url, "http://localhost").searchParams.get("path");
        if (!path) return Response.json({
          type: "directory", content: paths.map(name => ({ name, path: name, type: "notebook" })),
        });
        if (path === paths[1]) await secondRead.promise;
        return Response.json({
          type: "notebook", name: path, path, last_modified: "initial",
          content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
            { id: "one", cell_type: "code", source: "1", metadata: {}, outputs: [], execution_count: null },
          ] },
        });
      }
      return fallback(url, options);
    });
    const directory = explorer.remoteFiles!("", 1) as ReactElement<ComponentProps<typeof JupyterDirectory>>;
    await act(async () => {
      await directory.props.workspace.connect({ sshHost: "qa", baseUrl: "http://localhost:8888/" });
    });
    const row = (name: string) => named(host, '[role="treeitem"]', name) as HTMLButtonElement;
    const tabStatus = (name: string) =>
      named(columns()[0], '[role="tab"]', name).parentElement?.dataset.notebookStatus;
    await click(row(paths[0]));
    await vi.waitFor(() => expect(tabNames(0)).toEqual([paths[0]]));
    await act(() => vi.dynamicImportSettled());
    await click(named(host, "button", run));
    expect(row(paths[1]).disabled).toBe(false);
    expect(row(paths[0]).hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(row(paths[1]).getAttribute("aria-keyshortcuts")).toBe("F2");
    await click(row(paths[1]));
    // Cover both orders: a slow kernel and a slow read of the next file.
    if (finishBeforeRead) await act(async () => execution.resolve());
    await act(async () => secondRead.resolve());
    await vi.waitFor(() => expect(tabNames(0)).toEqual(paths));
    expect(named(columns()[0], '[role="tab"]', paths[1]).getAttribute("aria-selected")).toBe("true");
    if (!finishBeforeRead) {
      expect(tabStatus(paths[0])).toBe("running");
      expect(tabStatus(paths[1])).toBeUndefined();
      const second = host.querySelector<HTMLElement>('.jupyter-notebook[aria-label="second.ipynb"]')!;
      await click(named(second, "button", "Выполнить выбранную ячейку"));
      expect(tabStatus(paths[1])).toBe("preparing");
      expect(second.textContent).toContain("Подготовка запуска");
      expect(second.textContent).not.toContain("В очереди");
      await act(async () => secondKernel.resolve());
      await vi.waitFor(() => expect(second.textContent).toContain("second done"));
      expect(tabStatus(paths[0])).toBe("running");
      expect(row(paths[0]).hasAttribute("aria-keyshortcuts")).toBe(false);
      await act(async () => execution.resolve());
      await vi.waitFor(() => expect(tabStatus(paths[0])).toBe("success"));
    }
    await click(named(columns()[0], '[role="tab"]', paths[0]));
    expect(tabStatus(paths[0])).toBeUndefined();
    expect(host.querySelector('.jupyter-notebook[aria-label="first.ipynb"]')?.textContent).toContain("first done");
    expect(row(paths[0]).getAttribute("aria-keyshortcuts")).toBe("F2");
  },
);

it("replaces successive notebooks in one column when the first read is delayed", async () => {
  const fallback = globalThis.fetch;
  const middleRead = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (url === "/api/jupyter/connections" && options?.method === "POST") {
      return Response.json({ id: "qa", kernels: [{ name: "python", displayName: "Python" }] });
    }
    if (url.startsWith("/api/jupyter/connections/qa/contents?")) {
      const path = new URL(url, "http://example.test").searchParams.get("path")!;
      if (path === "middle.ipynb") await middleRead.promise;
      return Response.json({
        type: "notebook", name: path, path, last_modified: "now",
        content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] },
      });
    }
    return fallback(url, options);
  });
  const directory = () => (
    explorer.remoteFiles!("", 0) as ReactElement<ComponentProps<typeof JupyterDirectory>>
  ).props;
  await act(async () => {
    await directory().workspace.connect({ sshHost: "qa", baseUrl: "http://localhost:8888/" });
  });
  await act(async () => { directory().onOpenNotebook!("first.ipynb", false); });
  await vi.waitFor(() => expect(tabNames(0)).toEqual(["first.ipynb"]));
  await act(async () => {
    directory().onOpenNotebook!("middle.ipynb", false);
    directory().onOpenNotebook!("last.ipynb", false);
  });
  await act(async () => { middleRead.resolve(); });
  await vi.waitFor(() => expect(tabNames(0)).toEqual(["last.ipynb"]));
  expect(tabNames(1)).toEqual([initialBoard.name]);
});

const newBoard = { id: "new-empty-board", name: "Новая доска" };

it("keeps the Jupyter create dialog above the current editor until the new file opens", async () => {
  renderJupyterDirectory = true;
  const fallback = globalThis.fetch;
  const pending = Promise.withResolvers<void>();
  const file = (name: string) => ({ name, path: name, type: "file" });
  const first = file("old.py");
  const next = file("new.py");
  let created = false;
  let readingNewFile = false;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    if (url === "/api/jupyter/connections" && options.method === "POST")
      return Response.json({ id: "qa", kernels: [] });
    if (url === "/api/jupyter/connections/qa/contents?path=")
      return Response.json({
        type: "directory", content: created ? [first, next] : [first],
      });
    if (url === "/api/jupyter/connections/qa/files" && options.method === "POST") {
      created = true;
      return Response.json(next);
    }
    if (url.startsWith("/api/jupyter/connections/qa/files?")) {
      const path = new URL(url, "http://localhost").searchParams.get("path")!;
      if (path === next.path) {
        readingNewFile = true;
        await pending.promise;
      }
      return Response.json({
        path, name: path, kind: "text", content: "", writable: true, lastModified: "t1",
      });
    }
    return fallback(url, options);
  });
  const directory = explorer.remoteFiles!("", 1) as ReactElement<ComponentProps<typeof JupyterDirectory>>;
  await act(async () => {
    await directory.props.workspace.connect({ sshHost: "qa", baseUrl: "http://localhost:8888/" });
  });
  await click(named(host, '[role="treeitem"]', first.name));
  const previous = host.querySelector(".jupyter-file-editor")!;
  expect(previous).toBeTruthy();
  await key(named(host, "button", "Создать в Jupyter"), "Enter");
  await click(named(document, '[role="menuitem"]', "Новый файл…"));
  const form = dialog().querySelector("form")!;
  const input = form.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, next.name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => form.requestSubmit());
  expect(readingNewFile).toBe(true);
  expect(form.isConnected).toBe(true);
  expect(input.disabled).toBe(true);
  expect(previous.closest("[hidden]")).toBeNull();
  await act(async () => pending.resolve());
  expect(form.isConnected).toBe(false);
  expect(previous.isConnected).toBe(true);
  expect(previous.closest("[hidden]")).not.toBeNull();
  expect(tabNames(0)).toEqual([first.name, next.name]);
  expect(host.querySelector(".workspace-document-body:not([hidden]) .project-file-path")?.textContent).toBe(next.path);
});

function renderedBoards() {
  return [...host.querySelectorAll(".board-workspace")]
    .filter((canvas) => !canvas.closest("[hidden],[inert]"))
    .map((canvas) => ({
      name: canvas.getAttribute("aria-label"),
      nodes: canvas.querySelector("[data-flow-nodes]")?.getAttribute("data-flow-nodes"),
    }));
}

async function mountBoardsWithDelayedRead(delayedId: string) {
  await act(async () => root.unmount());
  realCanvas = true;
  const records = new Map<string, Board>();
  for (const { id, name } of [initialBoard, nextBoard, lastBoard]) {
    records.set(id, {
      id, name, revision: 1, updatedAt: "2026-12-07T10:00:00Z",
      document: {
        schemaVersion: 1, edges: [],
        nodes: [{
          id: id + "-note", type: "artifact", position: { x: 10, y: 10 },
          data: { kind: "note", title: name, text: name },
        }],
      },
    });
  }
  const requested = vi.fn();
  const read = Promise.withResolvers<void>();
  const fallback = globalThis.fetch;
  vi.stubGlobal("fetch", async (path: string, options: RequestInit = {}) => {
    if (path === "/api/boards" && options.method === "POST") {
      const { name, document } = JSON.parse(String(options.body));
      const board: Board = {
        id: newBoard.id, name, document, revision: 1, updatedAt: "2026-12-07T11:00:00Z",
      };
      records.set(board.id, board);
      return Response.json(board);
    }
    if (path === "/api/boards") {
      const summaries = [...records.values()].map(({ document, ...summary }) => summary);
      return Response.json(summaries);
    }
    if (path === "/api/boards?kind=presentation") return Response.json([]);
    if (path.startsWith("/api/boards/")) {
      const id = path.slice("/api/boards/".length);
      requested(id);
      if (id === delayedId) await read.promise;
      const board = records.get(id);
      return board ? Response.json(board) : new Response(null, { status: 404 });
    }
    return fallback(path, options);
  });
  root = createRoot(host);
  await act(async () => root.render(createElement(App)));
  await vi.waitFor(() => expect(renderedBoards()).toEqual([{
    name: initialBoard.name, nodes: initialBoard.id + "-note",
  }]));
  return { requested, read };
}

it.each(["empty tile", "column menu"] as const)(
  "keeps the board created from the %s when an earlier explorer read finishes",
  async (entry) => {
    const { requested, read } = await mountBoardsWithDelayedRead(nextBoard.id);
    if (entry === "empty tile") {
      await key(named(host, "button", "Вид и раскладка"), "Enter");
      await click(named(document, '[role="menuitemradio"]', "Скрыть все панели"));
      expect(columns()).toHaveLength(0);
    } else {
      await act(async () => named(columns()[1], '[role="tab"]', initialBoard.name).focus());
    }
    let pending: Promise<void> | undefined;
    const emptyBoard = [{ name: newBoard.name, nodes: "" }];
    try {
      await act(async () => {
        pending = explorer.onOpenDocument?.(
          { kind: "board", id: nextBoard.id }, false, new AbortController().signal, false,
        );
      });
      await vi.waitFor(() => expect(requested).toHaveBeenCalledWith(nextBoard.id));
      if (entry === "empty tile") {
        const tiles = host.querySelector<HTMLElement>(".workbench-empty")!;
        await click(named(tiles, "button", "Создать доску"));
      } else {
        await choose(1, "Доска");
      }
      await click(named(dialog(), "button", "Сохранить"));
      await vi.waitFor(() => expect(renderedBoards()).toEqual(emptyBoard));
    } finally {
      await act(async () => read.resolve());
      await act(async () => { await pending; });
    }
    expect(renderedBoards()).toEqual(emptyBoard);
    const column = columns()[entry === "empty tile" ? 0 : 1];
    expect(column.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim())
      .toBe(newBoard.name);
  },
);

it("keeps a later explorer selection when a newly created board finishes loading", async () => {
  const { requested, read } = await mountBoardsWithDelayedRead(newBoard.id);
  const target = [{ name: lastBoard.name, nodes: lastBoard.id + "-note" }];
  try {
    await choose(1, "Доска");
    await click(named(dialog(), "button", "Сохранить"));
    await vi.waitFor(() => expect(requested).toHaveBeenCalledWith(newBoard.id));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await openBoardFromTree(lastBoard.id);
    await vi.waitFor(() => expect(requested).toHaveBeenCalledWith(lastBoard.id));
  } finally {
    await act(async () => read.resolve());
  }
  await vi.waitFor(() => expect(renderedBoards()).toEqual(target));
  expect(columns()[1].querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim())
    .toBe(lastBoard.name);
});

it("replaces a board in one visible commit after loading its successor and saving the original", async () => {
  const ready = Promise.withResolvers<void>();
  const save = Promise.withResolvers<void>();
  const mounted = vi.fn();
  delayedCanvas = { id: nextBoard.id, ready: ready.promise, mounted };
  flushCanvas.mockImplementationOnce(() => save.promise);
  await act(async () =>
    named(columns()[1], '[role="tab"]', initialBoard.name).focus(),
  );
  const neighbor = columns()[0].querySelector('[aria-label="SQL в редакторе"]');
  expect(neighbor).not.toBeNull();

  function frame() {
    const [left, right] = columns();
    return {
      left: tabNames(0),
      sameNeighbor:
        left.contains(neighbor) && !neighbor!.closest("[hidden],[inert]"),
      right: tabNames(1),
      selected: right
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent?.trim(),
      visibleCanvas: visibleCanvasIds(right),
    };
  }
  const expected = (doc: { id: string; name: string }) => ({
    left: ["исходный.sql"],
    sameNeighbor: true,
    right: [doc.name],
    selected: doc.name,
    visibleCanvas: [doc.id],
  });
  const oldFrame = expected(initialBoard);
  const newFrame = expected(nextBoard);
  expect(frame()).toEqual(oldFrame);
  const frames: ReturnType<typeof frame>[] = [];
  observeCommit = () => {
    frames.push(frame());
  };

  await openBoardFromTree(nextBoard.id);
  await vi.waitFor(() => expect(mounted).toHaveBeenCalled());
  expect(frame()).toEqual(oldFrame);
  await act(async () => {
    ready.resolve();
  });
  await vi.waitFor(() => expect(flushCanvas).toHaveBeenCalledOnce());
  expect(frame()).toEqual(oldFrame);
  await act(async () => {
    save.resolve();
  });
  await vi.waitFor(() => expect(frame()).toEqual(newFrame));

  const distinct = frames.filter(
    (entry, index) =>
      index === 0 ||
      JSON.stringify(entry) !== JSON.stringify(frames[index - 1]),
  );
  expect(distinct).toEqual([oldFrame, newFrame]);
});

it("keeps the active board after a lookup error and adds an Alt-opened board alongside it", async () => {
  await act(async () =>
    named(columns()[1], '[role="tab"]', initialBoard.name).focus(),
  );
  await openBoardFromTree("missing-board");
  await vi.waitFor(() =>
    expect(host.textContent).toContain("Документ больше не доступен"),
  );
  expect(tabNames(1)).toEqual([initialBoard.name]);
  expect(
    columns()[1]
      .querySelector('[data-canvas-id="original-board"]')
      ?.closest("[hidden],[inert]"),
  ).toBeNull();

  await openBoardFromTree(nextBoard.id, true);
  await vi.waitFor(() =>
    expect(tabNames(1)).toEqual([initialBoard.name, nextBoard.name]),
  );
  expect(
    named(columns()[1], '[role="tab"]', nextBoard.name).getAttribute(
      "aria-selected",
    ),
  ).toBe("true");
  expect(tabNames(0)).toEqual(["исходный.sql"]);
});

it("shows the latest board without waiting for a superseded board to finish loading", async () => {
  const slow = Promise.withResolvers<void>();
  const mounted = vi.fn();
  delayedCanvas = { id: nextBoard.id, mounted, ready: slow.promise };
  await act(async () =>
    named(columns()[1], '[role="tab"]', initialBoard.name).focus(),
  );
  const titles = new Set<string | undefined>();
  const visible = new Set<string | undefined>();
  observeCommit = () => {
    for (const title of tabNames(1)) titles.add(title);
    for (const id of visibleCanvasIds(columns()[1])) visible.add(id);
  };
  await openBoardFromTree(nextBoard.id);
  await vi.waitFor(() => expect(mounted).toHaveBeenCalled());
  try {
    await openBoardFromTree(lastBoard.id);
    await vi.waitFor(() => {
      expect(tabNames(1)).toEqual([lastBoard.name]);
      expect(visibleCanvasIds(columns()[1])).toEqual([lastBoard.id]);
    });
  } finally {
    await act(async () => {
      slow.resolve();
    });
  }
  expect(titles).toEqual(new Set([initialBoard.name, lastBoard.name]));
  expect(visible).toEqual(new Set([initialBoard.id, lastBoard.id]));
  expect(tabNames(1)).toEqual([lastBoard.name]);
});

async function rightSqlWorkspace(secondQuerySql = "") {
  await act(async () => root.unmount());
  localStorage.clear();
  const events = new ProjectSync();
  const queries = [1, 2, 3].map((n) => ({
    id: "saved-" + n,
    name: `query_${n}.sql`,
    sql: ["SELECT 42 AS answer", secondQuerySql, ""][n - 1],
    connectionId: LOCAL_DUCKDB_ID,
    revision: 1,
    updatedAt: "now",
  }));
  let requested = queries[0];
  const savedQueries = new Map(
    queries.map((query) => ["/api/queries/" + query.id, query]),
  );
  const fallback = globalThis.fetch;
  const service = editorApi(
    async (url, options) => {
      if (url.startsWith("/api/queries/")) {
        if (options.method === "DELETE") {
          savedQueries.delete(url);
          return new Response(null, { status: 204 });
        }
        const query = savedQueries.get(url);
        return query
          ? Response.json(query)
          : Response.json({}, { status: 404 });
      }
      return fallback(url, options);
    },
    () => workspaceId,
    () => requested,
  );
  const leftEditor = await (await service("/api/editor-documents/query", {
    method: "POST",
    body: JSON.stringify({ id: crypto.randomUUID(), name: "left.sql", sql: "SELECT 1" }),
  })).json();
  const firstId = crypto.randomUUID();
  await service("/api/editor-documents/query", {
    method: "POST",
    body: JSON.stringify({ id: firstId, queryId: queries[0].id }),
  });
  const published = Promise.withResolvers<void>();
  const responseAllowed = Promise.withResolvers<void>();
  const deleting = Promise.withResolvers<void>();
  const deleteAllowed = Promise.withResolvers<void>();
  let secondEditorId: string;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    if (url === "/api/editor-documents/query" && options.method === "POST") {
      const { id, queryId } = JSON.parse(String(options.body));
      requested = queries.find((query) => query.id === queryId)!;
      const response = await service(url, options);
      if (queryId === queries[1].id) {
        secondEditorId = id;
        const editor = await response.clone().json();
        events.emit({ id: 1, type: "editor.updated", data: editor });
        published.resolve();
        await responseAllowed.promise;
      }
      return response;
    }
    if (
      options.method === "DELETE" &&
      url === "/api/editor-documents/" + secondEditorId
    ) {
      deleting.resolve();
      await deleteAllowed.promise;
    }
    return service(url, options);
  });
  localStorage.setItem(
    `miracle:view:${workspaceId}`,
    JSON.stringify({
      paneMode: "editors",
      focusedPane: "secondary",
      explorer: "queries",
    }),
  );
  localStorage.setItem(
    recoveryKey(workspaceId) + ":active:columns",
    JSON.stringify({
      secondary: [firstId],
      selected: [leftEditor.id, firstId],
    }),
  );
  async function mountApp() {
    root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: events },
          createElement(
            Profiler,
            { id: "workspace", onRender: () => observeCommit?.() },
            createElement(App),
          ),
        ),
      ),
    );
  }
  await mountApp();
  await vi.waitFor(() => expect(tabNames(1)).toEqual([queries[0].name]));
  function frame() {
    const [left, right] = columns();
    return {
      left: tabNames(0),
      leftHasSql: hasVisibleSql(left),
      right: tabNames(1),
      selected: right
        .querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent?.trim(),
    };
  }
  const expected = (name: string) => ({
    left: [leftEditor.name],
    leftHasSql: true,
    right: [name],
    selected: name,
  });
  expect(frame()).toEqual(expected(queries[0].name));
  const frames = recordFrames(frame);
  async function selectQuery(
    index: number,
    signal = new AbortController().signal,
  ) {
    await act(async () => {
      void explorer.onOpenDocument?.(
        { kind: "query", id: queries[index].id },
        false,
        signal,
        false,
      );
    });
  }
  return {
    queries,
    leftQueryId: leftEditor.queryId,
    frames,
    frame,
    expected,
    selectQuery,
    published,
    responseAllowed,
    deleting,
    deleteAllowed,
    mountApp,
  };
}

it("replaces saved SQL in the right column without a ghost editor on the left or a duplicate tab on the right", async () => {
  const {
    queries,
    frames,
    frame,
    expected,
    selectQuery,
    published,
    responseAllowed,
    deleting,
    deleteAllowed,
  } = await rightSqlWorkspace();
  try {
    await selectQuery(1);
    await published.promise;
    await act(async () => {
      responseAllowed.resolve();
    });
    await vi.waitFor(() => expect(tabNames(1)).toEqual([queries[1].name]));
    await selectQuery(2);
    await deleting.promise;
  } finally {
    await act(async () => {
      responseAllowed.resolve();
      deleteAllowed.resolve();
    });
  }
  await vi.waitFor(() => expect(frame()).toEqual(expected(queries[2].name)));
  expect(frames).toEqual(queries.map((query) => expected(query.name)));
});

it("keeps a cancelled saved query on disk without reopening its editor on the left or after reload", async () => {
  const {
    queries,
    leftQueryId,
    frames,
    frame,
    expected,
    selectQuery,
    published,
    responseAllowed,
    deleteAllowed,
    mountApp,
  } = await rightSqlWorkspace("SELECT 'saved on disk'");
  const controller = new AbortController();
  await selectQuery(1, controller.signal);
  await published.promise;
  controller.abort();
  await selectQuery(2);
  await act(async () => {
    responseAllowed.resolve();
    deleteAllowed.resolve();
  });
  await vi.waitFor(() => expect(tabNames(1)).toEqual([queries[2].name]));

  const visibleFrames = [...frames];
  observeCommit = undefined;
  await act(async () => root.unmount());
  await mountApp();
  await vi.waitFor(() => expect(tabNames(1)).toEqual([queries[2].name]));
  expect(frame()).toEqual(expected(queries[2].name));
  const editors = (await (await fetch("/api/editor-documents")).json()) as {
    queryId: string;
  }[];
  expect(editors.map((editor) => editor.queryId)).toEqual([leftQueryId, queries[2].id]);
  const savedQuery = await fetch("/api/queries/" + queries[1].id);
  expect(savedQuery.status).toBe(200);
  expect(await savedQuery.json()).toEqual(queries[1]);
  expect(visibleFrames).toEqual([
    expected(queries[0].name),
    expected(queries[2].name),
  ]);
});

it("switches directly from SQL to a ready board while closing the SQL editor", async () => {
  const ready = Promise.withResolvers<void>();
  const mounted = vi.fn();
  delayedCanvas = { id: nextBoard.id, mounted, ready: ready.promise };
  const remove = Promise.withResolvers<void>();
  const closing = vi.fn();
  const fallback = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, options?: RequestInit) => {
    if (
      url.startsWith("/api/editor-documents/") &&
      options?.method === "DELETE"
    ) {
      closing();
      await remove.promise;
    }
    return fallback(url, options);
  });
  const neighbor = columns()[1].querySelector(
    '[data-canvas-id="original-board"]',
  );
  expect(neighbor).not.toBeNull();
  const frame = () => {
    const [left, right] = columns();
    return {
      tabs: tabNames(0),
      sql: hasVisibleSql(left),
      boards: visibleCanvasIds(left),
      neighbor:
        right.contains(neighbor) && !neighbor!.closest("[hidden],[inert]"),
    };
  };
  const sqlFrame = {
    tabs: ["исходный.sql"],
    sql: true,
    boards: [],
    neighbor: true,
  };
  const boardFrame = {
    tabs: [nextBoard.name],
    sql: false,
    boards: [nextBoard.id],
    neighbor: true,
  };
  const frames = recordFrames(frame);
  try {
    await openBoardFromTree(nextBoard.id);
    await vi.waitFor(() => expect(mounted).toHaveBeenCalled());
    expect(frame()).toEqual(sqlFrame);
    await act(async () => {
      ready.resolve();
    });
    await vi.waitFor(() => expect(closing).toHaveBeenCalledOnce());
    expect(frame()).toEqual(boardFrame);
  } finally {
    await act(async () => {
      remove.resolve();
    });
  }
  expect(frames).toEqual([sqlFrame, boardFrame]);
});

it("retains the original SQL when a board cannot load or its SQL editor cannot close", async () => {
  const [original] = await (await fetch("/api/editor-documents")).json();
  const ready = Promise.withResolvers<void>();
  const mounted = vi.fn();
  delayedCanvas = { id: nextBoard.id, mounted, ready: ready.promise };
  const cannotClose = vi.fn(() =>
    Response.json({ error: "Не удалось закрыть SQL" }, { status: 500 }),
  );
  const fallback = globalThis.fetch;
  vi.stubGlobal("fetch", (url: string, options?: RequestInit) =>
    url === "/api/editor-documents/" + original.id &&
    options?.method === "DELETE"
      ? Promise.resolve(cannotClose())
      : fallback(url, options),
  );
  const failedOpenFrames = recordFrames(() => ({
    tabs: tabNames(0),
    sql: hasVisibleSql(columns()[0]),
  }));
  await openBoardFromTree(nextBoard.id);
  await vi.waitFor(() => expect(mounted).toHaveBeenCalled());
  await act(async () => {
    ready.reject(new Error("Board unavailable"));
  });
  await vi.waitFor(() =>
    expect(host.textContent).toContain("Не удалось открыть выбранный документ"),
  );
  observeCommit = undefined;
  expect(cannotClose).not.toHaveBeenCalled();
  expect(failedOpenFrames).toEqual([{ tabs: ["исходный.sql"], sql: true }]);

  delayedCanvas = undefined;
  await openBoardFromTree(nextBoard.id);
  await vi.waitFor(() => expect(cannotClose).toHaveBeenCalledOnce());
  const tab = named(columns()[0], '[role="tab"]', "исходный.sql");
  await click(tab);
  expect(tab.getAttribute("aria-selected")).toBe("true");
  expect(hasVisibleSql(columns()[0])).toBe(true);
  expect(await (await fetch("/api/editor-documents")).json()).toEqual([
    original,
  ]);
});
