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
describe("remote notebook lifecycle", () => {
  let root: ReturnType<typeof createRoot>;
  let state: ReturnType<typeof useJupyterNotebook>;
  let project: ProjectSync;
  const call = vi.mocked(api);
  function Probe({ visible = true }: { visible?: boolean }) {
    state = useJupyterNotebook("workspace");
    return createElement(
      ProjectSyncContext.Provider,
      { value: project },
      createElement(JupyterProjectSync, { workspace: state, visible }),
    );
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
  async function open() {
    await connect();
    call.mockResolvedValueOnce(model);
    await act(async () => {
      await state.openNotebook(model.path);
    });
    expect(state.kernelName).toBe("conda-sales");
  }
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
    });
    expect(state.dirty).toBe(false);
  });
  it("invalidates only changed code and removes its drag handle and saved pin source until re-execution", async () => {
    await connect();
    const code = notebook.cells[1];
    const executed = { ...code, execution_count: 7, outputs: png };
    call.mockResolvedValueOnce({
      ...model,
      content: { ...notebook, cells: [notebook.cells[0], executed] },
    });
    await act(async () => {
      await state.openNotebook(model.path);
    });
    const output = () =>
      renderToStaticMarkup(
        createElement(NotebookOutputs, {
          title: model.name,
          outputs: state.document!.content.cells[1].outputs ?? [],
        }),
      );
    expect(output()).toContain('draggable="true"');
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
    expect(output()).not.toContain("draggable");
    call.mockResolvedValueOnce({ lastModified: "after-edit" });
    await act(async () => {
      await state.save();
    });
    const saved = JSON.parse(String(call.mock.lastCall?.[1]?.body));
    expect(saved.content.cells[1]).toEqual({
      ...executed,
      source: "print(123)",
      execution_count: null,
      outputs: [],
    });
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
    expect(await state.complete(code, code.length, false, signal)).toBeNull();
    call
      .mockResolvedValueOnce({ id: "completer" })
      .mockResolvedValueOnce(reply);
    let response: unknown;
    await act(async () => {
      response = await state.complete(code, code.length, true, signal);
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
