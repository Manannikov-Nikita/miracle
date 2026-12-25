// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "../src/client/App";
import { saveCanvasTabs } from "../src/client/canvas-tabs";
import type { CanvasHandle } from "../src/client/canvas-workspace";
import { api } from "../src/client/api";
import type { SqlSourceRequest } from "../src/client/components/SqlWorkspace";
import type { SqlWorkspaceColumns } from "../src/client/components/sql-column-layout";
import type { QueryRun } from "../src/shared/types";

const captured = vi.hoisted(() => ({
  onOpenRun: undefined as ((id: string) => Promise<void>) | undefined,
  sourceToOpen: null as SqlSourceRequest | null,
  workspaceId: "",
  editorVisible: undefined as boolean | undefined,
  flushCanvas: vi.fn(async (_id: string) => {}),
}));

vi.mock("../src/client/api", () => ({
  api: vi.fn(async () => []),
  json: JSON.stringify,
  openLocalSession: vi.fn(async () => ({ workspaceId: "pane-workspace" })),
}));
vi.mock("../src/client/agents/ProjectSync", () => ({
  ProjectSyncProvider: ({ children }: { children: ReactNode }) => children,
  useProjectSync: () => null,
}));
vi.mock("../src/client/agents/AgentAssistant", () => ({
  default: ({ onOpenRun }: { onOpenRun: (id: string) => Promise<void> }) => {
    captured.onOpenRun = onOpenRun;
    return null;
  },
}));
vi.mock("../src/client/components/Explorer", async () => {
  const { createElement } = await import("react");
  return {
    default: ({
      kind,
      remoteFiles,
    }: {
      kind: string;
      remoteFiles?: (filter: string, level: number) => ReactNode;
    }) =>
      createElement(
        "aside",
        { "aria-label": "Test explorer" },
        kind,
        kind === "queries" && remoteFiles?.("", 2),
      ),
  };
});
vi.mock("../src/client/components/SqlWorkspace", async () => {
  const { createElement, useEffect, useState } = await import("react");
  return {
    default: ({
      columns,
      onCollapse,
      sourceToOpen,
      workspaceId,
      visible,
    }: {
      columns: SqlWorkspaceColumns;
      onCollapse: () => void;
      sourceToOpen: SqlSourceRequest | null;
      workspaceId: string;
      visible?: boolean;
    }) => {
      captured.sourceToOpen = sourceToOpen;
      captured.workspaceId = workspaceId;
      captured.editorVisible = visible;
      const [sql, setSql] = useState("select 1");
      const reportCount = columns.onDocumentCountChange;
      useEffect(() => {
        reportCount?.(0, 1);
        reportCount?.(1, 0);
        reportCount?.(2, 0);
        reportCount?.(3, 0);
      }, [workspaceId, reportCount]);
      return createElement(
        "section",
        { "data-testid": "sql-content" },
        createElement("input", {
          "aria-label": "Test SQL draft",
          value: sql,
          onChange: (event: { target: { value: string } }) =>
            setSql(event.target.value),
        }),
        createElement(
          "button",
          { onClick: () => onCollapse() },
          "Collapse SQL",
        ),
      );
    },
  };
});
vi.mock("../src/client/board/BoardWorkspace", async () => {
  const { createElement, useLayoutEffect } = await import("react");
  const { useCanvasWorkspace } = await import("../src/client/canvas-workspace");
  return {
    default: ({
      kind = "board",
      active,
      documentId,
    }: {
      kind?: "board" | "presentation";
      active?: boolean;
      documentId?: string;
    }) => {
      const workspace = useCanvasWorkspace();
      useLayoutEffect(() => {
        if (!documentId) return;
        return workspace?.register(kind, {
          destination: () => ({ kind, boardId: documentId }),
          flush: () => captured.flushCanvas(documentId),
        } as CanvasHandle, documentId);
      }, [workspace, kind, documentId]);
      return createElement("section", {
        "data-testid": kind + "-content",
        "data-active": active,
      });
    },
  };
});

describe("independent workspace panes on desktop", () => {
  let host: HTMLDivElement;
  let root: Root;
  const viewKey = "miracle:view:pane-workspace";

  beforeEach(() => {
    captured.onOpenRun = undefined;
    captured.sourceToOpen = null;
    captured.workspaceId = "";
    captured.editorVisible = undefined;
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("innerWidth", 980);
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width:1023px)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    // Keep the actual resizable components and their imperative API. jsdom has
    // no element geometry, so physical sizing is covered by the browser check.
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
      setTimeout(() => callback(performance.now()), 0),
    );
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    saveCanvasTabs("pane-workspace", {
      tabs: [
        { id: "board-example", kind: "board", slot: "board", name: "Расходы" },
        { id: "presentation-example", kind: "presentation", slot: "presentation", name: "План запуска" },
      ],
      selected: { board: "board-example", presentation: "presentation-example" },
      library: {},
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  function button(label: string) {
    const found = host.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
    expect(found, label).not.toBeNull();
    return found!;
  }
  function pane(name: "sql" | "board" | "presentation") {
    return host.querySelector<HTMLElement>(`[data-testid="${name}-content"]`)!;
  }
  function expectPanes(sql: boolean, board: boolean) {
    expect(captured.editorVisible).toBe(sql);
    expect(pane("sql").closest(".pane-host")?.hasAttribute("inert")).toBe(!sql);
    expect(pane("board").closest(".pane-host")?.hasAttribute("inert")).toBe(
      !board,
    );
    expect(Boolean(pane("sql").closest("[hidden]"))).toBe(!sql && !board);
    expect(Boolean(pane("board").closest("[hidden]"))).toBe(!sql && !board);
  }
  async function settle() {
    await act(() => vi.dynamicImportSettled());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }

  it("scrolls overflowing column tabs with the wheel and releases gestures it cannot use", async () => {
    await render("split");
    const strip = pane("board")
      .closest(".pane-host")!
      .querySelector<HTMLElement>('[role="tablist"]')!;
    const tab = strip.querySelector<HTMLElement>('[role="tab"]')!;
    let contentWidth = 500;
    Object.defineProperties(strip, {
      clientWidth: { value: 200 },
      scrollWidth: { get: () => contentWidth },
    });
    function wheel(init: WheelEventInit) {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      tab.dispatchEvent(event);
      return event.defaultPrevented;
    }

    expect(wheel({ deltaY: 72 })).toBe(true);
    expect(strip.scrollLeft).toBe(72);
    expect(wheel({ deltaY: -24 })).toBe(true);
    expect(strip.scrollLeft).toBe(48);
    expect(wheel({ deltaY: 40, ctrlKey: true })).toBe(false);
    expect(wheel({ deltaY: 40, shiftKey: true })).toBe(false);
    expect(wheel({ deltaX: 36, deltaY: 2 })).toBe(false);
    expect(strip.scrollLeft).toBe(48);

    expect(wheel({ deltaY: 2, deltaMode: WheelEvent.DOM_DELTA_LINE })).toBe(true);
    expect(strip.scrollLeft).toBe(80);
    expect(wheel({ deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_PAGE })).toBe(true);
    expect(strip.scrollLeft).toBe(280);
    expect(wheel({ deltaY: 40 })).toBe(true);
    expect(strip.scrollLeft).toBe(300);
    expect(wheel({ deltaY: 10 })).toBe(false);
    expect(strip.scrollLeft).toBe(300);
    strip.scrollLeft = 0;
    expect(wheel({ deltaY: -10 })).toBe(false);
    contentWidth = strip.clientWidth;
    expect(wheel({ deltaY: 10 })).toBe(false);
    expect(strip.scrollLeft).toBe(0);
  });

  it("opens saved color settings from the bottom navigation group without resetting panes", async () => {
    await render("split");
    const settings = button("Настройки");
    expect(
      settings.closest('[aria-label="Управление рабочей областью"]'),
    ).not.toBeNull();
    await act(async () => {
      settings.focus();
      settings.click();
    });
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Сохранённые цвета");
    expectPanes(true, true);
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[role="dialog"] [aria-label="Закрыть"]',
        )!
        .click(),
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await settle();
    expect(document.activeElement).toBe(settings);
  });
  async function render(mode: "sql" | "board" | "split") {
    localStorage.setItem(
      viewKey,
      JSON.stringify({
        paneMode: mode,
        mobileTab: mode === "board" ? "board" : "sql",
        explorer: "sources",
      }),
    );
    await act(async () => root.render(createElement(App)));
    await settle();
  }
  function documentTab(name: string) {
    const tab = [
      ...host.querySelectorAll<HTMLElement>('.pane-host:not([inert]) [role="tab"]'),
    ].find((button) => button.textContent?.trim() === name);
    expect(tab, name).toBeDefined();
    return tab!;
  }
  async function preset(name: string) {
    await menuItems("Вид и раскладка");
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((item) => item.textContent?.trim() === name);
    expect(option, name).toBeDefined();
    await act(async () => option!.click());
    await settle();
  }
  async function hideColumn(name: "sql" | "board" | "presentation") {
    const trigger = pane(name)
      .closest(".pane-host")!
      .querySelector<HTMLElement>('[aria-label^="Действия колонки"]')!;
    await choose(trigger, "Скрыть колонку");
  }
  async function choose(menu: string | HTMLElement, label: string) {
    const option = (await menuItems(menu)).find(
      (item) => item.textContent?.trim() === label,
    );
    expect(option, label).toBeDefined();
    await act(async () => option!.click());
    await settle();
  }
  async function click(label: string) {
    await act(async () => button(label).click());
    await settle();
  }

  it("opens an agent run in the mounted editor and leaves panes untouched when loading fails", async () => {
    await render("board");
    expectPanes(false, true);
    const sql = pane("sql");
    const board = pane("board");
    const run: QueryRun = {
      id: "agent/run",
      status: "completed",
      startedAt: "2026-11-07T10:00:00.000Z",
      finishedAt: "2026-11-07T10:01:00.000Z",
      resultSetId: "agent-result",
      rowCount: 2,
      source: {
        connectionId: "agent-connection",
        database: "warehouse",
        catalog: "analytics",
        schema: "reports",
        sql: "select count(*) from trips where day = :date",
        dateRange: {
          startDate: "2026-11-01",
          endDate: "2026-11-02",
          granularity: "day",
          retries: 2,
        },
      },
    };
    vi.mocked(api).mockClear().mockResolvedValueOnce(run);
    expect(captured.onOpenRun).toBeTypeOf("function");
    await act(async () => captured.onOpenRun!(run.id));
    await settle();

    expectPanes(true, true);
    expect(pane("sql")).toBe(sql);
    expect(pane("board")).toBe(board);
    expect(captured.workspaceId).toBe("pane-workspace");
    expect(captured.sourceToOpen).toEqual({ source: run.source, run });
    // Opening existing results is a read; the App must not execute SQL again.
    expect(vi.mocked(api).mock.calls).toEqual([
      ["/api/query-runs/agent%2Frun"],
    ]);

    await hideColumn("sql");
    const previousSource = captured.sourceToOpen;
    const failure = new Error("Запрос больше не доступен");
    vi.mocked(api).mockClear().mockRejectedValueOnce(failure);
    await act(async () => {
      await expect(captured.onOpenRun!("missing-run")).rejects.toBe(failure);
    });
    await settle();

    expectPanes(false, true);
    expect(pane("sql")).toBe(sql);
    expect(pane("board")).toBe(board);
    expect(captured.sourceToOpen).toBe(previousSource);
    expect(vi.mocked(api).mock.calls).toEqual([
      ["/api/query-runs/missing-run"],
    ]);
  });

  it("switches between pane presets and preserves the mounted workspaces and focus", async () => {
    await render("split");
    const sql = pane("sql");
    const board = pane("board");
    const presentation = pane("presentation");
    await preset("Доска и презентация");
    expectPanes(false, true);
    await act(async () => {
      board.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(board.dataset.active).toBe("true");
    expect(presentation.dataset.active).toBe("false");
    await act(async () => {
      presentation.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(presentation.dataset.active).toBe("true");
    expect(board.dataset.active).toBe("false");
    await preset("Редактор и презентация");
    expectPanes(true, false);
    expect(presentation.closest(".pane-host")!.hasAttribute("inert")).toBe(false);
    await hideColumn("sql");
    expect(presentation.closest("[hidden]")).toBeNull();
    await hideColumn("presentation");
    expect(presentation.closest("[hidden]")).not.toBeNull();
    await preset("Только доска");
    expect(pane("sql")).toBe(sql);
    expect(pane("board")).toBe(board);
    expect(pane("presentation")).toBe(presentation);
  });

  async function dragTo(
    source: HTMLElement,
    target: HTMLElement,
    clientX?: number,
    clientY?: number,
  ) {
    const entries = new Map<string, string>();
    const dataTransfer = {
      get types() {
        return [...entries.keys()];
      },
      setData(type: string, value: string) {
        entries.set(type, value);
      },
      getData(type: string) {
        return entries.get(type) ?? "";
      },
    };
    function dispatch(type: string, element: HTMLElement) {
      const event = new MouseEvent(type, {
        bubbles: true, cancelable: true, clientX, clientY,
      });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      element.dispatchEvent(event);
    }
    await act(async () => {
      dispatch("dragstart", source);
      dispatch("dragover", target);
    });
    const preview = target.closest<HTMLElement>(".pane-host")?.dataset.dropTarget;
    await act(async () => {
      dispatch("drop", target);
      dispatch("dragend", source);
    });
    return preview;
  }

  it("restores canvases from the empty workspace and splits their grouped tabs at a column edge", async () => {
    await render("board");
    await preset("Скрыть все панели");
    expect(host.querySelector(".workbench-empty")).not.toBeNull();
    await preset("Доска и презентация");
    await dragTo(documentTab("План запуска"), pane("board"));
    await act(async () => documentTab("Расходы").click());
    const column = pane("board").closest<HTMLElement>(".pane-host")!;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 0, 800, 700),
    );
    await dragTo(documentTab("План запуска"), column, 870);
    expect(documentTab("Расходы").closest(".pane-host")).not.toBe(
      documentTab("План запуска").closest(".pane-host"),
    );
    expect(host.querySelectorAll(".pane-host:not([inert])")).toHaveLength(2);
  });

  it("groups open documents by dragging a tab, switches peers and restores the group", async () => {
    await render("split");
    await preset("Доска и презентация");
    expect(host.querySelector(".column-grip")).toBeNull();
    expect(documentTab("Расходы").draggable).toBe(true);
    const trigger = documentTab("План запуска");
    expect(trigger.draggable).toBe(true);
    const board = pane("board");
    await dragTo(trigger, board);
    const visibleTabs = () => [
      ...host.querySelectorAll<HTMLButtonElement>(
        ".pane-host:not([inert]) [role=tab]",
      ),
    ];
    expect(visibleTabs().map((tab) => tab.textContent)).toEqual([
      "Расходы",
      "План запуска",
    ]);
    expect(
      visibleTabs().map((tab) => tab.getAttribute("aria-selected")),
    ).toEqual(["false", "true"]);
    await act(async () => visibleTabs()[0].click());
    expect(pane("board")).toBe(board);
    expect(board.closest(".pane-host")!.hasAttribute("inert")).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    expect(
      visibleTabs().map((tab) => tab.getAttribute("aria-selected")),
    ).toEqual(["true", "false"]);
  });
  it("creates Jupyter from the shared connection picker and reopens its saved settings without exposing the token", async () => {
    const saved: {
      id: string;
      name: string;
      transport: "ssh";
      sshHost: string;
      baseUrl: string;
      hasToken: boolean;
    }[] = [];
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (url === "/api/jupyter/profiles/profile/connect")
        return { id: "new-session", kernels: [] };
      if (url.includes("/contents?")) return { type: "directory", content: [] };
      if (url !== "/api/jupyter/profiles") return [];
      if (init?.method !== "POST") return saved;
      const { token, ...fields } = JSON.parse(String(init.body));
      expect(token).toBe("example-token");
      const profile = { id: "profile", ...fields, hasToken: true };
      saved.push(profile);
      return profile;
    });
    await render("split");
    await click("Подключения");
    const byText = (text: string) =>
      [
        ...document.querySelectorAll<HTMLButtonElement>(
          '[role="dialog"] button',
        ),
      ].find((button) => button.textContent?.trim() === text)!;
    await act(async () => byText("Добавить подключение").click());
    const picker = document.querySelector<HTMLElement>(
      '[role="group"][aria-label="Тип подключения"]',
    )!;
    expect(
      [...picker.querySelectorAll("button")].map((item) => item.textContent?.trim()),
    ).toEqual(["ClickHouse", "Trino", "JDBC", "Jupyter"]);
    await act(async () => byText("Jupyter").click());
    const form = document.querySelector<HTMLFormElement>(
      "form.connection-form",
    )!;
    async function fill(selector: string, value: string) {
      const field = form.querySelector<HTMLInputElement>(selector)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        )!.set!.call(field, value);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await fill('input[maxlength="120"]', "Python");
    await fill('input[placeholder*="user@host"]', "lab");
    await fill('input[type="password"]', "example-token");
    await act(async () => byText("Сохранить").click());
    await settle();
    expect(saved).toEqual([
      {
        id: "profile",
        name: "Python",
        transport: "ssh",
        sshHost: "lab",
        baseUrl: "http://127.0.0.1:8888/",
        hasToken: true,
      },
    ]);
    expect(
      document.querySelector('[aria-label="Подключить Python"]'),
    ).not.toBeNull();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Настроить Python"]')!
        .click(),
    );
    expect(
      document.querySelector<HTMLInputElement>('input[type="password"]')!.value,
    ).toBe("");
    expect(
      document.querySelector<HTMLInputElement>(
        'input[placeholder*="user@host"]',
      )!.value,
    ).toBe("lab");
    await act(async () => root.unmount());
    root = createRoot(host);
    await render("split");
    expect(button("Подключения").title).toContain("1");
    await click("Подключения");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[aria-label="Открыть Python"]')!
        .click(),
    );
    await settle();
    expect(api).toHaveBeenCalledWith("/api/jupyter/profiles/profile/connect", {
      method: "POST",
      body: undefined,
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render("split");
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(
          ([url]) => url === "/api/jupyter/profiles/profile/connect",
        ),
    ).toHaveLength(2);
    await click("Подключения");
    expect(
      document.querySelector('[aria-label="Открыть Python"]'),
    ).not.toBeNull();
  });
  it("moves one of two open notebooks into the board column while keeping both documents and the board tab", async () => {
    vi.stubGlobal("innerWidth", 1440);
    const paths = ["first.ipynb", "second.ipynb"];
    vi.mocked(api).mockImplementation(async (url, init) => {
      if (url === "/api/jupyter/profiles")
        return [
          {
            id: "saved-qa",
            name: "QA Jupyter",
            sshHost: "qa",
            baseUrl: "http://localhost:8888/",
            hasToken: true,
          },
        ];
      if (
        url === "/api/jupyter/profiles/saved-qa/connect" &&
        init?.method === "POST"
      )
        return { id: "qa", kernels: [] };
      if (url.includes("/contents?")) {
        const path = new URL(url, "http://example.test").searchParams.get(
          "path",
        );
        if (!path)
          return {
            type: "directory",
            content: paths.map((name) => ({
              name,
              path: name,
              type: "notebook",
            })),
          };
        return {
          type: "notebook",
          name: path,
          path,
          last_modified: "initial",
          writable: true,
          content: {
            nbformat: 4,
            nbformat_minor: 5,
            metadata: {},
            cells: [
              {
                id: "one",
                cell_type: "markdown",
                metadata: {},
                source:
                  path === paths[0] ? "[Open second](second.ipynb)" : "content",
              },
              {
                id: "two",
                cell_type: "markdown",
                metadata: {},
                source: "second cell",
              },
            ],
          },
        };
      }
      return [];
    });
    await render("split");
    await click("Подключения");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Открыть QA Jupyter"]',
        )!
        .click(),
    );
    await settle();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          `.project-file-row[title="${paths[0]}"]`,
        )!
        .click(),
    );
    await settle();
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(".jupyter-markdown-link")!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, altKey: true }),
        ),
    );
    await settle();
    function tab(path: string) {
      return host.querySelector<HTMLButtonElement>(
        `.workspace-tabs [role=tab][title="${path}"]`,
      )!;
    }
    expect(tab(paths[0]).closest(".pane-host")?.getAttribute("data-pane")).toBe(
      "sql",
    );
    expect(tab(paths[1]).getAttribute("aria-selected")).toBe("true");
    const notebookBeforeMove = host.querySelector<HTMLElement>(
      '.jupyter-notebook[aria-label="second.ipynb"]',
    )!;
    const cellBeforeMove = notebookBeforeMove.querySelector<HTMLElement>(
      '[data-cell-index="1"]',
    )!;
    await act(async () => cellBeforeMove.focus());
    expect(cellBeforeMove.dataset.selected).toBe("true");
    const docReads = vi
      .mocked(api)
      .mock.calls.filter(([url]) => url.includes("path=second.ipynb")).length;
    await dragTo(tab(paths[1]), pane("board"));
    await settle();
    expect(tab(paths[0]).closest(".pane-host")?.getAttribute("data-pane")).toBe(
      "sql",
    );
    expect(tab(paths[0]).getAttribute("aria-selected")).toBe("true");
    expect(
      host.querySelector('.jupyter-notebook[aria-label="second.ipynb"]'),
    ).toBe(notebookBeforeMove);
    expect(notebookBeforeMove.querySelector('[data-cell-index="1"]')).toBe(
      cellBeforeMove,
    );
    expect(cellBeforeMove.dataset.selected).toBe("true");
    expect(tab(paths[1]).closest(".pane-host")?.getAttribute("data-pane")).toBe(
      "secondary",
    );
    expect(tab(paths[1]).getAttribute("aria-selected")).toBe("true");
    expect(tab(paths[1]).closest("[role=tablist]")?.textContent).toContain(
      "Расходы",
    );
    expect(
      host.querySelectorAll(".jupyter-document-tabs,.sql-tabs-bar"),
    ).toHaveLength(0);
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(([url]) => url.includes("path=second.ipynb")),
    ).toHaveLength(docReads);
    await act(async () => documentTab("Расходы").click());
    expect(notebookBeforeMove.closest("[hidden]")).not.toBeNull();
    await act(async () => tab(paths[1]).click());
    expect(notebookBeforeMove.closest("[hidden]")).toBeNull();
    expect(cellBeforeMove.dataset.selected).toBe("true");
    await click("Закрыть вкладку second.ipynb");
    expect(tab(paths[1])).toBeNull();
    expect(pane("board").closest(".pane-host")!.hasAttribute("inert")).toBe(
      false,
    );
    expect(tab(paths[0]).getAttribute("aria-selected")).toBe("true");
  });

  const sqlDraft = () =>
    pane("sql").querySelector<HTMLInputElement>('[aria-label="Test SQL draft"]')!;
  async function editSqlDraft(value: string) {
    const draft = sqlDraft();
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(draft, value);
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  function expectColumns(columns: string[][], focused?: string) {
    const mounted = [...host.querySelectorAll<HTMLElement>(".workspace-cell .pane-host:not([inert])")];
    expect(mounted.map(element => element.dataset.pane)).toEqual(columns.flat());
    const layout = JSON.parse(localStorage.getItem(viewKey)!);
    if (columns.some(column => column.length > 1)) {
      expect(layout.paneMode).toBe("grid");
      expect(layout.columns).toEqual(columns);
    }
    expect(host.querySelectorAll(".main-split .resize-separator.vertical"))
      .toHaveLength(columns.length - 1);
    expect(host.querySelectorAll(".main-split .resize-separator.horizontal"))
      .toHaveLength(columns.filter(column => column.length > 1).length);
    if (focused) {
      expect(layout.focusedPane).toBe(focused);
      expect(mounted.filter(element => element.querySelector('[data-active-column="true"][data-file-destination]'))
        .map(element => element.dataset.pane)).toEqual([focused]);
    }
  }

  it("cycles visible panes in column order with both shifted brackets, wrapping at each end", async () => {
    await render("sql");
    const cycle = async (key: string) => {
      const event = new KeyboardEvent("keydown", { key, metaKey: true, shiftKey: true, bubbles: true, cancelable: true });
      await act(async () => { document.activeElement!.dispatchEvent(event); });
      return event.defaultPrevented;
    };
    expect(await cycle("]")).toBe(false);
    await choose("Вид и раскладка", "Четыре окна");
    const grid = [["sql", "quaternary"], ["secondary", "tertiary"]];
    for (const [key, pane] of [
      ["[", "tertiary"], ["}", "sql"], ["]", "quaternary"], ["}", "secondary"], ["{", "quaternary"],
    ]) {
      expect(await cycle(key)).toBe(true);
      expectColumns(grid, pane);
      expect(document.activeElement?.closest<HTMLElement>(".pane-host")?.dataset.pane).toBe(pane);
    }
  });

  it("extends a reversed legacy pair to three and four windows and restores the lower editor's focus", async () => {
    localStorage.setItem(viewKey, JSON.stringify({
      paneMode: "split", reversed: true, focusedPane: "sql", explorer: null,
    }));
    await act(async () => root.render(createElement(App)));
    await settle();
    expectColumns([["board"], ["sql"]], "sql");
    const editor = sqlDraft();
    await editSqlDraft("select 'grid draft'");
    await choose("Вид и раскладка", "Три окна");
    expectColumns([["board"], ["sql", "secondary"]], "sql");
    await choose("Вид и раскладка", "Четыре окна");
    const grid = [["board", "tertiary"], ["sql", "secondary"]];
    expectColumns(grid, "sql");
    expect(sqlDraft()).toBe(editor);
    expect(editor.value).toBe("select 'grid draft'");
    const lower = host.querySelector<HTMLElement>('[data-pane="secondary"] .workspace-empty-cell')!;
    await act(async () => {
      lower.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expectColumns(grid, "secondary");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    expectColumns(grid, "secondary");
    expect(host.querySelectorAll(".workspace-cell .workspace-empty-cell")).toHaveLength(2);
    await choose("Действия колонки: Второй редактор", "Скрыть колонку");
    expectColumns([["board", "tertiary"], ["sql"]]);
    await choose("Действия колонки: Третий редактор", "Скрыть колонку");
    expectColumns([["board"], ["sql"]]);
    expect(JSON.parse(localStorage.getItem(viewKey)!)).toMatchObject({ paneMode: "split", reversed: true });
  });

  it("splits right and down from the column menu without remounting the draft or allowing a fifth cell", async () => {
    await render("sql");
    const editor = sqlDraft();
    await editSqlDraft("select 123");
    await choose("Действия колонки: Редактор", "Разделить вправо");
    expectColumns([["sql"], ["secondary"]], "secondary");
    await choose("Действия колонки: Редактор", "Разделить вниз");
    expectColumns([["sql", "tertiary"], ["secondary"]], "tertiary");
    await choose("Действия колонки: Второй редактор", "Разделить вниз");
    expectColumns([["sql", "tertiary"], ["secondary", "quaternary"]], "quaternary");
    const actions = await menuItems("Действия колонки: Четвёртый редактор");
    expect(actions.some(item => item.textContent?.includes("Разделить"))).toBe(false);
    const hide = actions.find(item => item.textContent?.trim() === "Скрыть колонку")!;
    await act(async () => hide.click());
    await settle();
    expectColumns([["sql", "tertiary"], ["secondary"]]);
    expect(sqlDraft()).toBe(editor);
    expect(editor.value).toBe("select 123");
  });

  it("restores the same three empty cells and SQL draft after maximizing the editor", async () => {
    await render("sql");
    const editor = sqlDraft();
    await editSqlDraft("select 'keep'");
    await choose("Вид и раскладка", "Четыре окна");
    const grid = [["sql", "quaternary"], ["secondary", "tertiary"]];
    expectColumns(grid, "sql");
    expect(host.querySelectorAll(".workspace-cell .workspace-empty-cell")).toHaveLength(3);
    await choose("Действия колонки: Редактор", "Развернуть редактор");
    expectColumns([["sql"]]);
    await choose("Действия колонки: Редактор", "Вернуть колонки");
    expectColumns(grid, "sql");
    expect(host.querySelectorAll(".workspace-cell .workspace-empty-cell")).toHaveLength(3);
    expect(sqlDraft()).toBe(editor);
    expect(editor.value).toBe("select 'keep'");
  });

  it("previews a bottom-edge drop, splits a grouped tab under its neighbor and closes it back to a pair", async () => {
    await render("split");
    const editor = sqlDraft();
    await editSqlDraft("select 456");
    await preset("Доска и презентация");
    await dragTo(documentTab("План запуска"), pane("board"));
    await act(async () => documentTab("Расходы").click());
    await preset("Редактор и доска");
    const board = pane("board");
    const column = board.closest<HTMLElement>(".pane-host")!;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(new DOMRect(490, 60, 480, 640));
    const preview = await dragTo(documentTab("План запуска"), board, 730, 665);
    expect(preview).toBe("bottom");
    expect(column.dataset.dropTarget).toBeUndefined();
    expectColumns([["sql"], ["board", "presentation"]], "presentation");
    expect(documentTab("План запуска").getAttribute("aria-selected")).toBe("true");
    expect(documentTab("Расходы").getAttribute("aria-selected")).toBe("true");
    await click("Закрыть вкладку План запуска");
    expect(captured.flushCanvas).toHaveBeenCalledWith("presentation-example");
    expectColumns([["sql"], ["board"]]);
    expect(pane("board")).toBe(board);
    expect(sqlDraft()).toBe(editor);
    expect(editor.value).toBe("select 456");
  });

  it("swaps columns from the menu without losing the mounted draft and restores their order", async () => {
    await render("split");
    const editor = pane("sql");
    const board = pane("board");
    await editSqlDraft("select 42");
    const readOrder = () =>
      [...host.querySelectorAll<HTMLElement>(".pane-host:not([inert])")].map(
        (el) => el.dataset.pane,
      );
    expect(readOrder()).toEqual(["sql", "board"]);
    const swap = (await menuItems("Действия колонки: Редактор")).find(
      (item) => item.textContent === "Поменять колонки местами",
    );
    expect(swap).toBeDefined();
    await act(async () => swap!.click());
    await settle();
    expect(readOrder()).toEqual(["board", "sql"]);
    expect(editor.closest(".pane-host")?.querySelector("[data-file-destination]")).not.toBeNull();
    expect(pane("sql")).toBe(editor);
    expect(pane("board")).toBe(board);
    expect(sqlDraft().value).toBe("select 42");
    expect(documentTab("Расходы").draggable).toBe(true);
    expect(JSON.parse(localStorage.getItem(viewKey)!).reversed).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    expect(readOrder()).toEqual(["board", "sql"]);
  });

  it("restores distinct split sizes for each pair and reads the legacy editor and board size", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(
      function (this: HTMLElement) {
        return this.hasAttribute("data-panel") &&
          !this.hasAttribute("data-disabled")
          ? 500
          : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(
      function (this: HTMLElement) {
        return (
          Array.from(this.parentElement?.children ?? []).indexOf(this) * 100
        );
      },
    );
    const layoutKey = "miracle:workspace-layout:pane-workspace";
    localStorage.setItem(layoutKey, JSON.stringify({ sql: 42, board: 58 }));
    const separator = () =>
      host.querySelector<HTMLElement>(".main-split [role=separator]")!;
    const size = () => Number(separator().getAttribute("aria-valuenow"));
    const resize = () =>
      act(async () => {
        separator().dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        );
      });

    await render("split");
    expect(size()).toBe(42);
    await preset("Редактор и презентация");
    expect(size()).toBe(45);
    await resize();
    expect(size()).toBe(50);
    await preset("Доска и презентация");
    expect(size()).toBe(50);
    await resize();
    expect(size()).toBe(55);

    await preset("Редактор и презентация");
    expect(size()).toBe(50);
    await preset("Редактор и доска");
    expect(size()).toBe(42);
    expect(JSON.parse(localStorage.getItem(layoutKey)!)).toEqual({
      sql: 42,
      board: 58,
    });

    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    await preset("Доска и презентация");
    expect(size()).toBe(55);
  });

  it("hides individual columns and retains mounted editor state across layout presets", async () => {
    await render("board");
    expect(host.querySelector("[data-active-column]")).toBeNull();
    expectPanes(false, true);
    const sqlContent = pane("sql");
    const boardContent = pane("board");
    await preset("Редактор и доска");
    expectPanes(true, true);

    await editSqlDraft("select 42");
    await hideColumn("sql");
    expectPanes(false, true);
    await hideColumn("board");
    expectPanes(false, false);
    await preset("Только редактор");
    expectPanes(true, false);
    await preset("Редактор и доска");
    expectPanes(true, true);
    expect(pane("sql")).toBe(sqlContent);
    expect(pane("board")).toBe(boardContent);
    expect(sqlDraft().value).toBe("select 42");
  });

  it("persists both panes hidden and restores that state on reload", async () => {
    await render("board");
    await preset("Скрыть все панели");
    expectPanes(false, false);
    expect(JSON.parse(localStorage.getItem(viewKey)!).paneMode).toBe("none");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    expectPanes(false, false);
    await preset("Только доска");
    expectPanes(false, true);
  });

  async function menuItems(label: string | HTMLElement) {
    const trigger = typeof label === "string" ? button(label) : label;
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  }

  it("keeps the editor and board hidden when the user closes the last chat column after reload", async () => {
    await render("split");
    const dock = () => choose("Вид и раскладка", "Открыть чат в колонке");
    const undock = () =>
      choose("Действия колонки: Чат с агентом", "Скрыть колонку");
    const savedMode = () => JSON.parse(localStorage.getItem(viewKey)!).paneMode;
    await dock();
    expect(savedMode()).toBe("sql-chat");
    await undock();
    expect(savedMode()).toBe("split");
    await dock();
    await hideColumn("sql");
    expect(savedMode()).toBe("chat");
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    await undock();
    expect(savedMode()).toBe("none");
  });

  it("drops empty canvas slots left in a previously saved tab group", async () => {
    localStorage.setItem(
      viewKey,
      JSON.stringify({
        paneMode: "sql",
        focusedPane: "sql",
        tabGroups: [["board", "sql"]],
      }),
    );
    localStorage.setItem(
      "miracle:canvas-tabs:pane-workspace",
      JSON.stringify({
        version: 1,
        tabs: [],
        selected: { board: null, presentation: null },
        library: {},
      }),
    );
    await act(async () => root.render(createElement(App)));
    await settle();
    expect(
      JSON.parse(localStorage.getItem(viewKey)!).tabGroups,
    ).toBeUndefined();
    await hideColumn("sql");
    expect(JSON.parse(localStorage.getItem(viewKey)!).paneMode).toBe("none");
  });

  it("restores only a deliberately maximized editor, even after a later close and reload", async () => {
    await render("split");
    const editorMenu = () => menuItems("Действия колонки: Редактор");
    const expand = (await editorMenu()).find(
      (item) => item.textContent === "Развернуть редактор",
    );
    expect(expand).toBeDefined();
    await act(async () => expand!.click());
    expectPanes(true, false);
    const restore = (await editorMenu()).find(
      (item) => item.textContent === "Вернуть колонки",
    );
    expect(restore).toBeDefined();
    await act(async () => restore!.click());
    expectPanes(true, true);

    await hideColumn("board");
    expectPanes(true, false);
    for (const reload of [false, true]) {
      if (reload) {
        await act(async () => root.unmount());
        root = createRoot(host);
        await act(async () => root.render(createElement(App)));
        await settle();
      }
      const labels = (await editorMenu()).map((item) => item.textContent);
      expect(labels).not.toContain("Развернуть редактор");
      expect(labels).not.toContain("Вернуть колонки");
    }
  });

  it("preserves the desktop explorer across pane presets and closes only SQL from its header", async () => {
    vi.stubGlobal("innerWidth", 1440);
    await render("sql");
    const explorer = host.querySelector('[aria-label="Test explorer"]');
    expect(explorer).not.toBeNull();
    await preset("Редактор и доска");
    expectPanes(true, true);
    expect(host.querySelector('[aria-label="Test explorer"]')).toBe(explorer);
    await hideColumn("board");
    expectPanes(true, false);
    const collapse = [...host.querySelectorAll("button")].find(
      (item) => item.textContent === "Collapse SQL",
    )!;
    await act(async () => collapse.click());
    await settle();
    expectPanes(false, false);
    expect(host.querySelector('[aria-label="Test explorer"]')).toBe(explorer);
    await preset("Редактор и доска");
    await act(async () => collapse.click());
    await settle();
    expectPanes(false, true);
  });

  it("keeps the resized explorer width across tabs, hiding and reload without remounting the editor", async () => {
    vi.stubGlobal("innerWidth", 1440);
    await render("sql");
    const editor = pane("sql");
    const separator = () =>
      host.querySelector<HTMLElement>('[aria-label="Ширина обозревателя"]');
    expect(separator()).not.toBeNull();
    const initialWidth = Number(separator()!.getAttribute("aria-valuenow"));
    await act(async () => {
      separator()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    const resizedWidth = Number(separator()!.getAttribute("aria-valuenow"));
    expect(resizedWidth).toBeGreaterThan(initialWidth);
    await act(async () => {
      separator()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    const expandedWidth = Number(separator()!.getAttribute("aria-valuenow"));
    await preset("Редактор и доска");
    expect(
      Number(separator()!.getAttribute("aria-valuenow")),
    ).toBeLessThanOrEqual(1440 - 340 - 400 - 5);
    await hideColumn("board");
    expect(Number(separator()!.getAttribute("aria-valuenow"))).toBe(
      expandedWidth,
    );
    await act(async () => {
      window.dispatchEvent(new Event("miracle:reset-layout"));
    });
    await act(async () => {
      separator()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    for (const tab of [
      "Проводник проекта",
      "История запросов",
      "Источники данных",
    ]) {
      await click(tab);
      expect(Number(separator()!.getAttribute("aria-valuenow"))).toBe(
        resizedWidth,
      );
      expect(pane("sql")).toBe(editor);
    }
    await click("Источники данных");
    expect(separator()).toBeNull();
    await click("Источники данных");
    expect(Number(separator()!.getAttribute("aria-valuenow"))).toBe(
      resizedWidth,
    );
    expect(pane("sql")).toBe(editor);
    await act(async () => root.unmount());
    root = createRoot(host);
    await act(async () => root.render(createElement(App)));
    await settle();
    expect(Number(separator()!.getAttribute("aria-valuenow"))).toBe(
      resizedWidth,
    );
    await act(async () =>
      window.dispatchEvent(new Event("miracle:reset-layout")),
    );
    expect(Number(separator()!.getAttribute("aria-valuenow"))).toBe(
      initialWidth,
    );
  });

  it("bounds pointer resizing to the available space and retains the preference when the window shrinks", async () => {
    vi.stubGlobal("innerWidth", 1440);
    await render("sql");
    const separator = host.querySelector<HTMLElement>(
      '[aria-label="Ширина обозревателя"]',
    );
    expect(separator).not.toBeNull();
    const handle = separator!;
    handle.setPointerCapture = vi.fn();
    handle.releasePointerCapture = vi.fn();
    handle.hasPointerCapture = () => true;
    const pointer = async (type: string, clientX: number) => {
      await act(async () => {
        const event = new MouseEvent(type, {
          clientX,
          button: 0,
          bubbles: true,
        });
        Object.defineProperty(event, "pointerId", { value: 1 });
        handle.dispatchEvent(event);
      });
    };
    await pointer("pointerdown", 228);
    await pointer("pointermove", 528);
    await pointer("pointerup", 528);
    expect(Number(handle.getAttribute("aria-valuenow"))).toBe(528);
    vi.stubGlobal("innerWidth", 800);
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(Number(handle.getAttribute("aria-valuenow"))).toBeLessThan(528);
    vi.stubGlobal("innerWidth", 1440);
    await act(async () => window.dispatchEvent(new Event("resize")));
    expect(Number(handle.getAttribute("aria-valuenow"))).toBe(528);
    await pointer("pointerdown", 528);
    await pointer("pointermove", -500);
    await pointer("pointerup", -500);
    expect(handle.getAttribute("aria-valuenow")).toBe(
      handle.getAttribute("aria-valuemin"),
    );
  });
});
