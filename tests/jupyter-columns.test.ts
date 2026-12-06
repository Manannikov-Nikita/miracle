// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { useJupyterNotebooks } from "../src/client/jupyter/useJupyterNotebook";
import { searchNotebooks } from "../src/client/jupyter/notebook-search";
import { NotebookPane } from "../src/client/jupyter/NotebookPane";
import { JupyterDirectory } from "../src/client/jupyter/JupyterDirectory";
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
  let editors!: ReturnType<typeof useJupyterNotebooks>;
  function Probe() {
    editors = useJupyterNotebooks("project");
    return null;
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
      await Promise.all([
        editors[0].openNotebook("left.ipynb"),
        editors[1].openNotebook("right.ipynb"),
      ]);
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
        otherDocument: {
          document: right.document,
          cellKeys: right.cellKeys,
          dirty: true,
        },
      },
      "draft",
    );
    expect(search.items.map((r) => r.target)).toMatchObject([
      { path: "left.ipynb" },
      { path: "right.ipynb" },
    ]);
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
      expect(await editors[1].closeNotebook()).toBe(true);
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
  let slots!: ReturnType<typeof useJupyterNotebooks>;
  const move = vi.fn();
  function Probe({ focused }: { focused: 0 | 1 }) {
    slots = useJupyterNotebooks("keyboard");
    return createElement(
      ProjectSyncContext.Provider,
      { value: project },
      createElement(JupyterProjectSync, {
        workspace: slots[focused],
        otherWorkspace: slots[focused === 0 ? 1 : 0],
        visible: true,
      }),
      ...slots.map((workspace, i) =>
        createElement(NotebookPane, {
          key: i,
          workspace,
          active: true,
          onSelect: () => {},
          onOpenBeside: move,
          children: null,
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
      await Promise.all([
        slots[0].openNotebook("left.ipynb"),
        slots[1].openNotebook("right.ipynb"),
      ]);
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
    await act(async () =>
      host
        .querySelectorAll<HTMLButtonElement>(
          '[aria-label="Открыть ноутбук в соседней колонке"]',
        )[1]
        .click(),
    );
    expect(move).toHaveBeenCalledWith("right.ipynb");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the Jupyter directory when column focus changes and offers both open targets", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"),
    root = createRoot(host),
    current = vi.fn(),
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
            ]
          : [{ type: "directory", path: "reports", name: "reports" }],
      };
    });
  let slots!: ReturnType<typeof useJupyterNotebooks>;
  function Probe({ focused }: { focused: 0 | 1 }) {
    slots = useJupyterNotebooks("files");
    return createElement(JupyterDirectory, {
      workspace: slots[focused],
      onConnect: () => {},
      onOpened: () => {},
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
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          '[aria-label="Открыть work.ipynb в соседней колонке"]',
        )!
        .click(),
    );
    expect(current).toHaveBeenCalledWith("reports/work.ipynb");
    expect(beside).toHaveBeenCalledWith("reports/work.ipynb");
  } finally {
    await act(async () => root.unmount());
  }
});
