// @vitest-environment jsdom
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { completionStatus, currentCompletions } from "@codemirror/autocomplete";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { setMemoryPressure } from "../src/client/memory-pressure";
import { NotebookPane } from "../src/client/jupyter/NotebookPane";
import { CommentProvider } from "../src/client/comments/Comments";
import { useNotebookTabs } from "../src/client/jupyter/useNotebookTabs";
import {
  useJupyterNotebook,
  type NotebookWorkspace,
} from "../src/client/jupyter/useJupyterNotebook";
import * as cellModel from "../src/shared/notebook-cells";
import { notebookCellId, sourceText } from "../src/shared/notebook-cells";
import type { JupyterNotebook } from "../src/shared/jupyter";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

const base = "/api/jupyter/connections/c1";
const notebook: JupyterNotebook = {
  nbformat: 4,
  nbformat_minor: 5,
  metadata: {},
  cells: ["alpha", "beta"].map((source) => ({
    id: source,
    cell_type: "code",
    source,
    execution_count: null,
    outputs: [],
    metadata: { tag: source },
  })),
};

let root: Root;
let host: HTMLDivElement;
let workspace: NotebookWorkspace;
let saves: JupyterNotebook[];
let stored: JupyterNotebook;
let modified: string;
let executions: string[];
let executionGate: Promise<void> | undefined;
let outputOverride: unknown[] | undefined;
function Pane({
  onOpenNotebook,
  onOpenWiki,
  agentRuns,
  visible,
}: Pick<ComponentProps<typeof NotebookPane>, "onOpenNotebook" | "onOpenWiki" | "visible"> & {
  agentRuns?: NotebookWorkspace["agentRuns"];
}) {
  workspace = useJupyterNotebook("shortcuts");
  const children = createElement(NotebookPane, {
    workspace: agentRuns ? { ...workspace, agentRuns } : workspace,
    active: true,
    visible,
    onSelect: () => {},
    onOpenNotebook,
    onOpenWiki,
    children: null,
  });
  return createElement(CommentProvider, { workspaceId: "shortcuts", activeDraft: () => "tab:one", children });
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperties(Range.prototype, {
    getClientRects: { configurable: true, value: () => [] },
    getBoundingClientRect: { configurable: true, value: () => new DOMRect() },
  });
  saves = [];
  stored = structuredClone(notebook);
  modified = "initial";
  executions = [];
  executionGate = undefined;
  outputOverride = undefined;
  vi.mocked(api)
    .mockReset()
    .mockImplementation(async (url, init) => {
      if (init?.method === "DELETE") return {};
      if (url === "/api/jupyter/connections")
        return {
          id: "c1",
          kernels: [
            { name: "py", displayName: "Python" },
            { name: "science", displayName: "Python (Conda science)" },
          ],
        };
      if (url === base + "/contents?path=analysis.ipynb")
        return {
          name: "analysis.ipynb",
          path: "analysis.ipynb",
          type: "notebook",
          last_modified: modified,
          content: structuredClone(stored),
        };
      if (url === base + "/kernels/k1/interrupt") return {};
      const body = JSON.parse(String(init?.body));
      if (url === base + "/contents" && init?.method === "PUT") {
        saves.push(body.content);
        stored = structuredClone(body.content);
        return { lastModified: modified = "save-" + saves.length };
      }
      if (url === base + "/kernels") return { id: "k1" };
      if (url === base + "/kernels/k1/execute") {
        const index = stored.cells.findIndex((cell, i) => notebookCellId(cell, i, modified) === body.cellId);
        const source = sourceText(stored.cells[index].source);
        executions.push(source);
        await executionGate;
        const previousLastModified = modified;
        modified = "output-" + executions.length;
        const outputs = outputOverride ?? [{ output_type: "stream", name: "stdout", text: source }];
        stored.cells[index] = { ...stored.cells[index], outputs, execution_count: executions.length };
        return {
          executionCount: executions.length, outputs, source, persisted: true,
          previousLastModified, lastModified: modified, cellId: body.cellId, previousCellId: body.cellId,
        };
      }
      if (url === base + "/kernels/k1/complete")
        return {
          matches: ["alpha_result"],
          cursorStart: 0,
          cursorEnd: body.cursorPos,
        };
      throw new Error("Unrecognized request " + url);
    });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(createElement(Pane)));
  await act(async () => {
    await workspace.connect({
      sshHost: "science",
      baseUrl: "http://localhost:8888/",
    });
  });
  await act(async () => {
    await workspace.openNotebook("analysis.ipynb");
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.unstubAllGlobals();
});

function cells() {
  return [...host.querySelectorAll<HTMLElement>("article.jupyter-cell")];
}

function output(index: number) {
  return cells()[index].querySelector(".notebook-output-content")?.textContent;
}

it("recycles a large offscreen output in a two-cell notebook without losing an edit or running it again", async () => {
  let intersect!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback; }
    observe() {}
    disconnect() {}
  });
  const text = "result ".repeat(4000);
  outputOverride = [{ output_type: "stream", name: "stdout", text }];
  await act(async () => { await workspace.runCell(1); });
  expect(output(1)).toBe(text);
  await focusEditor(0);
  await act(async () => editor(0).dispatch({ changes: { from: 5, insert: " edited" } }));
  const original = editor(0);
  try {
    await act(async () => setMemoryPressure(true));
    await act(async () => intersect([
      { target: cells()[0], isIntersecting: true },
      { target: cells()[1], isIntersecting: false },
    ]));
    expect(output(1)).toBeUndefined();
    const outputs = workspace.document!.content.cells[1].outputs!;
    await vi.waitFor(() => expect(Object.getOwnPropertyDescriptor(outputs, 0)?.get).toBeDefined());
    await act(async () => intersect([{ target: cells()[1], isIntersecting: true }]));
    expect(output(1)).toBe(text);
    expect(editor(0)).toBe(original);
    expect(sources()[0]).toBe("alpha edited");
    expect(executions).toHaveLength(1);
  } finally {
    await act(async () => setMemoryPressure(false));
  }
});

it("shows kernel preparation separately from the next cell waiting for that kernel", async () => {
  const kernel = Promise.withResolvers<{ id: string }>();
  vi.mocked(api).mockReturnValueOnce(kernel.promise);
  let run!: Promise<boolean>;
  await act(async () => { run = workspace.runAllCells(); });
  expect(workspace.preparingCell).toBe(0);
  expect(workspace.queuedCells).toEqual([1]);
  expect(cells()[0].textContent).toContain("Подготовка запуска");
  expect(cells()[0].textContent).not.toContain("В очереди");
  expect(cells()[1].textContent).toContain("В очереди");
  await act(async () => {
    kernel.resolve({ id: "k1" });
    expect(await run).toBe(true);
  });
  expect(workspace.preparingCell).toBeNull();
  expect(workspace.queuedCells).toEqual([]);
});

it("keeps output while editing and queued, then clears only the executing cell until its new result", async () => {
  await act(async () => { await workspace.runAllCells(); });
  await focusEditor(0);
  await act(async () => editor(0).dispatch({ changes: { from: 5, insert: " edited" } }));
  expect(output(0)).toBe("alpha");
  expect(output(1)).toBe("beta");

  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  let run!: Promise<boolean>;
  await act(async () => { run = workspace.runAllCells(); });
  expect(workspace.runningCell).toBe(0);
  expect(workspace.queuedCells).toEqual([1]);
  expect(cells()[0].querySelector(".jupyter-cell-corner .spin")).not.toBeNull();
  expect(cells()[1].querySelector(".jupyter-cell-corner .spin")).toBeNull();
  expect(output(0)).toBeUndefined();
  expect(output(1)).toBe("beta");
  expect(saves.at(-1)?.cells[0].outputs).toMatchObject([{ text: "alpha" }]);
  await act(async () => { pending.resolve(); await run; });
  expect(host.querySelector(".jupyter-cell-corner .spin")).toBeNull();
  expect(output(0)).toBe("alpha edited");
  expect(output(1)).toBe("beta");
  expect(workspace.dirty).toBe(false);
});

it.each(["preparing", "queued"] as const)("illuminates only the executing agent cell while its sibling is %s", async status => {
  await act(async () => { await workspace.runAllCells(); });
  const selected = host.querySelector('.jupyter-cell[data-selected="true"]');
  await act(async () =>
    root.render(
      createElement(Pane, {
        agentRuns: [
          { cellId: "alpha", status },
          { cellId: "beta", status: "running" },
        ],
      }),
    ),
  );
  expect(cells()[0].matches(".agent-work-active")).toBe(false);
  expect(cells()[0].textContent).toContain(status === "preparing" ? "Агент готовит запуск" : "Запуск агента в очереди");
  expect(cells()[1].matches(".agent-work-active")).toBe(true);
  expect(cells()[1].querySelector(".jupyter-cell-corner .spin")).not.toBeNull();
  expect(output(0)).toBe("alpha");
  expect(output(1)).toBeUndefined();
  expect(host.querySelector('.jupyter-cell[data-selected="true"]')).toBe(
    selected,
  );
  await act(async () => root.render(createElement(Pane)));
  expect(host.querySelector(".jupyter-cell.agent-work-active")).toBeNull();
});

it("preserves the visible editor when an agent rerun clears the output above it", async () => {
  await act(async () => { await workspace.runCell(0); });
  await focusEditor(1);
  const viewport = host.querySelector<HTMLElement>(".jupyter-cells")!;
  viewport.scrollTop = 1000;
  const paneBounds = vi.spyOn(viewport, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 500));
  const next = editor(1).contentDOM;
  const editorBounds = vi.spyOn(next, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 200 + (output(0) ? 1000 : 0) - viewport.scrollTop, 400, 40));
  try {
    await act(async () => root.render(createElement(Pane, {
      agentRuns: [{ cellId: "alpha", status: "running" }],
    })));
    expect(output(0)).toBeUndefined();
    expect(document.activeElement).toBe(next);
    expect(next.getBoundingClientRect().top).toBe(200);
  } finally {
    editorBounds.mockRestore();
    paneBounds.mockRestore();
  }
});

function toolbarButton(label: string) {
  const found = host.querySelector<HTMLButtonElement>(
    `.jupyter-kernel-bar [aria-label="${label}"]`,
  );
  expect(found, label).toBeTruthy();
  return found!;
}

it("skips unchanged cell rows while typing and preserves the neighbouring editor", async () => {
  const sibling = editor(1);
  const reads = vi.spyOn(cellModel, "sourceText");
  try {
    await act(async () => workspace.editCell(0, "alpha edited"));
    expect(reads).toHaveBeenCalledWith("alpha edited");
    expect(reads).not.toHaveBeenCalledWith("beta");
    expect(editor(1)).toBe(sibling);
    expect(editor(0).state.doc.toString()).toBe("alpha edited");
  } finally { reads.mockRestore(); }
});

it("shows the SSH host and kernel choices in a dialog and restores keyboard focus on Escape", async () => {
  const trigger = toolbarButton("Выбрать ядро Python");
  expect(trigger.textContent).toBe("Python");
  expect(host.querySelector(".jupyter-kernel-bar")!.textContent).not.toContain(
    "science",
  );
  expect(host.querySelector(".jupyter-kernel-bar select")).toBeNull();
  await act(async () => trigger.focus());
  await act(async () => trigger.click());
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  expect(dialog.querySelector(".modal-heading p")?.textContent).toBe(
    "Подключение по SSH · science",
  );
  const current = dialog.querySelector<HTMLInputElement>('input[value="py"]')!;
  expect(current.checked).toBe(true);
  expect(document.activeElement).toBe(current);
  await act(async () =>
    dialog.querySelector<HTMLInputElement>('input[value="science"]')!.click(),
  );
  await press("Escape");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(workspace.kernelName).toBe("py");
  await act(async () => trigger.click());
  await act(async () =>
    document.querySelector<HTMLInputElement>('input[value="science"]')!.click(),
  );
  await act(async () =>
    document
      .querySelector<HTMLButtonElement>(
        '[role="dialog"] button[type="submit"]',
      )!
      .click(),
  );
  expect(workspace.kernelName).toBe("science");
  expect(trigger.textContent).toBe("Python (Conda science)");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("interrupts a running notebook from the toolbar without asking to shut down the kernel", async () => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  const confirm = vi.spyOn(window, "confirm");
  try {
    await act(async () => toolbarButton("Выполнить все ячейки").click());
    await act(async () => toolbarButton("Прервать выполнение").click());
    expect(workspace.error).toBe("");
    expect(api).toHaveBeenCalledWith(
      base + "/kernels/k1/interrupt",
      expect.objectContaining({ method: "POST" }),
    );
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => pending.resolve());
    expect(toolbarButton("Остановить ядро").disabled).toBe(false);
  } finally {
    confirm.mockRestore();
  }
});

it("enables kernel actions according to execution state and confirms loss of variables", async () => {
  expect(toolbarButton("Выполнить выбранную ячейку").dataset.shortcut).toBe("Ctrl+Enter");
  expect(toolbarButton("Сохранить ноутбук").dataset.shortcut).toBe("Mod+S");
  expect(toolbarButton("Остановить ядро").dataset.shortcut).toBeUndefined();
  expect(toolbarButton("Выполнить выбранную ячейку").disabled).toBe(false);
  expect(toolbarButton("Остановить ядро").disabled).toBe(true);
  expect(toolbarButton("Перезапустить ядро").disabled).toBe(true);
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  await act(async () => toolbarButton("Выполнить все ячейки").click());
  expect(toolbarButton("Выполнить все ячейки").disabled).toBe(true);
  expect(toolbarButton("Выполнить выбранную ячейку").disabled).toBe(true);
  expect(toolbarButton("Прервать выполнение").disabled).toBe(false);
  expect(toolbarButton("Прервать выполнение").dataset.shortcut).toBe("I I");
  expect(toolbarButton("Перезапустить ядро").disabled).toBe(false);
  expect(toolbarButton("Сохранить ноутбук").disabled).toBe(true);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    await act(async () => toolbarButton("Перезапустить ядро").click());
    expect(confirm).toHaveBeenLastCalledWith(
      expect.stringContaining("Перезапустить ядро"),
    );
    await act(async () => pending.resolve());
    await act(async () => toolbarButton("Остановить ядро").click());
    expect(confirm).toHaveBeenLastCalledWith(
      expect.stringContaining("Остановить ядро"),
    );
    expect(toolbarButton("Остановить ядро").disabled).toBe(false);
    confirm.mockReturnValue(true);
    await act(async () => toolbarButton("Остановить ядро").click());
    expect(toolbarButton("Остановить ядро").disabled).toBe(true);
    expect(toolbarButton("Перезапустить ядро").disabled).toBe(true);
    expect(toolbarButton("Сохранить ноутбук").disabled).toBe(true);
  } finally {
    confirm.mockRestore();
  }
});
function editor(index: number) {
  return EditorView.findFromDOM(cells()[index].querySelector(".cm-content")!)!;
}
async function focusEditor(index: number) {
  await act(async () => editor(index).focus());
  expect(document.activeElement).toBe(editor(index).contentDOM);
}
async function dispatchKey(
  type: "keydown" | "keyup",
  key: string,
  modifiers: KeyboardEventInit = {},
) {
  const event = new KeyboardEvent(type, {
    key,
    bubbles: true,
    cancelable: true,
    ...modifiers,
  });
  await act(async () => {
    document.activeElement!.dispatchEvent(event);
  });
  return event;
}
async function press(key: string, modifiers: KeyboardEventInit = {}) {
  const event = await dispatchKey("keydown", key, modifiers);
  await dispatchKey("keyup", key, modifiers);
  // Selection may focus an editor in the next animation frame after insertion.
  await act(
    async () =>
      new Promise<void>((done) => requestAnimationFrame(() => done())),
  );
  return event;
}
function sources() {
  return workspace.document!.content.cells.map((cell) => cell.source);
}
async function commandMode(index = 0) {
  await focusEditor(index);
  await press("Escape");
  expect(document.activeElement).toBe(cells()[index]);
}

function findField() {
  return host.querySelector<HTMLInputElement>('[aria-label="Найти в ноутбуке"]')!;
}
async function findText(value: string) {
  const field = findField();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("finds across code cells, cycles in both directions and returns to the match without running code", async () => {
  await focusEditor(0);
  expect((await press("а", { code: "KeyF", metaKey: true })).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(findField());
  await findText("A");
  const status = () => host.querySelector('[role="search"] [role="status"]')?.textContent;
  expect(status()).toBe("1/3");
  expect(host.querySelectorAll(".cm-content .document-find-match")).toHaveLength(3);
  await press("Enter", { shiftKey: true });
  expect(status()).toBe("3/3");
  expect(cells()[1].querySelector(".document-find-current")?.textContent).toBe("a");
  await press("Enter");
  expect(status()).toBe("1/3");
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="Предыдущее совпадение"]')!.click());
  expect(status()).toBe("3/3");
  expect(document.activeElement).toBe(findField());
  await press("Escape");
  expect(findField()).toBeNull();
  expect(host.querySelector(".document-find-match")).toBeNull();
  expect(document.activeElement).toBe(editor(1).contentDOM);
  expect(editor(1).state.selection.main).toMatchObject({ from: 3, to: 4 });
  expect(executions).toEqual([]);
  expect(workspace.dirty).toBe(false);
});

it("searches current Markdown source and code drafts, excluding cell output", async () => {
  await act(async () => { await workspace.runCell(1); });
  await act(async () => {
    workspace.changeCellType(0, "markdown");
    workspace.editCell(0, "# Cost [1]");
    workspace.editCell(1, "cost = data[1]");
  });
  await act(async () => cells()[0].focus());
  await press("f", { ctrlKey: true });
  expect(findField()).toBeTruthy();
  await findText("beta");
  expect(host.querySelector('[role="search"]')?.textContent).toContain("0/0");
  await findText("[1]");
  expect(host.querySelector('[role="search"]')?.textContent).toContain("1/2");
  expect(cells()[0].querySelector(".document-find-current")?.textContent).toBe("[1]");
  await press("Escape");
  const field = cells()[0].querySelector("textarea")!;
  expect(document.activeElement).toBe(field);
  expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe("[1]");
  expect(sources()).toEqual(["# Cost [1]", "cost = data[1]"]);
});

it("offers the selected code and clears stale marks as the author edits without moving focus", async () => {
  await focusEditor(0);
  await act(async () => editor(0).dispatch({ selection: { anchor: 1, head: 4 } }));
  await press("f", { ctrlKey: true });
  expect(findField()?.value).toBe("lph");
  expect(cells()[0].querySelector(".document-find-current")?.textContent).toBe("lph");
  await focusEditor(0);
  await act(async () => editor(0).dispatch({ changes: { from: 0, to: 5, insert: "z" } }));
  expect(host.querySelector(".document-find-match")).toBeNull();
  expect(document.activeElement).toBe(editor(0).contentDOM);
  expect(host.querySelector('[role="search"]')?.textContent).toContain("0/0");
});

it("lets the author edit matching Markdown while the find bar remains open", async () => {
  await act(async () => { workspace.changeCellType(0, "markdown"); });
  await act(async () => cells()[0].focus());
  await press("f", { ctrlKey: true });
  await findText("alpha");
  await act(async () => {
    cells()[0].querySelector(".document-find-current")!.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true }),
    );
  });
  expect(document.activeElement).toBe(cells()[0].querySelector("textarea"));
  expect(findField().value).toBe("alpha");
});

it("reveals matches in unmounted cells and does not search a hidden notebook", async () => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  stored.cells = Array.from({ length: 50 }, (_, i) => ({
    ...notebook.cells[0],
    id: "cell-" + i,
    source: i === 49 ? ["# end\r\n", "needle = 1"] : "other",
  }));
  await act(async () => { await workspace.reloadRemote(); });
  expect(cells()[49].querySelector(".cm-content")).toBeNull();
  await act(async () => cells()[0].focus());
  await press("f", { ctrlKey: true });
  await findText("needle");
  expect(cells()[49].querySelector(".document-find-current")?.textContent).toBe("needle");
  expect(cells()[48].querySelector(".cm-content")).toBeNull();
  await press("Escape");
  expect(document.activeElement).toBe(editor(49).contentDOM);
  expect(editor(49).state.selection.main).toMatchObject({ from: 6, to: 12 });
  await press("f", { metaKey: true });
  await act(async () => root.render(createElement(Pane, { visible: false })));
  expect(findField()).toBeNull();
  await act(async () => root.render(createElement(Pane, { visible: true })));
  expect(findField()).toBeNull();
});

it("handles find from the active tab strip without taking it from another field", async () => {
  host.classList.add("pane-host");
  const strip = document.createElement("div");
  strip.className = "column-heading";
  const tab = document.createElement("button");
  const other = document.createElement("input");
  strip.append(tab);
  host.append(strip, other);
  other.focus();
  expect((await press("f", { ctrlKey: true })).defaultPrevented).toBe(false);
  tab.focus();
  expect((await press("f", { ctrlKey: true, shiftKey: true })).defaultPrevented).toBe(false);
  expect((await press("f", { ctrlKey: true })).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(findField());
});

it("completes imports from the selected environment on typing before a cell runs, and replaces the list on a kernel switch", async () => {
  const request = vi.mocked(api);
  const existing = request.getMockImplementation()!;
  const started: string[] = [];
  const completed: string[] = [];
  request.mockImplementation(async (url, init) => {
    if (url === base + "/kernels") {
      const { name, path } = JSON.parse(String(init?.body));
      expect(path).toBe("analysis.ipynb");
      started.push(name);
      return { id: name };
    }
    if (url.endsWith("/complete")) {
      const { code, cursorPos } = JSON.parse(String(init?.body));
      expect(code).toBe("from analysis import agg");
      expect(cursorPos).toBe(code.length);
      const kernel = url.split("/").at(-2);
      completed.push(kernel!);
      return {
        matches: [kernel === "py" ? "aggregate_sales" : "aggregate_science"],
        cursorStart: code.length - 3,
        cursorEnd: cursorPos,
      };
    }
    return existing(url, init);
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  try {
    await focusEditor(0);
    const cell = editor(0);
    const value = "from analysis import agg";
    await act(async () =>
      cell.dispatch({
        changes: { from: 0, to: cell.state.doc.length, insert: value },
        selection: { anchor: value.length },
        userEvent: "input.type",
      }),
    );
    const labels = () =>
      currentCompletions(cell.state).map((item) => item.label);
    await vi.waitFor(() => expect(labels()).toContain("aggregate_sales"));
    await act(async () => {
      await workspace.chooseKernel("science");
    });
    expect(labels()).not.toContain("aggregate_sales");
    await act(async () => {
      cell.dispatch({
        changes: { from: value.length - 1, to: value.length, insert: "g" },
        userEvent: "input.type",
      });
    });
    await vi.waitFor(() => expect(labels()).toContain("aggregate_science"));
    expect(labels()).not.toContain("aggregate_sales");
    expect(started).toEqual(["py", "science"]);
    expect(completed).toEqual(["py", "science"]);
    expect(executions).toEqual([]);
  } finally {
    confirm.mockRestore();
  }
});

it("navigates in command mode and returns keyboard focus to the selected editor", async () => {
  await commandMode();
  expect(cells()[0].dataset.mode).toBe("command");
  expect(cells()[0].textContent).not.toMatch(/Python|Команды|Enter/);
  expect(cells()[0].querySelector('[aria-label="Номер выполнения"], [aria-label^="Выполнить ячейку"]')).toBeNull();
  for (const [key, index] of [
    ["j", 1],
    ["k", 0],
    ["ArrowDown", 1],
    ["ArrowUp", 0],
    ["End", 1],
    ["Home", 0],
  ] as const) {
    await press(key);
    expect(document.activeElement).toBe(cells()[index]);
    expect(cells()[index].dataset.mode).toBe("command");
    expect(cells()[index].dataset.selected).toBe("true");
  }
  await press("Enter");
  expect(document.activeElement).toBe(editor(0).contentDOM);
  expect(cells()[0].dataset.mode).toBe("edit");
  expect(cells()[0].textContent).not.toMatch(/Python|Правка|Esc/);
  await press("Escape");
  expect(cells()[0].dataset.mode).toBe("command");
  expect(executions).toEqual([]);
});

it("keeps cell commands out of controls, IME composition and inactive notebooks", async () => {
  await commandMode();
  expect((await press("b", { isComposing: true })).defaultPrevented).toBe(false);
  await press("Enter", { ctrlKey: true });
  await press("o");
  const toggle = cells()[0].querySelector<HTMLButtonElement>(".notebook-output-toggle")!;
  await act(async () => toggle.focus());
  expect(document.activeElement).toBe(toggle);
  expect((await press("a")).defaultPrevented).toBe(false);
  await commandMode();
  await act(async () => root.render(createElement(Pane, { visible: false })));
  expect((await press("b")).defaultPrevented).toBe(false);
  expect(sources()).toEqual(["alpha", "beta"]);
});

it("saves with S, toggles the selected output with O and confirms a double zero before restart", async () => {
  await commandMode();
  await press("Enter", { ctrlKey: true });
  const output = cells()[0].querySelector<HTMLElement>(".notebook-output-content")!;
  await press("o");
  expect(output.hidden).toBe(true);
  await press("j");
  await press("o");
  expect(output.hidden).toBe(true);
  await press("k");
  await press("o");
  expect(output.hidden).toBe(false);
  await press("s");
  expect(stored.cells[0].execution_count).toBe(1);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    await press("0");
    await press("0", { repeat: true });
    expect(confirm).not.toHaveBeenCalled();
    await press("0");
    await press("0");
    expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Перезапустить ядро"));
  } finally {
    confirm.mockRestore();
  }
});

it("interrupts a running cell only on consecutive I presses", async () => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  await commandMode();
  await press("Enter", { ctrlKey: true });
  await press("i");
  await press("j");
  await press("i");
  const url = base + "/kernels/k1/interrupt";
  expect(api).not.toHaveBeenCalledWith(url, expect.anything());
  await press("i");
  expect(api).toHaveBeenCalledWith(url, expect.objectContaining({ method: "POST" }));
  await act(async () => pending.resolve());
});

it.each([{ ctrlKey: true }])(
  "runs once in place and saves from both modes with %o",
  async (modifier) => {
    await focusEditor(0);
    await press("Enter", modifier);
    expect(executions).toEqual(["alpha"]);
    expect(document.activeElement).toBe(editor(0).contentDOM);
    await press("s", modifier);
    expect(stored.cells[0]).toMatchObject({
      source: "alpha",
      execution_count: 1,
    });
    await press("Escape");
    await press("Enter", modifier);
    expect(executions).toEqual(["alpha", "alpha"]);
    expect(document.activeElement).toBe(cells()[0]);
    await press("s", modifier);
    expect(stored.cells[0]).toMatchObject({
      source: "alpha",
      execution_count: 2,
    });
  },
);

it.each([{ metaKey: true }, { shiftKey: true }])("moves immediately and preserves edits while %o runs", async (modifier) => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  await focusEditor(0);
  await press("Enter", modifier);
  expect(workspace.busy).toBe("execute");
  expect(document.activeElement).toBe(cells()[1]);
  await press("Enter");
  const next = editor(1);
  expect(next.contentDOM.getAttribute("aria-readonly")).toBe("false");
  await act(async () => next.dispatch({ changes: { from: 4, insert: " edited" } }));
  await act(async () => pending.resolve());
  expect(sources()).toEqual(["alpha", "beta edited"]);
  expect(executions).toEqual(["alpha"]);
  expect(document.activeElement).toBe(next.contentDOM);
  expect(workspace.document!.content.cells[0].execution_count).toBe(1);
});

it("keeps running source editable, saves a sibling for execution and allows appending cells", async () => {
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  executionGate = first.promise;
  await focusEditor(0);
  await press("Enter", { ctrlKey: true });
  expect(workspace.runningCell).toBe(0);
  expect(editor(0).contentDOM.getAttribute("aria-readonly")).toBe("false");
  await act(async () => editor(0).dispatch({ changes: { from: 5, insert: " draft" } }));
  expect(workspace.dirty).toBe(true);
  expect(workspace.canSave).toBe(false);
  await focusEditor(1);
  await act(async () => editor(1).dispatch({ changes: { from: 4, insert: " changed" } }));
  executionGate = second.promise;
  await press("Enter", { ctrlKey: true });
  expect(workspace.queuedCells).toEqual([1]);
  expect(executions).toEqual(["alpha", "beta changed"]);
  expect(stored.cells.map(cell => cell.source)).toEqual(["alpha", "beta changed"]);
  const add = host.querySelector<HTMLButtonElement>(".jupyter-add-cell")!;
  expect(add.disabled).toBe(false);
  await act(async () => add.click());
  expect(sources()).toEqual(["alpha draft", "beta changed", ""]);
  expect(workspace.deleteCell(0)).toBe(false);
  await act(async () => first.resolve());
  await act(async () => second.resolve());
  expect(sources()).toEqual(["alpha draft", "beta changed", ""]);
  expect(output(0)).toBe("alpha");
  expect(workspace.dirty).toBe(true);
  await act(async () => { expect(await workspace.save()).toBe(true); });
  expect(stored.cells.map(cell => cell.source)).toEqual(["alpha draft", "beta changed", ""]);
  expect(stored.cells[0].outputs).toMatchObject([{ text: "alpha" }]);
});

it("selects the appended cell and allows Enter to edit it before the final cell finishes", async () => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  await commandMode(1);
  await press("Enter", { metaKey: true });
  expect(workspace.busy).toBe("execute");
  expect(document.activeElement).toBe(cells()[2]);
  expect(cells()[2].dataset.mode).toBe("command");
  await press("Enter");
  expect(document.activeElement).toBe(editor(2).contentDOM);
  await act(async () => editor(2).dispatch({ changes: { from: 0, insert: "gamma" } }));
  await act(async () => pending.resolve());
  expect(sources()).toEqual(["alpha", "beta", "gamma"]);
  expect(workspace.document!.content.cells[1].execution_count).toBe(1);
});

it("runs with Shift+Enter, selects the next cell and appends at the end", async () => {
  await focusEditor(0);
  await press("Enter", { shiftKey: true });
  expect(executions).toEqual(["alpha"]);
  expect(document.activeElement).toBe(cells()[1]);
  await press("Enter", { shiftKey: true });
  expect(executions).toEqual(["alpha", "beta"]);
  expect(sources()).toEqual(["alpha", "beta", ""]);
  expect(document.activeElement).toBe(cells()[2]);
});

it("keeps the existing traceback start in view when running it again with Shift+Enter", async () => {
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(320);
  outputOverride = [{
    output_type: "error", ename: "ValueError", evalue: "test",
    traceback: Array.from({ length: 25 }, (_, index) => "trace line " + index),
  }];
  const next = cells()[1];
  const focus = vi.spyOn(next, "focus");
  try {
    await focusEditor(0);
    await press("Enter", { ctrlKey: true });
    expect(cells()[0].querySelector("pre")?.textContent).toContain("trace line 0");
    await press("Enter", { shiftKey: true });
    expect(executions).toEqual(["alpha", "alpha"]);
    expect(document.activeElement).toBe(next);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
  } finally {
    focus.mockRestore();
    height.mockRestore();
  }
});

it.each([false, true])("only reveals the beginning of a new long traceback while the automatic next-cell focus is undisturbed (%s)", async (moveOn) => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  outputOverride = [{
    output_type: "error", ename: "ValueError", evalue: "test",
    traceback: Array.from({ length: 60 }, (_, index) => "trace line " + index),
  }];
  const viewport = host.querySelector<HTMLElement>(".jupyter-cells")!;
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this === viewport) return new DOMRect(0, 0, 400, 500);
      if (this.matches(".notebook-output-content")) return new DOMRect(0, 499, 400, 1080);
      return originalRect.call(this);
    });
  const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get")
    .mockReturnValue(1080);
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => changes.push(...batch));
  observer.observe(viewport, { attributeFilter: ["data-preserve-run-view"] });
  try {
    await focusEditor(0);
    await press("Enter", { shiftKey: true });
    expect(document.activeElement).toBe(cells()[1]);
    expect(viewport.hasAttribute("data-preserve-run-view")).toBe(false);
    if (moveOn) await focusEditor(1);
    await act(async () => pending.resolve());
    expect(cells()[0].querySelector("pre")?.textContent).toContain("trace line 0");
    expect(viewport.scrollTop).toBe(moveOn ? 0 : 35);
    expect(changes.some(({ attributeName }) => attributeName === "data-preserve-run-view")).toBe(!moveOn);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(viewport.hasAttribute("data-preserve-run-view")).toBe(false);
  } finally {
    observer.disconnect();
    rect.mockRestore();
    height.mockRestore();
  }
});

it.each([200, -100])("preserves an editor displaced by earlier output only if it was in view (top %s)", async (initialTop) => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  outputOverride = [{
    output_type: "error", ename: "ValueError", evalue: "test",
    traceback: Array.from({ length: 60 }, (_, index) => "trace line " + index),
  }];
  const viewport = host.querySelector<HTMLElement>(".jupyter-cells")!;
  const origin = cells()[0];
  const next = editor(1);
  const paneBounds = vi.spyOn(viewport, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 400, 500));
  const editorBounds = vi.spyOn(next.contentDOM, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(
      0, initialTop + (origin.querySelector("pre") ? 1000 : 0) - viewport.scrollTop, 400, 40,
    ));
  try {
    await focusEditor(0);
    await press("Enter", { shiftKey: true });
    await focusEditor(1);
    await act(async () => next.dispatch({ changes: { from: 4, insert: " edited" } }));
    await act(async () => pending.resolve());
    expect(next.state.doc.toString()).toBe("beta edited");
    expect(document.activeElement).toBe(next.contentDOM);
    expect(next.contentDOM.getBoundingClientRect().top).toBe(initialTop > 0 ? 200 : 900);
    expect(viewport.scrollTop).toBe(initialTop > 0 ? 1000 : 0);
  } finally {
    editorBounds.mockRestore();
    paneBounds.mockRestore();
  }
});

it("selects the new cell in command mode after Alt+Enter", async () => {
  await focusEditor(0);
  await press("Enter", { altKey: true });
  expect(executions).toEqual(["alpha"]);
  expect(sources()).toEqual(["alpha", "", "beta"]);
  expect(document.activeElement).toBe(cells()[1]);
  expect(cells()[1].dataset.mode).toBe("command");
});

it("keeps the user's new focus when a pending execution completes", async () => {
  const pending = Promise.withResolvers<void>();
  executionGate = pending.promise;
  await focusEditor(0);
  await press("Enter", { altKey: true });
  await press("Enter", { altKey: true });
  expect(executions).toEqual(["alpha"]);
  await focusEditor(1);
  await act(async () => pending.resolve());
  expect(workspace.document!.content.cells[0].execution_count).toBe(1);
  expect(sources()).toEqual(["alpha", "beta"]);
  expect(document.activeElement).toBe(editor(1).contentDOM);
});

it("waits for the tab controller to publish inserted cells before selecting the new row", async () => {
  // The actual app publishes its editor from a sibling layout effect. A pane
  // mounted directly with useJupyterNotebook has no intermediate stale render.
  let tabs!: ReturnType<typeof useNotebookTabs>;
  function TabbedPane() {
    tabs = useNotebookTabs("project");
    workspace = tabs.workspace(tabs.selected[0]);
    return createElement("div", null, tabs.controllers, createElement(NotebookPane, { active: true, workspace }));
  }
  stored.cells[0] = { cell_type: "markdown", source: "# Sales", metadata: {}, id: "title" };
  stored.cells[1].source = "prices";
  await act(async () => root.render(createElement(TabbedPane)));
  await act(async () => {
    await workspace.connect({ sshHost: "science", baseUrl: "http://localhost:8888/" });
  });
  await act(async () => { tabs.open("analysis.ipynb", 0, false); });
  const prices = editor(1);
  await act(async () => cells()[0].focus());
  await dispatchKey("keydown", "b");
  expect(document.activeElement).toBe(cells()[1]);
  expect(cells()[1].dataset.mode).toBe("command");
  await press("Enter");
  expect(document.activeElement).toBe(editor(1).contentDOM);
  expect(cells()[1].dataset.mode).toBe("edit");
  await act(async () => editor(1).dispatch({ changes: { from: 0, insert: "sales = 42" } }));
  expect(sources()).toEqual(["# Sales", "sales = 42", "prices"]);
  await commandMode(2);
  await press("a");
  expect(document.activeElement).toBe(cells()[2]);
  expect(cells()[2].dataset.mode).toBe("command");
  expect(editor(3)).toBe(prices);
  expect(prices.state.doc.toString()).toBe("prices");
  await press("End");
  await press("b");
  expect(document.activeElement).toBe(cells()[4]);
  await press("Home");
  await press("Enter");
  cells()[0].querySelector("textarea")!.setSelectionRange(2, 2);
  await press("_", { ctrlKey: true, shiftKey: true, code: "Minus" });
  expect(sources().slice(0, 2)).toEqual(["# ", "Sales"]);
  expect(document.activeElement).toBe(cells()[1].querySelector("textarea"));
});

it("keeps consecutive insertions in command mode until Enter", async () => {
  await commandMode(1);
  for (const [key, index] of [["a", 1], ["a", 1], ["b", 2], ["b", 3]] as const) {
    const previous = document.activeElement;
    expect((await press(key)).defaultPrevented).toBe(true);
    expect(document.activeElement).not.toBe(previous);
    expect(document.activeElement).toBe(cells()[index]);
    expect(cells()[index].dataset.mode).toBe("command");
    expect(cells()[index].dataset.selected).toBe("true");
  }
  expect(sources()).toEqual(["alpha", "", "", "", "", "beta"]);
  await press("Enter");
  expect(document.activeElement).toBe(editor(3).contentDOM);
  expect(cells()[3].dataset.mode).toBe("edit");
  expect((await press("b")).defaultPrevented).toBe(false);
});

it("converts cell types in command mode", async () => {
  await commandMode(1);
  await press("m");
  expect(workspace.document!.content.cells[1]).toMatchObject({
    cell_type: "markdown",
    source: "beta",
  });
  expect(cells()[1].querySelector(".jupyter-markdown")?.textContent).toBe("beta");
  expect(cells()[1].textContent).not.toContain("Markdown");
  expect(toolbarButton("Выполнить выбранную ячейку").disabled).toBe(true);
  await press("Enter");
  expect(document.activeElement).toBe(cells()[1].querySelector("textarea"));
  expect(cells()[1].dataset.mode).toBe("edit");
  await press("Escape");
  expect(cells()[1].dataset.mode).toBe("command");
  await press("y");
  await press("Enter");
  expect(editor(1).state.doc.toString()).toBe("beta");
  expect(document.activeElement).toBe(editor(1).contentDOM);
});

it("keeps commands active after the add button and the first Enter in an empty notebook", async () => {
  const add = host.querySelector<HTMLButtonElement>(".jupyter-add-cell")!;
  await act(async () => { add.focus(); add.click(); });
  expect(document.activeElement).toBe(cells()[2]);
  expect(cells()[2].dataset.mode).toBe("command");
  await press("b");
  expect(sources()).toEqual(["alpha", "beta", "", ""]);
  for (let i = 0; i < 4; i++) await press("x");
  expect(sources()).toEqual([]);
  await press("Enter");
  expect(sources()).toEqual([""]);
  expect(document.activeElement).toBe(cells()[0]);
  await press("Enter");
  expect(document.activeElement).toBe(editor(0).contentDOM);
  expect(editor(0).state.selection.main.head).toBe(0);
});

it("resolves notebook-relative images and links in Markdown cells and rich outputs", async () => {
  const path = "reports/week.ipynb";
  const linkedPath = "reports/next.ipynb";
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+xlp8AAAAASUVORK5CYII=";
  const source =
    "![Plot](../images/plot%201.png) [Other](next.ipynb) [Web](https://example.org/report)";
  const impl = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (url, opts) => {
    if (url === base + "/contents?path=" + encodeURIComponent(path))
      return {
        type: "notebook",
        name: "week.ipynb",
        path,
        last_modified: "initial",
        content: {
          ...notebook,
          cells: [
            {
              cell_type: "markdown",
              metadata: {},
              source: source + " ![Local](attachment:t%20x.png)",
              attachments: { "t x.png": { "image/png": [png] } },
            },
            {
              ...notebook.cells[1],
              outputs: [
                {
                  output_type: "display_data",
                  data: { "text/markdown": source },
                },
              ],
            },
          ],
        },
      };
    if (
      url ===
      base + "/contents?path=" + encodeURIComponent("images/plot 1.png")
    )
      return {
        type: "file",
        format: "base64",
        mimetype: "image/png",
        content: png + "\n",
      };
    if (url === base + "/contents?path=" + encodeURIComponent(linkedPath))
      return {
        type: "notebook",
        name: "next.ipynb",
        path: linkedPath,
        last_modified: "linked",
        content: structuredClone(notebook),
      };
    return impl(url, opts);
  });
  await act(async () => {
    await workspace.openNotebook(path);
  });
  const dataUrl = "data:image/png;base64," + png;
  expect(
    cells()[0].querySelector('img[alt="Local"]')?.getAttribute("src"),
  ).toBe(dataUrl);
  for (const cell of cells()) {
    expect(cell.querySelector('img[alt="Plot"]')?.getAttribute("src")).toBe(
      dataUrl,
    );
    expect(
      cell
        .querySelector('a[href="https://example.org/report"]')
        ?.getAttribute("rel"),
    ).toContain("noopener");
    expect(
      cell.querySelector("button.jupyter-markdown-link")?.textContent,
    ).toBe("Other");
  }
  const image = cells()[1].querySelector('img[alt="Plot"]')!;
  const reads = () =>
    vi
      .mocked(api)
      .mock.calls.filter(
        ([url]) =>
          url ===
          base + "/contents?path=" + encodeURIComponent("images/plot 1.png"),
      ).length;
  const before = reads();
  const onOpenNotebook = vi.fn((link: string) => {
    void workspace.openNotebook(link);
  });
  await act(async () => {
    workspace.editCell(1, "new source without running it");
    root.render(createElement(Pane, { onOpenNotebook }));
  });
  expect(reads()).toBe(before);
  expect(cells()[1].querySelector('img[alt="Plot"]')).toBe(image);
  await act(async () => {
    await workspace.save();
  });
  await act(async () =>
    cells()[1]
      .querySelector<HTMLButtonElement>("button.jupyter-markdown-link")!
      .click(),
  );
  expect(onOpenNotebook).toHaveBeenCalledWith(linkedPath, false);
  expect(workspace.document?.path).toBe(linkedPath);
});

it("renders Markdown, edits its source and renders it again without running Python", async () => {
  const source =
    "# Продажи\n\n**Итого**\n\n| Канал | Заказы |\n| --- | --- |\n| Direct | 21 |\n\n$2^3$";
  await act(async () => {
    workspace.editCell(0, source);
    workspace.changeCellType(0, "markdown");
  });
  const first = cells()[0];
  expect(first.querySelector("h1")?.textContent).toBe("Продажи");
  expect(first.querySelector("tbody td")?.textContent).toBe("Direct");
  expect(first.querySelector(".katex")).toBeTruthy();
  await act(async () => first.focus());
  await press("Enter");
  const area = first.querySelector("textarea")!;
  expect(document.activeElement).toBe(area);
  expect(area.value).toBe(source);
  await act(async () => workspace.editCell(0, "## Итоги"));
  await press("Enter", { metaKey: true });
  expect(first.querySelector("h2")?.textContent).toBe("Итоги");
  expect(document.activeElement).toBe(cells()[1]);
  await act(async () => {
    first
      .querySelector("h2")!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(document.activeElement).toBe(first.querySelector("textarea"));
  await press("Enter", { shiftKey: true });
  expect(document.activeElement).toBe(cells()[1]);
  expect(first.querySelector("h2")?.textContent).toBe("Итоги");
  expect(executions).toEqual([]);
});

it("completes files in Markdown and dismisses suggestions before leaving the cell", async () => {
  const onOpenWiki = vi.fn();
  const impl = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (url, opts) => {
    if (url.startsWith("/api/project/files?")) return { files: ["queries/sales.sql"] };
    if (url.startsWith(base + "/search?")) return { files: ["sales.ipynb"] };
    return impl(url, opts);
  });
  await act(async () => {
    workspace.changeCellType(0, "markdown");
    root.render(createElement(Pane, { onOpenWiki }));
  });
  const first = cells()[0];
  await act(async () => first.focus());
  await press("Enter");
  const area = first.querySelector("textarea")!;
  const input = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await input("См. [[sa");
  expect(document.querySelector(".jupyter-wiki-menu")).toBeTruthy();
  await press("Escape");
  expect(document.querySelector(".jupyter-wiki-menu")).toBeNull();
  expect(document.activeElement).toBe(area);
  await input("См. [[sales");
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(document.querySelectorAll(".jupyter-wiki-menu [role=option]")).toHaveLength(2);
  await press("ArrowDown");
  await press("Tab");
  expect(area.value).toBe("См. [[queries/sales.sql]]");
  expect(area.selectionStart).toBe(area.value.length);
  await press("z", { metaKey: true });
  expect(area.value).toBe("См. [[sales");
  await press("z", { metaKey: true, shiftKey: true });
  expect(area.value).toBe("См. [[queries/sales.sql]]");
  await press("Escape");
  await act(async () => first.querySelector<HTMLButtonElement>(".jupyter-markdown-link")!.click());
  expect(onOpenWiki).toHaveBeenCalledWith("queries/sales.sql", false);
  expect(executions).toEqual([]);
});

it("offers a comment on the selected cell with C only in command mode", async () => {
  await focusEditor(1);
  expect((await press("c", { code: "KeyC" })).defaultPrevented).toBe(false);
  expect(host.querySelector(".comment-editor")).toBeNull();
  await press("Escape");
  expect((await press("с", { code: "KeyC" })).defaultPrevented).toBe(true);
  const editor = host.querySelector(".comment-editor")!;
  expect(editor.getAttribute("aria-label")).toContain("Ячейка 2");
  expect(editor.querySelector("textarea")?.rows).toBe(1);
  expect(editor.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  expect(editor.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  expect(document.activeElement).toBe(editor.querySelector("textarea"));
  await press("Escape");
  expect(host.querySelector(".comment-editor")).toBeNull();
  expect(document.activeElement).toBe(cells()[1]);
  expect(saves).toHaveLength(0);
});

it("copies, cuts and pastes whole cells on either side of the selected cell", async () => {
  await commandMode();
  await press("c", { metaKey: true });
  await press("j");
  await press("v");
  expect(sources()).toEqual(["alpha", "beta", "alpha"]);
  expect(document.activeElement).toBe(cells()[2]);
  const copy = workspace.document!.content.cells[2];
  expect(copy.metadata).toEqual({ tag: "alpha" });
  expect(copy.id).toBeTruthy();
  expect(copy.id).not.toBe("alpha");
  await commandMode(1);
  await press("x");
  expect(sources()).toEqual(["alpha", "alpha"]);
  await commandMode(0);
  await press("V", { shiftKey: true });
  expect(sources()).toEqual(["beta", "alpha", "alpha"]);
  expect(document.activeElement).toBe(cells()[0]);
});

it("deletes only on consecutive D presses and restores the original cell with Z", async () => {
  await commandMode();
  await press("d");
  expect(sources()).toEqual(["alpha", "beta"]);
  await press("j");
  await press("d");
  expect(sources()).toEqual(["alpha", "beta"]);
  await press("d");
  expect(sources()).toEqual(["alpha"]);
  expect(document.activeElement).toBe(cells()[0]);
  await press("z");
  expect(sources()).toEqual(["alpha", "beta"]);
  expect(workspace.document!.content.cells[1].metadata).toEqual({
    tag: "beta",
  });
  expect(cells()[1].contains(document.activeElement)).toBe(true);
});

it("leaves typing in the editor and handles completion before notebook Escape", async () => {
  await focusEditor(0);
  const view = editor(0);
  await act(async () =>
    view.dispatch({ selection: { anchor: view.state.doc.length } }),
  );
  for (const key of [
    "a",
    "b",
    "c",
    "x",
    "v",
    "d",
    "d",
    "j",
    "k",
    "m",
    "y",
    "z",
    "s",
    "o",
    "i",
    "0",
  ]) {
    expect((await press(key)).defaultPrevented).toBe(false);
  }
  expect(sources()).toEqual(["alpha", "beta"]);
  await press(" ", { code: "Space", ctrlKey: true });
  await vi.waitFor(() =>
    expect(
      currentCompletions(view.state).some(
        (item) => item.label === "alpha_result",
      ),
    ).toBe(true),
  );
  await press("Escape");
  expect(completionStatus(view.state)).toBeNull();
  expect(document.activeElement).toBe(view.contentDOM);
  await press("Escape");
  expect(document.activeElement).toBe(cells()[0]);
});

it("moves the entire cell in both directions and merges with the cell below", async () => {
  await commandMode(1);
  const move = { ctrlKey: true, shiftKey: true };
  await press("ArrowUp", move);
  expect(sources()).toEqual(["beta", "alpha"]);
  expect(document.activeElement).toBe(cells()[0]);
  await press("ArrowDown", move);
  expect(sources()).toEqual(["alpha", "beta"]);
  expect(document.activeElement).toBe(cells()[1]);
  await press("k");
  await press("M", { shiftKey: true });
  expect(sources()).toEqual(["alpha\nbeta"]);
  expect(document.activeElement).toBe(cells()[0]);
});

it.each(["code", "markdown"] as const)(
  "splits a %s cell at its editor cursor",
  async (kind) => {
    await focusEditor(0);
    const view = editor(0);
    await act(async () =>
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: "🍎apple" },
        selection: { anchor: 2 },
      }),
    );
    if (kind === "markdown") {
      await press("Escape");
      await press("m");
      await press("Enter");
      const textarea = cells()[0].querySelector("textarea")!;
      expect(document.activeElement).toBe(textarea);
      textarea.setSelectionRange(2, 2);
    }
    await press("_", { ctrlKey: true, shiftKey: true, code: "Minus" });
    expect(sources()).toEqual(["🍎", "apple", "beta"]);
    expect(
      workspace
        .document!.content.cells.slice(0, 2)
        .map((cell) => cell.cell_type),
    ).toEqual([kind, kind]);
    expect(cells()[1].contains(document.activeElement)).toBe(true);
  },
);

it("uses physical keys for commands and save when the keyboard layout is Russian", async () => {
  await commandMode();
  await press("о", { code: "KeyJ" });
  expect(document.activeElement).toBe(cells()[1]);
  await press("ф", { code: "KeyA" });
  expect(sources()).toEqual(["alpha", "", "beta"]);
  await press("ы", { code: "KeyS", metaKey: true });
  expect(saves[0].cells.map((cell) => cell.source)).toEqual([
    "alpha",
    "",
    "beta",
  ]);
});

it.each([{ ctrlKey: true }, { metaKey: true }])(
  "uses %o clipboard commands only while the whole cell has focus",
  async (modifier) => {
    await focusEditor(0);
    for (const key of ["x", "c", "v"]) {
      expect((await press(key, modifier)).defaultPrevented).toBe(false);
    }
    expect(sources()).toEqual(["alpha", "beta"]);
    await press("Escape");
    await press("c", modifier);
    await press("j");
    await press("v", modifier);
    expect(sources()).toEqual(["alpha", "beta", "alpha"]);
    await press("x", modifier);
    expect(sources()).toEqual(["alpha", "beta"]);
  },
);

it.each(["Enter", "Tab"])(
  "accepts a completion with %s, then inserts a newline without running a cell",
  async (acceptKey) => {
    await focusEditor(0);
    const view = editor(0);
    await act(async () =>
      view.dispatch({ selection: { anchor: view.state.doc.length } }),
    );
    await press(" ", { code: "Space", ctrlKey: true });
    await vi.waitFor(() =>
      expect(
        currentCompletions(view.state).some(
          (item) => item.label === "alpha_result",
        ),
      ).toBe(true),
    );
    // CodeMirror ignores completion acceptance until its default interaction delay elapses.
    await new Promise((done) => setTimeout(done, 100));
    await press(acceptKey);
    expect(sources()).toEqual(["alpha_result", "beta"]);
    expect(document.activeElement).toBe(view.contentDOM);
    await press("Enter");
    expect(sources()).toEqual(["alpha_result\n", "beta"]);
    expect(executions).toEqual([]);
  },
);

it("opens shortcut help in command mode and returns focus to the selected cell", async () => {
  await commandMode(1);
  await press("h");
  const help = document.querySelector<HTMLElement>('[role="dialog"]');
  expect(help).toBeTruthy();
  await press("Escape");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(cells()[1]);
});

it("reports an attachment conflict and preserves both cells on Shift+M", async () => {
  const name = "images.ipynb";
  vi.mocked(api).mockResolvedValueOnce({
    name,
    path: name,
    type: "notebook",
    last_modified: "initial",
    content: {
      ...notebook,
      cells: ["first", "second"].map((id) => ({
        id,
        cell_type: "markdown",
        source: "![image](attachment:image.png)",
        metadata: {},
        attachments: { "image.png": { "image/png": id } },
      })),
    },
  });
  await act(async () => {
    await workspace.openNotebook(name);
  });
  await act(async () => cells()[0].focus());
  await press("Enter");
  expect(document.activeElement).toBe(cells()[0].querySelector("textarea"));
  await press("Escape");
  await press("M", { shiftKey: true });
  expect(cells()).toHaveLength(2);
  expect(workspace.dirty).toBe(false);
  expect(host.querySelector('[role="alert"]')?.textContent).toMatch(
    /вложения/i,
  );
});

it("preserves keyboard focus and the cursor in an unchanged cell after an agent saves another cell", async () => {
  await focusEditor(1);
  const active = editor(1);
  await act(async () => active.dispatch({ selection: { anchor: 2 } }));
  const updated = structuredClone(notebook);
  updated.cells[0].source = "updated by agent";
  vi.mocked(api).mockResolvedValueOnce({
    name: "analysis.ipynb",
    path: "analysis.ipynb",
    type: "notebook",
    last_modified: "agent-save",
    content: updated,
  });
  await act(async () =>
    workspace.onRemoteChange("c1", {
      path: "analysis.ipynb",
      lastModified: "agent-save",
    }),
  );
  expect(sources()).toEqual(["updated by agent", "beta"]);
  expect(document.activeElement).toBe(editor(1).contentDOM);
  expect(editor(1).state.selection.main.head).toBe(2);
  await press("Escape");
  expect(document.activeElement).toBe(cells()[1]);
});

function clipboard(initialText = "") {
  const values = new Map([["text/plain", initialText]]);
  return {
    getData: (type: string) => values.get(type) ?? "",
    setData: (type: string, value: string) => values.set(type, value),
    clearData: () => values.clear(),
    get types() {
      return [...values.keys()];
    },
  };
}

function clipboardEvent(
  type: "copy" | "cut" | "paste",
  data: ReturnType<typeof clipboard>,
) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  return event;
}

async function nativeClipboard(
  type: "copy" | "cut" | "paste",
  data: ReturnType<typeof clipboard>,
  target?: Element,
) {
  const event = clipboardEvent(type, data);
  await act(async () => {
    (target ?? document.activeElement)!.dispatchEvent(event);
  });
  return event;
}

it("copies the focused cell with a native copy event and pastes it after a different cell", async () => {
  const data = clipboard();
  await commandMode(1);
  // Browsers may dispatch the menu command on body while the noneditable cell retains focus.
  expect(
    (await nativeClipboard("copy", data, document.body)).defaultPrevented,
  ).toBe(true);
  expect(data.getData("text/plain")).toBe("beta");
  expect(document.activeElement).toBe(cells()[1]);
  await press("k");
  expect((await nativeClipboard("paste", data)).defaultPrevented).toBe(true);
  expect(sources()).toEqual(["alpha", "beta", "beta"]);
  expect(workspace.document!.content.cells[1].metadata).toEqual({
    tag: "beta",
  });
  expect(workspace.document!.content.cells[1].id).not.toBe("beta");
  expect(document.activeElement).toBe(cells()[1]);
});

it("cuts whole cells with native events and pastes into an empty notebook", async () => {
  const data = clipboard();
  await commandMode(1);
  await nativeClipboard("cut", data);
  expect(data.getData("text/plain")).toBe("beta");
  expect(sources()).toEqual(["alpha"]);
  await nativeClipboard("cut", data);
  expect(data.getData("text/plain")).toBe("alpha");
  expect(sources()).toEqual([]);
  await nativeClipboard("paste", data);
  expect(sources()).toEqual(["alpha"]);
  expect(document.activeElement).toBe(cells()[0]);
});

it("lets CodeMirror copy, cut and paste a text selection without replacing the cell clipboard", async () => {
  const data = clipboard();
  await commandMode(1);
  await press("c", { ctrlKey: true });
  await focusEditor(0);
  const view = editor(0);
  await act(async () => view.dispatch({ selection: { anchor: 1, head: 4 } }));
  await nativeClipboard("copy", data);
  expect(data.getData("text/plain")).toBe("lph");
  await nativeClipboard("cut", data);
  expect(sources()).toEqual(["aa", "beta"]);
  await nativeClipboard("paste", data);
  expect(sources()).toEqual(["alpha", "beta"]);
  expect(document.activeElement).toBe(view.contentDOM);
  await press("Escape");
  await press("v");
  expect(sources()).toEqual(["alpha", "beta", "beta"]);
});

it("preserves native clipboard events for a Markdown text selection and for selected output text", async () => {
  await commandMode(0);
  await press("m");
  await press("Enter");
  const area = cells()[0].querySelector("textarea")!;
  area.setSelectionRange(0, 3);
  const data = clipboard("outside");
  for (const type of ["copy", "cut", "paste"] as const) {
    expect((await nativeClipboard(type, data)).defaultPrevented).toBe(false);
  }
  expect(sources()).toEqual(["alpha", "beta"]);
  await focusEditor(1);
  await press("Enter", { ctrlKey: true });
  await press("Escape");
  const output = cells()[1].querySelector("pre")!;
  const range = document.createRange();
  range.selectNodeContents(output);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  expect(selection.toString()).toBe("beta");
  expect((await nativeClipboard("copy", data)).defaultPrevented).toBe(false);
  expect(data.getData("text/plain")).toBe("outside");
});

it.each([{ ctrlKey: true }, { metaKey: true }])(
  "cuts and pastes once when %o keydown is followed by a native clipboard event",
  async (modifier) => {
    await commandMode(1);
    const data = clipboard();
    async function combo(key: string, type: "copy" | "cut" | "paste") {
      // Browser keyboard dispatch and the native edit command belong to the same user gesture.
      const options = { ...modifier, code: "Key" + key.toUpperCase() };
      await dispatchKey("keydown", key, options);
      await nativeClipboard(type, data);
      await dispatchKey("keyup", key, options);
    }
    await combo("c", "copy");
    expect(data.getData("text/plain")).toBe("beta");
    expect(document.activeElement).toBe(cells()[1]);
    await combo("x", "cut");
    expect(sources()).toEqual(["alpha"]);
    await combo("v", "paste");
    expect(sources()).toEqual(["alpha", "beta"]);
    expect(document.activeElement).toBe(cells()[1]);
  },
);

it.each(["menu", "keyboard"] as const)(
  "ignores unrelated system clipboard text during a %s paste",
  async (gesture) => {
    const data = clipboard();
    await commandMode(1);
    await nativeClipboard("copy", data);
    expect(data.getData("text/plain")).toBe("beta");
    data.setData("text/plain", "copied from outside Miracle");
    await press("k");
    const options = { code: "KeyV", ctrlKey: true };
    if (gesture === "keyboard") {
      const keydown = await dispatchKey("keydown", "v", options);
      expect(keydown.defaultPrevented).toBe(false);
    }
    expect((await nativeClipboard("paste", data)).defaultPrevented).toBe(false);
    if (gesture === "keyboard") await dispatchKey("keyup", "v", options);
    expect(sources()).toEqual(["alpha", "beta"]);
    await press("v");
    expect(sources()).toEqual(["alpha", "beta", "beta"]);
  },
);

it("navigates and runs a read-only notebook without modifying the saved cells", async () => {
  const path = "readonly.ipynb";
  vi.mocked(api).mockResolvedValueOnce({
    name: path,
    path,
    type: "notebook",
    last_modified: "initial",
    writable: false,
    content: structuredClone(notebook),
  });
  await act(async () => {
    await workspace.openNotebook(path);
  });
  await commandMode();
  await press("j");
  expect(document.activeElement).toBe(cells()[1]);
  for (const key of ["d", "d", "b", "m"]) await press(key);
  expect(workspace.document!.content).toEqual(notebook);
  await press("Enter", { ctrlKey: true });
  expect(executions).toEqual(["beta"]);
  expect(workspace.document!.content.cells[1].execution_count).toBe(1);
  expect(workspace.dirty).toBe(false);
  await press("s", { ctrlKey: true });
  expect(saves).toEqual([]);
});

it("pastes a copied cell into another notebook on the same connection", async () => {
  const data = clipboard();
  await commandMode(1);
  await nativeClipboard("copy", data);
  expect(data.getData("text/plain")).toBe("beta");

  const path = "summary.ipynb";
  vi.mocked(api).mockResolvedValueOnce({
    name: path,
    path,
    type: "notebook",
    last_modified: "initial",
    content: {
      ...notebook,
      cells: [{ ...notebook.cells[0], id: "summary", source: "summary" }],
    },
  });
  await act(async () => {
    await workspace.openNotebook(path);
  });
  await commandMode(0);
  expect((await nativeClipboard("paste", data)).defaultPrevented).toBe(true);
  expect(sources()).toEqual(["summary", "beta"]);
  const pasted = workspace.document!.content.cells[1];
  expect(pasted.metadata).toEqual({ tag: "beta" });
  expect(pasted.id).toBeTruthy();
  expect(pasted.id).not.toBe("beta");
  expect(pasted.id).not.toBe("summary");
});
