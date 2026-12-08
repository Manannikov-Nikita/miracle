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
    if (url.endsWith("/kernels"))
      return {
        id:
          JSON.parse(String(init?.body)).path === "left.ipynb"
            ? "k-left"
            : "k-right",
      };
    if (url.endsWith("/k-left/execute")) {
      started.resolve();
      return leftRun.promise;
    }
    if (url.endsWith("/k-right/execute"))
      return {
        status: "ok",
        executionCount: 8,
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
    expect(editors.map((e) => e.dirty)).toEqual([true, true]);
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
    expect(tabs.selected).toEqual(["left.ipynb", "third.ipynb"]);
    await act(async () => {
      tabs.open("third.ipynb", 0, true);
    });
    expect(tabs.selected).toEqual(["third.ipynb", "right.ipynb"]);
    await act(async () => {
      await tabs.close("third.ipynb");
    });
    expect(tabs.selected).toEqual(["left.ipynb", "right.ipynb"]);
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
    expect(editors[0].dirty).toBe(true);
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
    expect(editors.map((e) => e.connection)).toEqual([null, null]);
    expect(editors.map((e) => e.document)).toEqual([null, null]);
  } finally {
    await act(async () => root.unmount());
  }
  expect(
    request.mock.calls.filter(
      ([url, init]) => url === base && init?.method === "DELETE",
    ),
  ).toHaveLength(1);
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
    expect(tabs.selected).toEqual(["selected.ipynb", "retry.ipynb"]);
    expect(tabs.workspace("selected.ipynb").document?.path).toBe(
      "selected.ipynb",
    );
    expect(tabs.workspace("retry.ipynb").document).toBeFalsy();

    const signal = new AbortController().signal;
    await act(async () => {
      expect(await tabs.openFromExplorer("retry.ipynb", 0, signal)).toBe(false);
    });
    expect(failedReads).toBe(2);
    expect(tabs.selected).toEqual(["selected.ipynb", "retry.ipynb"]);

    unavailable = false;
    await act(async () => {
      expect(await tabs.openFromExplorer("retry.ipynb", 0, signal)).toBe(true);
    });
    expect(tabs.workspace("retry.ipynb").document?.path).toBe("retry.ipynb");
    expect(tabs.selected).toEqual(["retry.ipynb", null]);
  } finally {
    await act(async () => root.unmount());
  }
});
