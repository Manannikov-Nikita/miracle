// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sortEntries } from "../src/client/components/ProjectFileSort";
import ProjectFileTree from "../src/client/components/ProjectFileTree";
import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import { AgentLockedFiles } from "../src/client/agents/AgentLockedFiles";
import { chatWorkColor, type AgentEntityWork } from "../src/shared/agent-work";
import { catalogDragType, readCatalogDrag } from "../src/client/catalog-drag";
import { LOCAL_DUCKDB_ID, localTableSql } from "../src/shared/local-duckdb";
import { api } from "../src/client/api";
import type { ProjectTextFile, ProjectTree } from "../src/shared/project-files";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

const rootTree: ProjectTree = {
  path: "",
  entries: [
    { path: "docs", name: "docs", kind: "directory" },
    { path: "README.md", name: "README.md", kind: "file" },
    { path: "settings.json", name: "settings.json", kind: "file" },
  ],
  truncated: false,
};
const docsTree: ProjectTree = {
  path: "docs",
  entries: [{ path: "docs/guide.md", name: "guide.md", kind: "file" }],
  truncated: false,
};
function file(path: string): ProjectTextFile {
  return {
    path,
    name: path.split("/").at(-1)!,
    content: "hello",
    revision: "abc",
    size: 5,
    updatedAt: "2026-11-04T00:00:00.000Z",
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("project file tree", () => {
  let container: HTMLDivElement;
  let root: Root;
  let props: ComponentProps<typeof ProjectFileTree>;
  const onOpenFile = vi.fn();
  const onNotify = vi.fn();
  async function render(change: Partial<typeof props> = {}) {
    props = { ...props, ...change };
    await act(async () => root.render(createElement(ProjectFileTree, props)));
  }
  function item(path: string) {
    const result = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="treeitem"]'),
    ].find((node) => node.title === path);
    expect(result, `Missing tree item ${path}`).toBeTruthy();
    return result!;
  }
  async function click(path: string) {
    await act(async () => item(path).click());
  }
  async function key(path: string, value: string) {
    await act(async () =>
      item(path).dispatchEvent(
        new KeyboardEvent("keydown", { key: value, bubbles: true }),
      ),
    );
  }
  function tree() {
    return container.querySelector<HTMLDivElement>('[role="tree"]')!;
  }
  async function drag(
    path: string,
    target: () => HTMLElement,
    checkEnter = false,
  ) {
    const data = new Map<string, string>();
    const transfer = {
      effectAllowed: "",
      dropEffect: "",
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) || "",
    };
    const dispatch = (node: HTMLElement, type: string) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: transfer });
      node.dispatchEvent(event);
      return event;
    };
    await act(async () => dispatch(item(path), "dragstart"));
    await act(async () => {
      const enter = dispatch(target(), "dragenter");
      if (checkEnter) {
        expect(enter.defaultPrevented).toBe(true);
        expect(transfer.dropEffect).toBe("move");
      }
      dispatch(target(), "dragover");
      dispatch(target(), "drop");
    });
  }

  it("shows document icons on first expansion before files have document IDs", async () => {
    await render();
    const names = ["Plan.board.json", "Review.PRESENTATION.JSON", "Analysis.ipynb", "settings.json"];
    vi.mocked(api).mockResolvedValueOnce({
      ...docsTree,
      entries: names.map((name) => ({ kind: "file", name, path: `docs/${name}` })),
    });
    await click("docs");

    expect(names.map((name) =>
      item(`docs/${name}`).querySelector("svg")?.getAttribute("data-document-kind"),
    )).toEqual(["board", "presentation", "notebook", null]);
  });

  it("hides only board and presentation extensions in file labels", async () => {
    localStorage.setItem("miracle.showModifiedTime", "true");
    const names = ["Итоги.v2.board.json", "Обзор.PRESENTATION.JSON", "data.json", "query.sql"];
    vi.mocked(api).mockResolvedValueOnce({
      ...rootTree,
      entries: names.map((name) => ({ kind: "file", name, path: name })),
    });
    await render();

    const labels = ["Итоги.v2", "Обзор", "data.json", "query.sql"];
    expect(names.map((path) => item(path).querySelector(".project-file-name")?.textContent)).toEqual(labels);
    expect(names.map((path) => item(path).getAttribute("aria-label"))).toEqual(labels);
  });

  it("highlights the visible document title in search while preserving the original path", async () => {
    const path = "docs/Рынок квартир.presentation.json";
    await render();
    vi.mocked(api).mockResolvedValueOnce({ files: [path], truncated: false });
    await render({ filter: "квартир" });
    await act(async () => vi.advanceTimersByTime(180));

    const row = item(path);
    expect(row.textContent).not.toContain(".presentation.json");
    expect(row.querySelector("mark")?.textContent).toBe("квартир");
    expect(row.querySelector("small")?.textContent).toBe("docs");
  });

  it("opens a managed file by document id and drags its project-scoped path", async () => {
    const doc = { kind: "board", id: "board-1" } as const;
    vi.mocked(api)
      .mockResolvedValueOnce({
        path: "",
        entries: [
          {
            kind: "directory",
            name: "planning",
            path: "planning",
            folderKinds: ["board"],
          },
        ],
        truncated: false,
      })
      .mockResolvedValueOnce({
        path: "planning",
        entries: [
          {
            kind: "file",
            name: "Q1.board.json",
            path: "planning/Q1.board.json",
            document: doc,
          },
        ],
        truncated: false,
      });
    const onOpenDocument = vi.fn(async () => {});
    await render({ onOpenDocument });
    expect(
      item("planning").querySelector('[data-document-kind="board"]'),
    ).not.toBeNull();
    await click("planning");
    const path = "planning/Q1.board.json";
    expect(item(path).querySelector(".project-file-name")?.textContent).toBe("Q1");
    await click(path);
    expect(onOpenDocument).toHaveBeenCalledWith(
      doc,
      false,
      expect.any(AbortSignal),
      false,
    );
    await act(async () =>
      item(path).dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          detail: 1,
          altKey: true,
        }),
      ),
    );
    expect(onOpenDocument).toHaveBeenLastCalledWith(
      doc,
      false,
      expect.any(AbortSignal),
      true,
    );
    expect(onOpenFile).not.toHaveBeenCalled();
    const data = new Map<string, string>();
    const transfer = {
      setData: (k: string, v: string) => data.set(k, v),
      getData: (k: string) => data.get(k),
    } as DataTransfer;
    const event = new Event("dragstart", { bubbles: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    await act(async () => item(path).dispatchEvent(event));
    expect(data.has(catalogDragType)).toBe(true);
    expect(readCatalogDrag(transfer, "test-project")).toEqual({
      kind: "project",
      path,
    });
    expect(readCatalogDrag(transfer, "different-project")).toBeUndefined();
  });

  it("moves dragged files into folders and back to the root", async () => {
    const moved: { path: string; directory: string }[] = [];
    await render({
      onMoveFile: async (input) => {
        moved.push(input);
        return {
          from: input.path,
          path: input.directory
            ? `${input.directory}/${input.path.split("/").at(-1)}`
            : input.path.split("/").at(-1)!,
          name: input.path.split("/").at(-1)!,
        };
      },
    });
    expect(item("README.md").draggable).toBe(true);
    expect(item("docs").draggable).toBe(true);
    await drag("README.md", () => item("docs"));
    const treeRows = [...tree().querySelectorAll('[role="treeitem"]')];
    await drag("docs/guide.md", () => {
      expect([...tree().querySelectorAll('[role="treeitem"]')]).toEqual(
        treeRows,
      );
      expect(tree().textContent).toContain("Переместить в корень проекта");
      return tree();
    });
    expect(moved).toEqual([
      { path: "README.md", directory: "docs" },
      { path: "docs/guide.md", directory: "" },
    ]);
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("reports failed moves and retains the source row", async () => {
    await render({
      onMoveFile: async () => {
        throw new Error("Имя уже занято");
      },
    });
    await drag("README.md", () => item("docs"));
    expect(onNotify).toHaveBeenCalledWith("Имя уже занято", "error");
    expect(item("README.md")).toBeTruthy();
  });

  it("accepts root drops on tree background without adding a toolbar button", async () => {
    const toolbar = document.body.appendChild(document.createElement("div"));
    const moves: { path: string; directory: string }[] = [];
    try {
      await render({
        actionsTarget: toolbar,
        onMoveFile: async (input) => {
          moves.push(input);
          return { from: input.path, path: "guide.md", name: "guide.md" };
        },
      });
      expect(toolbar.querySelector('[aria-label="Свернуть все папки"]')).not.toBeNull();
      expect(toolbar.querySelectorAll("button")).toHaveLength(3);
      expect(toolbar.textContent).not.toContain("Корень проекта");
      expect(tree().textContent).not.toContain("Переместить в корень проекта");
      await click("docs");
      await drag("docs/guide.md", tree, true);
      expect(moves).toEqual([{ path: "docs/guide.md", directory: "" }]);
      expect(tree().textContent).not.toContain("Переместить в корень проекта");
      expect(onNotify).not.toHaveBeenCalled();
    } finally {
      toolbar.remove();
    }
  });

  it("does not turn no-op folder drops or drops on file rows into root moves", async () => {
    const move = vi.fn();
    const bubbled = vi.fn();
    await render({ onMoveFile: move });
    await click("docs");
    document.addEventListener("drop", bubbled);
    try {
      await drag("docs/guide.md", () => item("docs"));
      expect(bubbled).not.toHaveBeenCalled();
      await drag("docs/guide.md", () => item("README.md"));
      expect(move).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("drop", bubbled);
    }
  });

  it.each([
    ["dragenter", "README.md"],
    ["dragover", "README.md"],
    ["dragenter", "docs"],
    ["dragover", "docs"],
  ])(
    "clears root highlight on %s over invalid target %s",
    async (eventType, path) => {
      const move = vi.fn();
      await render({ onMoveFile: move });
      await click("docs");
      const transfer = { effectAllowed: "", dropEffect: "", setData: vi.fn() };
      const dispatch = async (
        node: HTMLElement,
        type: string,
        relatedTarget: HTMLElement | null = null,
      ) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          dataTransfer: { value: transfer },
          relatedTarget: { value: relatedTarget },
        });
        await act(async () => node.dispatchEvent(event));
        return event;
      };
      await dispatch(item("docs/guide.md"), "dragstart");
      await dispatch(tree(), "dragenter");
      expect(tree().classList.contains("project-root-drop-active")).toBe(true);
      await dispatch(tree(), "dragleave", item(path));
      const rejected = await dispatch(item(path), eventType);
      expect(rejected.defaultPrevented).toBe(false);
      expect(tree().classList.contains("project-root-drop-active")).toBe(false);
      await dispatch(item(path), "drop");
      expect(move).not.toHaveBeenCalled();
    },
  );

  it("clears selection from whitespace and Escape while keeping the open file and keyboard navigation", async () => {
    await render();
    await click("docs");
    await click("docs/guide.md");
    await act(async () => tree().click());
    expect(tree().querySelector('[aria-selected="true"]')).toBeNull();
    expect(document.activeElement).toBe(tree());
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    await act(async () =>
      tree().dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
      ),
    );
    expect(document.activeElement).toBe(item("docs"));
    const escaped = vi.fn();
    document.addEventListener("keydown", escaped);
    try {
      await key("docs", "Escape");
      expect(escaped).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", escaped);
    }
    expect(tree().querySelector('[aria-selected="true"]')).toBeNull();
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(tree());
    expect(onOpenFile).toHaveBeenCalledTimes(1);
  });
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.useFakeTimers();
    localStorage.clear();
    vi.clearAllMocks();
    vi.mocked(api).mockImplementation(async (url) => {
      const request = new URL(url, "http://localhost");
      const path = request.searchParams.get("path") || "";
      if (request.pathname === "/api/project/tree")
        return path ? docsTree : rootTree;
      if (request.pathname === "/api/project/file") return file(path);
      return { files: [], truncated: false };
    });
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    props = {
      workspaceId: "test-project",
      filter: "",
      revision: 0,
      onOpenFile,
      onNotify,
    };
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("matches owner emblems across chats and nested files, and releases only the completed chat", async () => {
    const project = new ProjectSync();
    const claim = (chatId: string, chatTitle: string, id: string): AgentEntityWork => ({
      chatId, chatTitle, target: { kind: "file", id }, turnId: chatId, startedAt: "now",
    });
    const guide = claim("a", "Цены", "docs/guide.md");
    const settings = claim("b", "Районы", "settings.json");
    project.receiveWorkSnapshot({ revision: 1, locks: [guide, settings] });
    await act(async () => root.render(createElement(
      ProjectSyncContext.Provider, { value: project },
      createElement(ProjectFileTree, { ...props, onMoveFile: vi.fn() }),
      createElement(AgentLockedFiles, { chatId: "a" }),
    )));
    const row = (path: string) => container.querySelector<HTMLButtonElement>(`[data-project-path="${path}"]`)!;
    expect(row("docs").draggable).toBe(false);
    expect(row("docs").querySelector('[role="status"]')?.getAttribute("aria-label")).toContain("Цены");
    expect(container.querySelector(".agent-locked-files ul")?.textContent).toBe("docs/guide.md");
    await click("docs");
    const locked = row("docs/guide.md");
    expect(locked.title).toContain("Цены");
    expect(locked.title).toContain("только чтение");
    expect(locked.style.getPropertyValue("--agent-work-color")).toBe(chatWorkColor("a"));
    expect(row("settings.json").style.getPropertyValue("--agent-work-color")).toBe(chatWorkColor("b"));
    expect(locked.querySelectorAll(".agent-file-lock svg")).toHaveLength(1);
    expect(locked.querySelector(".agent-emblem")?.outerHTML).toBe(
      container.querySelector(".agent-locked-files .agent-emblem")?.outerHTML,
    );
    await act(async () => locked.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true })));
    expect(row("docs/guide.md")).toBe(locked);
    await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [settings] }));
    expect(locked.querySelector(".agent-file-lock")).toBeNull();
    expect(container.querySelector(".agent-locked-files")).toBeNull();
    expect(row("docs").draggable).toBe(true);
    expect(row("settings.json").title).toContain("Районы");
  });

  it("summarizes individual board, slide and cell claims per document without making a file lock", async () => {
    const project = new ProjectSync();
    const claim = (target: AgentEntityWork["target"]): AgentEntityWork => ({
      chatId: "a", turnId: "turn", startedAt: "now", target,
    });
    const boardId = "reports";
    const path = "reports/data.ipynb";
    const block = claim({ kind: "board-node", boardId, id: "n" });
    const edge = {
      ...claim({ kind: "board-edge", boardId, id: "e" }),
      worker: { id: "worker", name: "Связи", color: 2 },
    };
    const cell = claim({ kind: "notebook-cell", connectionId: "j", path, id: "c" });
    project.receiveWorkSnapshot({ revision: 1, locks: [
      block, edge, cell,
      claim({ kind: "notebook-cell", connectionId: "j", path, id: "d" }),
      claim({ kind: "board-slide", boardId: "slides", id: "s" }),
      claim({ kind: "board-node", boardId: "a42a2cad-d6f2", id: "n" }),
      { ...claim({ kind: "file", id: "unrelated" }), chatId: "b" },
    ] });
    await act(async () => root.render(createElement(
      ProjectSyncContext.Provider, { value: project },
      createElement(AgentLockedFiles, { chatId: "a", canvasTabs: [{ id: boardId, name: "Отчёт" }] }),
    )));
    const rows = () => [...container.querySelectorAll(".agent-locked-files li")].map(row => row.textContent);
    expect(rows()).toEqual([
      "reports/data.ipynb · ячейки", "Отчёт · блоки, связи",
      "Презентация slides · слайды", "Доска a42a2cad · блоки",
    ]);
    expect(container.querySelector("summary")?.textContent).toContain("+3");
    expect(project.workSnapshot().locks.filter(lock => lock.chatId === "a")
      .some(lock => ["file", "board", "notebook"].includes(lock.target.kind))).toBe(false);
    await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [
      block, edge, cell,
      claim({ kind: "board", id: boardId }),
      claim({ kind: "file", id: "reports/daily.board.json" }),
      claim({ kind: "notebook", connectionId: "j", id: path }),
    ] }));
    expect(rows()).toEqual(["reports/daily.board.json", path]);
    await act(async () => project.receiveWorkSnapshot({ revision: 3, locks: [edge] }));
    expect(rows()).toEqual(["Отчёт · связи"]);
    await act(async () => project.receiveWorkSnapshot({ revision: 4, locks: [] }));
    expect(container.querySelector(".agent-locked-files")).toBeNull();
  });

  it("uses natural names for equal times and keeps invalid dates last", () => {
    const entries = [
      { name: "Файл10", value: "2026-01-01T03:00:00+03:00" },
      { name: "А", value: "invalid" },
      { name: "Файл2", value: "2026-01-01T00:00:00Z" },
    ];
    for (const descending of [true, false]) {
      const sorted = sortEntries(entries, { column: "modified", descending }, item => item.value);
      expect(sorted.map(item => item.name)).toEqual(["Файл2", "Файл10", "А"]);
    }
    expect(entries[0].name).toBe("Файл10");
  });

  it("sorts files and folders together, preserving expansion and the saved direction", async () => {
    localStorage.setItem("miracle.showModifiedTime", "true");
    const entries = rootTree.entries.map((entry, i) => ({
      ...entry, updatedAt: ["2026-01-02", "2026-01-03", "2026-01-01"][i],
    }));
    vi.mocked(api).mockResolvedValueOnce({ ...rootTree, entries });
    await render();
    await click("docs");
    const order = () => Array.from(
      container.querySelectorAll<HTMLButtonElement>('button[data-project-path][aria-level="1"]'),
      row => row.title,
    );
    const toggle = async (index: number) => {
      await act(async () => container.querySelectorAll<HTMLButtonElement>(".project-sort button")[index].click());
    };
    const arrow = () => container.querySelector(".project-sort svg")!.innerHTML;
    expect(item("docs").getAttribute("aria-label")).toBe("docs");
    expect(item("README.md").getAttribute("aria-label")).toBe("README.md");
    expect(item("README.md").getAttribute("aria-description")).toMatch(/^Изменено /);
    const up = arrow();
    expect(order()).toEqual(["docs", "README.md", "settings.json"]);
    await toggle(0);
    const down = arrow();
    expect(down).not.toBe(up);
    expect(order()).toEqual(["settings.json", "README.md", "docs"]);
    await toggle(1);
    expect(arrow()).toBe(up);
    expect(order()).toEqual(["README.md", "docs", "settings.json"]);
    await toggle(1);
    expect(arrow()).toBe(down);
    expect(order()).toEqual(["settings.json", "docs", "README.md"]);
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    await act(async () => root.render(null));
    vi.mocked(api).mockResolvedValueOnce({ ...rootTree, entries });
    await render();
    expect(order()).toEqual(["settings.json", "docs", "README.md"]);
  });

  it("loads folders lazily, preserves expansion, and opens the selected file", async () => {
    await render();
    expect(vi.mocked(api).mock.calls.map(([url]) => url)).toEqual([
      "/api/project/tree?path=",
    ]);
    expect(item("docs").getAttribute("aria-expanded")).toBe("false");
    await click("docs");
    expect(item("docs/guide.md").getAttribute("aria-level")).toBe("2");
    expect(
      JSON.parse(localStorage.getItem("miracle:project-tree:test-project")!),
    ).toEqual(["docs"]);
    await click("docs/guide.md");
    expect(onOpenFile).toHaveBeenCalledWith(file("docs/guide.md"), false);
    expect(item("docs/guide.md").getAttribute("aria-selected")).toBe("true");
    expect(item("docs/guide.md").getAttribute("aria-busy")).toBe("false");
    await click("docs");
    expect(container.querySelector('[title="docs/guide.md"]')).toBeNull();
    await click("docs");
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(([url]) => url === "/api/project/tree?path=docs"),
    ).toHaveLength(1);
  });

  it("keeps a cold folder load inside its row, including when a refresh supersedes the request", async () => {
    await render();
    const folder = item("docs");
    const children = () => folder.parentElement!.querySelector(':scope > [role="group"]');
    const sibling = item("README.md");
    const first = deferred<ProjectTree>();
    vi.mocked(api).mockImplementationOnce(() => first.promise);
    await act(async () => folder.focus());
    await click("docs");
    expect(folder.getAttribute("aria-busy")).toBe("true");
    expect(folder.querySelector(".project-folder-loading")).not.toBeNull();
    expect(children()?.childElementCount).toBe(0);
    expect(item("README.md")).toBe(sibling);

    const fresh = deferred<ProjectTree>();
    vi.mocked(api)
      .mockResolvedValueOnce(rootTree)
      .mockImplementationOnce(() => fresh.promise);
    await render({ revision: 1 });
    await act(async () => first.resolve({ ...docsTree, entries: [] }));
    expect(children()?.childElementCount).toBe(0);
    expect(document.activeElement).toBe(folder);
    await act(async () => fresh.resolve(docsTree));
    expect(children()?.contains(item("docs/guide.md"))).toBe(true);
    expect(folder.getAttribute("aria-busy")).toBe("false");
    expect(folder.querySelector(".project-folder-loading")).toBeNull();
    expect(item("README.md")).toBe(sibling);
  });

  it("uses each listed file's document metadata without rescanning its siblings", async () => {
    const entries = Array.from({ length: 64 }, (_, index) => ({
      kind: "file" as const,
      path: `file-${index}.sql`,
      name: `file-${index}.sql`,
      document: { kind: "query" as const, id: `query-${index}` },
    }));
    const scan = vi.spyOn(entries, "find");
    vi.mocked(api).mockResolvedValueOnce({ ...rootTree, entries });
    await render();
    expect(item("file-63.sql").querySelector('[data-document-kind="query"]')).toBeTruthy();
    expect(scan).not.toHaveBeenCalled();
  });

  it.each(["exports", "reports"])("opens Parquet in the configured %s folder using its catalog name", async (exportFolder) => {
    const path = exportFolder + "/sales/Order File.parquet";
    const table = { schema: "sales", name: "Order File" };
    vi.mocked(api)
      .mockResolvedValueOnce({
        path: "",
        entries: [{ path: exportFolder, name: exportFolder, kind: "directory" }],
        truncated: false,
      })
      .mockResolvedValueOnce({
        path: exportFolder,
        entries: [{ path, name: "Order File.parquet", kind: "file" }],
        truncated: false,
      })
      .mockResolvedValueOnce(table);
    const onOpenSource = vi.fn();
    await render({ onOpenSource, exportFolder });
    expect(item(exportFolder).querySelector('[aria-label="Экспорт DuckDB"]')).not.toBeNull();
    await click(exportFolder);
    await act(async () =>
      item(path).dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          altKey: true,
        }),
      ),
    );
    expect(vi.mocked(api).mock.calls.at(-1)?.[0]).toBe(
      `/api/connections/${LOCAL_DUCKDB_ID}/local-table?path=${encodeURIComponent(path)}`,
    );
    expect(onOpenSource).toHaveBeenCalledWith(
      {
        connectionId: LOCAL_DUCKDB_ID,
        sql: localTableSql(table),
      },
      true,
    );
    expect(onOpenFile).not.toHaveBeenCalled();
  });
  it("opens a file once on Alt+Enter or Alt+click, including a double click", async () => {
    await render();
    const row = item("README.md");
    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => row.dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(true);
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(file("README.md"), true);
    onOpenFile.mockClear();
    for (const detail of [1, 2]) {
      await act(async () =>
        row.dispatchEvent(
          new MouseEvent("click", { bubbles: true, altKey: true, detail }),
        ),
      );
    }
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith(file("README.md"), true);
  });
  it("navigates visible folders and files with arrows, Home, and End", async () => {
    await render();
    item("docs").focus();
    await key("docs", "ArrowRight");
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    await key("docs", "ArrowRight");
    expect(document.activeElement).toBe(item("docs/guide.md"));
    await key("docs/guide.md", "ArrowLeft");
    expect(document.activeElement).toBe(item("docs"));
    await key("docs", "End");
    expect(document.activeElement).toBe(item("settings.json"));
    await key("settings.json", "ArrowUp");
    expect(document.activeElement).toBe(item("README.md"));
    await key("README.md", "Home");
    expect(document.activeElement).toBe(item("docs"));
    await key("docs", "ArrowLeft");
    expect(item("docs").getAttribute("aria-expanded")).toBe("false");
    await key("docs", "ArrowDown");
    expect(document.activeElement).toBe(item("README.md"));
  });

  it("keeps the latest clicked file when an older request resolves later", async () => {
    await render();
    const older = deferred<ProjectTextFile>();
    vi.mocked(api).mockImplementationOnce(() => older.promise);
    await click("README.md");
    const oldSignal = vi.mocked(api).mock.calls.at(-1)![1]?.signal;
    await click("settings.json");
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => older.resolve(file("README.md")));
    expect(onOpenFile).toHaveBeenCalledTimes(1);
    expect(onOpenFile).toHaveBeenCalledWith(file("settings.json"), false);
    expect(item("settings.json").getAttribute("aria-selected")).toBe("true");
  });

  it.each([false, true])(
    "keeps a pending Alt-open when another file is opened (append %s)",
    async (appendNext) => {
      await render();
      const first = deferred<ProjectTextFile>();
      vi.mocked(api).mockImplementationOnce(() => first.promise);
      const mouseOpen = async (path: string, altKey: boolean) => {
        await act(async () => {
          item(path).focus();
          item(path).dispatchEvent(
            new MouseEvent("click", { bubbles: true, altKey }),
          );
        });
      };
      await mouseOpen("README.md", true);
      const signal = vi.mocked(api).mock.calls.at(-1)![1]?.signal;
      await mouseOpen("settings.json", appendNext);
      expect(signal?.aborted).toBe(false);
      await act(async () => first.resolve(file("README.md")));
      expect(onOpenFile.mock.calls).toEqual([
        [file("settings.json"), appendNext],
        [file("README.md"), true],
      ]);
      expect(item("settings.json").getAttribute("aria-selected")).toBe("true");
    },
  );

  it("discards stale search results and restores the folder tree on clearing search", async () => {
    await render();
    await click("docs");
    const older = deferred<{ files: string[]; truncated: boolean }>();
    const newer = deferred<{ files: string[]; truncated: boolean }>();
    vi.mocked(api)
      .mockImplementationOnce(() => older.promise)
      .mockImplementationOnce(() => newer.promise);
    await render({ filter: "old" });
    await act(async () => vi.advanceTimersByTime(180));
    const oldSignal = vi.mocked(api).mock.calls.at(-1)![1]?.signal;
    await render({ filter: "guide" });
    await act(async () => vi.advanceTimersByTime(180));
    expect(oldSignal?.aborted).toBe(true);
    await act(async () =>
      newer.resolve({ files: ["docs/guide.md"], truncated: true }),
    );
    await act(async () =>
      older.resolve({ files: ["old.txt"], truncated: false }),
    );
    expect(container.textContent).toContain("guide.md");
    expect(container.textContent).toContain("docs");
    expect(container.textContent).not.toContain("old.txt");
    expect(container.textContent).toContain("Уточните поиск");
    await render({ filter: "" });
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    expect(item("docs/guide.md")).toBeTruthy();
  });

  it("keeps the current search results visible while refreshing them", async () => {
    let files = ["docs/guide.md"];
    vi.mocked(api).mockImplementation(async (url) =>
      url.startsWith("/api/project/files?")
        ? { files, truncated: false }
        : rootTree,
    );
    await render({ filter: "guide" });
    await act(async () => vi.advanceTimersByTime(180));
    const row = item("docs/guide.md");
    await act(async () => row.focus());

    files = [];
    await render({ revision: 1 });
    expect(container.querySelector('[title="docs/guide.md"]')).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(tree().textContent).not.toContain("Поиск…");
    await act(async () => vi.advanceTimersByTime(180));
    expect(tree().textContent).toContain("Файлы не найдены");

    await render({ revision: 2 });
    expect(tree().textContent).toContain("Файлы не найдены");
    await render({ filter: "different" });
    expect(tree().textContent).toContain("Поиск…");
    expect(tree().textContent).not.toContain("Файлы не найдены");
  });

  it("keeps the focused file visible throughout a refresh and ignores superseded listings", async () => {
    await render();
    await click("docs");
    const guide = item("docs/guide.md");
    await act(async () => guide.focus());
    const stale = deferred<ProjectTree>();
    vi.mocked(api).mockImplementationOnce(() => stale.promise);
    await render({ revision: 1 });
    expect(guide.isConnected).toBe(true);
    expect(document.activeElement).toBe(guide);
    expect(guide.getAttribute("aria-selected")).toBe("true");
    expect(tree().textContent).not.toContain("Загрузка");
    const signal = vi
      .mocked(api)
      .mock.calls.filter(([url]) => url === "/api/project/tree?path=")
      .at(-1)?.[1]?.signal;
    const updated = deferred<ProjectTree>();
    vi.mocked(api)
      .mockResolvedValueOnce(rootTree)
      .mockImplementationOnce(() => updated.promise);
    await render({ revision: 2 });
    expect(document.activeElement).toBe(guide);
    await act(async () =>
      stale.resolve({ path: "", entries: [], truncated: false }),
    );
    await act(async () =>
      updated.resolve({
        ...docsTree,
        entries: [
          ...docsTree.entries,
          { name: "new.md", path: "docs/new.md", kind: "file" },
        ],
      }),
    );
    expect(signal?.aborted).toBe(true);
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    expect(item("docs/guide.md")).toBe(guide);
    expect(item("docs/new.md")).toBeTruthy();
  });

  it("reloads a previously collapsed folder on first expansion after a refresh", async () => {
    await render();
    await click("docs");
    await click("docs");
    await render({ revision: 1 });
    const fresh = deferred<ProjectTree>();
    vi.mocked(api).mockImplementationOnce(() => fresh.promise);
    await click("docs");
    expect(item("docs/guide.md")).toBeTruthy();
    expect(tree().textContent).not.toContain("Загрузка");
    await act(async () => fresh.resolve({ ...docsTree, entries: [] }));
    expect(tree().textContent).toContain("Папка пуста");
    expect(tree().textContent).not.toContain("guide.md");
  });

  it.each([false, true])(
    "restores visible listings on remount and respects a truncated parent listing (%s) before discarding a late child",
    async (truncated) => {
      const view = {
        listings: new Map<string, ProjectTree>(),
        selected: "",
        selectedDirectory: "",
      };
      await render({ view });
      await click("docs");
      await act(async () => item("docs/guide.md").focus());
      await act(async () => root.unmount());
      root = createRoot(container);
      const parent = deferred<ProjectTree>();
      const child = deferred<ProjectTree>();
      vi.mocked(api)
        .mockImplementationOnce(() => parent.promise)
        .mockImplementationOnce(() => child.promise);
      await render();
      expect(item("README.md")).toBeTruthy();
      expect(item("docs/guide.md").getAttribute("aria-selected")).toBe("true");
      expect(tree().textContent).not.toContain("Загрузка");
      await act(async () =>
        parent.resolve({
          ...rootTree,
          truncated,
          entries: rootTree.entries.filter((entry) => entry.path !== "docs"),
        }),
      );
      await act(async () => child.resolve(docsTree));
      expect(container.querySelector('[title="docs"]')).toBeNull();
      expect(view.listings.has("docs")).toBe(truncated);
      expect(
        view.listings.get("")?.entries.some((entry) => entry.path === "docs"),
      ).toBe(false);
      expect(view.selected).toBe(truncated ? "docs/guide.md" : "");
      expect(view.selectedDirectory).toBe(truncated ? "docs" : "");
      expect(
        JSON.parse(localStorage.getItem("miracle:project-tree:test-project")!),
      ).toEqual(truncated ? ["docs"] : []);
    },
  );

  it("retains rows across a temporary refresh error and clears them after a confirmed access denial", async () => {
    const view = {
      listings: new Map<string, ProjectTree>(),
      selected: "",
      selectedDirectory: "",
    };
    await render({ view });
    await click("docs");
    const guide = item("docs/guide.md");
    await act(async () => guide.focus());
    vi.mocked(api).mockRejectedValueOnce(
      Object.assign(new Error("Service unavailable"), { status: 503 }),
    );
    await render({ revision: 1 });
    expect(item("docs/guide.md")).toBe(guide);
    expect(document.activeElement).toBe(guide);
    expect(view.listings.has("")).toBe(true);
    const retry = tree().querySelector<HTMLButtonElement>(
      '[role="alert"] button',
    )!;
    vi.mocked(api).mockRejectedValueOnce(
      Object.assign(new Error("Access denied"), { status: 403 }),
    );
    await act(async () => retry.click());
    expect(guide.isConnected).toBe(false);
    expect(view.listings.size).toBe(0);
    expect(view.selected).toBe("");
  });

  it("shows directory errors with a retry and reports unsupported file errors without opening a tab", async () => {
    vi.mocked(api).mockRejectedValueOnce(new Error("Нет доступа к папке"));
    await render();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Нет доступа",
    );
    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[role="alert"] button')!
        .click(),
    );
    expect(item("README.md")).toBeTruthy();
    vi.mocked(api).mockRejectedValueOnce(
      new Error("Редактор поддерживает текстовые файлы в кодировке UTF-8"),
    );
    await click("README.md");
    expect(onNotify).toHaveBeenCalledWith(
      expect.stringContaining("UTF-8"),
      "error",
    );
    expect(onOpenFile).not.toHaveBeenCalled();
    expect(item("README.md").getAttribute("aria-busy")).toBe("false");
  });

  it("restores expanded folders per workspace and handles empty folders", async () => {
    localStorage.setItem(
      "miracle:project-tree:test-project",
      JSON.stringify(["docs"]),
    );
    vi.mocked(api).mockImplementation(async (url) =>
      url.endsWith("path=docs")
        ? { path: "docs", entries: [], truncated: false }
        : rootTree,
    );
    await render();
    expect(item("docs").getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain("Папка пуста");
  });
});
