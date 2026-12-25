// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { NotebookSaveStatus } from "../src/client/jupyter/NotebookKernelToolbar";
import { saveAutosaveInterval } from "../src/client/autosave-preferences";
import { NotebookOutputs } from "../src/client/jupyter/NotebookOutputs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useJupyterNotebook } from "../src/client/jupyter/useJupyterNotebook";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import { JupyterProjectSync } from "../src/client/jupyter/JupyterProjectSync";
import type { JupyterExecution, JupyterNotebook } from "../src/shared/jupyter";
import { sourceText } from "../src/shared/notebook-cells";

const { call, agentRuns } = vi.hoisted(() => ({ call: vi.fn(), agentRuns: vi.fn() }));
vi.mock("../src/client/api", async () => ({
  api: (await import("./jupyter-execution-fixture")).storedExecutions((url, init) =>
    url.includes("/agent-executions?") ? agentRuns(url) : call(url, init)),
}));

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
    // Use this jsdom window's Storage even when Node exposes its own global localStorage.
    vi.stubGlobal("localStorage", window.sessionStorage);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    call.mockReset().mockResolvedValue({ ok: true });
    agentRuns.mockReset().mockResolvedValue([]);
    project = new ProjectSync();
    root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    window.localStorage.removeItem("miracle.autosave.notebooks");
    vi.useRealTimers();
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

  function claim(id?: string) {
    const target = id ? { kind: "notebook-cell", connectionId: "c1", path: model.path, id }
      : { kind: "notebook", connectionId: "c1", id: model.path };
    project.emit({ id: 1, type: "agent.work", data: { locks: [{ target, chatId: "agent", turnId: "turn", startedAt: "now" }] } });
  }
  function executionStatus(mutationId: string, status: string) {
    project.emit({ id: 2, type: "jupyter.execution", entityId: "c1", data: { mutationId, kernelId: "sales", status } });
  }

  it("loads an agent execution already in progress on open and clears it on a completion event", async () => {
    agentRuns.mockResolvedValueOnce([{ cellId: "data", status: "running" }]);
    await open();
    expect(state.agentRuns).toEqual([{ cellId: "data", status: "running" }]);
    expect(state.tabStatus).toBe("agent");
    expect(agentRuns).toHaveBeenCalledWith(base + "/agent-executions?path=data%2Fsales.ipynb");
    await act(async () => project.emit({
      id: 2, type: "jupyter.execution", entityId: "c1", data: { path: model.path, agent: true },
    }));
    expect(state.agentRuns).toEqual([]);
    expect(state.tabStatus).toBeUndefined();
  });

  it("keeps a single-cell Python error on the tab until acknowledged or replaced by agent work", async () => {
    await open();
    call.mockResolvedValueOnce({ id: "sales" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: [{ output_type: "error", ename: "NameError" }] })
      .mockResolvedValueOnce({ executionCount: 2, outputs: [] });
    await act(async () => { await state.runCell(1); });
    expect(state.tabStatus).toBe("error");
    const first = state.runCompletion!;
    await act(async () => { await state.runCell(1); });
    await act(async () => first.dismiss());
    expect(state.tabStatus).toBe("success");
    await act(async () => claim("data"));
    expect(state.tabStatus).toBe("agent");
    expect(state.runCompletion).toBeUndefined();
    await act(async () => project.emit({ id: 2, type: "agent.work", data: { locks: [] } }));
    expect(state.tabStatus).toBeUndefined();
  });

  it("queues a claimed cell by ID and runs its sibling, then shows the result from the source saved by the agent", async () => {
    await open(batchNotebook);
    const first = deferred<JupyterExecution>(), second = deferred<JupyterExecution>();
    call.mockResolvedValueOnce({ id: "sales" }).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    let waiting!: Promise<boolean>, sibling!: Promise<boolean>;
    await act(async () => {
      claim("data");
      waiting = state.runCell(1);
      expect(await state.runCell(1)).toBe(false);
      expect(await state.runAllCells()).toBe(false);
    });
    expect(state.queuedCells).toEqual([1]);
    await act(async () => { sibling = state.runCell(3); });
    const requests = executions().map(([, init]) => JSON.parse(init.body));
    expect(requests).toEqual([
      { path: model.path, cellId: "data", mutationId: expect.any(String) },
      { path: model.path, cellId: "two", mutationId: expect.any(String) },
    ]);
    await act(async () => executionStatus(requests[1].mutationId, "running"));
    expect(state.runningCell).toBe(3);
    expect(state.tabStatus).toBe("agent");
    await act(async () => { second.resolve({ executionCount: 1, outputs: [] }); expect(await sibling).toBe(true); });
    const updated = { ...state.document!, last_modified: "edited",
      content: { ...state.document!.content, cells: state.document!.content.cells.map((cell, index) =>
        index === 1 ? { ...cell, source: "print('new source')" } : cell) } };
    call.mockResolvedValueOnce(updated);
    await act(async () => {
      state.onRemoteChange("c1", { path: model.path, lastModified: "edited" });
      project.emit({ id: 3, type: "agent.work", data: { locks: [] } });
    });
    await act(async () => { executionStatus(requests[0].mutationId, "running"); });
    expect(state.queuedCells).toEqual([]);
    await act(async () => {
      first.resolve({ executionCount: 2, outputs: [{ output_type: "stream", name: "stdout", text: "new source" }] });
      expect(await waiting).toBe(true);
    });
    expect(state.document!.content.cells[1]).toMatchObject({ source: "print('new source')", execution_count: 2 });
    expect(state.dirty).toBe(false);
    expect(call.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
  });

  it("silently cancels a whole-notebook queued request if its POST returns 409 before DELETE acknowledges", async () => {
    await open();
    const posted = deferred<unknown>(), ack = deferred<{ cancelled: boolean }>();
    call.mockResolvedValueOnce({ id: "sales" }).mockReturnValueOnce(posted.promise).mockReturnValueOnce(ack.promise);
    let run!: Promise<boolean>, cancel!: Promise<void>;
    await act(async () => { claim(); run = state.runCell(1); });
    expect(state.runningCell).toBeNull();
    expect(state.queuedCells).toEqual([1]);
    const { mutationId } = JSON.parse(executions()[0][1].body);
    await act(async () => { cancel = state.cancelQueuedCell(1); });
    expect(call.mock.lastCall).toEqual([base + "/kernels/sales/executions/" + mutationId, { method: "DELETE" }]);
    await act(async () => {
      posted.resolve(Promise.reject(Object.assign(new Error("cancelled"), { status: 409, code: "NOTEBOOK_EXECUTION_CANCELLED" })));
      expect(await run).toBe(false);
    });
    expect(state.error).toBe("");
    await act(async () => { ack.resolve({ cancelled: true }); await cancel; });
    expect(state.queuedCells).toEqual([]);
    expect(state.error).toBe("");
  });

  it("saves a claimed dirty cell only after release and submits its ID after the save", async () => {
    await open();
    call.mockResolvedValueOnce({ id: "sales" });
    let run!: Promise<boolean>;
    await act(async () => {
      state.editCell(1, "local draft");
      claim("data");
      run = state.runCell(1);
    });
    expect(state.queuedCells).toEqual([1]);
    expect(executions()).toHaveLength(0);
    expect(call.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
    call.mockResolvedValueOnce({ lastModified: "saved" }).mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => { project.emit({ id: 4, type: "agent.work", data: { locks: [] } }); });
    expect(await run).toBe(true);
    expect(state.document!.content.cells[1]).toMatchObject({ source: "local draft", execution_count: 1 });
    expect(state.dirty).toBe(false);
  });

  it.each([true, false])("continues Run All past an individually cancelled cell and reports a later failure (%s)", async (fail) => {
    await open(batchNotebook);
    const first = deferred<JupyterExecution>();
    call.mockResolvedValueOnce({ id: "sales" }).mockReturnValueOnce(first.promise);
    if (fail) call.mockRejectedValueOnce(new Error("kernel failure"));
    else call.mockResolvedValueOnce({ executionCount: 2, outputs: [] });
    let run!: Promise<boolean>;
    await act(async () => { run = state.runAllCells(); });
    await act(async () => { await state.cancelQueuedCell(3); });
    expect(state.queuedCells).toEqual([4]);
    await act(async () => {
      first.resolve({ executionCount: 1, outputs: [] });
      expect(await run).toBe(!fail);
    });
    expect(executions().map(([, init]) => JSON.parse(init.body).cellId)).toEqual(["data", "three"]);
    expect(state.error).toBe(fail ? "kernel failure" : "");
  });

  it("rejoins the original request after repeated lost acknowledgements and allocates a fresh ID after a receipt", async () => {
    await open();
    call.mockResolvedValueOnce({ id: "sales" }).mockRejectedValueOnce(new TypeError("offline"))
      .mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce({ executionCount: 1, outputs: [] })
      .mockResolvedValueOnce({ executionCount: 2, outputs: [] });
    await act(async () => { expect(await state.runCell(1)).toBe(false); });
    expect(state.error).toContain("Нет подтверждения");
    await act(async () => { expect(await state.runCell(1)).toBe(true); });
    await act(async () => { expect(await state.runCell(1)).toBe(true); });
    const requests = executions().map(([, init]) => JSON.parse(init.body));
    expect(requests).toHaveLength(4);
    expect(requests.slice(0, 3)).toEqual([requests[0], requests[0], requests[0]]);
    expect(requests[3].mutationId).not.toBe(requests[0].mutationId);
  });

  it("saves at the interval, keeps the editor writable during a PUT and serializes repeated Save commands", async () => {
    await open();
    vi.useFakeTimers();
    const first = deferred<{ lastModified: string }>(),
      second = deferred<{ lastModified: string }>();
    call
      .mockClear()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    await act(async () => state.editCell(0, "part"));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => state.editCell(0, "first draft"));
    await act(async () => vi.advanceTimersByTimeAsync(9_499));
    expect(call).not.toHaveBeenCalled();
    expect(state.saveStatus).toBe("pending");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(state.saveStatus).toBe("saving");
    expect(state.busy).toBe("");
    expect(call).toHaveBeenCalledTimes(1);
    expect(await state.disconnect()).toBe(false);
    let saves!: Promise<boolean[]>;
    await act(async () => {
      state.editCell(0, "second draft");
      saves = Promise.all([state.save(), state.save()]);
      state.onRemoteChange("c1", { path: model.path, lastModified: "ack1" });
    });
    expect(call).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve({ lastModified: "ack1" }));
    expect(call).toHaveBeenCalledTimes(2);
    expect(
      call.mock.calls.map(([, options]) => {
        const request = JSON.parse(String(options?.body));
        return [
          options?.method,
          request.content.cells[0].source,
          request.expectedLastModified,
        ];
      }),
    ).toEqual([
      ["PUT", "first draft", model.last_modified],
      ["PUT", "second draft", "ack1"],
    ]);
    expect(state.document?.content.cells[0].source).toBe("second draft");
    await act(async () => {
      second.resolve({ lastModified: "ack2" });
      expect(await saves).toEqual([true, true]);
    });
    await act(async () => {
      state.onRemoteChange("c1", { path: model.path, lastModified: "ack2" });
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(call).toHaveBeenCalledTimes(2);
    expect(state.saveStatus).toBe("saved");
    expect(state.dirty).toBe(false);
  });

  it.each(["automatic", "explicit"])(
    "checkpoints a long Run All with %s Save and persists the final error output on reopen",
    async (mode) => {
      await open(batchNotebook);
      vi.useFakeTimers();
      const pending = deferred<unknown>();
      let stored = batchNotebook,
        modified = model.last_modified,
        writes = 0,
        executions = 0;
      call.mockImplementation(async (url, options) => {
        if (options?.method === "PUT") {
          const request = JSON.parse(String(options.body));
          expect(request.expectedLastModified).toBe(modified);
          stored = request.content;
          modified = "revision-" + ++writes;
          return { lastModified: modified };
        }
        if (url.endsWith("/kernels")) return { id: "running" };
        if (url.endsWith("/execute")) {
          const { cellId } = JSON.parse(String(options?.body));
          const index = stored.cells.findIndex((cell) => cell.id === cellId);
          const result = (++executions === 1 ? { executionCount: 1, outputs: png } : await pending.promise) as JupyterExecution;
          const previousLastModified = modified;
          const cells = [...stored.cells];
          cells[index] = { ...cells[index], outputs: result.outputs, execution_count: result.executionCount };
          stored = { ...stored, cells };
          modified = "output-" + executions;
          return { ...result, previousLastModified, lastModified: modified, persisted: true,
            cellId, previousCellId: cellId, source: cells[index].source };
        }
        if (url.includes("/contents?"))
          return { ...model, content: stored, last_modified: modified };
        return {};
      });
      let run!: Promise<boolean>;
      await act(async () => {
        run = state.runAllCells();
      });
      expect(state.runningCell).toBe(3);
      expect(state.canSave).toBe(true);
      await act(async () => {
        if (mode === "explicit") expect(await state.save()).toBe(true);
        else await vi.advanceTimersByTimeAsync(10_500);
      });
      expect(writes).toBe(0);
      expect(stored.cells[1]).toMatchObject({
        outputs: png,
        execution_count: 1,
      });
      expect(state.busy).toBe("runAll");
      const outputs = [
        {
          output_type: "error",
          ename: "TypeError",
          evalue: "bad",
          traceback: ["line 1"],
        },
      ];
      await act(async () => {
        pending.resolve({ status: "error", executionCount: 2, outputs });
        expect(await run).toBe(false);
      });
      await act(async () => vi.advanceTimersByTimeAsync(10_500));
      expect(writes).toBe(0);
      expect(state.errorKind).toBe("runAll");
      expect(state.saveStatus).toBe("saved");
      await act(async () => {
        expect(await state.closeNotebook()).toBe(true);
      });
      await act(async () => {
        expect(await state.openNotebook(model.path)).toBe(true);
      });
      expect(state.document?.content.cells[1]).toMatchObject({
        outputs: png,
        execution_count: 1,
      });
      expect(state.document?.content.cells[3]).toMatchObject({
        outputs,
        execution_count: 2,
      });
    },
  );

  it("retains a conflicting draft without retrying autosave until the server version is explicitly reloaded", async () => {
    await open();
    vi.useFakeTimers();
    const remote = {
      ...model,
      last_modified: "new",
      content: {
        ...notebook,
        cells: notebook.cells.map((cell) => ({
          ...cell,
          source: "another writer",
        })),
      },
    };
    call
      .mockClear()
      .mockRejectedValueOnce(
        Object.assign(new Error("Конфликт версий"), { status: 409 }),
      )
      .mockResolvedValue(remote);
    await act(async () => state.editCell(0, "draft"));
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(state.document?.content.cells[0].source).toBe("draft");
    expect(state.saveStatus).toBe("error");
    expect(state.canSave).toBe(false);
    await act(async () => {
      state.editCell(0, "another draft");
      expect(await state.save()).toBe(false);
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(
      call.mock.calls.filter(([, init]) => init?.method === "PUT"),
    ).toHaveLength(1);
    await act(async () => {
      await state.reloadRemote();
    });
    expect(state.document?.content.cells[0].source).toBe("another writer");
    expect(state.saveStatus).toBe("saved");
  });

  it("saves continuous typing periodically and flushes the latest edit before closing", async () => {
    await open();
    vi.useFakeTimers();
    call.mockClear().mockResolvedValue({ lastModified: "next" });
    for (let i = 0; i < 7; i++) {
      await act(async () => state.editCell(0, "typing " + i));
      await act(async () => vi.advanceTimersByTimeAsync(4_000));
    }
    expect(
      call.mock.calls.filter(([, init]) => init?.method === "PUT"),
    ).toHaveLength(2);
    await act(async () => {
      expect(await state.closeNotebook()).toBe(true);
    });
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(
      call.mock.calls.filter(([, init]) => init?.method === "PUT"),
    ).toHaveLength(3);
    expect(
      JSON.parse(String(call.mock.lastCall?.[1]?.body)).content.cells[0].source,
    ).toBe("typing 6");
    expect(window.confirm).not.toHaveBeenCalled();
  });

  it("changes the interval on an open dirty notebook and retains the draft in manual mode", async () => {
    await open();
    vi.useFakeTimers();
    call.mockClear().mockResolvedValue({ lastModified: "saved" });
    await act(async () => state.editCell(0, "first"));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    await act(async () => { saveAutosaveInterval("notebooks", null); });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(call).not.toHaveBeenCalled();
    expect(state.dirty).toBe(true);
    const status = renderToStaticMarkup(createElement(NotebookSaveStatus, { workspace: state }));
    expect(status).toContain("Есть несохранённые изменения");
    expect(status).toContain("Автосохранение выключено");
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await act(async () => { saveAutosaveInterval("notebooks", 5_000); });
    await act(async () => vi.advanceTimersByTimeAsync(4_999));
    await act(async () => state.editCell(0, "latest"));
    expect(call).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(call).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body)).content.cells[0].source).toBe("latest");
    expect(state.dirty).toBe(false);
  });

  it("flushes manual edits made while closing waits for a previous save, and keeps the tab on a refused discard", async () => {
    await open();
    await act(async () => { saveAutosaveInterval("notebooks", null); });
    const first = deferred<{ lastModified: string }>();
    call
      .mockClear()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(new Error("offline"));
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await act(async () => state.editCell(0, "first"));
    let close!: Promise<boolean>;
    await act(async () => {
      close = state.closeNotebook();
    });
    await act(async () => state.editCell(0, "newer"));
    await act(async () => {
      first.resolve({ lastModified: "written" });
      expect(await close).toBe(false);
    });
    expect(state.document?.content.cells[0].source).toBe("newer");
    expect(state.dirty).toBe(true);
    expect(state.saveStatus).toBe("error");
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
      expectedLastModified: "written",
      content: { cells: [{ source: "newer" }, {}] },
    });
  });

  it("recognizes a committed save after a lost response without discarding subsequent edits", async () => {
    await open();
    vi.useFakeTimers();
    await act(async () => state.editCell(0, "sent"));
    const server = {
      ...model,
      content: state.document!.content,
      last_modified: "committed",
    };
    const reply = Promise.withResolvers<never>();
    call
      .mockClear()
      .mockReturnValueOnce(reply.promise)
      .mockResolvedValueOnce(server)
      .mockResolvedValueOnce({ lastModified: "last" });
    let saved!: Promise<boolean>;
    await act(async () => {
      saved = state.save();
    });
    await act(async () => {
      state.editCell(0, "newer");
      state.onRemoteChange("c1", {
        path: model.path,
        lastModified: "committed",
      });
      reply.reject(new Error("offline"));
      await saved;
    });
    expect(state.saveStatus).toBe("pending");
    expect(state.document?.content.cells[0].source).toBe("newer");
    await act(async () => vi.advanceTimersByTimeAsync(10_500));
    expect(
      JSON.parse(String(call.mock.lastCall?.[1]?.body)).expectedLastModified,
    ).toBe("committed");
    expect(state.saveStatus).toBe("saved");
  });

  it("reconciles an earlier lost PUT when the retry of a newer draft conflicts without any project event", async () => {
    await open();
    vi.useFakeTimers();
    await act(async () => state.editCell(0, "A"));
    const stored = {
      ...model,
      content: state.document!.content,
      last_modified: "t2",
    };
    const first = Promise.withResolvers<never>();
    call
      .mockClear()
      .mockReturnValueOnce(first.promise)
      .mockRejectedValueOnce(
        Object.assign(new Error("conflict"), { status: 409 }),
      )
      .mockResolvedValueOnce(stored)
      .mockResolvedValueOnce({ lastModified: "t3" });
    let task!: Promise<boolean>;
    await act(async () => {
      task = state.save();
    });
    await act(async () => {
      state.editCell(0, "B");
      first.reject(new Error("offline"));
      await task;
    });
    await act(async () => {
      await state.save();
    });
    expect(state.saveStatus).toBe("pending");
    expect(state.document?.content.cells[0].source).toBe("B");
    await act(async () => vi.advanceTimersByTimeAsync(10_500));
    const puts = call.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(
      puts.map(([, init]) => {
        const request = JSON.parse(String(init?.body));
        return [request.content.cells[0].source, request.expectedLastModified];
      }),
    ).toEqual([
      ["A", model.last_modified],
      ["B", model.last_modified],
      ["B", "t2"],
    ]);
    expect(state.saveStatus).toBe("saved");
  });

  it("serializes rename with in-flight autosave and directs a queued Save to the renamed notebook", async () => {
    await open();
    vi.useFakeTimers();
    const first = deferred<{ lastModified: string }>(),
      patched = deferred<void>();
    call
      .mockClear()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ lastModified: "t3" });
    await act(async () => state.editCell(0, "A"));
    await act(async () => vi.advanceTimersByTimeAsync(10_500));
    const send = vi.fn(async (revision: string) => {
      await patched.promise;
      const change = {
        previousPath: model.path,
        previousLastModified: revision,
        name: "next.ipynb",
        path: "data/next.ipynb",
        lastModified: revision,
      };
      state.followRename(change);
      return change;
    });
    let done!: Promise<boolean>;
    await act(async () => {
      void state.withRename(model.path, send);
      state.editCell(0, "B");
      done = state.save();
    });
    expect(send).not.toHaveBeenCalled();
    await act(async () => first.resolve({ lastModified: "t2" }));
    expect(send).toHaveBeenCalledExactlyOnceWith("t2");
    expect(call).toHaveBeenCalledTimes(1);
    await act(async () => {
      patched.resolve();
      expect(await done).toBe(true);
    });
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
      path: "data/next.ipynb",
      expectedLastModified: "t2",
      content: { cells: [{ source: "B" }, {}] },
    });
    expect(state.saveStatus).toBe("saved");
  });

  it("suspends a pending autosave while an agent holds the notebook and resumes after checking its revision", async () => {
    await open();
    vi.useFakeTimers();
    call
      .mockClear()
      .mockResolvedValueOnce(model)
      .mockResolvedValueOnce({ lastModified: "saved" });
    await act(async () => state.editCell(0, "draft"));
    const target = { kind: "notebook", connectionId: "c1", id: model.path };
    await act(async () =>
      project.emit({
        id: 1,
        type: "agent.work",
        data: {
          locks: [{ target, chatId: "c", turnId: "t", startedAt: "now" }],
        },
      }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(12_000));
    expect(call).not.toHaveBeenCalled();
    expect(state.canSave).toBe(false);
    await act(async () =>
      project.emit({ id: 2, type: "agent.work", data: { locks: [] } }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_500));
    expect(
      call.mock.calls.map(([url, opts]) => [url, opts?.method ?? "GET"]),
    ).toEqual([
      [base + "/contents?path=" + encodeURIComponent(model.path), "GET"],
      [base + "/contents", "PUT"],
    ]);
    expect(state.saveStatus).toBe("saved");
  });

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
    expect(state.tabStatus).toBe("running");
    expect(state.runCompletion).toBeUndefined();
    expect(state.document!.content.cells[1].outputs).toEqual(png);
    expect(state.dirty).toBe(false);
    expect(executions()).toHaveLength(2);
    await act(async () => {
      second.resolve({ executionCount: 2, outputs: [] });
      expect(await task).toBe(true);
    });
    expect(
      executions().map(([url, opts]) => [
        url,
        JSON.parse(String(opts?.body)).cellId,
      ]),
    ).toEqual(
      ["data", "two", "three"].map((code) => [
        base + "/kernels/sales/execute",
        code,
      ]),
    );
    expect(state.document!.content.cells.map((c) => c.execution_count)).toEqual(
      [undefined, 1, undefined, 2, 3],
    );
    expect(state.busy).toBe("");
    expect(state.runningCell).toBeNull();
    expect(state.tabStatus).toBe("success");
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
      expect(state.tabStatus).toBe("error");
      expect(state.dirty).toBe(false);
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
    expect(state.tabStatus).toBeUndefined();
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
    expect(state.tabStatus).toBeUndefined();
    expect(executions()).toHaveLength(1);
    expect(
      call.mock.calls.filter(([url]) => url.endsWith("/interrupt")),
    ).toHaveLength(1);
    expect(JSON.parse(call.mock.calls.find(([url]) => url.endsWith("/interrupt"))![1].body))
      .toEqual({ mutationId: JSON.parse(executions()[0][1].body).mutationId });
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
    expect(state.dirty).toBe(false);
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
    expect(state.dirty).toBe(false);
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
      expect(state.dirty).toBe(false);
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
    const previousRevision = state.document!.last_modified;
    call.mockResolvedValueOnce({ lastModified: "save-edit" })
      .mockResolvedValueOnce({ executionCount: 2, outputs: [] });
    await act(async () => { expect(await state.runCell(1)).toBe(true); });
    expect(call.mock.calls.filter(([url]) => url.endsWith("/kernels"))).toHaveLength(1);
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/k1/execute");
    const put = call.mock.calls.filter(([,init]) => init?.method === "PUT").at(-1)!;
    expect(JSON.parse(String(put[1].body))).toMatchObject({
      path: model.path, expectedLastModified: previousRevision, content: { metadata: { custom: true } },
    });
    expect(state.document!.content.cells[0]).toEqual(notebook.cells[0]);
    expect(state.document!.content.cells[1]).toMatchObject({source: "x = 2", execution_count: 2, outputs: []});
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
  it("shares kernel startup between name and signature help without saving or executing the draft", async () => {
    await open();
    const start = deferred<{ id: string }>();
    const controller = new AbortController();
    const source = "# 🔎\nmake_report(";
    const pos = source.indexOf("(");
    const signature = { text: "Signature: make_report(region, *, currency='RUB')" };
    call.mockReturnValueOnce(start.promise).mockResolvedValueOnce(signature);
    const completion = state.complete("mak", 3, false, controller.signal);
    const inspect = state.inspect(source, pos, false, new AbortController().signal);
    controller.abort();
    await act(async () => {
      start.resolve({ id: "shared" });
      expect(await completion).toBeNull();
      expect(await inspect).toEqual(signature);
    });
    expect(call.mock.calls.filter(([url]) => url.endsWith("/kernels"))).toHaveLength(1);
    expect(call.mock.lastCall).toEqual([
      base + "/kernels/shared/inspect",
      { method: "POST", body: JSON.stringify({ code: source, cursorPos: pos }), signal: expect.any(AbortSignal) },
    ]);
    expect(executions()).toHaveLength(0);
    expect(state.dirty).toBe(false);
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
  it("keeps a notebook draft read-only when its parent directory is deleted on the same connection", async () => {
    await open();
    await act(async () => state.editCell(0, "my draft"));
    const remove = (id: number, entityId: string, path: string) =>
      act(async () => project.emit({
        id, type: "jupyter.changed", entityId, data: { path, deleted: true },
      }));
    await remove(1, "other", "data");
    await remove(2, "c1", "dat");
    expect(state.canSave).toBe(true);
    expect(state.remoteNotice).toBe("");
    await remove(3, "c1", "data");
    expect(state.canSave).toBe(false);
    expect(state.dirty).toBe(true);
    expect(state.document?.writable).toBe(false);
    expect(state.document?.content.cells[0].source).toBe("my draft");
    expect(state.remoteNotice).toContain("удалён");
    expect(await state.save()).toBe(false);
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
      // A submitted run may wait for the claim; edits and explicit Save remain protected.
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
    const target = { connectionId: "c1", path: model.path, cell: { id: "markdown", index: 0 } };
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

  it("binds a sent legacy cell to the saved revision even when focus moves during the save", async () => {
    await open({ ...notebook, nbformat_minor: 4, cells: notebook.cells.map(({ id, ...cell }) => cell) });
    await act(async () => { state.selectCellKey(state.cellKeys[1]); state.editCell(1, "draft"); });
    const write = deferred<{ lastModified: string }>();
    call.mockReturnValueOnce(write.promise);
    let prepared!: ReturnType<ProjectSync["prepare"]>;
    await act(async () => { prepared = project.prepare(); state.selectCellKey(state.cellKeys[0]); });
    await act(async () => write.resolve({ lastModified: "saved" }));
    expect((await prepared).jupyterNotebook?.cell).toEqual({ index: 1, id: "legacy:1:saved" });
    expect(project.context().jupyterNotebook?.cell).toEqual({ index: 0, id: "legacy:0:saved" });
  });

  it("guards claimed cell commands synchronously and keeps unrelated cells editable", async () => {
    await open();
    const captured = state;
    await act(async () => {
      project.emit({ id: 1, type: "agent.work", data: { locks: [{
        target: { kind: "notebook-cell", connectionId: "c1", path: model.path, id: "data" },
        chatId: "chat", turnId: "turn", startedAt: "now",
      }] } });
      captured.editCell(1, "attempt");
      expect(captured.moveCell(0, 1)).toBe(false);
      expect(captured.deleteCell(0)).toBe(false);
      expect(captured.cellWorkAt(1, true)?.target.kind).toBe("notebook-cell");
      captured.editCell(0, "my adjacent edit");
    });
    expect(state.document?.content.cells[0].source).toBe("my adjacent edit");
    expect(state.document?.content.cells[1].source).toEqual(notebook.cells[1].source);
    expect(state.cellWorkAt(1)?.target.kind).toBe("notebook-cell");
    expect(state.cellWorkAt(0)).toBeUndefined();
    // Executing the edited cell can update the saved kernel description too.
    const metadata = { ...notebook.metadata, kernelspec: { name: "conda-sales", display_name: "Sales" } };
    call.mockResolvedValueOnce({ ...model, last_modified: "agent-write", content: {
      ...notebook, metadata, cells: [notebook.cells[0], { ...notebook.cells[1], source: "agent edit", execution_count: 7 }],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "agent-write" }); });
    expect(state.remoteNotice).toBe("");
    expect(state.dirty).toBe(true);
    expect(state.document?.content.cells.map(cell => cell.source)).toEqual(["my adjacent edit", "agent edit"]);
    call.mockResolvedValueOnce({ lastModified: "second-write" });
    await act(async () => { expect(await state.save()).toBe(true); });
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
      expectedLastModified: "agent-write",
      content: { metadata, cells: [{ source: "my adjacent edit" }, { source: "agent edit", execution_count: 7 }] },
    });
  });

  it.each(["native", "legacy", "unchanged output"])("saves appended drafts when the output event arrives before the execution receipt (%s)", async mode => {
    const legacy = mode === "legacy";
    const original = legacy ? {
      ...notebook, nbformat_minor: 4, cells: notebook.cells.map(({ id, ...cell }) => cell),
    } : mode === "unchanged output" ? {
      ...notebook, cells: [notebook.cells[0], { ...notebook.cells[1], execution_count: 7, outputs: png }],
    } : notebook;
    await open(original);
    const run = deferred<unknown>();
    call.mockResolvedValueOnce({ id: "sales" }).mockReturnValueOnce(run.promise);
    let done!: Promise<boolean>;
    await act(async () => { done = state.runCell(1); });
    expect(executions()).toHaveLength(1);
    await act(async () => {
      expect(state.addCell()).toBe(true);
      state.editCell(2, "print('next')");
      state.editCell(1, "new source");
    });
    const executed = { ...original.cells[1], execution_count: 7, outputs: png };
    call.mockResolvedValueOnce({ ...model, last_modified: "executed", content: {
      ...original, cells: [original.cells[0], executed],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "executed" }); });
    await act(async () => {
      run.resolve({
        previousCellId: legacy ? "legacy:1:" + model.last_modified : "data",
        cellId: legacy ? "legacy:1:executed" : "data", source: sourceText(notebook.cells[1].source),
        previousLastModified: model.last_modified, lastModified: "executed",
        executionCount: 7, outputs: png, persisted: true,
      });
      expect(await done).toBe(true);
    });
    expect(state.remoteNotice).toBe("");
    expect(state.canSave).toBe(true);
    call.mockResolvedValueOnce({ lastModified: "saved" });
    await act(async () => { expect(await state.save()).toBe(true); });
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
      expectedLastModified: "executed",
      content: { cells: [original.cells[0], { ...executed, source: "new source" }, { source: "print('next')" }] },
    });
    expect(state.dirty).toBe(false);
  });

  it("rebases a local insertion after a claimed cell on the agent's new output", async () => {
    await open();
    await act(async () => {
      claim("data");
      expect(state.addCell()).toBe(true);
      state.editCell(2, "local");
    });
    const executed = { ...notebook.cells[1], execution_count: 8, outputs: png };
    call.mockResolvedValueOnce({ ...model, last_modified: "agent-output", content: {
      ...notebook, cells: [notebook.cells[0], executed],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "agent-output" }); });
    expect(state.remoteNotice).toBe("");
    expect(state.cellWorkAt(1)?.target.kind).toBe("notebook-cell");
    call.mockResolvedValueOnce({ lastModified: "saved" });
    await act(async () => { expect(await state.save()).toBe(true); });
    expect(JSON.parse(String(call.mock.lastCall?.[1]?.body))).toMatchObject({
      expectedLastModified: "agent-output",
      content: { cells: [notebook.cells[0], executed, { source: "local" }] },
    });
  });

  it("keeps a conflicting source draft blocked after the earlier execution is acknowledged", async () => {
    await open();
    const execution = deferred<unknown>();
    call.mockResolvedValueOnce({ id: "sales" }).mockReturnValueOnce(execution.promise);
    let done!: Promise<boolean>;
    await act(async () => { done = state.runCell(1); });
    await act(async () => { state.editCell(1, "local source"); state.addCell(); });
    call.mockResolvedValueOnce({ ...model, last_modified: "another-write", content: {
      ...notebook, cells: [notebook.cells[0], { ...notebook.cells[1], source: "remote source" }],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "executed" }); });
    await act(async () => {
      execution.resolve({
        previousCellId: "data", cellId: "data", source: sourceText(notebook.cells[1].source),
        previousLastModified: model.last_modified, lastModified: "executed",
        executionCount: 7, outputs: png, persisted: true,
      });
      expect(await done).toBe(true);
    });
    expect(state.remoteNotice).toContain("изменён на сервере");
    expect(state.document?.content.cells[1].source).toBe("local source");
    expect(state.document?.content.cells).toHaveLength(3);
    expect(state.canSave).toBe(false);
    await act(async () => { expect(await state.save()).toBe(false); });
    expect(call.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("preserves local reordering by ID but refuses concurrent server reordering", async () => {
    await open();
    const originalKeys = [...state.cellKeys];
    await act(async () => { expect(state.moveCell(1, -1)).toBe(true); });
    const executed = { ...notebook.cells[1], execution_count: 7, outputs: png };
    call.mockResolvedValueOnce({ ...model, last_modified: "next", content: {
      ...notebook, cells: [notebook.cells[0], executed],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "next" }); });
    expect(state.remoteNotice).toBe("");
    expect(state.cellKeys).toEqual(originalKeys.reverse());
    expect(state.document?.content.cells).toEqual([executed, notebook.cells[0]]);
    call.mockResolvedValueOnce({ ...model, last_modified: "reordered", content: {
      ...notebook, cells: [{ ...executed, source: "another edit" }, notebook.cells[0]],
    } });
    await act(async () => { state.onRemoteChange("c1", { path: model.path, lastModified: "reordered" }); });
    expect(state.remoteNotice).toContain("изменён на сервере");
    expect(state.canSave).toBe(false);
    expect(state.document?.content.cells).toEqual([executed, notebook.cells[0]]);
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
      .mockResolvedValueOnce({ lastModified: "changed-kernel" })
      .mockResolvedValueOnce({ executionCount: 1, outputs: [] });
    await act(async () => {
      await state.runCell(1);
    });
    expect(call.mock.lastCall?.[0]).toBe(base + "/kernels/new/execute");
    await act(async () => state.editCell(0, "a new unsaved edit"));
    call.mockRejectedValueOnce(new Error("offline"));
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
