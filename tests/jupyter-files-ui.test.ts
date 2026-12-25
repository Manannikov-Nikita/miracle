// @vitest-environment jsdom
import "./helpers/preload-monaco";
import { act, createElement, Fragment, useLayoutEffect } from "react";
import { EditorView } from "@codemirror/view";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { jupyterMonaco } from "./helpers/jupyter-monaco";
import { saveAutosaveInterval } from "../src/client/autosave-preferences";
import { api } from "../src/client/api";
import { useJupyterFileTabs } from "../src/client/jupyter/JupyterFileTabs";
import { JupyterProjectSync } from "../src/client/jupyter/JupyterProjectSync";
import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import { useJupyterNotebook, type NotebookWorkspace } from "../src/client/jupyter/useJupyterNotebook";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
vi.mock("../src/client/file-highlighting", () => ({
  ensureFileLanguage: async () => {},
}));
vi.mock(
  "monaco-editor/editor/editor.api.js",
  async () => (await import("./helpers/jupyter-monaco")).jupyterMonaco,
);

const path = "notes/README";
const connectionId = "test-jupyter";

function Workspace() {
  const jupyter = useJupyterNotebook("test-workspace");
  const remote = useJupyterFileTabs("test-workspace", jupyter.connection);
  return createElement(
    Fragment,
    null,
    createElement(
      "button",
      {
        onClick: () =>
          void jupyter.connect({
            sshHost: "test",
            baseUrl: "http://localhost:8888",
          }),
      },
      "Connect",
    ),
    createElement(
      "button",
      {
        onClick: () =>
          remote.open({ connectionId: jupyter.connection!.id, path }, 0),
      },
      "Open",
    ),
    createElement(
      "button",
      {
        onClick: () => void remote.disconnect(jupyter.disconnect),
      },
      "Disconnect",
    ),
    createElement(
      "button",
      { onClick: () => remote.markDeleted(connectionId, path) },
      "Mark deleted",
    ),
    ...remote.tabs.map((tab) => remote.render(tab.id)),
  );
}

it("mounts a ready text editor before the new tab's first paint", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let files!: ReturnType<typeof useJupyterFileTabs>;
  let firstLayout: string | undefined;
  const host = document.createElement("div");
  const root = createRoot(host);
  function Workspace() {
    files = useJupyterFileTabs("qa", {
      id: connectionId,
      fileScope: "test-server",
      kernels: [],
    });
    useLayoutEffect(() => {
      if (files.tabs.length && firstLayout === undefined)
        firstLayout =
          host.querySelector("textarea")?.value ?? host.textContent ?? "";
    });
    return createElement(
      Fragment,
      null,
      ...files.tabs.map((tab) => files.render(tab.id)),
    );
  }
  try {
    await act(async () => root.render(createElement(Workspace)));
    await act(async () => {
      files.open({ connectionId, path }, 0, {
        name: "README",
        path,
        kind: "text",
        content: "ready",
        writable: true,
        lastModified: "now",
        size: 5,
      });
    });
    expect(firstLayout).toBe("ready");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it.each(["report.py", "report.sql"])("finds text in a read-only Jupyter file %s without changing it", async (name) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const source = "records + Records\n";
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const created = vi.spyOn(jupyterMonaco.editor, "create");
  let files!: ReturnType<typeof useJupyterFileTabs>;
  function Probe() {
    files = useJupyterFileTabs("qa", { id: connectionId, fileScope: "test-server", kernels: [] });
    const tab = files.tabs[0];
    return tab ? files.render(tab.id) : null;
  }
  const key = async (target: HTMLElement, key: string, ctrlKey = false) => {
    await act(async () => target.dispatchEvent(
      new KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true }),
    ));
  };
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => {
      files.open({ connectionId, path: name }, 0, {
        kind: "text", name, path: name, content: source,
        writable: false, lastModified: "now", size: source.length,
      });
    });
    const editor = created.mock.results[0].value;
    const field = host.querySelector("textarea")!;
    const model = editor.getModel();
    Object.assign(model, {
      getValueInRange: () => field.value.slice(field.selectionStart, field.selectionEnd),
      getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
    });
    Object.assign(editor, {
      getSelection: () => ({}),
      setSelection: ({ startColumn, endColumn }: { startColumn: number; endColumn: number }) =>
        field.setSelectionRange(startColumn - 1, endColumn - 1),
      revealRangeInCenterIfOutsideViewport() {},
      onDidChangeModelContent: model.onDidChangeContent,
      onDidChangeModel: () => ({ dispose() {} }),
      createDecorationsCollection: () => ({ set() {}, clear() {} }),
    });
    field.select();
    await key(field, "f", true);
    const search = () => host.querySelector<HTMLInputElement>('[aria-label="Найти в файле"]');
    expect(search()?.value).toBe("");
    await key(search()!, "Escape");
    field.setSelectionRange(0, 7);
    await key(field, "f", true);
    expect(search()?.value).toBe("records");
    await key(search()!, "Enter");
    expect(host.querySelector('[role="search"] [role="status"]')?.textContent).toBe("2/2");
    expect(field.selectionStart).toBe(10);
    await key(search()!, "Escape");
    expect(search()).toBeNull();
    expect(document.activeElement).toBe(field);
    expect(files.tabs[0].dirty).toBe(false);
    expect(field.value).toBe(source);
  } finally {
    created.mockRestore();
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it("opens remote Markdown in live preview, saves the exact source and respects read-only files", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const writablePath = "reports/weekly.md";
  const readOnlyPath = "reports/archive.markdown";
  const source = "# Weekly report\n\nA **bold** note.";
  const archived = "# Archive\n\nHistorical report.";
  const edited = source + "\n\n- Reviewed";
  const writes: unknown[] = [];
  vi.mocked(api).mockImplementation(async (url, init) => {
    const target = new URL(url, "http://localhost");
    expect(target.pathname).toBe("/api/jupyter/connections/" + connectionId + "/files");
    const path = target.searchParams.get("path");
    expect([writablePath, readOnlyPath]).toContain(path);
    if (init?.method === "PUT") {
      expect(path).toBe(writablePath);
      writes.push(JSON.parse(String(init.body)));
      return { lastModified: "revision-2" };
    }
    const writable = path === writablePath;
    return {
      path, kind: "text", name: path!.split("/").at(-1), writable,
      content: writable ? source : archived, lastModified: "revision-1", size: 40,
    };
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  let files!: ReturnType<typeof useJupyterFileTabs>;
  function Probe() {
    files = useJupyterFileTabs("qa", { id: connectionId, fileScope: "test-server", kernels: [] });
    const tab = files.tabs.at(-1);
    return tab ? files.render(tab.id) : null;
  }
  async function open(path: string) {
    await act(async () => { files.open({ connectionId, path }, 0); });
    await act(() => vi.dynamicImportSettled());
  }
  const view = () => EditorView.findFromDOM(host.querySelector(".cm-content")!)!;
  const saveButton = () => host.querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]');
  try {
    await act(async () => root.render(createElement(Probe)));
    await open(writablePath);
    expect(host.querySelector(".md-preview-h1")?.textContent).toBe("Weekly report");
    expect(view().state.doc.toString()).toBe(source);
    expect(saveButton()?.disabled).toBe(true);
    await act(async () => view().dispatch({ changes: { from: source.length, insert: edited.slice(source.length) } }));
    expect(files.tabs[0].dirty).toBe(true);
    await act(async () => saveButton()!.click());
    expect(writes).toEqual([{ path: writablePath, content: edited, expectedLastModified: "revision-1" }]);
    expect(files.tabs[0].dirty).toBe(false);

    await open(readOnlyPath);
    expect(host.querySelector(".md-preview-h1")?.textContent).toBe("Archive");
    expect(view().state.doc.toString()).toBe(archived);
    expect(view().state.readOnly).toBe(true);
    expect(saveButton()).toBeNull();
    expect(writes).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.mocked(api).mockReset();
  }
});

it.each(["saved", "conflict"] as const)(
  "waits for a Jupyter file save before disconnecting when the save is %s",
  async (outcome) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const pending = Promise.withResolvers<{ lastModified: string }>();
    let disconnected = false;
    vi.mocked(api).mockImplementation(async (url, options) => {
      if (url === "/api/jupyter/connections")
        return { id: connectionId, kernels: [] };
      if (options?.method === "DELETE") {
        disconnected = true;
        return { ok: true };
      }
      if (options?.method === "PUT") return pending.promise;
      if (url.includes("/files?"))
        return {
          kind: "text",
          path,
          name: "README",
          size: 3,
          lastModified: "t1",
          content: "old",
          writable: true,
        };
      throw new Error("Unexpected request " + url);
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    const button = (text: string) =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === text,
      )!;
    try {
      await act(async () => root.render(createElement(Workspace)));
      await act(async () => button("Connect").click());
      await act(async () => button("Open").click());
      const input = container.querySelector("textarea")!;
      await act(async () => {
        input.value = "unsaved draft";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        container
          .querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]')!
          .click(),
      );
      await act(async () => button("Disconnect").click());
      expect(disconnected).toBe(false);
      expect(confirm).not.toHaveBeenCalled();
      expect(input.readOnly).toBe(true);

      await act(async () => {
        if (outcome === "saved") pending.resolve({ lastModified: "t2" });
        else pending.reject(new Error("Файл изменён на сервере."));
      });
      if (outcome === "saved") {
        expect(disconnected).toBe(true);
        expect(confirm).not.toHaveBeenCalled();
      } else {
        expect(disconnected).toBe(false);
        expect(confirm).toHaveBeenCalledWith(expect.stringContaining(path));
        expect(input.readOnly).toBe(false);
        expect(input.value).toBe("unsaved draft");
        expect(container.querySelector('[role="alert"]')?.textContent).toBe(
          "Файл изменён на сервере.",
        );
        confirm.mockReturnValueOnce(true);
        await act(async () => button("Disconnect").click());
        expect(disconnected).toBe(true);
        expect(input.readOnly).toBe(true);
        expect(input.value).toBe("unsaved draft");
      }
    } finally {
      await act(async () => root.unmount());
      container.remove();
      confirm.mockRestore();
      vi.unstubAllGlobals();
      vi.mocked(api).mockReset();
    }
  },
);

it.each([false, true])(
  "reopens the same remote file in one tab and preserves its dirty state (%s)",
  async (dirty) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let generation = 0;
    let latestSave:
      { content: string; expectedLastModified: string } | undefined;
    vi.mocked(api).mockImplementation(async (url, opts) => {
      if (url === "/api/jupyter/connections")
        return {
          id: "c" + ++generation,
          fileScope: "same-server",
          kernels: [],
        };
      if (opts?.method === "DELETE") return {};
      if (opts?.method === "PUT") {
        latestSave = JSON.parse(String(opts.body));
        throw new Error("Remote revision changed");
      }
      if (url.includes("/files?"))
        return {
          kind: "text",
          path,
          name: "README",
          size: 6,
          writable: true,
          content: "saved " + generation,
          lastModified: "t" + generation,
        };
      throw Error(url);
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const host = document.createElement("div"),
      root = createRoot(host);
    const click = async (name: string) =>
      act(async () =>
        [...host.querySelectorAll("button")]
          .find((el) => el.textContent === name)!
          .click(),
      );
    try {
      await act(async () => root.render(createElement(Workspace)));
      await click("Connect");
      await click("Open");
      if (dirty)
        await act(async () => {
          const field = host.querySelector("textarea")!;
          field.value = "local revision";
          field.dispatchEvent(new Event("input", { bubbles: true }));
        });
      await click("Disconnect");
      await click("Connect");
      await click("Open");
      expect(host.querySelectorAll("textarea")).toHaveLength(1);
      expect(host.querySelector("textarea")?.value).toBe(
        dirty ? "local revision" : "saved 2",
      );
      expect(host.querySelector("textarea")?.readOnly).toBe(false);
      if (dirty) {
        await act(async () =>
          host
            .querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]')!
            .click(),
        );
        expect(latestSave).toMatchObject({
          content: "local revision",
          expectedLastModified: "t1",
        });
        expect(host.querySelector("textarea")?.value).toBe("local revision");
      }
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.mocked(api).mockReset();
    }
  },
);

it("retains a deleted remote file's unsaved text for copying and blocks further saves", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(api).mockImplementation(async (url) => {
    if (url === "/api/jupyter/connections")
      return { id: connectionId, kernels: [] };
    return {
      kind: "text",
      path,
      name: "README",
      content: "saved",
      writable: true,
      lastModified: "t1",
    };
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  const click = async (label: string) =>
    act(async () =>
      [...host.querySelectorAll("button")]
        .find((button) => button.textContent === label)!
        .click(),
    );
  try {
    await act(async () => root.render(createElement(Workspace)));
    await click("Connect");
    await click("Open");
    const text = host.querySelector("textarea")!;
    await act(async () => {
      text.value = "unsaved draft";
      text.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("Mark deleted");
    expect(text.readOnly).toBe(true);
    expect(text.value).toBe("unsaved draft");
    expect(host.querySelector('[aria-label^="Сохранить файл"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      "удалён",
    );
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.mocked(api).mockReset();
  }
});

it("preserves drafts in all tabs below a deleted Jupyter folder and leaves siblings and other connections alone", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const project = new ProjectSync();
  const connection = { id: connectionId, fileScope: "test-server", kernels: [] };
  let files!: ReturnType<typeof useJupyterFileTabs>;
  function Workspace() {
    files = useJupyterFileTabs("qa", connection);
    return createElement(
      ProjectSyncContext.Provider, { value: project },
      createElement(JupyterProjectSync, {
        workspace: { connection, onRemoteChange: vi.fn() } as NotebookWorkspace,
        visible: false,
        onDeleted: files.markDeleted,
      }),
      ...files.tabs.map(tab => files.render(tab.id)),
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Workspace)));
    await act(async () => {
      const targets = [
        { connectionId, path },
        { connectionId, path: "notes/sub/plan.txt" },
        { connectionId, path: "notes-2/plan.txt" },
        { connectionId: "other", path },
      ];
      for (const column of [0, 1, 2, 3] as const) {
        const target = targets[column];
        files.open(target, column, {
          name: target.path.split("/").pop()!, path: target.path, kind: "text",
          content: "base", writable: true, lastModified: "t1", size: 4,
        });
      }
    });
    const editors = host.querySelectorAll("textarea");
    await act(async () => {
      editors[1].value = "local draft";
      editors[1].dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => project.emit({
      id: 1, type: "jupyter.changed", entityId: connectionId, data: { path: "notes", deleted: true },
    }));
    expect(files.tabs.map(tab => tab.column)).toEqual([0, 1, 2, 3]);
    expect(files.tabs.map(tab => !!tab.deleted)).toEqual([true, true, false, false]);
    expect(files.tabs[1].dirty).toBe(true);
    expect(editors[1].value).toBe("local draft");
    expect(editors[1].readOnly).toBe(true);
    expect(editors[2].readOnly).toBe(false);
    await act(async () => { expect(await files.close(files.tabs[2].id)).toBe(true); });
    expect(files.tabs.map(tab => tab.column)).toEqual([0, 1, 3]);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the editor and draft across a directory rename and saves to the new path", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const project = new ProjectSync();
  const connection = { id: connectionId, fileScope: "test-server", kernels: [] };
  const renameNotebook = vi.fn();
  let files!: ReturnType<typeof useJupyterFileTabs>;
  function FileWorkspace() {
    files = useJupyterFileTabs("qa", connection);
    return createElement(
      ProjectSyncContext.Provider, { value: project },
      createElement(JupyterProjectSync, {
        workspace: { connection, onRemoteChange: vi.fn() } as NotebookWorkspace,
        visible: false,
        onRenamed: renameNotebook,
        onDirectoryRenamed: files.applyDirectoryRename,
      }),
      ...files.tabs.map(tab => files.render(tab.id)),
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  const source = "notes/sub/plan.txt", destination = "new/sub/plan.txt";
  const open = (path: string) => files.open({ connectionId, path }, 0, {
    name: "plan.txt", path, kind: "text", content: "base", writable: true, lastModified: "file-t1", size: 4,
  });
  try {
    await act(async () => root.render(createElement(FileWorkspace)));
    await act(async () => { open(source); open("notes-2/plan.txt"); });
    const [tab] = files.tabs;
    const editor = host.querySelector("textarea")!;
    await act(async () => {
      editor.value = "current draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => project.emit({
      id: 1, type: "jupyter.changed", entityId: connectionId,
      data: { directory: true, previousPath: "notes", path: "new", previousLastModified: "t1", lastModified: "t2" },
    }));
    expect(renameNotebook).not.toHaveBeenCalled();
    expect(files.tabs[0]).toEqual({ ...tab, path: destination, dirty: true });
    expect(files.tabs[1].path).toBe("notes-2/plan.txt");
    expect(host.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("current draft");
    await act(async () => { expect(open(destination)).toBe(tab.id); });
    vi.mocked(api).mockResolvedValueOnce({ lastModified: "file-t2" });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]')!.click());
    const [url, options] = vi.mocked(api).mock.calls.at(-1)!;
    expect(new URL(url, "http://local").searchParams.get("path")).toBe(destination);
    expect(JSON.parse(options?.body as string)).toEqual({
      path: destination, content: "current draft", expectedLastModified: "file-t1",
    });
    await act(async () => { expect(open(source)).not.toBe(tab.id); });
    expect(files.tabs).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.mocked(api).mockReset();
  }
});

it("moves an open remote file with its draft intact and keeps it when opening another file fails", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const target = { connectionId, path };
  const connection = {
    id: connectionId,
    kernels: [],
    fileScope: "test-server",
  };
  const signal = new AbortController().signal;
  vi.mocked(api).mockImplementation(async (url) => {
    const requested = new URL(url, "http://local").searchParams.get("path");
    if (requested === "missing.md") throw new Error("File not found");
    if (requested !== path) throw new Error("Unexpected request " + url);
    return {
      kind: "text",
      path,
      name: "README",
      content: "saved",
      lastModified: "t1",
      writable: true,
    };
  });

  let remote!: ReturnType<typeof useJupyterFileTabs>;
  function ExplorerWorkspace() {
    remote = useJupyterFileTabs("test-workspace", connection);
    return createElement(
      Fragment,
      null,
      ...remote.tabs.map((tab) => remote.render(tab.id)),
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(ExplorerWorkspace)));
    await act(async () => {
      await remote.openFromExplorer(target, 0, signal);
    });
    const [opened] = remote.tabs;
    expect(opened).toMatchObject({ column: 0, path, dirty: false });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);

    const editor = host.querySelector("textarea")!;
    await act(async () => {
      editor.value = "unsaved draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      expect(await remote.openFromExplorer(target, 1, signal)).toBe(opened.id);
    });
    expect(remote.tabs).toEqual([{ ...opened, column: 1, dirty: true }]);
    await act(async () => remote.move(opened.id, 2));
    expect(remote.tabs).toEqual([{ ...opened, column: 2, dirty: true }]);
    await act(async () => {
      expect(await remote.openFromExplorer(target, 3, signal)).toBe(opened.id);
    });
    const moved = { ...opened, column: 3, dirty: true };
    expect(remote.tabs).toEqual([moved]);
    expect(vi.mocked(api)).toHaveBeenCalledTimes(1);

    await act(async () => {
      await expect(
        remote.openFromExplorer(
          { connectionId, path: "missing.md" },
          3,
          signal,
        ),
      ).rejects.toThrow("File not found");
    });
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
    expect(remote.tabs).toEqual([moved]);
    expect(host.querySelector("textarea")).toBe(editor);
    expect(editor.value).toBe("unsaved draft");
    expect(editor.readOnly).toBe(false);
    await act(async () => remote.markDeleted(connectionId, path));
    await act(async () => {
      await expect(remote.openFromExplorer(target, 0, signal)).rejects.toThrow("удалён");
    });
    expect(remote.tabs).toEqual([{ ...moved, deleted: true }]);
    expect(editor.value).toBe("unsaved draft");
    expect(vi.mocked(api)).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.mocked(api).mockReset();
  }
});

it("locks a remote SQL snapshot, refreshes after release and preserves a later draft", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const project = new ProjectSync();
  const connection = { id: connectionId, fileScope: "test-server", kernels: [] };
  const path = "reports/snapshot.json";
  const claim = {
    target: { kind: "notebook" as const, id: path, connectionId },
    chatId: "a", chatTitle: "Цены", turnId: "turn", startedAt: "now",
  };
  const initial = {
    path, kind: "text" as const, name: "snapshot.json", content: "base",
    writable: true, lastModified: "t1", size: 4,
  };
  vi.mocked(api).mockReset().mockResolvedValueOnce({ ...initial, content: "new", lastModified: "t2" });
  let files!: ReturnType<typeof useJupyterFileTabs>;
  function Workspace() {
    files = useJupyterFileTabs("qa", connection);
    return createElement(
      ProjectSyncContext.Provider, { value: project },
      createElement(JupyterProjectSync, {
        workspace: { connection } as NotebookWorkspace,
        visible: false,
        onFileWork: files.onFileWork,
      }),
      ...files.tabs.map(tab => files.render(tab.id)),
    );
  }
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(Workspace)));
    await act(async () => { files.open({ connectionId, path }, 0, initial); });
    const editor = host.querySelector("textarea")!;
    await act(async () => project.receiveWorkSnapshot({ revision: 1, locks: [claim] }));
    expect(editor.readOnly).toBe(true);
    expect(files.tabs[0].work?.chatTitle).toBe("Цены");
    await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [] }));
    expect(editor.readOnly).toBe(false);
    expect(editor.value).toBe("new");
    await act(async () => {
      editor.value = "draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => project.receiveWorkSnapshot({ revision: 3, locks: [claim] }));
    expect(host.querySelector<HTMLButtonElement>('[aria-label^="Сохранить файл"]')?.disabled).toBe(true);
    await act(async () => project.receiveWorkSnapshot({ revision: 4, locks: [] }));
    expect(files.tabs[0].dirty).toBe(true);
    expect(editor.value).toBe("draft");
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.mocked(api).mockReset();
  }
});

it("autosaves a hidden Jupyter text file with its timestamp and pauses a conflicting draft", async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let files!: ReturnType<typeof useJupyterFileTabs>;
  const host = document.createElement("div");
  const root = createRoot(host);
  const puts: unknown[] = [];
  vi.mocked(api).mockImplementation(async (_url, options) => {
    puts.push(JSON.parse(String(options?.body)));
    throw new Error("Remote revision conflict");
  });
  function Workspace() {
    files = useJupyterFileTabs("qa", { id: connectionId, fileScope: "test-server", kernels: [] });
    const current = files.tabs.at(-1);
    return current ? files.render(current.id) : null;
  }
  const openFile = (name: string) => files.open({ connectionId, path: name }, 0, {
    name, path: name, kind: "text", content: "base", writable: true, lastModified: "t1", size: 4,
  });
  try {
    await act(async () => root.render(createElement(Workspace)));
    await act(async () => { openFile("first.txt"); });
    const editor = host.querySelector("textarea")!;
    await act(async () => {
      editor.value = "draft";
      editor.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { openFile("second.txt"); });
    expect(files.tabs.map(tab => tab.dirty)).toEqual([true, false]);
    vi.useFakeTimers();
    await act(async () => { expect(saveAutosaveInterval("files", 1000)).toBe(true); });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(puts).toEqual([{ path: "first.txt", content: "draft", expectedLastModified: "t1" }]);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(puts).toHaveLength(1);
    expect(files.tabs.map(tab => tab.dirty)).toEqual([true, false]);
  } finally {
    await act(async () => root.unmount());
    saveAutosaveInterval("files", null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
