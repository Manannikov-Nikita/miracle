// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../src/client/App";
import { saveCanvasTabs } from "../src/client/canvas-tabs";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import { emptyPresentationDocument } from "../src/shared/presentation";
import { editorApi } from "./helpers/editor-api";

// Keep the real App, column menus, SQL editor lifecycle and document tabs.
// Geometry, Monaco workers and canvas drawing are outside this interaction.
vi.mock("../src/client/components/Explorer", () => ({ default: () => null }));
vi.mock("../src/client/agents/AgentAssistant", () => ({ default: () => null }));
vi.mock("../src/client/agents/ProjectSync", async (original) => ({
  ...(await original<typeof import("../src/client/agents/ProjectSync")>()),
  ProjectSyncProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../src/client/board/BoardWorkspace", () => ({
  default: ({ documentId }: { documentId?: string }) =>
    createElement("output", { "data-canvas-id": documentId }),
}));
vi.mock("@monaco-editor/react", () => ({
  default: () => createElement("textarea", { "aria-label": "SQL в редакторе" }),
  loader: { config() {} },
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

const workspaceId = "create-menu-workspace";
const initialBoard = {
  id: "original-board",
  name: "План",
  kind: "board",
  slot: "board",
} as const;
let host: HTMLDivElement;
let root: Root;
const created: string[] = [];

beforeEach(async () => {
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
  localStorage.setItem(
    `miracle:view:${workspaceId}`,
    JSON.stringify({
      paneMode: "split",
      focusedPane: "sql",
      explorer: null,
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
  await act(async () => root.render(createElement(App)));
  await vi.waitFor(() => expect(tabNames(0)).toEqual(["исходный.sql"]));
  expect(tabNames(1)).toEqual([initialBoard.name]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

function columns() {
  return [...host.querySelectorAll<HTMLElement>(".pane-host:not([inert])")];
}
function tabNames(column: number) {
  return [...columns()[column].querySelectorAll('[role="tab"]')].map((tab) =>
    tab.textContent?.trim(),
  );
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
    await key(trigger, "Enter");
  }
  const menu = document.querySelector<HTMLElement>('[role="menu"]');
  expect(menu).not.toBeNull();
  expect(
    [...menu!.querySelectorAll('[role="menuitem"]')]
      .map((item) => item.textContent?.trim())
      .sort(),
  ).toEqual(["Доска", "Презентация", "SQL-файл"].sort());
  return menu!;
}
async function choose(column: number, label: string) {
  const menu = await openMenu(column);
  await click(named(menu, '[role="menuitem"]', label));
}
function dialog() {
  const element = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(element).not.toBeNull();
  return element!;
}

it("leaves both columns untouched on opening, dismissing or cancelling document creation", async () => {
  const menu = await openMenu(0, true);
  expect(created).toEqual([]);
  expect(tabNames(0)).toEqual(["исходный.sql"]);
  expect(tabNames(1)).toEqual([initialBoard.name]);
  await key(menu, "Escape");
  expect(document.querySelector('[role="menu"]')).toBeNull();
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
});
