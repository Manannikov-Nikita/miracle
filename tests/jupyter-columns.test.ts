// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { useNotebookTabs } from "../src/client/jupyter/useNotebookTabs";
import type { NotebookWorkspace } from "../src/client/jupyter/useJupyterNotebook";
import { searchNotebooks } from "../src/client/jupyter/notebook-search";
import { NotebookPane } from "../src/client/jupyter/NotebookPane";
import { JupyterDirectory, type JupyterDirectoryCache } from "../src/client/jupyter/JupyterDirectory";
import { JupyterProjectSync } from "../src/client/jupyter/JupyterProjectSync";
import type { JupyterNotebookRename } from "../src/shared/jupyter";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shares one SSH connection while isolating two notebooks, edits, concurrent runs and shutdowns", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const root = createRoot(document.createElement("div"));
  const request = vi.mocked(api);
  const leftRun = Promise.withResolvers<unknown>();
  const started = Promise.withResolvers<void>();
  request.mockImplementation(async (url, init) => {
    if (url === "/api/jupyter/connections")
      return { id: "qa", kernels: [{ name: "python", displayName: "Python" }] };
    if (url.includes("/contents?")) {
      const path = new URL(url, "http://example.test").searchParams.get(
        "path",
      )!;
      return {
        type: "notebook",
        name: path,
        path,
        last_modified: "initial",
        content: {
          nbformat: 4,
          nbformat_minor: 5,
          metadata: {},
          cells: [
            {
              id: "first",
              cell_type: "code",
              metadata: {},
              source: "2+2",
              outputs: [],
            },
          ],
        },
      };
    }
    if (init?.method === "PUT") return {lastModified: "saved"};
    if (url.endsWith("/kernels"))
      return {
        id:
          JSON.parse(String(init?.body)).path === "left.ipynb"
            ? "k-left"
            : "k-right",
      };
    if (url.endsWith("/k-left/execute")) {
      started.resolve();
      const output = await leftRun.promise as object;
      return { ...output, persisted: true, source: "draft left", previousCellId: "first", cellId: "first", previousLastModified: "saved", lastModified: "left-output" };
    }
    if (url.endsWith("/k-right/execute"))
      return {
        status: "ok",
        executionCount: 8, persisted: true, source: "draft right", previousCellId: "first", cellId: "first", previousLastModified: "saved", lastModified: "right-output",
        outputs: [{ output_type: "stream", text: "right!" }],
      };
    return { ok: true };
  });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  let editors!: NotebookWorkspace[];
  function Probe() {
    tabs = useNotebookTabs("project");
    editors = tabs.selected.map((path) => tabs.workspace(path));
    return tabs.controllers;
  }
  const base = "/api/jupyter/connections/qa";
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await editors[0].connect({
        sshHost: "qa",
        baseUrl: "http://localhost:8888/",
      });
    });
    expect(editors[1].connection).toEqual(editors[0].connection);
    await act(async () => {
      tabs.open("left.ipynb", 0, false);
      tabs.open("right.ipynb", 1, false);
    });
    await act(async () => {
      editors[0].editCell(0, "draft left");
      editors[1].editCell(0, "draft right");
    });
    expect(editors.map((e) => e.dirty)).toEqual([true, true, false, false]);
    const [left, right] = editors;
    const search = searchNotebooks(
      {
        connectionId: "qa",
        host: "qa",
        document: left.document,
        cellKeys: left.cellKeys,
        dirty: true,
        otherDocuments: [
          {
            document: right.document,
            cellKeys: right.cellKeys,
            dirty: true,
          },
        ],
      },
      "draft",
    );
    expect(search.items.map((r) => r.target)).toMatchObject([
      { path: "left.ipynb" },
      { path: "right.ipynb" },
    ]);
    await act(async () => {
      tabs.open("third.ipynb", 1, false);
    });
    expect(tabs.selected).toEqual(["left.ipynb", "third.ipynb", null, null]);
    await act(async () => {
      tabs.open("third.ipynb", 0, true);
    });
    expect(tabs.selected).toEqual(["third.ipynb", "right.ipynb", null, null]);
    await act(async () => {
      await tabs.close("third.ipynb");
    });
    expect(tabs.selected).toEqual(["left.ipynb", "right.ipynb", null, null]);
    expect(editors[1].document?.content.cells[0].source).toBe("draft right");
    expect(
      request.mock.calls.filter(([url]) => url.includes("/contents?")),
    ).toHaveLength(3);
    let first!: Promise<boolean>;
    await act(async () => {
      first = editors[0].runCell(0);
      await started.promise;
    });
    await act(async () => {
      expect(await editors[1].runCell(0)).toBe(true);
      expect(await editors[1].disconnect()).toBe(false);
    });
    expect(editors[0].runningCell).toBe(0);
    expect(editors[1].document?.content.cells[0].outputs).toMatchObject([
      { text: "right!" },
    ]);
    await act(async () => {
      leftRun.resolve({ status: "ok", executionCount: 3, outputs: [] });
      await first;
    });
    await act(async () => { editors[1].editCell(0, "another draft"); });
    await act(async () => {
      expect(await editors[1].disconnect()).toBe(false);
    });
    expect(confirm).toHaveBeenCalled();
    expect(editors[0].hasKernel).toBe(true);
    confirm.mockReturnValue(true);
    await act(async () => {
      expect(await tabs.close("right.ipynb")).toBe(true);
    });
    expect(editors[1].document).toBeNull();
    expect(editors[0].document?.content.cells[0]).toMatchObject({
      source: "draft left",
      execution_count: 3,
    });
    expect(editors[0].dirty).toBe(false);
    expect(request).toHaveBeenCalledWith(base + "/kernels/k-right", {
      method: "DELETE",
    });
    expect(
      request.mock.calls.some(
        ([url, init]) => url === base && init?.method === "DELETE",
      ),
    ).toBe(false);
    await act(async () => {
      expect(await editors[0].disconnect()).toBe(true);
    });
    expect(editors.map((e) => e.connection)).toEqual([null, null, null, null]);
    expect(editors.map((e) => e.document)).toEqual([null, null, null, null]);
  } finally {
    await act(async () => root.unmount());
  }
  expect(
    request.mock.calls.filter(
      ([url, init]) => url === base && init?.method === "DELETE",
    ),
  ).toHaveLength(1);
});

it("preserves four independent notebook selections and restores the source group on move or close", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const reads: string[] = [];
  vi.mocked(api).mockReset().mockImplementation(async (url) => {
    if (url === "/api/jupyter/connections") return { id: "c", kernels: [] };
    if (!url.includes("/contents?")) return {};
    const path = new URL(url, "http://local").searchParams.get("path")!;
    reads.push(path);
    return {
      type: "notebook", path, name: path, last_modified: "v1",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
        { id: "cell", cell_type: "markdown", source: path, metadata: {} },
      ] },
    };
  });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("grid");
    return tabs.controllers;
  }
  const paths = ["a.ipynb", "b.ipynb", "c.ipynb", "d.ipynb"];
  const extra = "extra.ipynb";
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs.workspace(null).connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      for (const column of [0, 1, 2, 3] as const) tabs.open(paths[column], column, false);
    });
    expect(tabs.selected).toEqual(paths);
    await act(async () => {
      expect(await tabs.openFromExplorer(extra, 2, new AbortController().signal)).toBe(true);
    });
    const key = tabs.tabs.find(tab => tab.path === extra)!.key;
    await act(async () => {
      tabs.workspace(extra).editCell(0, "draft");
      expect(tabs.open(extra, 0, false)).toBe(2);
    });
    expect(tabs.selected).toEqual([paths[0], paths[1], extra, paths[3]]);
    await act(async () => { tabs.open(extra, 3, true); });
    expect(tabs.selected).toEqual([paths[0], paths[1], paths[2], extra]);
    expect(tabs.tabs.find(tab => tab.path === extra)).toMatchObject({ column: 3, key });
    expect(tabs.workspace(extra).document?.content.cells[0].source).toBe("draft");
    expect(reads).toEqual([...paths, extra]);
    vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    await act(async () => { expect(await tabs.close(extra)).toBe(false); });
    expect(tabs.selected[3]).toBe(extra);
    await act(async () => { expect(await tabs.close(extra)).toBe(true); });
    expect(tabs.selected).toEqual(paths);
    await act(async () => { expect(await tabs.close(paths[2])).toBe(true); });
    expect(tabs.selected).toEqual([paths[0], paths[1], null, paths[3]]);
    await act(async () => { tabs.open(paths[2], 2, true); });
    expect(tabs.selected).toEqual(paths);
    expect(reads).toEqual([...paths, extra, paths[2]]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("routes keyboard saves and agent context to the focused notebook while keeping both panes mounted", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")),
    root = createRoot(host),
    project = new ProjectSync();
  const saved: string[] = [];
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (url, init) => {
      if (url === "/api/jupyter/connections") return { id: "c", kernels: [] };
      if (init?.method === "PUT") {
        saved.push(JSON.parse(String(init.body)).path);
        return { lastModified: "written" };
      }
      const path = new URL(url, "http://example.test").searchParams.get("path");
      if (path)
        return {
          type: "notebook",
          path,
          name: path,
          last_modified: "read",
          content: {
            nbformat: 4,
            nbformat_minor: 5,
            metadata: {},
            cells: [
              {
                id: "first",
                cell_type: "markdown",
                metadata: {},
                source: "content",
              },
            ],
          },
        };
      return {};
    });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  let slots!: NotebookWorkspace[];
  function Probe({ focused }: { focused: 0 | 1 }) {
    tabs = useNotebookTabs("keyboard");
    slots = tabs.selected.map((path) => tabs.workspace(path));
    return createElement(
      ProjectSyncContext.Provider,
      { value: project },
      tabs.controllers,
      createElement(JupyterProjectSync, {
        workspace: slots[focused],
        otherWorkspaces: [slots[focused === 0 ? 1 : 0]],
        visible: true,
      }),
      ...slots.map((workspace, i) =>
        createElement(NotebookPane, {
          key: i,
          workspace,
          active: true,
        }),
      ),
    );
  }
  try {
    await act(async () => root.render(createElement(Probe, { focused: 0 })));
    await act(async () => {
      await slots[0].connect({
        sshHost: "qa",
        baseUrl: "http://localhost:8888/",
      });
    });
    await act(async () => {
      tabs.open("left.ipynb", 0, false);
      tabs.open("right.ipynb", 1, false);
    });
    await act(async () => {
      slots[0].editCell(0, "left draft");
      slots[1].editCell(0, "right draft");
    });
    const right = host.querySelectorAll<HTMLElement>(".jupyter-cell")[1];
    await act(async () => {
      right.focus();
      right.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "s",
          code: "KeyS",
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(saved).toEqual(["right.ipynb"]);
    expect(slots[0].dirty).toBe(true);
    await act(async () => root.render(createElement(Probe, { focused: 1 })));
    expect(project.context().jupyterNotebook?.path).toBe("right.ipynb");
    await act(async () => {
      await project.prepare();
    });
    expect(saved).toEqual(["right.ipynb"]);
    await act(async () => root.render(createElement(Probe, { focused: 0 })));
    await act(async () => {
      await project.prepare();
    });
    expect(saved).toEqual(["right.ipynb", "left.ipynb"]);
    await act(async () => {
      project.emit({
        id: 1,
        type: "agent.work",
        data: {
          locks: [
            {
              target: {
                kind: "notebook",
                connectionId: slots[1].connection!.id,
                id: "right.ipynb",
              },
              turnId: "agent",
              chatId: "chat",
              startedAt: "now",
            },
          ],
        },
      });
    });
    const [leftPane, rightPane] =
      host.querySelectorAll<HTMLElement>(".jupyter-notebook");
    expect(
      leftPane.querySelector<HTMLButtonElement>(".jupyter-add-cell")?.disabled,
    ).toBe(false);
    expect(
      rightPane.querySelector<HTMLButtonElement>(".jupyter-add-cell")?.disabled,
    ).toBe(true);
    expect(rightPane.textContent).toContain("Агент работает");
    expect(host.querySelector(".jupyter-document-tabs")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the Jupyter directory when column focus changes and offers both open targets", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")),
    root = createRoot(host),
    current = vi.fn(),
    file = vi.fn(),
    beside = vi.fn();
  const call = vi
    .mocked(api)
    .mockReset()
    .mockImplementation(async (url) => {
      if (url === "/api/jupyter/connections") return { id: "c", kernels: [] };
      return {
        type: "directory",
        content: url.endsWith("=reports")
          ? [
              {
                type: "notebook",
                path: "reports/work.ipynb",
                name: "work.ipynb",
              },
              { type: "file", path: "reports/query.sql", name: "query.sql" },
            ]
          : [{ type: "directory", path: "reports", name: "reports" }],
      };
    });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  let slots!: NotebookWorkspace[];
  function Probe({ focused }: { focused: 0 | 1 }) {
    tabs = useNotebookTabs("files");
    slots = tabs.selected.map((path) => tabs.workspace(path));
    return createElement(JupyterDirectory, {
      workspace: slots[focused],
      onConnect: () => {},
      onOpened: () => {},
      onOpenFile: file,
      onOpenNotebook: current,
      onOpenBeside: beside,
      filter: "",
    });
  }
  try {
    await act(async () => root.render(createElement(Probe, { focused: 0 })));
    await act(async () => {
      await slots[0].connect({
        sshHost: "qa",
        baseUrl: "http://localhost:8888/",
      });
    });
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[title="reports"]')!.click(),
    );
    const reads = call.mock.calls.filter(([url]) =>
      url.includes("/contents?"),
    ).length;
    await act(async () => root.render(createElement(Probe, { focused: 1 })));
    expect(
      call.mock.calls.filter(([url]) => url.includes("/contents?")),
    ).toHaveLength(reads);
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('button[title="reports/work.ipynb"]')!
        .click(),
    );
    expect(
      host.querySelector('button[aria-label*="в соседней колонке"]'),
    ).toBeNull();
    expect(current).toHaveBeenCalledWith("reports/work.ipynb", false);
    await act(async () =>
      host
        .querySelector<HTMLElement>('[title="reports/work.ipynb"]')!
        .dispatchEvent(
          new MouseEvent("click", { bubbles: true, altKey: true }),
        ),
    );
    expect(current).toHaveBeenLastCalledWith("reports/work.ipynb", true);
    await act(async () =>
      host
        .querySelector<HTMLElement>('[title="reports/query.sql"]')!
        .dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            altKey: true,
          }),
        ),
    );
    expect(file).toHaveBeenCalledExactlyOnceWith(
      { connectionId: "c", path: "reports/query.sql" },
      true,
    );
    const notebook = host.querySelector<HTMLElement>(
      '[title="reports/work.ipynb"]',
    )!;
    await act(async () =>
      notebook.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      })),
    );
    const action = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.trim() === "Открыть в соседней колонке");
    expect(action).toBeDefined();
    await act(async () => action!.click());
    expect(beside).toHaveBeenCalledWith("reports/work.ipynb");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the surrounding Jupyter rows steady on first expansion and shows cached children while reopening", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const folder = { type: "directory", path: "reports", name: "reports" };
  const sibling = { type: "notebook", path: "z.ipynb", name: "z.ipynb" };
  const file = { type: "file", path: "reports/a.sql", name: "a.sql" };
  const added = { type: "file", path: "reports/b.sql", name: "b.sql" };
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const returned = Promise.withResolvers<unknown>();
  const request = vi
    .mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ type: "directory", content: [folder, sibling] })
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValue(returned.promise);
  const row = (path: string) =>
    host.querySelector<HTMLButtonElement>(`[title="${path}"]`);
  const listingCache: JupyterDirectoryCache = new Map();
  const onListed = vi.fn();
  const render = (key: number) =>
    act(async () =>
      root.render(
        createElement(JupyterDirectory, {
          key,
          listingCache,
          onListed,
          workspace: { connection: { id: "c" } } as NotebookWorkspace,
          filter: "",
          onConnect: vi.fn(),
          onOpenFile: vi.fn(),
          onOpened: vi.fn(),
        }),
      ),
    );
  try {
    await render(0);
    const neighbor = row(sibling.path);
    await act(async () => row(folder.path)!.click());
    expect(host.querySelector(".jupyter-tree-note")).toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(row(sibling.path)).toBe(neighbor);
    await act(async () =>
      first.resolve({ type: "directory", content: [file] }),
    );
    await act(async () => row(folder.path)!.click());
    expect(row(file.path)).toBeNull();
    await act(async () => row(folder.path)!.click());
    const cached = row(file.path);
    expect(cached).toBeTruthy();
    expect(request.mock.calls.map(([url]) => url.split("?").at(-1))).toEqual([
      "path=",
      "path=reports",
      "path=reports",
    ]);
    await act(async () =>
      second.resolve({ type: "directory", content: [added, file] }),
    );
    expect(row(file.path)).toBe(cached);
    expect(row(added.path)).toBeTruthy();
    expect(row(sibling.path)).toBe(neighbor);
    await render(1);
    expect(row(folder.path)?.getAttribute("aria-expanded")).toBe("true");
    expect(row(file.path)).toBeTruthy();
    expect(row(added.path)).toBeTruthy();
    expect(onListed).toHaveBeenLastCalledWith({ connectionId: "c", entries: [sibling] });
    await act(async () => returned.reject(Object.assign(new Error("denied"), { status: 422 })));
    expect(row(file.path)).toBeNull();
    expect(listingCache.size).toBe(0);
    expect(onListed).toHaveBeenLastCalledWith({ connectionId: "c", entries: [] });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("refreshes only the folder receiving a new Jupyter file and preserves its visible subtree", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const onListed = vi.fn(),
    onOpenFile = vi.fn();
  const folder = { type: "directory", path: "reports", name: "reports" };
  const nested = {
    type: "directory",
    path: "reports/archive",
    name: "archive",
  };
  const notebook = {
    type: "notebook",
    path: "reports/archive/work.ipynb",
    name: "work.ipynb",
  };
  const file = { type: "file", path: "reports/new.txt", name: "new.txt" };
  const archived = [notebook];
  const updated = Promise.withResolvers<{
    type: string;
    content: (typeof file)[];
  }>();
  const reads: string[] = [];
  let created = false;
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (url, options) => {
      if (options?.method === "POST") {
        expect(JSON.parse(String(options.body))).toEqual({ path: file.path });
        created = true;
        return file;
      }
      const path = new URL(url, "http://local").searchParams.get("path")!;
      reads.push(path);
      if (path === folder.path && created) return updated.promise;
      const content =
        path === "" ? [folder] : path === folder.path ? [nested] : archived;
      return { type: "directory", content };
    });
  const row = (path: string) =>
    host.querySelector<HTMLButtonElement>(`[title="${path}"]`);
  try {
    await act(async () =>
      root.render(
        createElement(JupyterDirectory, {
          workspace: {
            connection: { id: "c" },
            revision: 0,
          } as NotebookWorkspace,
          filter: "",
          onConnect: vi.fn(),
          onOpened: vi.fn(),
          onOpenFile,
          onListed,
        }),
      ),
    );
    await act(async () => row(folder.path)!.click());
    await act(async () => row(nested.path)!.click());
    const original = row(notebook.path);
    expect(original).toBeTruthy();
    reads.length = 0;
    onListed.mockClear();
    await act(async () =>
      row(folder.path)!.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
        }),
      ),
    );
    const create = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((item) => item.textContent?.includes("Новый файл"));
    await act(async () => create!.click());
    const input = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, file.name);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.form!.requestSubmit());
    expect(onOpenFile).toHaveBeenCalledWith(
      { connectionId: "c", path: file.path },
      true,
    );
    expect(row(notebook.path)).toBe(original);
    expect(reads).toEqual([folder.path]);
    expect(host.textContent).not.toContain("Загрузка каталога");
    expect(onListed).not.toHaveBeenCalled();
    await act(async () =>
      updated.resolve({ type: "directory", content: [nested, file] }),
    );
    expect(row(file.path)).toBeTruthy();
    expect(row(notebook.path)).toBe(original);
    const external = { ...file, path: "reports/archive/external.txt", name: "external.txt" };
    archived.push(external);
    reads.length = 0;
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>('[aria-label="Обновить каталог Jupyter"]')!
        .click(),
    );
    expect(reads.sort()).toEqual(["", folder.path, nested.path]);
    expect(row(notebook.path)).toBe(original);
    expect(row(external.path)).toBeTruthy();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps a loaded Jupyter listing during a failed refresh and drops it when the scope changes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host);
  const onListed = vi.fn();
  const old = { type: "notebook", path: "old.ipynb", name: "old.ipynb" };
  const failed = Promise.withResolvers<never>(),
    late = Promise.withResolvers<never>();
  const next = Promise.withResolvers<{
    type: string;
    content: (typeof old)[];
  }>();
  const call = vi
    .mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ type: "directory", content: [old] })
    .mockReturnValueOnce(failed.promise)
    .mockReturnValueOnce(late.promise)
    .mockReturnValueOnce(next.promise);
  const render = (id: string, directoryPath: string, revision: number) =>
    act(async () => {
      root.render(
        createElement(JupyterDirectory, {
          workspace: { connection: { id }, revision } as NotebookWorkspace,
          directoryPath,
          filter: "",
          onConnect: vi.fn(),
          onOpenFile: vi.fn(),
          onOpened: vi.fn(),
          onListed,
        }),
      );
    });
  try {
    await render("first", "", 0);
    onListed.mockClear();
    const row = host.querySelector('[title="old.ipynb"]');
    await render("first", "", 1);
    expect(row).toBeTruthy();
    expect(host.querySelector('[title="old.ipynb"]')).toBe(row);
    expect(onListed).not.toHaveBeenCalled();
    await act(async () => failed.reject(new Error("offline")));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("offline");
    expect(host.querySelector('[title="old.ipynb"]')).toBe(row);
    await render("first", "reports", 1);
    expect(host.querySelector('[title="old.ipynb"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "Загрузка",
    );
    const outdated = call.mock.calls.at(-1)?.[1]?.signal;
    await render("second", "reports", 1);
    expect(outdated?.aborted).toBe(true);
    await act(async () => next.resolve({ type: "directory", content: [] }));
    await act(async () => late.reject(new Error("outdated")));
    expect(host.textContent).toContain("Пустая папка");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(onListed).toHaveBeenLastCalledWith({
      connectionId: "second",
      entries: [],
    });
  } finally {
    await act(async () => root.unmount());
  }
});

it("presents a prefetched notebook with its cells on the editor's first commit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const path = "new.ipynb";
  const request = vi.mocked(api).mockReset()
    .mockResolvedValue({})
    .mockResolvedValueOnce({ id: "c", kernels: [{ name: "r" }, { name: "python" }] })
    .mockResolvedValueOnce({
      type: "notebook", name: path, path, last_modified: "t1",
      content: {
        nbformat: 4, metadata: { kernelspec: { name: "python" } },
        cells: [{ cell_type: "code", source: "1 + 1", metadata: {}, outputs: [] }],
      },
    });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  const frames: unknown[] = [];
  function Probe() {
    tabs = useNotebookTabs("test");
    const editor = tabs.editors.get(path);
    useLayoutEffect(() => {
      if (editor) frames.push([editor.document?.path, editor.cellKeys.length, editor.kernelName, editor.dirty]);
    }, [editor]);
    return tabs.controllers;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs.workspace(null).connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      await tabs.openFromExplorer(path, 0, new AbortController().signal);
    });
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).toEqual([path, 1, "python", false]);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
  }
});

it("retries an already-open failed notebook before replacing the selected tab", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let unavailable = true;
  let failedReads = 0;
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === "/api/jupyter/connections")
      return { id: "qa", kernels: [{ name: "python", displayName: "Python" }] };
    if (url.includes("/contents?")) {
      const path = new URL(url, "http://example.test").searchParams.get(
        "path",
      )!;
      if (path === "retry.ipynb" && unavailable) {
        failedReads++;
        throw new Error("Notebook temporarily unavailable");
      }
      return {
        type: "notebook",
        name: path,
        path,
        last_modified: "initial",
        content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [] },
      };
    }
    return { ok: true };
  });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("project");
    return tabs.controllers;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs
        .workspace(null)
        .connect({ sshHost: "qa", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      tabs.open("retry.ipynb", 1, true);
    });
    await act(async () => {
      tabs.open("selected.ipynb", 0, false);
    });
    expect(tabs.selected).toEqual(["selected.ipynb", "retry.ipynb", null, null]);
    expect(tabs.workspace("selected.ipynb").document?.path).toBe(
      "selected.ipynb",
    );
    expect(tabs.workspace("retry.ipynb").document).toBeFalsy();

    const signal = new AbortController().signal;
    await act(async () => {
      expect(await tabs.openFromExplorer("retry.ipynb", 0, signal)).toBe(false);
    });
    expect(failedReads).toBe(2);
    expect(tabs.selected).toEqual(["selected.ipynb", "retry.ipynb", null, null]);

    unavailable = false;
    await act(async () => {
      expect(await tabs.openFromExplorer("retry.ipynb", 0, signal)).toBe(true);
    });
    expect(tabs.workspace("retry.ipynb").document?.path).toBe("retry.ipynb");
    expect(tabs.selected).toEqual(["retry.ipynb", null, null, null]);
  } finally {
    await act(async () => root.unmount());
  }
});

it("follows a folder rename across both columns without reloading drafts or using the folder's timestamp", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const renamed = vi.fn(), saved = vi.fn(), executed = vi.fn();
  const request = vi.mocked(api).mockReset();
  request.mockImplementation(async (url, init) => {
    if (url === "/api/jupyter/connections")
      return { id: "c", kernels: [{ name: "python", displayName: "Python" }] };
    if (init?.method === "PUT") {
      saved(JSON.parse(String(init.body)));
      return { lastModified: "saved" };
    }
    if (url.endsWith("/kernels")) return { id: "live" };
    if (url.endsWith("/live/execute")) {
      executed(JSON.parse(String(init?.body)));
      return {
        status: "ok", persisted: true, source: "draft", executionCount: 1, outputs: [],
        previousCellId: "cell", cellId: "cell", previousLastModified: "saved", lastModified: "output",
      };
    }
    if (url.includes("/agent-executions?")) return [];
    return {};
  });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("directory-rename", undefined, renamed);
    return tabs.controllers;
  }
  const change = {
    directory: true as const, previousPath: "reports", path: "results", name: "results",
    previousLastModified: "directory-v1", lastModified: "directory-v2",
  };
  function open(path: string, column: 0 | 1) {
    tabs.open(path, column, true, {
      type: "notebook", path, name: path.split("/").at(-1)!, last_modified: "file-v1",
      content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
        { id: "cell", cell_type: "code", source: "1", metadata: {}, outputs: [] },
      ] },
    });
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs.workspace(null).connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      open("reports-other/a.ipynb", 0);
      open("reports/a.ipynb", 0);
      open("reports/sub/b.ipynb", 1);
    });
    await act(async () => {
      tabs.workspace("reports/a.ipynb").editCell(0, "left");
      tabs.workspace("reports/sub/b.ipynb").editCell(0, "draft");
    });
    const keys = tabs.tabs.map(tab => tab.key);
    const cells = tabs.workspace("reports/sub/b.ipynb").cellKeys;
    await act(async () => tabs.applyDirectoryRename("other", change));
    expect(tabs.selected).toEqual(["reports/a.ipynb", "reports/sub/b.ipynb", null, null]);
    await act(async () => {
      tabs.applyDirectoryRename("c", change);
      tabs.applyDirectoryRename("c", { ...change });
    });
    expect(tabs.tabs.map(tab => tab.key)).toEqual(keys);
    expect(tabs.tabs.map(tab => tab.path)).toEqual(["reports-other/a.ipynb", "results/a.ipynb", "results/sub/b.ipynb"]);
    expect(tabs.selected).toEqual(["results/a.ipynb", "results/sub/b.ipynb", null, null]);
    expect(tabs.workspace("results/a.ipynb").document?.content.cells[0].source).toBe("left");
    const right = tabs.workspace("results/sub/b.ipynb");
    expect(right.cellKeys).toEqual(cells);
    expect(right.document).toMatchObject({ name: "b.ipynb", path: "results/sub/b.ipynb", last_modified: "file-v1" });
    expect(right.dirty).toBe(true);
    expect(renamed).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([url]) => url.includes("/contents"))).toBe(false);
    await act(async () => { expect(await right.runCell(0)).toBe(true); });
    expect(saved).toHaveBeenCalledWith(expect.objectContaining({
      path: "results/sub/b.ipynb", expectedLastModified: "file-v1",
    }));
    expect(executed).toHaveBeenCalledWith(expect.objectContaining({ path: "results/sub/b.ipynb" }));
    expect(tabs.workspace("results/sub/b.ipynb").document?.content.cells[0].execution_count).toBe(1);
  } finally {
    await act(async () => root.unmount());
  }
});

it("keeps both drafts when a renamed folder lands on the path of a deleted notebook", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const source = "old/a.ipynb", destination = "new/a.ipynb";
  const read = vi.fn((path: string) => ({
    path, name: "a.ipynb", type: "notebook", last_modified: path,
    content: { nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [
      { id: "cell", cell_type: "code", source: path, metadata: {}, outputs: [] },
    ] },
  }));
  vi.mocked(api).mockReset().mockImplementation(async (url) => {
    if (url === "/api/jupyter/connections") return { id: "c", kernels: [] };
    if (url.includes("/contents?")) return read(new URL(url, "http://local").searchParams.get("path")!);
    return [];
  });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("folder-rename-collision");
    return tabs.controllers;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs.workspace(null).connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      tabs.open(source, 0, true);
      tabs.open(destination, 1, true);
    });
    await act(async () => {
      tabs.workspace(source).editCell(0, "source draft");
      tabs.workspace(destination).editCell(0, "other draft");
      tabs.workspace(destination).onRemoteChange("c", { path: destination, deleted: true });
    });
    read.mockClear();
    const change = {
      directory: true as const, previousPath: "old", path: "new", name: "new",
      previousLastModified: "before", lastModified: "after",
    };
    await act(async () => tabs.applyDirectoryRename("c", change));
    await act(async () => tabs.applyDirectoryRename("c", change));
    expect(tabs.selected).toEqual([source, destination, null, null]);
    expect(tabs.workspace(source).document?.content.cells[0].source).toBe("source draft");
    expect(tabs.workspace(destination).document?.content.cells[0].source).toBe("other draft");
    expect(tabs.workspace(source).canSave).toBe(false);
    expect(tabs.workspace(destination).canSave).toBe(false);
    expect(read).toHaveBeenCalledExactlyOnceWith(destination);
  } finally {
    await act(async () => root.unmount());
  }
});

it("follows a rename during run preparation, saving the draft and executing its cell at the new path", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div")),
    project = new ProjectSync();
  const previousPath = "reports/draft.ipynb",
    path = "reports/result.ipynb";
  const change = {
    previousPath,
    path,
    name: "result.ipynb",
    previousLastModified: "saved",
    lastModified: "saved",
  };
  const execution = Promise.withResolvers<unknown>(),
    response = Promise.withResolvers<JupyterNotebookRename>();
  const patch = vi.fn(),
    put = vi.fn(),
    renamed = vi.fn(),
    reads: string[] = [];
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (url, init) => {
      if (url === "/api/jupyter/connections")
        return {
          id: "c",
          kernels: [{ name: "python", displayName: "Python" }],
        };
      if (init?.method === "PATCH") {
        patch(JSON.parse(String(init.body)));
        return response.promise;
      }
      if (init?.method === "PUT") {
        put(JSON.parse(String(init.body)));
        return { lastModified: "saved" };
      }
      if (url.endsWith("/kernels")) return { id: "live-kernel" };
      if (url.endsWith("/live-kernel/execute")) return execution.promise;
      if (url.includes("/agent-executions?")) return [];
      if (!url.includes("/contents?")) return {};
      const file = new URL(url, "http://local").searchParams.get("path");
      if (!file) return {};
      reads.push(file);
      return {
        path: file,
        name: file.split("/").at(-1),
        type: "notebook",
        last_modified: "initial",
        content: {
          nbformat: 4,
          metadata: {},
          cells: [
            { cell_type: "code", source: "1", metadata: {}, outputs: [] },
          ],
        },
      };
    });
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("rename", undefined, renamed);
    return createElement(
      ProjectSyncContext.Provider,
      { value: project },
      tabs.controllers,
      createElement(JupyterProjectSync, {
        workspace: tabs.workspace(tabs.selected[1]),
        visible: true,
        onRenamed: tabs.applyRename,
      }),
    );
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs
        .workspace(null)
        .connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      tabs.open("left.ipynb", 0, true);
      tabs.open(previousPath, 1, true);
    });
    await act(async () => {
      tabs.workspace(previousPath).editCell(0, "saved edit");
    });
    await act(async () => {
      expect(await tabs.workspace(previousPath).save()).toBe(true);
    });
    await act(async () => {
      tabs.workspace(previousPath).editCell(0, "working draft");
      tabs.workspace("left.ipynb").editCell(0, "left draft");
    });
    const originalKey = tabs.tabs[1].key;
    const originalCellKeys = tabs.workspace(previousPath).cellKeys;
    let run!: Promise<boolean>, rename!: Promise<JupyterNotebookRename>;
    await act(async () => {
      run = tabs.workspace(previousPath).runCell(0);
      rename = tabs.rename(previousPath, change.name, "stale listing");
    });
    expect(tabs.workspace(previousPath).hasKernel).toBe(true);
    expect(patch).toHaveBeenCalledWith({
      path: previousPath,
      name: change.name,
      expectedLastModified: "saved",
    });
    const revision = tabs.workspace(null).revision;
    await act(async () =>
      project.emit({
        id: 1,
        type: "jupyter.changed",
        entityId: "c",
        data: change,
      }),
    );
    expect(project.context().jupyterNotebook?.path).toBe(path);
    expect(tabs.selected).toEqual(["left.ipynb", path, null, null]);
    expect(tabs.tabs[1].key).toBe(originalKey);
    expect(tabs.editors.has(previousPath)).toBe(false);
    expect(tabs.workspace(path)).toMatchObject({
      dirty: true,
      hasKernel: true,
      preparingCell: 0,
      queuedCells: [],
      tabStatus: "preparing",
      cellKeys: originalCellKeys,
      document: {
        path,
        name: change.name,
        last_modified: "saved",
        content: { cells: [{ source: "working draft" }] },
      },
    });
    expect(tabs.workspace("left.ipynb").document?.content.cells[0].source).toBe(
      "left draft",
    );
    await act(async () => {
      response.resolve(change);
      await rename;
    });
    expect(tabs.workspace(null).revision).toBe(revision);
    expect(renamed).toHaveBeenCalledExactlyOnceWith("c", change);
    await act(async () => {
      execution.resolve({ status: "ok", executionCount: 7, outputs: [], source: "working draft", persisted: true,
        previousCellId: "legacy:0:saved", cellId: "legacy:0:result", previousLastModified: "saved", lastModified: "result" });
      expect(await run).toBe(true);
    });
    await act(async () => {
      expect(await tabs.workspace(path).save()).toBe(true);
    });
    expect(put).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path,
        expectedLastModified: "saved",
        content: expect.objectContaining({
          cells: [
            expect.objectContaining({
              source: "working draft",
            }),
          ],
        }),
      }),
    );
    expect(tabs.workspace(path).document?.content.cells[0].execution_count).toBe(7);
    expect(tabs.workspace(path).dirty).toBe(false);
    expect(reads).toEqual(["left.ipynb", previousPath]);
    await act(async () => {
      expect(await tabs.close(path)).toBe(true);
    });
    await act(async () => {
      expect(
        await tabs.openFromExplorer(path, 1, new AbortController().signal),
      ).toBe(true);
    });
    expect(reads.at(-1)).toBe(path);
    expect(tabs.workspace(path).document?.path).toBe(path);
  } finally {
    await act(async () => root.unmount());
  }
});

it("reads only metadata to rename an unopened notebook without a listing revision and leaves tabs intact on conflict", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const old = "old.ipynb",
    name = "new.ipynb";
  const change = {
    path: name,
    name,
    previousPath: old,
    previousLastModified: "meta",
    lastModified: "new",
  };
  const renamed = vi.fn();
  const request = vi
    .mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ id: "c", kernels: [] })
    .mockResolvedValueOnce({
      type: "notebook",
      path: old,
      last_modified: "meta",
    })
    .mockRejectedValueOnce(new Error("Конфликт имён"))
    .mockResolvedValueOnce(change)
    .mockResolvedValue({});
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("rename-closed", undefined, renamed);
    return tabs.controllers;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs
        .workspace(null)
        .connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    const revision = tabs.workspace(null).revision;
    await act(async () => {
      await expect(tabs.rename(old, name)).rejects.toThrow("Конфликт");
    });
    expect(request.mock.calls[1][0]).toBe(
      "/api/jupyter/connections/c/contents?path=old.ipynb&content=0",
    );
    expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toEqual({
      path: old,
      name,
      expectedLastModified: "meta",
    });
    expect(tabs.workspace(null).revision).toBe(revision);
    expect(renamed).not.toHaveBeenCalled();
    await act(async () => {
      await tabs.rename(old, name, "meta");
    });
    expect(tabs.workspace(null).revision).toBe(revision);
    expect(renamed).toHaveBeenCalledExactlyOnceWith("c", change);
    expect(tabs.tabs).toEqual([]);
    expect(tabs.selected).toEqual([null, null, null, null]);
  } finally {
    await act(async () => root.unmount());
  }
});

it.each(["received", "lost"])("keeps the reverse project rename when the original HTTP reply is %s", async (reply) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div")),
    renamed = vi.fn();
  const response = Promise.withResolvers<JupyterNotebookRename>();
  const old = "a.ipynb",
    name = "b.ipynb";
  const change = {
    path: name,
    name,
    previousPath: old,
    previousLastModified: "t1",
    lastModified: "t1",
  };
  const reverse = {
    path: old,
    name: old,
    previousPath: name,
    previousLastModified: "t1",
    lastModified: "t1",
  };
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ id: "c", kernels: [] })
    .mockResolvedValueOnce({
      type: "notebook",
      path: old,
      name: old,
      last_modified: "t1",
      content: {
        nbformat: 4,
        metadata: {},
        cells: [{ cell_type: "markdown", source: "", metadata: {} }],
      },
    })
    .mockReturnValueOnce(response.promise)
    .mockResolvedValue({});
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function Probe() {
    tabs = useNotebookTabs("rename-order", undefined, renamed);
    return tabs.controllers;
  }
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      await tabs
        .workspace(null)
        .connect({ sshHost: "test", baseUrl: "http://localhost:8888/" });
    });
    await act(async () => {
      await tabs.openFromExplorer(old, 0, new AbortController().signal);
    });
    await act(async () => {
      tabs.workspace(old).editCell(0, "draft");
    });
    let pending!: Promise<JupyterNotebookRename>;
    await act(async () => {
      pending = tabs.rename(old, name);
      tabs.applyRename("c", change);
      tabs.applyRename("c", reverse);
      if (reply === "lost") response.reject(new Error("network disconnected"));
      else response.resolve(change);
      expect(await pending).toEqual(change);
    });
    expect(renamed.mock.calls).toEqual([
      ["c", change],
      ["c", reverse],
    ]);
    expect(tabs.selected).toEqual([old, null, null, null]);
    expect(tabs.workspace(old)).toMatchObject({
      dirty: true,
      document: {
        path: old,
        last_modified: "t1",
        content: { cells: [{ source: "draft" }] },
      },
    });
  } finally {
    await act(async () => root.unmount());
  }
});
