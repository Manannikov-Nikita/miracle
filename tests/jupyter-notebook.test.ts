// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { NotebookOutputs } from "../src/client/jupyter/NotebookOutputs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { useJupyterNotebook } from "../src/client/jupyter/useJupyterNotebook";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import { JupyterProjectSync } from "../src/client/jupyter/JupyterProjectSync";
import type { JupyterNotebook } from "../src/shared/jupyter";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

const base = "/api/jupyter/connections/c1";
const notebook: JupyterNotebook = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { kernelspec: { name: "conda-sales" }, custom: true },
  cells: [
    {
      id: "markdown",
      cell_type: "markdown",
      source: ["Анализ"],
      metadata: { a: 1 },
      attachments: {},
    },
    {
      id: "data",
      cell_type: "code",
      source: ["import pandas as pd\n", "pd.DataFrame({'a':[1]})"],
      execution_count: null,
      outputs: [],
      metadata: {},
    },
  ],
};
const model = {
  type: "notebook",
  name: "sales.ipynb",
  path: "data/sales.ipynb",
  last_modified: "2026-12-01",
  content: notebook,
};
const png = [
  { output_type: "display_data", data: { "image/png": "cG5n" }, metadata: {} },
];
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
describe("remote notebook lifecycle", () => {
  let root: ReturnType<typeof createRoot>;
  let state: ReturnType<typeof useJupyterNotebook>;
  let project: ProjectSync;
  const call = vi.mocked(api);
  function Probe({
    visible = true,
    workspaceId = "workspace",
  }: {
    visible?: boolean;
    workspaceId?: string;
  }) {
    return createElement(
      ProjectSyncContext.Provider,
      { value: project },
      createElement(EditorProbe, { visible, workspaceId }),
    );
  }
  function EditorProbe({
    visible,
    workspaceId,
  }: {
    visible: boolean;
    workspaceId: string;
  }) {
    state = useJupyterNotebook(workspaceId);
    return createElement(JupyterProjectSync, { workspace: state, visible });
  }
  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    call.mockReset().mockResolvedValue({ ok: true });
    project = new ProjectSync();
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  async function connect() {
    call.mockResolvedValueOnce({
      id: "c1",
      kernels: [{ name: "conda-sales", displayName: "Python (sales)" }],
    });
    await act(async () => {
      await state.connect({
        sshHost: "science",
        baseUrl: "http://localhost:8888/user/ivan/",
      });
    });
  }
  async function open(content = notebook, writable = true) {
    await connect();
    call.mockResolvedValueOnce({ ...model, content, writable });
    await act(async () => {
      await state.openNotebook(model.path);
    });
    expect(state.kernelName).toBe("conda-sales");
  }
  const batchNotebook: JupyterNotebook = {
    ...notebook,
    cells: [
      notebook.cells[0],
      { ...notebook.cells[1], source: "x = 40" },
      { cell_type: "raw", source: "untouched", metadata: {} },
      { ...notebook.cells[1], id: "two", source: "x += 2" },
      {
        ...notebook.cells[1],
        id: "three",
        source: "print(x)",
        execution_count: 7,
        outputs: png,
      },
    ],
  };
  const executions = () =>
    call.mock.calls.filter(([url]) => url.endsWith("/execute"));

  it("runs only code in order on one kernel and updates results as each reply arrives", async () => {
    await open(batchNotebook);
    const second = deferred<unknown>();
    call
      .mockResolvedValueOnce({ id: "sales" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: png })
      .mockReturnValueOnce(second.promise)
      .mockResolvedValueOnce({ executionCount: 3, outputs: [] });
    let task!: Promise<boolean>;
    await act(async () => {
      task = state.runAllCells();
      expect(await state.runAllCells()).toBe(false);
      expect(await state.runCell(4)).toBe(false);
    });
    expect(state.busy).toBe("runAll");
    expect(state.runningCell).toBe(3);
    expect(state.document!.content.cells[1].outputs).toEqual(png);
    expect(state.dirty).toBe(true);
    expect(executions()).toHaveLength(2);
    await act(async () => {
      second.resolve({ executionCount: 2, outputs: [] });
      expect(await task).toBe(true);
    });
    expect(
      executions().map(([url, opts]) => [
        url,
        JSON.parse(String(opts?.body)).code,
      ]),
    ).toEqual(
      ["x = 40", "x += 2", "print(x)"].map((code) => [
        base + "/kernels/sales/execute",
        code,
      ]),
    );
    expect(state.document!.content.cells.map((c) => c.execution_count)).toEqual(
      [undefined, 1, undefined, 2, 3],
    );
    expect(state.busy).toBe("");
    expect(state.runningCell).toBeNull();
  });
  it.each([
    { outputs: [{ output_type: "error", ename: "NameError" }] },
    { status: "error", outputs: [] },
  ])(
    "stops a batch on a Python error, keeping completed and unvisited cells ($status)",
    async (failure) => {
      await open(batchNotebook);
      call
        .mockResolvedValueOnce({ id: "sales" })
        .mockResolvedValueOnce({ executionCount: 1, outputs: png })
        .mockResolvedValueOnce({ executionCount: 2, ...failure });
      await act(async () => {
        expect(await state.runAllCells()).toBe(false);
      });
      expect(executions()).toHaveLength(2);
      expect(state.document!.content.cells[1].outputs).toEqual(png);
      expect(state.document!.content.cells[3]).toMatchObject({
        outputs: failure.outputs,
        execution_count: 2,
      });
      expect(state.document!.content.cells[4]).toEqual(batchNotebook.cells[4]);
      expect(state.errorKind).toBe("runAll");
      expect(state.dirty).toBe(true);
    },
  );
  it("stops during kernel startup without submitting the first cell or creating a second kernel", async () => {
    await open(batchNotebook);
    const startup = deferred<{ id: string }>();
    call.mockReturnValueOnce(startup.promise);
    let run!: Promise<boolean>;
    await act(async () => {
      run = state.runAllCells();
      expect(await state.interrupt()).toBe(true);
    });
    expect(state.interrupting).toBe(true);
    await act(async () => {
      startup.resolve({ id: "sales" });
      expect(await run).toBe(false);
    });
    expect(state.interrupting).toBe(false);
    expect(state.hasKernel).toBe(true);
    expect(state.dirty).toBe(false);
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels");
    expect(executions()).toHaveLength(0);
  });
  it("interrupts a batch once, preserves its interrupted cell and waits for the interrupt acknowledgement", async () => {
    await open(batchNotebook, false);
    const executing = deferred<unknown>(),
      stopping = deferred<unknown>();
    call
      .mockResolvedValueOnce({ id: "sales" })
      .mockReturnValueOnce(executing.promise)
      .mockReturnValueOnce(stopping.promise);
    let run!: Promise<boolean>, stop!: Promise<boolean>;
    await act(async () => {
      run = state.runAllCells();
    });
    await act(async () => {
      stop = state.interrupt();
      void state.interrupt();
      executing.resolve({
        executionCount: 1,
        outputs: [{ output_type: "error", ename: "KeyboardInterrupt" }],
      });
    });
    expect(state.busy).toBe("runAll");
    expect(state.document!.content.cells[1].execution_count).toBe(1);
    expect(await state.runCell(1)).toBe(false);
    await act(async () => {
      stopping.resolve({ ok: true });
      expect(await stop).toBe(true);
      expect(await run).toBe(false);
    });
    expect(executions()).toHaveLength(1);
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/interrupt")),
    ).toHaveLength(1);
    expect(state.dirty).toBe(false);
  });
  it("restarts a hung execution on the same kernel and ignores late replies while a new execution runs", async () => {
    await open(batchNotebook);
    const old = deferred<unknown>(),
      restart = deferred<unknown>(),
      next = deferred<unknown>();
    call
      .mockResolvedValueOnce({ id: "sales" })
      .mockResolvedValueOnce({ executionCount: 4, outputs: png })
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(restart.promise)
      .mockReturnValueOnce(next.promise);
    let batch!: Promise<boolean>,
      reset!: Promise<boolean>,
      rerun!: Promise<boolean>;
    await act(async () => {
      batch = state.runAllCells();
    });
    await act(async () => {
      reset = state.restartKernel();
      expect(await state.restartKernel()).toBe(false);
      expect(await state.runAllCells()).toBe(false);
      expect(await state.shutdownKernel()).toBe(false);
    });
    expect(state.busy).toBe("restart");
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/sales/restart");
    await act(async () => {
      restart.resolve({ id: "sales", name: "conda-sales" });
      expect(await reset).toBe(true);
    });
    expect(state.hasKernel).toBe(true);
    expect(state.document!.content.cells[1].outputs).toEqual(png);
    await act(async () => {
      rerun = state.runCell(4);
    });
    await act(async () => {
      old.resolve({ executionCount: 5, outputs: png });
      expect(await batch).toBe(false);
    });
    expect(state.busy).toBe("execute");
    expect(state.runningCell).toBe(4);
    expect(state.document!.content.cells[3]).toEqual(batchNotebook.cells[3]);
    await act(async () => {
      next.resolve({ executionCount: 1, outputs: [] });
      expect(await rerun).toBe(true);
    });
    expect(state.document!.content.cells[4].execution_count).toBe(1);
  });
  it("shuts down an idle kernel, preserves the draft and starts one fresh runtime on the next run", async () => {
    await open();
    call
      .mockResolvedValueOnce({ id: "old" })
      .mockResolvedValueOnce({ executionCount: 4, outputs: png });
    await act(async () => {
      await state.runCell(1);
    });
    const snapshot = state.document;
    call.mockRejectedValueOnce(new Error("shutdown unavailable"));
    await act(async () => {
      expect(await state.shutdownKernel()).toBe(false);
    });
    expect(state.errorKind).toBe("shutdown");
    expect(state.hasKernel).toBe(true);
    await act(async () => {
      expect(await state.shutdownKernel()).toBe(true);
    });
    expect(call.mock.lastCall).toEqual([
      base + "/kernels/old",
      { method: "DELETE" },
    ]);
    expect(
      await state.complete("imp", 3, false, new AbortController().signal),
    ).toBeNull();
    expect(state.document).toBe(snapshot);
    expect(state.dirty).toBe(true);
    expect(state.hasKernel).toBe(false);
    call
      .mockResolvedValueOnce({ id: "fresh" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => {
      expect(await state.runCell(1)).toBe(true);
    });
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/fresh/execute");
  });
  it("waits for the interrupt acknowledgement before restart and recovers when the restart fails", async () => {
    await open(batchNotebook);
    const execution = deferred<unknown>(),
      stopping = deferred<unknown>();
    call
      .mockResolvedValueOnce({ id: "sales" })
      .mockReturnValueOnce(execution.promise)
      .mockReturnValueOnce(stopping.promise)
      .mockRejectedValueOnce(new Error("restart unavailable"));
    let task!: Promise<boolean>, restart!: Promise<boolean>;
    await act(async () => {
      task = state.runAllCells();
    });
    await act(async () => {
      void state.interrupt();
      restart = state.restartKernel();
    });
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/sales/interrupt");
    await act(async () => {
      stopping.resolve({ ok: true });
      expect(await restart).toBe(false);
    });
    expect(state.errorKind).toBe("restart");
    expect(state.busy).toBe("runAll");
    expect(await state.runCell(4)).toBe(false);
    await act(async () => {
      execution.resolve({ executionCount: 2, outputs: png });
      expect(await task).toBe(false);
    });
    expect(state.document!.content.cells[1].outputs).toEqual(png);
    expect(executions()).toHaveLength(1);
    expect(state.dirty).toBe(true);
    expect(state.busy).toBe("");
  });
  it.each([true, false])(
    "buffers the current cell's reply through a pending restart (refused: %s)",
    async (refused) => {
      await open(batchNotebook);
      const execution = deferred<unknown>();
      const reset = Promise.withResolvers<{ id: string }>();
      call
        .mockResolvedValueOnce({ id: "sales" })
        .mockReturnValueOnce(execution.promise)
        .mockReturnValueOnce(reset.promise);
      let task!: Promise<boolean>, restart!: Promise<boolean>;
      await act(async () => {
        task = state.runAllCells();
      });
      await act(async () => {
        restart = state.restartKernel();
        expect(await state.restartKernel()).toBe(false);
        execution.resolve({ executionCount: 6, outputs: png });
      });
      expect(state.busy).toBe("restart");
      expect(state.document!.content.cells[1].outputs).toEqual([]);
      await act(async () => {
        if (refused) reset.reject(new Error("Restart refused"));
        else reset.resolve({ id: "sales" });
        expect(await restart).toBe(!refused);
        expect(await task).toBe(false);
      });
      expect(state.document!.content.cells[1].outputs).toEqual(
        refused ? png : [],
      );
      expect(state.errorKind).toBe(refused ? "restart" : undefined);
      expect(state.dirty).toBe(refused);
      expect(state.busy).toBe("");
      expect(executions()).toHaveLength(1);
    },
  );
  it("rejects completion and stale run callbacks from before a same-ID kernel restart", async () => {
    await open();
    const before = state.runAllCells,
      completing = deferred<unknown>();
    call
      .mockResolvedValueOnce({ id: "sales" })
      .mockReturnValueOnce(completing.promise);
    let completion!: ReturnType<typeof state.complete>;
    await act(async () => {
      completion = state.complete(
        "sales.",
        6,
        true,
        new AbortController().signal,
      );
    });
    expect(state.hasKernel).toBe(true);
    await act(async () => {
      expect(await state.restartKernel()).toBe(true);
    });
    await act(async () => {
      completing.resolve({ matches: ["head"], cursorStart: 6, cursorEnd: 6 });
      expect(await completion).toBeNull();
      expect(await before()).toBe(false);
    });
    expect(executions()).toHaveLength(0);
    expect(state.dirty).toBe(false);
  });
  it("does not start a kernel for an all-Markdown notebook", async () => {
    await open({ ...notebook, cells: [notebook.cells[0]] });
    await act(async () => {
      expect(await state.runAllCells()).toBe(false);
    });
    expect(state.hasKernel).toBe(false);
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/kernels")),
    ).toHaveLength(0);
  });
  it("ignores an old batch result after switching workspace", async () => {
    await open(batchNotebook);
    const old = deferred<unknown>();
    call.mockResolvedValueOnce({ id: "old" }).mockReturnValueOnce(old.promise);
    let run!: Promise<boolean>;
    await act(async () => {
      run = state.runAllCells();
    });
    await act(async () =>
      root.render(createElement(Probe, { workspaceId: "next" })),
    );
    await act(async () => {
      old.resolve({ executionCount: 1, outputs: png });
      expect(await run).toBe(false);
    });
    expect(state.document).toBeNull();
    expect(state.hasKernel).toBe(false);
    expect(state.busy).toBe("");
    expect(executions()).toHaveLength(1);
  });
  it("uses the chosen remote kernel for successive cells and saves nbformat with the opened revision", async () => {
    await open();
    call
      .mockResolvedValueOnce({ id: "k1" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: png });
    await act(async () => {
      await state.runCell(1);
    });
    expect(call).toHaveBeenCalledWith(
      base + "/kernels",
      expect.objectContaining({
        body: JSON.stringify({ name: "conda-sales", path: model.path }),
      }),
    );
    expect(state.document?.content.cells[1].outputs).toEqual(png);
    await act(async () => {
      state.editCell(1, "x = 2");
    });
    call.mockResolvedValueOnce({ executionCount: 2, outputs: [] });
    await act(async () => {
      await state.runCell(1);
    });
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/kernels")),
    ).toHaveLength(1);
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/k1/execute");
    expect(state.dirty).toBe(true);
    call.mockResolvedValueOnce({ ok: true, lastModified: "2026-12-02" });
    await act(async () => {
      await state.save();
    });
    const saved = JSON.parse(String(call.mock.lastCall?.[1]?.body));
    expect(saved).toMatchObject({
      path: model.path,
      expectedLastModified: model.last_modified,
      content: { metadata: { custom: true } },
    });
    expect(saved.content.cells[0]).toEqual(notebook.cells[0]);
    expect(saved.content.cells[1]).toMatchObject({
      source: "x = 2",
      execution_count: 2,
      outputs: [],
    });
    expect(state.dirty).toBe(false);
  });
  it("keeps the previous run visible when source is edited, saved, and reloaded", async () => {
    await connect();
    const code = notebook.cells[1];
    const outputs = [
      { output_type: "stream", name: "stdout", text: "42 rows" },
      ...png,
    ];
    const executed = { ...code, execution_count: 7, outputs };
    call.mockResolvedValueOnce({
      ...model,
      content: { ...notebook, cells: [notebook.cells[0], executed] },
    });
    await act(async () => {
      await state.openNotebook(model.path);
    });
    function expectLastOutput() {
      const rendered = renderToStaticMarkup(
        createElement(NotebookOutputs, {
          title: model.name,
          outputs: state.document!.content.cells[1].outputs ?? [],
        }),
      );
      expect(rendered).toContain("42 rows");
      expect(rendered).toContain("data:image/png;base64,cG5n");
      expect(rendered).toContain('draggable="true"');
    }
    expectLastOutput();
    const originalText = Array.isArray(code.source)
      ? code.source.join("")
      : code.source;
    await act(async () => {
      state.editCell(1, originalText);
    });
    expect(state.dirty).toBe(false);
    expect(state.document?.content.cells[1]).toEqual(executed);
    await act(async () => {
      state.editCell(0, "Новый заголовок");
    });
    expect(state.document?.content.cells[0]).not.toHaveProperty("outputs");
    expect(state.document?.content.cells[1]).toEqual(executed);
    await act(async () => {
      state.editCell(1, "print(123)");
    });
    const edited = { source: "print(123)", execution_count: 7, outputs };
    expect(state.document?.content.cells[1]).toMatchObject(edited);
    expectLastOutput();
    call.mockResolvedValueOnce({ lastModified: "after-edit" });
    await act(async () => {
      await state.save();
    });
    const saved = JSON.parse(String(call.mock.lastCall?.[1]?.body));
    expect(saved.content.cells[1]).toMatchObject(edited);
    call.mockResolvedValueOnce({
      ...model,
      last_modified: "after-edit",
      content: saved.content,
    });
    await act(async () => {
      await state.reloadRemote();
    });
    expect(call.mock.lastCall?.[0]).toBe(
      base + "/contents?path=" + encodeURIComponent(model.path),
    );
    expect(state.document?.content.cells[1]).toMatchObject(edited);
    expectLastOutput();
    expect(state.dirty).toBe(false);
  });

  it("completes against the same selected kernel used to execute, without executing the edited text", async () => {
    await open();
    const code = "# 🐍\ndf.gro";
    const reply = {
      matches: ["groupby"],
      cursorStart: code.indexOf("gro"),
      cursorEnd: code.length,
    };
    const signal = new AbortController().signal;
    expect(state.hasKernel).toBe(false);
    call
      .mockResolvedValueOnce({ id: "completer" })
      .mockResolvedValueOnce(reply);
    let response: unknown;
    await act(async () => {
      response = await state.complete(code, code.length, false, signal);
    });
    expect(response).toEqual(reply);
    expect(call.mock.lastCall).toEqual([
      base + "/kernels/completer/complete",
      {
        method: "POST",
        body: JSON.stringify({ code, cursorPos: code.length }),
        signal,
      },
    ]);
    expect(state.dirty).toBe(false);
    call.mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => {
      await state.runCell(1);
    });
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/kernels")),
    ).toHaveLength(1);
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/completer/execute");
  });
  it("keeps local editing available after a failed automatic start and retries on explicit completion", async () => {
    await open();
    const signal = new AbortController().signal;
    call.mockRejectedValueOnce(new Error("Kernel unavailable"));
    await expect(state.complete("pri", 3, false, signal)).rejects.toThrow(
      "unavailable",
    );
    expect(await state.complete("prin", 4, false, signal)).toBeNull();
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/kernels")),
    ).toHaveLength(1);
    const reply = { matches: ["print_report"], cursorStart: 0, cursorEnd: 4 };
    call.mockResolvedValueOnce({ id: "online" }).mockResolvedValueOnce(reply);
    await act(async () => {
      expect(await state.complete("prin", 4, true, signal)).toEqual(reply);
    });
  });
  it.each([true, false])("verifies the renamed file before saving when the mtime changes (concurrent edit: %s)", async (concurrentEdit) => {
    await open();
    await act(async () => { state.editCell(0, "my draft"); });
    const change = {
      previousPath: model.path, previousLastModified: model.last_modified,
      path: "data/renamed.ipynb", name: "renamed.ipynb", lastModified: "t2",
    };
    const server = {
      ...model, path: change.path, name: change.name, last_modified: "t2",
      content: concurrentEdit
        ? { ...notebook, cells: notebook.cells.map((cell) => ({ ...cell, source: "another writer" })) }
        : notebook,
    };
    const read = deferred<typeof server>();
    call.mockReturnValueOnce(read.promise);
    await act(async () => {
      state.followRename(change);
      expect(await state.save()).toBe(false);
    });
    expect(call.mock.lastCall?.[0]).toBe(base + "/contents?path=data%2Frenamed.ipynb");
    expect(state.document?.last_modified).toBe(model.last_modified);
    await act(async () => read.resolve(server));
    expect(state.document?.content.cells[0].source).toBe("my draft");
    if (concurrentEdit) {
      expect(state.remoteNotice).toContain("изменилось на сервере");
      expect(state.document?.last_modified).toBe(model.last_modified);
      await act(async () => { expect(await state.save()).toBe(false); });
      expect(call.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
      call.mockResolvedValueOnce(server);
      await act(async () => { await state.reloadRemote(); });
      expect(state.document?.content.cells[0].source).toBe("another writer");
      expect(state.dirty).toBe(false);
    } else {
      expect(state.remoteNotice).toBe("");
      expect(state.document?.last_modified).toBe("t2");
      call.mockResolvedValueOnce({ lastModified: "t3" });
      await act(async () => { expect(await state.save()).toBe(true); });
      expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
        path: change.path, expectedLastModified: "t2",
      });
    }
  });
  it("reflects agent saves in clean notebooks, preserves dirty code until explicit refresh, and invalidates the directory on creation", async () => {
    await open();
    const newer = {
      ...model,
      last_modified: "next",
      content: {
        ...notebook,
        cells: [
          {
            id: "updated",
            cell_type: "code",
            metadata: {},
            source: "42",
            outputs: [{ output_type: "stream", text: "42" }],
          },
        ],
      },
    };
    call.mockResolvedValueOnce(newer);
    await act(async () => {
      project.emit({
        id: 1,
        type: "jupyter.changed",
        entityId: "c1",
        data: { path: model.path, lastModified: "next" },
      });
    });
    expect(state.document?.content.cells[0].outputs).toEqual(
      newer.content.cells[0].outputs,
    );
    expect(state.dirty).toBe(false);
    await act(async () => {
      state.editCell(0, "local draft");
    });
    const latest = { ...newer, last_modified: "latest" };
    call.mockResolvedValueOnce(latest);
    await act(async () => {
      state.onRemoteChange("c1", { path: model.path, lastModified: "latest" });
    });
    expect(state.document?.content.cells[0].source).toBe("local draft");
    expect(state.remoteNotice).toBeTruthy();
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      await state.reloadRemote();
    });
    expect(state.document?.content.cells[0].source).toBe("local draft");
    call.mockResolvedValueOnce(latest);
    await act(async () => {
      await state.reloadRemote();
    });
    expect(state.document?.content.cells[0].source).toBe("42");
    expect(state.remoteNotice).toBe("");
    expect(state.dirty).toBe(false);
    const version = state.revision;
    await act(async () => {
      state.onRemoteChange("other", { path: "new.ipynb", created: true });
    });
    expect(state.revision).toBe(version);
    await act(async () => {
      state.onRemoteChange("c1", { path: "new.ipynb", created: true });
    });
    expect(state.revision).toBe(version + 1);
  });
  it("blocks notebook commands at claim time, preserves a pending draft, and enables editing after release", async () => {
    await open();
    await act(async () => state.editCell(0, "my draft"));
    const old = state;
    const target = { kind: "notebook", connectionId: "c1", id: model.path };
    await act(async () => {
      project.emit({
        id: 1,
        type: "agent.work",
        data: {
          locks: [{ target, chatId: "c", turnId: "t", startedAt: "now" }],
        },
      });
      old.editCell(0, "should be ignored");
      expect(await old.runAllCells()).toBe(false);
      expect(await old.save()).toBe(false);
    });
    expect(state.agentWork?.target).toEqual(target);
    expect(state.document?.content.cells[0].source).toBe("my draft");
    call.mockResolvedValueOnce({ ...model, last_modified: "t2" });
    await act(async () =>
      project.emit({ id: 2, type: "agent.work", data: { locks: [] } }),
    );
    expect(state.agentWork).toBeUndefined();
    expect(state.remoteNotice).toBeTruthy();
    await act(async () => state.editCell(0, "draft after release"));
    expect(state.document?.content.cells[0].source).toBe("draft after release");
  });
  it("applies a server change that arrives while the first notebook read is in flight", async () => {
    await connect();
    const initial = deferred<typeof model>();
    call.mockReturnValueOnce(initial.promise);
    let opened!: Promise<boolean>;
    await act(async () => {
      opened = state.openNotebook(model.path);
    });
    call.mockResolvedValueOnce({ ...model, last_modified: "new" });
    await act(async () => {
      project.emit({
        id: 1,
        type: "jupyter.changed",
        entityId: "c1",
        data: { path: model.path, lastModified: "new" },
      });
      initial.resolve(model);
      await opened;
    });
    expect(state.document?.last_modified).toBe("new");
    expect(state.dirty).toBe(false);
  });
  it("flushes only the referenced notebook and drops its agent target when the editor is hidden", async () => {
    await open();
    const target = { connectionId: "c1", path: model.path };
    expect(project.context()).toEqual({ jupyterNotebook: target });
    await act(async () => {
      state.editCell(0, "local draft");
    });
    const callCount = call.mock.calls.length;
    expect(
      (await project.prepare({ jupyterNotebook: undefined })).jupyterNotebook,
    ).toBeUndefined();
    expect(call.mock.calls).toHaveLength(callCount);
    call.mockRejectedValueOnce(new Error("conflict"));
    await act(async () => {
      await expect(project.prepare()).rejects.toThrow(
        "Не удалось сохранить ноутбук",
      );
    });
    expect(state.dirty).toBe(true);
    call.mockResolvedValueOnce({ lastModified: "next" });
    await act(async () => {
      expect(await project.prepare()).toEqual({ jupyterNotebook: target });
    });
    expect(state.dirty).toBe(false);
    await act(async () =>
      root.render(createElement(Probe, { visible: false })),
    );
    expect(project.context()).toEqual({});
  });

  it("creates an empty notebook in the selected remote directory and saves its first Python cell", async () => {
    await connect();
    const empty = {
      ...model,
      path: "data/Untitled.ipynb",
      name: "Untitled.ipynb",
      content: { ...notebook, nbformat_minor: 4, cells: [] },
    };
    call.mockResolvedValueOnce(empty);
    await act(async () => {
      await state.createNotebook("data");
    });
    expect(call.mock.lastCall).toEqual([
      base + "/contents",
      { method: "POST", body: JSON.stringify({ path: "data" }) },
    ]);
    expect(state.document?.path).toBe(empty.path);
    expect(state.dirty).toBe(false);
    await act(async () => {
      state.addCell();
    });
    expect(state.document?.content.cells).toEqual([
      {
        cell_type: "code",
        metadata: {},
        source: "",
        outputs: [],
        execution_count: null,
      },
    ]);
    await act(async () => {
      state.editCell(0, "import matplotlib.pyplot as plt");
    });
    call.mockResolvedValueOnce({ ok: true, lastModified: "next" });
    await act(async () => {
      await state.save();
    });
    expect(
      JSON.parse(String(call.mock.lastCall?.[1]?.body)).content.cells[0].source,
    ).toBe("import matplotlib.pyplot as plt");
  });
  it("releases the previous kernel before switching Conda environments and closes the notebook independently of the connection", async () => {
    call.mockResolvedValueOnce({
      id: "c1",
      kernels: [
        { name: "conda-sales", displayName: "Sales" },
        { name: "conda-dev", displayName: "Dev" },
      ],
    });
    await act(async () => {
      await state.connect({
        sshHost: "science",
        baseUrl: "http://localhost:8888/",
      });
    });
    call.mockResolvedValueOnce(model);
    await act(async () => {
      await state.openNotebook(model.path);
    });
    call
      .mockResolvedValueOnce({ id: "old" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => {
      await state.runCell(1);
    });
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      await state.chooseKernel("conda-dev");
    });
    expect(state.kernelName).toBe("conda-sales");
    await act(async () => {
      await state.chooseKernel("conda-dev");
    });
    expect(call.mock.lastCall).toEqual([
      base + "/kernels/old",
      { method: "DELETE" },
    ]);
    expect(state.document?.content.metadata.kernelspec).toMatchObject({
      name: "conda-dev",
      display_name: "Dev",
      language: "python",
    });
    call
      .mockResolvedValueOnce({ id: "new" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => {
      await state.runCell(1);
    });
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/new/execute");
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => {
      await state.closeNotebook();
    });
    expect(state.document?.path).toBe(model.path);
    await act(async () => {
      await state.closeNotebook();
    });
    expect(call.mock.lastCall).toEqual([
      base + "/kernels/new",
      { method: "DELETE" },
    ]);
    expect(state.document).toBeNull();
    expect(state.connection?.id).toBe("c1");
  });
  it("preserves edits on a save conflict, failed open, and cancelled disconnect", async () => {
    await open();
    await act(async () => {
      state.editCell(1, "draft");
    });
    call.mockRejectedValueOnce(new Error("conflict"));
    await act(async () => {
      await state.save();
    });
    expect(state.error).toContain("conflict");
    call.mockRejectedValueOnce(new Error("missing"));
    await act(async () => {
      await state.openNotebook("missing.ipynb");
    });
    expect(state.document?.content.cells[1].source).toBe("draft");
    vi.mocked(window.confirm).mockReturnValue(false);
    await act(async () => {
      await state.disconnect();
    });
    expect(state.connection?.id).toBe("c1");
    expect(state.dirty).toBe(true);
  });
  it("keeps cell identity through command batches, pastes fresh IDs, and restores cut cells", async () => {
    await open();
    const [first, second] = state.cellKeys;
    await act(async () => {
      expect(state.copyCell(0)).toBe(true);
      expect(state.pasteCell(2)).toBe(true);
      expect(state.cutCell(0)).toBe(true);
      expect(state.undoDeleteCell()).toBe(0);
    });
    const cells = state.document!.content.cells;
    expect(state.cellKeys.slice(0, 2)).toEqual([first, second]);
    expect(new Set(state.cellKeys).size).toBe(3);
    expect(cells[2]).toMatchObject({
      cell_type: "markdown",
      metadata: { a: 1 },
      attachments: {},
      source: ["Анализ"],
    });
    expect(cells[2].id).not.toBe(cells[0].id);
    expect(state.canUndoDelete).toBe(false);
  });
  it("moves cells and splits/merges source while clearing obsolete Python outputs", async () => {
    await open();
    const key = state.cellKeys[1];
    await act(async () => {
      state.editCell(1, "a = '🐍'\nb = 2");
      state.moveCell(1, -1);
      state.splitCell(0, 8);
    });
    expect(state.cellKeys[0]).toBe(key);
    expect(state.document!.content.cells.map((c) => c.source)).toEqual([
      "a = '🐍'",
      "\nb = 2",
      ["Анализ"],
    ]);
    await act(async () => {
      state.mergeCellBelow(0);
      state.changeCellType(0, "markdown");
    });
    expect(state.document!.content.cells[0]).toMatchObject({
      id: "data",
      cell_type: "markdown",
    });
    expect(state.document!.content.cells[0]).not.toHaveProperty("outputs");
    await act(async () => {
      state.changeCellType(0, "code");
    });
    expect(state.document!.content.cells[0]).toMatchObject({
      outputs: [],
      execution_count: null,
    });
  });
  it("blocks stale document commands after navigation and structural changes during remote execution", async () => {
    await open();
    const oldInsert = state.insertCell;
    await act(async () => {
      call.mockResolvedValueOnce({
        ...model,
        path: "next.ipynb",
        name: "next.ipynb",
      });
      await state.openNotebook("next.ipynb");
    });
    expect(oldInsert(0)).toBe(false);
    let resolve!: (value: unknown) => void;
    call.mockResolvedValueOnce({ id: "k" }).mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    );
    let pending!: Promise<boolean>;
    await act(async () => {
      pending = state.runCell(1);
    });
    expect(state.insertCell(0)).toBe(false);
    expect(state.deleteCell(0)).toBe(false);
    await act(async () => {
      resolve({ executionCount: 1, outputs: [] });
      expect(await pending).toBe(true);
    });
    call.mockRejectedValueOnce(new Error("network"));
    await act(async () => {
      expect(await state.runCell(1)).toBe(false);
    });
  });
});
