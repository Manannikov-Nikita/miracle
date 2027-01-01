// @vitest-environment jsdom
import { pendingDeletes } from "../src/client/components/deferred-delete";
import { expireDeletes, startDeleteClock } from "./delete-clock";
import { act, createElement, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { saveModifiedTime } from "../src/client/components/ProjectFileSort";
import ProjectFileTree from "../src/client/components/ProjectFileTree";
import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import { applyJupyterDirectoryRename, JupyterDirectory, type JupyterDirectoryCache } from "../src/client/jupyter/JupyterDirectory";
import { JupyterNotebookRenameDialog } from "../src/client/jupyter/JupyterNotebookRenameDialog";
import type { JupyterEntry } from "../src/shared/jupyter";
import type { NotebookWorkspace } from "../src/client/jupyter/useJupyterNotebook";
import { api } from "../src/client/api";
import type { ProjectTreeEntry } from "../src/shared/project-files";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
let container: HTMLDivElement, root: Root;
let entries: ProjectTreeEntry[];
let props: ComponentProps<typeof ProjectFileTree>;
const onOpen = vi.fn();
const moved = vi.fn();
const deleted = vi.fn();
const parent = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));
function row(path: string) {
  const match = [
    ...container.querySelectorAll<HTMLElement>('[role="treeitem"]'),
  ].find((item) => item.title === path);
  expect(match, `tree row ${path}`).toBeTruthy();
  return match!;
}
function menuItem(name: string) {
  const match = [
    ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  ].find((item) => item.textContent?.includes(name));
  expect(match, `menu item ${name}`).toBeTruthy();
  return match!;
}
function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"]')!;
}
function button(name: string) {
  const match = [
    ...dialog().querySelectorAll<HTMLButtonElement>("button"),
  ].find((item) => item.textContent === name);
  expect(match, `dialog button ${name}`).toBeTruthy();
  return match!;
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
}
async function context(node: HTMLElement) {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: 100,
    clientY: 120,
  });
  await act(async () => node.dispatchEvent(event));
  return event;
}
async function setName(value: string) {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Новое имя"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function renameKey(key: string) {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Новое имя"]',
  )!;
  await act(async () =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
}
async function render() {
  await act(async () => root.render(createElement(ProjectFileTree, props)));
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.clearAllMocks();
  entries = [
    { path: "docs", name: "docs", kind: "directory" },
    { path: "docs/sub", name: "sub", kind: "directory" },
    { path: "docs/guide.md", name: "guide.md", kind: "file" },
    { path: "archive", name: "archive", kind: "directory" },
    { path: "README.md", name: "README.md", kind: "file" },
  ];
  vi.mocked(api).mockImplementation(async (url) => {
    const path =
      new URL(url, "http://localhost").searchParams.get("path") || "";
    return {
      path,
      entries: entries.filter((item) => parent(item.path) === path),
      truncated: false,
    };
  });
  moved.mockImplementation(async (input) => {
    const name = input.name ?? input.path.split("/").at(-1);
    const path = input.directory ? `${input.directory}/${name}` : name;
    entries = entries.map((item) =>
      item.path === input.path || item.path.startsWith(`${input.path}/`)
        ? {
            ...item,
            path: path + item.path.slice(input.path.length),
            name: item.path === input.path ? name : item.name,
          }
        : item,
    );
    return { from: input.path, path, name };
  });
  deleted.mockImplementation(async ({ path }) => {
    entries = entries.filter(
      (item) => item.path !== path && !item.path.startsWith(`${path}/`),
    );
    return { path };
  });
  props = {
    workspaceId: "file-actions",
    filter: "",
    revision: 0,
    onOpenFile: onOpen,
    onMoveFile: moved,
    onDeleteFile: deleted,
    onNotify: vi.fn(),
  };
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function treeKey(key:string, modifiers:KeyboardEventInit = {}) {
  await act(async () => document.activeElement?.dispatchEvent(
    new KeyboardEvent("keydown",{key,bubbles:true,cancelable:true,...modifiers})
  ));
}

it("stops a pending rename and folder deletion on a new file lock, but allows unrelated siblings", async () => {
  const project = new ProjectSync();
  await act(async () => root.render(createElement(
    ProjectSyncContext.Provider, { value: project }, createElement(ProjectFileTree, props),
  )));
  const claim = {
    target: { kind: "file" as const, id: "docs/guide.md" },
    chatId: "chat", chatTitle: "Цены", turnId: "turn", startedAt: "now",
  };
  await act(async () => row("docs").focus());
  await treeKey("F2");
  await setName("renamed");
  await act(async () => project.receiveWorkSnapshot({ revision: 1, locks: [claim] }));
  expect(row("docs").querySelector("input")?.readOnly).toBe(true);
  await renameKey("Enter");
  expect(moved).not.toHaveBeenCalled();
  await renameKey("Escape");
  await context(row("docs"));
  expect(menuItem("Переименовать").getAttribute("aria-disabled")).toBe("true");
  expect(menuItem("Новый файл").getAttribute("aria-disabled")).not.toBe("true");
  expect(document.querySelector(".project-menu-hint")?.textContent).toContain("Цены");
  await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [] }));
  startDeleteClock();
  await click(menuItem("Удалить"));
  await act(async () => project.receiveWorkSnapshot({ revision: 3, locks: [claim] }));
  expect(menuItem("Отменить").getAttribute("aria-disabled")).not.toBe("true");
  await expireDeletes();
  expect(deleted).not.toHaveBeenCalled();
  expect(props.onNotify).toHaveBeenCalledWith(expect.stringContaining("недоступен"), "error");
  expect(pendingDeletes()).toHaveLength(0);
});

it("selects a range, collapses it with an arrow and queues just the target files",async () => {
  await click(row("docs"));
  await act(async () => row("docs/sub").focus());
  await treeKey("ArrowDown",{shiftKey:true});
  expect(container.querySelectorAll('[aria-selected="true"]')).toHaveLength(2);
  await treeKey("ArrowUp");
  expect(container.querySelectorAll('[aria-selected="true"]')).toHaveLength(1);
  await act(async () => row("README.md").dispatchEvent(
    new MouseEvent("click",{bubbles:true,metaKey:true})
  ));
  expect(onOpen).not.toHaveBeenCalled();
  startDeleteClock();
  await treeKey("Backspace",{metaKey:true});
  expect(dialog()).toBeNull();
  expect(pendingDeletes()).toHaveLength(1);
  expect(JSON.parse(pendingDeletes()[0].id)).toEqual(["README.md", "docs/sub"]);
  expect(deleted).not.toHaveBeenCalled();
  await expireDeletes();
  expect(deleted.mock.calls).toEqual([
    [{ path: "docs/sub", expectedKind: "directory" }],
    [{ path: "README.md", expectedKind: "file" }],
  ]);
});

it("keeps separate undo windows and serializes overlapping disk requests without retargeting them", async () => {
  let release!: () => void;
  deleted.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  startDeleteClock();
  for (const path of ["README.md", "archive"]) {
    await act(async () => row(path).focus());
    await treeKey("Backspace", { metaKey: true });
  }
  expect(pendingDeletes()).toHaveLength(2);
  expect(deleted).not.toHaveBeenCalled();
  await expireDeletes();
  expect(deleted).toHaveBeenCalledExactlyOnceWith({ path: "README.md", expectedKind: "file" });
  await act(async () => release());
  expect(deleted).toHaveBeenNthCalledWith(2, { path: "archive", expectedKind: "directory" });
  expect(props.onNotify).not.toHaveBeenCalledWith(expect.anything(), "error");
});

it("uses the focused tree folder for a cut and moves selected descendants only once",async () => {
  await click(row("docs"));
  await act(async () => row("docs").focus());
  await treeKey("ArrowDown",{shiftKey:true});
  await treeKey("x",{ctrlKey:true});
  await act(async () => row("archive").focus());
  await treeKey("v",{ctrlKey:true});
  expect(moved).toHaveBeenCalledExactlyOnceWith({path:"docs",directory:"archive"});
  expect(row("archive/docs").getAttribute("aria-selected")).toBe("true");
  expect(container.textContent).not.toContain("Вырезано");
});

it("keeps the document extension on rename and focuses the active file through closed folders",async () => {
  const path = "docs/Sales.board.json";
  entries.push({name:"Sales.board.json",kind:"file",path});
  props = {...props,activeFile:()=>({path})};
  await render();
  await click(container.querySelector<HTMLButtonElement>('[aria-label="Показать активный файл"]')!);
  expect(document.activeElement).toBe(row(path));
  expect(onOpen).not.toHaveBeenCalled();
  await treeKey("F2");
  const input = row(path).querySelector("input")!;
  expect(input.selectionEnd).toBe("Sales".length);
});

it("retries a copy collision without altering the source, then selects the new file",async () => {
  const copy = {name:"README (копия 2).md",path:"README (копия 2).md",kind:"file" as const};
  await act(async () => row("README.md").focus());
  vi.mocked(api).mockRejectedValueOnce(Object.assign(new Error("exists"),{ code:"FILE_ALREADY_EXISTS" }))
    .mockImplementationOnce(async () => { entries.push(copy); return copy; });
  await treeKey("d",{metaKey:true});
  const calls = vi.mocked(api).mock.calls.filter(([url]) => url.endsWith("/copy"));
  expect(calls.map(([,options]) => JSON.parse(String(options?.body)).name)).toEqual([
    "README (копия).md",copy.name
  ]);
  expect(row("README.md")).toBeTruthy();
  expect(document.activeElement).toBe(row(copy.path));
});

it("right-click selects the target without opening files or expanding folders", async () => {
  const event = await context(row("docs"));
  expect(event.defaultPrevented).toBe(true);
  expect(row("docs").getAttribute("aria-selected")).toBe("true");
  expect(row("docs").getAttribute("aria-expanded")).toBe("false");
  expect(onOpen).not.toHaveBeenCalled();
  expect(menuItem("Переименовать")).toBeTruthy();
  expect(menuItem("Переместить")).toBeTruthy();
  expect(menuItem("Удалить")).toBeTruthy();
});

it("renames inline with Enter, keeps the extension unselected and retains errors for correction", async () => {
  await context(row("README.md"));
  await click(menuItem("Переименовать"));
  expect(dialog()).toBeNull();
  const input = row("README.md").querySelector<HTMLInputElement>("input")!;
  expect(input.value).toBe("README.md");
  await vi.waitFor(() => expect(document.activeElement).toBe(input));
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 6]);
  moved.mockRejectedValueOnce(new Error("Имя уже занято"));
  await setName("notes.md");
  await renameKey("Enter");
  expect(
    row("README.md").querySelector('[role="alert"]')?.textContent,
  ).toContain("Имя уже занято");
  expect(row("README.md")).toBeTruthy();
  await renameKey("Enter");
  expect(dialog()).toBeNull();
  expect(row("notes.md").getAttribute("aria-selected")).toBe("true");
  expect(container.querySelector('[title="README.md"]')).toBeNull();
  expect(moved).toHaveBeenLastCalledWith({
    path: "README.md",
    directory: "",
    name: "notes.md",
  });
});

it("starts inline rename with F2 and cancels with Escape without opening a dialog", async () => {
  const target = row("README.md");
  await act(async () => {
    target.focus();
    target.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F2",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(dialog()).toBeNull();
  const input = row("README.md").querySelector<HTMLInputElement>("input")!;
  const nativeContext = await context(input);
  expect(nativeContext.defaultPrevented).toBe(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await setName("discarded.md");
  await renameKey("Escape");
  expect(container.querySelector('input[aria-label="Новое имя"]')).toBeNull();
  expect(moved).not.toHaveBeenCalled();
  expect(onOpen).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(row("README.md"));
});

it("rejects invalid inline names and prevents duplicate submission while saving", async () => {
  await context(row("README.md"));
  await click(menuItem("Переименовать"));
  await setName("../notes.md");
  await renameKey("Enter");
  expect(moved).not.toHaveBeenCalled();
  expect(
    row("README.md").querySelector('[role="alert"]')?.textContent,
  ).toContain("без разделителей пути");
  let reject!: (error: Error) => void;
  moved.mockImplementationOnce(
    () =>
      new Promise((_resolve, rejectPromise) => {
        reject = rejectPromise;
      }),
  );
  await setName("notes.md");
  await renameKey("Enter");
  await renameKey("Enter");
  await renameKey("Escape");
  expect(moved).toHaveBeenCalledTimes(1);
  expect(
    row("README.md").querySelector<HTMLInputElement>("input")!.disabled,
  ).toBe(true);
  expect(row("archive").getAttribute("draggable")).toBe("false");
  await act(async () => reject(new Error("Ошибка записи")));
  expect(
    row("README.md").querySelector<HTMLInputElement>("input")!.disabled,
  ).toBe(false);
  expect(row("README.md").querySelector<HTMLInputElement>("input")!.value).toBe(
    "notes.md",
  );
});

it("moves a folder through the destination picker while excluding its own subtree", async () => {
  await context(row("docs"));
  await click(menuItem("Переместить"));
  expect(dialog().querySelector('[data-folder-path="docs"]')).toBeNull();
  expect(dialog().textContent).toContain("Корень проекта");
  await click(
    dialog().querySelector<HTMLElement>('[data-folder-path="archive"]')!,
  );
  await click(button("Переместить"));
  expect(moved).toHaveBeenCalledWith({ path: "docs", directory: "archive" });
  expect(dialog()).toBeNull();
  expect(row("archive/docs")).toBeTruthy();
  expect(container.querySelector('[title="docs"]')).toBeNull();
});

it("offers undo on the same menu item and keeps the folder until the deadline", async () => {
  await context(row("docs"));
  startDeleteClock();
  await click(menuItem("Удалить"));
  expect(dialog()).toBeNull();
  expect(menuItem("Отменить").querySelector(".delete-undo")?.getAttribute("title")).toContain("Папка с содержимым");
  expect(deleted).not.toHaveBeenCalled();
  await click(menuItem("Отменить"));
  await expireDeletes();
  expect(deleted).not.toHaveBeenCalled();
  await context(row("docs"));
  await click(menuItem("Удалить"));
  await expireDeletes();
  expect(deleted).toHaveBeenCalledWith({ path: "docs", expectedKind: "directory" });
  expect(container.querySelector('[title="docs"]')).toBeNull();
});

it("opens the menu with Shift+F10 and returns focus on Escape", async () => {
  const item = row("README.md");
  await act(async () => {
    item.focus();
    item.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F10",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(menuItem("Переименовать")).toBeTruthy();
  await act(async () =>
    document.querySelector('[role="menu"]')!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(item));
});

it("offers creation at the root on background right-click and preserves native input menus", async () => {
  await click(row("docs"));
  const tree = container.querySelector<HTMLElement>('[role="tree"]')!;
  await context(tree);
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain(
    "Удалить",
  );
  await click(menuItem("Новый файл"));
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Имя нового файла"]',
  )!;
  expect(input.closest("form")?.getAttribute("aria-label")).toContain(
    "корень проекта",
  );
  const event = await context(input);
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it("keeps expanded descendants visible after renaming their folder", async () => {
  await click(row("docs"));
  await click(row("docs/sub"));
  await context(row("docs"));
  await click(menuItem("Переименовать"));
  await setName("manuals");
  await renameKey("Enter");
  expect(row("manuals").getAttribute("aria-expanded")).toBe("true");
  expect(row("manuals/sub").getAttribute("aria-expanded")).toBe("true");
  expect(row("manuals/guide.md")).toBeTruthy();
});

it("retains the folder and reports a failed deletion without a modal", async () => {
  deleted.mockRejectedValueOnce(new Error("С файлом работает агент"));
  await context(row("docs"));
  startDeleteClock();
  await click(menuItem("Удалить"));
  await expireDeletes();
  expect(dialog()).toBeNull();
  expect(props.onNotify).toHaveBeenCalledWith("С файлом работает агент", "error");
  expect(row("docs")).toBeTruthy();
  expect(pendingDeletes()).toHaveLength(0);
});

it("ignores an older open request after a rename starts", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(api).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await click(row("README.md"));
  const signal = vi.mocked(api).mock.calls.at(-1)?.[1]?.signal;
  await context(row("README.md"));
  await click(menuItem("Переименовать"));
  expect(signal?.aborted).toBe(true);
  await setName("notes.md");
  await renameKey("Enter");
  await act(async () =>
    finish({
      path: "README.md",
      name: "README.md",
      content: "old",
      revision: "abc",
      size: 3,
      updatedAt: "2026-11-12T00:00:00.000Z",
    }),
  );
  expect(onOpen).not.toHaveBeenCalled();
  expect(row("notes.md")).toBeTruthy();
});

function treeDrag() {
  const data = new Map<string, string>();
  let readable = false;
  const transfer = {
    effectAllowed: "",
    dropEffect: "none",
    get types() { return [...data.keys()]; },
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => readable ? data.get(type) ?? "" : "",
  };
  async function dispatch(node: HTMLElement, type: string) {
    // Browsers protect drag contents during dragenter and dragover.
    readable = type === "dragstart" || type === "drop";
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: transfer });
    await act(async () => node.dispatchEvent(event));
    return event;
  }
  return { dispatch, transfer };
}

it("moves a dragged folder but rejects a drop into its own subtree", async () => {
  await click(row("docs"));
  const { dispatch } = treeDrag();
  await dispatch(row("docs"), "dragstart");
  const rejected = await dispatch(row("docs/sub"), "dragover");
  expect(rejected.defaultPrevented).toBe(false);
  await dispatch(row("docs/sub"), "drop");
  expect(moved).not.toHaveBeenCalled();
  await dispatch(row("docs"), "dragstart");
  await dispatch(row("archive"), "dragover");
  await dispatch(row("archive"), "drop");
  expect(moved).toHaveBeenCalledWith({ path: "docs", directory: "archive" });
  expect(row("archive/docs/guide.md")).toBeTruthy();
});

async function mountJupyterDragSource(name: string) {
  const path = "remote/" + name;
  const source: JupyterEntry = {
    name, path, type: name.endsWith(".ipynb") ? "notebook" : "file", writable: true, last_modified: "t1",
  };
  const writes = vi.fn();
  entries.push({ path: "notebooks", name: "notebooks", kind: "directory", folderKinds: ["notebook"] });
  vi.mocked(api).mockImplementation(async (url, options) => {
    const target = new URL(url, "http://localhost");
    const folder = target.searchParams.get("path") ?? "";
    if (options?.method && options.method !== "GET") {
      const body = JSON.parse((options.body as string) || "{}");
      writes(target.pathname, options.method, body);
      const copy = { path: body.directory ? body.directory + "/" + name : name, name };
      entries.push({ ...copy, kind: "file" });
      return copy;
    }
    if (target.pathname === "/api/project/tree")
      return {
        path: folder, notebookFolder: "notebooks", truncated: false,
        entries: entries.filter(item => parent(item.path) === folder),
      };
    if (target.pathname === "/api/jupyter/connections/c/contents")
      return { type: "directory", content: folder === "" ? [jupyterFolder("remote")] : [source] };
    throw new Error("Unexpected request: " + url);
  });
  const workspace = { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace;
  props = {
    ...props, revision: 1, remoteConnected: true,
    remoteFiles: (filter, level, onSearchStatus, mount) =>
      createElement(JupyterDirectory, {
        workspace, workspaceId: props.workspaceId, filter, level, onSearchStatus, mount,
        onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
      }),
  };
  await render();
  await click(row("notebooks"));
  await click(row("remote"));
  expect(row(path).draggable).toBe(true);
  return { path, writes };
}

const computerDownload = () => container.querySelector<HTMLAnchorElement>("a[download]");

it.each([
  ["Анализ.ipynb", "docs"],
  ["prices & costs.csv", "docs"],
  ["readme.txt", ""],
])("copies a dragged Jupyter %s into the local project at '%s'", async (name, directory) => {
  const { path, writes } = await mountJupyterDragSource(name);
  const source = row(path);
  const target = directory ? row(directory) : container.querySelector<HTMLElement>('[role="tree"]')!;
  const { dispatch, transfer } = treeDrag();
  await dispatch(source, "dragstart");
  await dispatch(target, "dragenter");
  expect((await dispatch(target, "dragover")).defaultPrevented).toBe(true);
  expect(transfer.dropEffect).toBe("copy");
  expect(writes).not.toHaveBeenCalled();
  await dispatch(target, "drop");
  await dispatch(source, "dragend");
  expect(writes).toHaveBeenCalledExactlyOnceWith(
    "/api/jupyter/connections/c/files/download", "POST", { path, directory },
  );
  expect(row(directory ? directory + "/" + name : name)).toBeTruthy();
  expect(row(path)).toBeTruthy();
  expect(computerDownload()).toBeNull();
  expect(moved).not.toHaveBeenCalled();
  expect(deleted).not.toHaveBeenCalled();
});

it.each(["notebooks", "remote"])("rejects drops back into the Jupyter folder %s", async (folder) => {
  const { path, writes } = await mountJupyterDragSource("source.ipynb");
  const { dispatch } = treeDrag();
  await dispatch(row(path), "dragstart");
  const target = row(folder);
  expect((await dispatch(target, "dragover")).defaultPrevented).toBe(false);
  await dispatch(target, "drop");
  await dispatch(row(path), "dragend");
  expect(writes).not.toHaveBeenCalled();
});

it("clears the download target and pending copy when a Jupyter drag is cancelled", async () => {
  const { path, writes } = await mountJupyterDragSource("source.ipynb");
  const { dispatch } = treeDrag();
  await dispatch(row(path), "dragstart");
  expect(computerDownload()?.textContent).toContain("Скачать на компьютер");
  await dispatch(row("docs"), "dragover");
  await dispatch(row(path), "dragend");
  expect(computerDownload()).toBeNull();
  expect((await dispatch(row("docs"), "dragover")).defaultPrevented).toBe(false);
  expect(writes).not.toHaveBeenCalled();
});

it("offers the same local download URL to browsers supporting native file drags", async () => {
  const { path } = await mountJupyterDragSource("тест: данные.csv");
  const { dispatch, transfer } = treeDrag();
  await dispatch(row(path), "dragstart");
  expect(transfer.getData("DownloadURL")).toBe(
    "application/octet-stream:тест_ данные.csv:" + computerDownload()!.href,
  );
  expect(transfer.getData("text/uri-list")).toBe("");
  expect(transfer.getData("text/plain")).toBe("");
});

it("downloads a dragged Jupyter file to the computer without writing to the project", async () => {
  const { path, writes } = await mountJupyterDragSource("цены & даты.csv");
  const { dispatch, transfer } = treeDrag();
  await dispatch(row(path), "dragstart");
  const link = computerDownload()!;
  expect(link).not.toBeNull();
  const url = new URL(link.href, "http://localhost");
  expect(url.pathname).toBe("/api/jupyter/connections/c/files/download");
  expect(url.searchParams.get("path")).toBe(path);
  const download = vi.fn((event: Event) => event.preventDefault());
  link.addEventListener("click", download);
  expect((await dispatch(link, "dragover")).defaultPrevented).toBe(true);
  expect(transfer.dropEffect).toBe("copy");
  await dispatch(link, "drop");
  expect(download).toHaveBeenCalledOnce();
  expect(computerDownload()).toBeNull();
  await dispatch(row(path), "dragend");
  expect(writes).not.toHaveBeenCalled();
});

it("shows the Jupyter root directly in the notebook folder and opens nested files by remote path", async () => {
  const localNotebook = "notebooks/local-only.ipynb";
  const boardPath = "notebooks/data/findings.board.json";
  const board = { kind: "board", id: "findings" } as const;
  const localEntries: Record<string, ProjectTreeEntry[]> = {
    "": [{ path: "notebooks", name: "notebooks", kind: "directory", folderKinds: ["notebook"] }],
    notebooks: [
      { path: localNotebook, name: "local-only.ipynb", kind: "file" },
      { path: "notebooks/data", name: "data", kind: "directory", containsManagedDocuments: true },
    ],
    "notebooks/data": [{ path: boardPath, name: "findings.board.json", kind: "file", document: board }],
  };
  const remoteEntries: Record<string, JupyterEntry[]> = {
    "": [
      { path: "notebooks", name: "notebooks", type: "directory" },
      { path: "data", name: "data", type: "directory", last_modified: "2026-01-01" },
      { path: "README.md", name: "README.md", type: "file", last_modified: "2026-01-02" },
    ],
    notebooks: [{ path: "notebooks/apartments.ipynb", name: "apartments.ipynb", type: "notebook" }],
    data: [{ path: "data/2026", name: "2026", type: "directory" }],
    "data/2026": [{ path: "data/2026/input.csv", name: "input.csv", type: "file" }],
  };
  const listed: string[] = [];
  const openNotebook = vi.fn();
  const openRemoteFile = vi.fn();
  const openDocument = vi.fn();
  const listingCache: JupyterDirectoryCache = new Map();
  vi.mocked(api).mockImplementation(async (url) => {
    const target = new URL(url, "http://localhost");
    const directory = target.searchParams.get("path") ?? "";
    if (target.pathname === "/api/project/tree")
      return {
        path: directory,
        notebookFolder: "notebooks",
        notebookFolderShared: true,
        entries: localEntries[directory] ?? [],
        truncated: false,
      };
    if (target.pathname === "/api/project/files") return { files: [], truncated: false };
    if (target.pathname === "/api/jupyter/connections/c/contents") {
      listed.push(directory);
      return { type: "directory", content: remoteEntries[directory] ?? [] };
    }
    throw new Error("Unexpected request: " + url);
  });
  let workspace = {
    connection: { id: "c", host: "miracle-stand-local" },
    revision: 1,
  } as NotebookWorkspace;
  props = {
    ...props,
    revision: 1,
    remoteConnected: true,
    onOpenDocument: openDocument,
    remoteFiles: (filter, level, onSearchStatus, mount) =>
      createElement(JupyterDirectory, {
        workspace, filter, level, onSearchStatus, mount, listingCache,
        onOpened: vi.fn(), onOpenFile: openRemoteFile, onConnect: vi.fn(),
        onOpenNotebook: openNotebook,
      }),
  };
  await render();
  expect(listed).toEqual([]);
  await click(row("notebooks"));
  expect(listed).toEqual([""]);
  const remoteNotebooks = container.querySelector<HTMLButtonElement>(
    '[role="treeitem"][title="notebooks"][aria-level="2"]',
  )!;
  expect(remoteNotebooks.getAttribute("aria-expanded")).toBe("false");
  expect(row("data").getAttribute("aria-level")).toBe("2");
  expect(row("README.md").getAttribute("aria-level")).toBe("2");
  expect(container.textContent).not.toContain("miracle-stand-local");
  expect(container.textContent).not.toContain("Корень Jupyter");
  expect(container.querySelector(`[title="${localNotebook}"]`)).toBeNull();

  expect(container.querySelector(".project-sort, .project-modified")).toBeNull();
  await act(async () => { saveModifiedTime(true); });
  expect(container.querySelectorAll("time.project-modified")).toHaveLength(2);
  const remoteOrder = () => Array.from(
    container.querySelectorAll<HTMLButtonElement>("button[data-remote-path]"),
    button => button.dataset.remotePath,
  );
  const [byName, byDate] = container.querySelectorAll<HTMLButtonElement>(".project-sort button");
  await click(byDate);
  expect(remoteOrder()).toEqual(["README.md", "data", "notebooks"]);
  await click(byDate);
  expect(remoteOrder()).toEqual(["data", "README.md", "notebooks"]);
  await click(byName);
  expect(remoteOrder()).toEqual(["data", "notebooks", "README.md"]);
  await act(async () => { saveModifiedTime(false); });
  expect(container.querySelector(".project-sort, .project-modified")).toBeNull();
  expect(listed).toEqual([""]);

  const actions = container.querySelector('button[aria-label="Действия Jupyter"]')!;
  await act(async () => actions.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })));
  expect(document.querySelector('[role="menu"]')?.textContent).toContain("Обновить каталог");
  expect(document.querySelector('[role="menu"]')?.textContent).not.toContain("Показать корень Jupyter");
  await act(async () => menuItem("Обновить каталог").dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  ));

  await click(row("README.md"));
  expect(openRemoteFile).toHaveBeenLastCalledWith({ connectionId: "c", path: "README.md" }, false);
  await act(async () => row("README.md").focus());
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Создать файл"]')!.disabled).toBe(true);
  await treeKey("Backspace", {metaKey:true});
  expect(dialog()).toBeNull();
  expect(deleted).not.toHaveBeenCalled();
  await click(remoteNotebooks);
  expect(listed).toEqual(["", "notebooks"]);
  await click(row("notebooks/apartments.ipynb"));
  expect(openNotebook).toHaveBeenCalledExactlyOnceWith("notebooks/apartments.ipynb", false);

  await click(row("data"));
  expect(listed).toEqual(["", "notebooks", "data"]);
  expect(container.querySelector('[title="data/2026/input.csv"]')).toBeNull();
  await click(row("data/2026"));
  expect(listed).toEqual(["", "notebooks", "data", "data/2026"]);
  expect(row("data/2026/input.csv").getAttribute("aria-level")).toBe("4");
  await click(row("data/2026/input.csv"));
  expect(openRemoteFile).toHaveBeenLastCalledWith({ connectionId: "c", path: "data/2026/input.csv" }, false);
  expect(onOpen).not.toHaveBeenCalled();

  await click(row("notebooks/data"));
  await click(row(boardPath));
  expect(openDocument).toHaveBeenCalledExactlyOnceWith(board, false, expect.any(AbortSignal), false);

  // Closing a branch keeps its last listing searchable without opening it again.
  await click(remoteNotebooks);
  await click(row("data"));
  props = { ...props, filter: "readme" };
  await render();
  expect(row("README.md")).toBeTruthy();
  expect(container.querySelector('[title="data"]')).toBeNull();
  const reads = [...listed];
  props = { ...props, filter: "apartments" };
  await render();
  await act(async () => vi.waitFor(() => {
    expect(api).toHaveBeenCalledWith(
      "/api/project/files?q=apartments&explorer=1", { signal: expect.any(AbortSignal) },
    );
  }));
  expect(container.textContent).not.toContain("Файлы не найдены");
  expect(container.textContent).toContain("Jupyter · загруженные папки");
  const result = row("notebooks/apartments.ipynb");
  expect(result.querySelector("small")?.textContent).toBe("notebooks");
  expect(result.querySelector("mark")?.textContent).toBe("apartments");
  await context(result);
  await click(menuItem("Открыть в новой вкладке"));
  expect(openNotebook).toHaveBeenLastCalledWith("notebooks/apartments.ipynb", true);
  props = { ...props, filter: "2026/INPUT" };
  await render();
  const csv = row("data/2026/input.csv");
  expect(csv.querySelector("small mark")?.textContent).toBe("2026");
  expect(csv.querySelector("mark")?.textContent).toBe("input");
  expect(listed).toEqual(reads);

  workspace = { ...workspace, connection: null };
  props = { ...props, filter: "", remoteConnected: false };
  await render();
  expect(container.querySelector('[title="README.md"]')).toBeNull();
  expect(row(localNotebook)).toBeTruthy();
  expect(container.querySelector('button[aria-label="Подключить Jupyter"]')).toBeTruthy();
});

it("keeps local search results in a shared notebook folder before its parent is expanded", async () => {
  const folder = "research/notebooks";
  const path = folder + "/notes.md";
  vi.mocked(api).mockImplementation(async (url) => {
    const target = new URL(url, "http://localhost");
    if (target.pathname === "/api/project/tree")
      return {
        path: "",
        notebookFolder: folder,
        notebookFolderShared: true,
        entries: [{ path: "research", name: "research", kind: "directory" }],
        truncated: false,
      };
    if (target.pathname === "/api/project/files") return { files: [path], truncated: false };
    if (target.pathname.endsWith("/contents")) return { type: "directory", content: [] };
    throw new Error("Unexpected request: " + url);
  });
  const workspace = { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace;
  props = {
    ...props,
    revision: 1,
    filter: "notes",
    remoteConnected: true,
    remoteFiles: (filter, level, onSearchStatus, mount) =>
      createElement(JupyterDirectory, {
        workspace, filter, level, onSearchStatus, mount,
        onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
      }),
  };
  await render();
  await act(async () => vi.waitFor(() => expect(api).toHaveBeenCalledWith(
    "/api/project/files?q=notes&explorer=1", { signal: expect.any(AbortSignal) },
  )));
  expect(row(path)).toBeTruthy();
});

it("refreshes the remote root after deleting a file", async () => {
  const path = "remote note.txt";
  const listed: string[] = [];
  let exists = true;
  const remove = vi.fn(() => {
    exists = false;
  });
  vi.mocked(api).mockImplementation(async (url, options) => {
    const target = new URL(url, "http://localhost");
    if (target.pathname === "/api/project/tree")
      return {
        path: "",
        notebookFolder: "notebooks",
        entries: target.searchParams.get("path")
          ? []
          : [
              {
                path: "notebooks",
                name: "notebooks",
                kind: "directory",
                folderKinds: ["notebook"],
              },
            ],
        truncated: false,
      };
    if (target.pathname.endsWith("/contents")) {
      const directory = target.searchParams.get("path")!;
      listed.push(directory);
      return {
        type: "directory",
        content: exists
          ? [
              {
                path,
                name: path,
                type: "file",
                writable: true,
                last_modified: "t1",
              },
            ]
          : [],
      };
    }
    expect(options?.method).toBe("DELETE");
    expect(target.searchParams.get("path")).toBe(path);
    expect(target.searchParams.get("expectedLastModified")).toBe("t1");
    remove();
    return { ok: true };
  });
  const workspace = {
    connection: { id: "c", host: "lab" },
    revision: 1,
  } as NotebookWorkspace;
  const onDeleted = vi.fn();
  props = {
    ...props,
    revision: 1,
    remoteConnected: true,
    remoteFiles: (filter, level, _onSearchStatus, mount) =>
      createElement(JupyterDirectory, {
        workspace,
        filter,
        level,
        mount,
        onOpened: vi.fn(),
        onOpenFile: vi.fn(),
        onConnect: vi.fn(),
        onDeleted,
      }),
  };
  await render();
  await click(row("notebooks"));
  await context(row(path));
  startDeleteClock();
  await click(menuItem("Удалить"));
  expect(dialog()).toBeNull();
  expect(pendingDeletes()[0].label).toContain(path);
  expect(remove).not.toHaveBeenCalled();
  await click(menuItem("Отменить"));
  await expireDeletes();
  expect(row(path)).toBeTruthy();
  await context(row(path));
  await click(menuItem("Удалить"));
  await expireDeletes();
  expect(remove).toHaveBeenCalledOnce();
  expect(onDeleted).toHaveBeenCalledWith({ connectionId: "c", path });
  expect(listed).toEqual(["", ""]);
  expect(container.querySelector('[title="remote note.txt"]')).toBeNull();
  expect(deleted).not.toHaveBeenCalled();
});

function jupyterFolder(path: string, writable = true): JupyterEntry {
  return { type: "directory", name: path.split("/").at(-1)!, path, writable, last_modified: "t1" };
}

it("keeps nested Jupyter folders expanded on rename and leaves similarly named paths alone", () => {
  const sibling = { entries: [jupyterFolder("reports-old/sub")] };
  const cache: JupyterDirectoryCache = new Map([
    ["", { entries: [jupyterFolder("reports"), jupyterFolder("reports-old")], expanded: new Set(["reports"]) }],
    ["reports", { entries: [jupyterFolder("reports/sub")], expanded: new Set(["reports/sub"]) }],
    ["reports/sub", { entries: [jupyterFolder("reports/sub/notes")] }],
    ["reports-old", sibling],
  ]);
  const rename = {
    directory: true as const, previousPath: "reports", path: "Итоги", name: "Итоги",
    previousLastModified: "t1", lastModified: "t2",
  };
  applyJupyterDirectoryRename(cache, rename);
  applyJupyterDirectoryRename(cache, rename);
  expect(cache.get("")?.expanded).toEqual(new Set(["Итоги"]));
  expect(cache.get("Итоги")?.expanded).toEqual(new Set(["Итоги/sub"]));
  expect(cache.get("Итоги/sub")?.entries?.[0].path).toBe("Итоги/sub/notes");
  expect(cache.has("reports")).toBe(false);
  expect(cache.has("reports/sub")).toBe(false);
  expect(cache.get("reports-old")).toBe(sibling);
});

async function renderJupyterFolders(folders: JupyterEntry[], waitForContents?: (path: string) => Promise<void> | undefined) {
  const write = vi.fn();
  vi.mocked(api).mockImplementation(async (url, options) => {
    const target = new URL(url, "http://localhost");
    if (target.pathname.endsWith("/contents")) {
      const directory = target.searchParams.get("path");
      await waitForContents?.(directory ?? "");
      return {
        type: "directory", last_modified: folders.find(item => item.path === directory)?.last_modified,
        content: folders.filter(item => parent(item.path) === directory),
      };
    }
    return write(target.pathname, options?.method, JSON.parse(options?.body as string));
  });
  await act(async () => root.render(createElement("div", { role: "tree", tabIndex: 0 }, createElement(JupyterDirectory, {
    workspace: { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace,
    filter: "", onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
  }))));
  return write;
}

async function setDialogName(value: string) {
  const input = dialog().querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("creates Jupyter folders from the root toolbar and a collapsed parent by remote path", async () => {
  const folders: JupyterEntry[] = [];
  const write = await renderJupyterFolders(folders);
  write.mockImplementation((_url, _method, { path }) => {
    const folder = jupyterFolder(path);
    if (path === "reports/План & факт") folders[0] = { ...folders[0], last_modified: "t2" };
    folders.push(folder);
    return folder;
  });
  const create = container.querySelector('button[aria-label="Создать в Jupyter"]')!;
  const openMenu = () => act(async () => create.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })));
  await openMenu();
  await click(menuItem("Новая папка…"));
  expect(dialog().textContent).toContain("Новая папка Jupyter");
  await setDialogName("cancel");
  await click(button("Отмена"));
  expect(dialog()).toBeNull();
  await openMenu();
  await click(menuItem("Новая папка…"));
  await setDialogName("../outside");
  await click(button("Создать"));
  expect(dialog().querySelector('[role="alert"]')).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  await setDialogName("reports");
  await click(button("Создать"));
  expect(dialog()).toBeNull();
  if (row("reports").getAttribute("aria-expanded") === "true") await click(row("reports"));
  await context(row("reports"));
  await click(menuItem("Новая папка…"));
  await setDialogName("План & факт");
  await click(button("Создать"));
  expect(write.mock.calls).toEqual([
    ["/api/jupyter/connections/c/directories", "POST", { path: "reports" }],
    ["/api/jupyter/connections/c/directories", "POST", { path: "reports/План & факт" }],
  ]);
  expect(dialog()).toBeNull();
  expect(row("reports/План & факт")).toBeTruthy();
  await context(row("reports"));
  await click(menuItem("Переименовать…"));
  await setDialogName("archive");
  write.mockRejectedValueOnce(new Error("Имя уже занято"));
  await click(button("Переименовать"));
  expect(write).toHaveBeenLastCalledWith("/api/jupyter/connections/c/directories", "PATCH", {
    path: "reports", name: "archive", expectedLastModified: "t2",
  });
  await click(button("Отмена"));
});

it("focuses a new Jupyter subfolder when its listing arrives after the dialog closes", async () => {
  const folders = [jupyterFolder("reports")];
  const contents = Promise.withResolvers<void>();
  const write = await renderJupyterFolders(folders, path => path === "reports" ? contents.promise : undefined);
  write.mockImplementation(() => {
    const subfolder = jupyterFolder("reports/sub");
    folders.push(subfolder);
    return subfolder;
  });
  await context(row("reports"));
  await click(menuItem("Новая папка…"));
  await setDialogName("sub");
  await click(button("Создать"));
  await vi.waitFor(() => expect(document.activeElement).toBe(container.querySelector('[role="tree"]')));
  await act(async () => contents.resolve());
  expect(document.activeElement).toBe(row("reports/sub"));
});

it("renames a nested Jupyter folder from the menu or F2 and preserves its name after a conflict", async () => {
  const folders = [jupyterFolder("reports"), jupyterFolder("reports/old")];
  const write = await renderJupyterFolders(folders);
  write.mockRejectedValueOnce(new Error("Имя уже занято")).mockImplementationOnce(() => {
    folders[1] = { ...jupyterFolder("reports/Итоги"), last_modified: "t2" };
    return {
      directory: true, name: "Итоги", path: "reports/Итоги", lastModified: "t2",
      previousPath: "reports/old", previousLastModified: "t1",
    };
  });
  await click(row("reports"));
  await context(row("reports/old"));
  await click(menuItem("Переименовать…"));
  expect(dialog().textContent).toContain("Переименовать папку Jupyter");
  expect(dialog().querySelector("input")!.value).toBe("old");
  await setDialogName("cancel");
  await click(button("Отмена"));
  expect(dialog()).toBeNull();
  await act(async () => row("reports/old").focus());
  await treeKey("F2");
  expect(dialog().querySelector("input")!.value).toBe("old");
  await setDialogName("new/folder");
  await click(button("Переименовать"));
  expect(dialog().querySelector('[role="alert"]')).toBeTruthy();
  expect(write).not.toHaveBeenCalled();
  await setDialogName("taken");
  await click(button("Переименовать"));
  expect(dialog().textContent).toContain("Имя уже занято");
  expect(row("reports/old")).toBeTruthy();
  await setDialogName("Итоги");
  await click(button("Переименовать"));
  expect(write).toHaveBeenLastCalledWith("/api/jupyter/connections/c/directories", "PATCH", {
    path: "reports/old", name: "Итоги", expectedLastModified: "t1",
  });
  expect(dialog()).toBeNull();
  expect(row("reports/Итоги")).toBeTruthy();
  expect(container.querySelector('[title="reports/old"]')).toBeNull();
  expect(moved).not.toHaveBeenCalled();
});

it("disables creation and renaming for read-only Jupyter folders", async () => {
  const write = await renderJupyterFolders([jupyterFolder("reports", false)]);
  await act(async () => row("reports").focus());
  await treeKey("F2");
  expect(dialog()).toBeNull();
  await context(row("reports"));
  for (const action of ["Новая папка…", "Переименовать…"])
    expect(menuItem(action).getAttribute("aria-disabled")).toBe("true");
  expect(write).not.toHaveBeenCalled();
});

it("delays a Jupyter folder deletion, keeps the folder on error and refreshes its parent on success", async () => {
  const name = "План & отчёт";
  const path = "reports/" + name;
  const folder: JupyterEntry = { name, path, type: "directory", writable: true, last_modified: "t1" };
  const listingCache: JupyterDirectoryCache = new Map();
  const listed: string[] = [];
  const remove = vi.fn()
    .mockRejectedValueOnce(new Error("Сервер отклонил удаление"))
    .mockResolvedValueOnce({ ok: true });
  let exists = true;
  vi.mocked(api).mockImplementation(async (url, options) => {
    const target = new URL(url, "http://localhost");
    const directory = target.searchParams.get("path")!;
    if (options?.method === "DELETE") {
      const result = await remove(target.pathname, directory, target.searchParams.get("expectedLastModified"));
      exists = false;
      return result;
    }
    listed.push(directory);
    return { type: "directory", content: directory === "reports" && exists ? [folder] : [] };
  });
  await act(async () => root.render(createElement(JupyterDirectory, {
    workspace: { connection: { id: "c", host: "lab.example" }, revision: 1 } as NotebookWorkspace,
    directoryPath: "reports", listingCache, filter: "",
    onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
  })));
  await click(row(path));
  expect(listingCache.has(path)).toBe(true);
  await context(row(path));
  startDeleteClock();
  await click(menuItem("Удалить"));
  expect(pendingDeletes()[0].label).toContain(path);
  expect(pendingDeletes()[0].label).toContain("lab.example");
  await click(menuItem("Отменить"));
  await expireDeletes();
  expect(dialog()).toBeNull();
  expect(remove).not.toHaveBeenCalled();

  await context(row(path));
  await click(menuItem("Удалить"));
  await expireDeletes();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Сервер отклонил удаление");
  expect(row(path)).toBeTruthy();
  expect(listingCache.has(path)).toBe(true);
  await context(row(path));
  await click(menuItem("Удалить"));
  await expireDeletes();
  expect(remove.mock.calls).toEqual([
    ["/api/jupyter/connections/c/directories", path, "t1"],
    ["/api/jupyter/connections/c/directories", path, "t1"],
  ]);
  expect(dialog()).toBeNull();
  expect(container.querySelector(`[title="${path}"]`)).toBeNull();
  expect(listingCache.has(path)).toBe(false);
  expect(listed).toEqual(["reports", path, "reports"]);
});

it.each([
  { writable: false, last_modified: "t1" },
  { writable: true, last_modified: undefined },
])("blocks deletion of a read-only or unversioned Jupyter folder ($writable, $last_modified)", async (metadata) => {
  vi.mocked(api).mockResolvedValueOnce({
    type: "directory",
    content: [{ name: "reports", path: "reports", type: "directory", ...metadata }],
  });
  await act(async () => root.render(createElement(JupyterDirectory, {
    workspace: { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace,
    filter: "", onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
  })));
  await context(row("reports"));
  expect(menuItem("Удалить").getAttribute("aria-disabled")).toBe("true");
});

it("blocks a pending Jupyter folder deletion when an agent claims a nested cell", async () => {
  const project = new ProjectSync();
  const claim = (path: string) => ({
    target: { kind: "notebook-cell" as const, connectionId: "c", path, id: "cell" },
    chatId: "chat", chatTitle: "Цены", turnId: "turn", startedAt: "now",
  });
  vi.mocked(api).mockResolvedValueOnce({
    type: "directory",
    content: [{ name: "reports", path: "reports", type: "directory", writable: true, last_modified: "t1" }],
  });
  project.receiveWorkSnapshot({ revision: 1, locks: [claim("reports-old/child.ipynb")] });
  await act(async () => root.render(createElement(
    ProjectSyncContext.Provider, { value: project },
    createElement(JupyterDirectory, {
      workspace: { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace,
      filter: "", onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
    }),
  )));
  await context(row("reports"));
  startDeleteClock();
  await click(menuItem("Удалить"));
  expect(menuItem("Отменить")).toBeTruthy();
  await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [claim("reports/child.ipynb")] }));
  await expireDeletes();
  expect(vi.mocked(api).mock.calls.some(([, options]) => options?.method === "DELETE")).toBe(false);
  expect(pendingDeletes()).toHaveLength(0);
});

it.each([
  { local: true, remote: "empty", expectEmpty: false },
  { local: false, remote: "match", expectEmpty: false },
  { local: true, remote: "match", expectEmpty: false },
  { local: false, remote: "empty", expectEmpty: true },
  { local: false, remote: "error", expectEmpty: false },
  { local: true, remote: "error", expectEmpty: false },
  { local: false, remote: "disconnected", expectEmpty: true },
  { local: true, remote: "disconnected", expectEmpty: false },
  { local: "error", remote: "empty", expectEmpty: false },
  { local: "truncated", remote: "empty", expectEmpty: false },
] as const)("combines local and Jupyter search states ($local, $remote)", async ({ local, remote, expectEmpty }) => {
  const listing = Promise.withResolvers<unknown>();
  const localFile = "docs/search-local.md";
  const remoteFile = "search-remote.txt";
  vi.mocked(api).mockImplementation(async (url) => {
    const target = new URL(url, "http://localhost");
    if (target.pathname === "/api/project/tree")
      return { path: "", entries: [], truncated: false };
    if (target.pathname === "/api/project/files") {
      if (local === "error") throw new Error("Сбой поиска в проекте.");
      return { files: local === true ? [localFile] : [], truncated: local === "truncated" };
    }
    if (target.pathname === "/api/jupyter/connections/c/contents")
      return listing.promise;
    throw new Error("Unexpected request: " + url);
  });
  const workspace = {
    connection: remote === "disconnected" ? null : { id: "c", host: "lab" },
    revision: 1,
  } as NotebookWorkspace;
  props = {
    ...props,
    filter: "search",
    remoteFiles: (filter, level, onSearchStatus) =>
      createElement(JupyterDirectory, {
        workspace, filter, level, onSearchStatus,
        onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(),
      }),
  };
  await render();
  await act(async () => new Promise(resolve => setTimeout(resolve, 220)));
  if (remote !== "disconnected") {
    expect(container.textContent).toContain("Поиск…");
    expect(container.textContent).not.toMatch(/Совпадений нет|Файлы не найдены/);
  }
  await act(async () => {
    if (remote === "error") listing.reject(new Error("Сбой поиска в Jupyter."));
    else listing.resolve({ type: "directory", content: [{
      path: remote === "match" ? remoteFile : "different.txt",
      name: remote === "match" ? remoteFile : "different.txt",
      type: "file",
    }] });
  });
  expect(container.querySelector(`[title="${localFile}"]`) !== null).toBe(local === true);
  expect(container.querySelector(`[title="${remoteFile}"]`) !== null).toBe(remote === "match");
  expect(container.textContent).not.toContain("Совпадений нет");
  expect(container.textContent?.includes("Файлы не найдены")).toBe(expectEmpty);
  if (local === "error") expect(container.textContent).toContain("Сбой поиска в проекте.");
  if (remote === "error") expect(container.textContent).toContain("Сбой поиска в Jupyter.");
  if (remote === "disconnected") expect(container.textContent).not.toContain("Jupyter");
  expect(container.textContent).not.toContain("Поиск…");
});

it("tracks Jupyter locks by connection and path even while the rename dialog is open", async () => {
  const project = new ProjectSync();
  const path = "work.ipynb";
  const rename = vi.fn();
  const claim = (connectionId: string) => ({
    target: { kind: "notebook" as const, connectionId, id: path },
    chatId: "chat", chatTitle: "Цены", turnId: "turn", startedAt: "now",
  });
  vi.mocked(api).mockResolvedValueOnce({
    type: "directory",
    content: [{ name: path, path, type: "notebook", writable: true, last_modified: "now" }],
  });
  project.receiveWorkSnapshot({ revision: 1, locks: [claim("different")] });
  await act(async () => root.render(createElement(
    ProjectSyncContext.Provider, { value: project },
    createElement(JupyterDirectory, {
      workspace: { connection: { id: "lab", host: "lab" }, revision: 1 } as NotebookWorkspace,
      onOpened: vi.fn(), onOpenFile: vi.fn(), onConnect: vi.fn(), filter: "", onRenameNotebook: rename,
    }),
    createElement(JupyterNotebookRenameDialog, {
      path, connectionId: "lab", onClose: vi.fn(), onRename: rename,
    }),
  )));
  const entry = row(path);
  expect(entry.getAttribute("aria-keyshortcuts")).toBe("F2");
  expect(dialog().querySelector("input")?.readOnly).toBe(false);
  await act(async () => project.receiveWorkSnapshot({ revision: 2, locks: [claim("lab")] }));
  expect(entry.getAttribute("aria-keyshortcuts")).toBeNull();
  expect(entry.querySelector(".agent-file-lock")?.getAttribute("title")).toContain("Цены");
  expect(dialog().querySelector("input")?.readOnly).toBe(true);
  expect(button("Переименовать").disabled).toBe(true);
  await act(async () => project.receiveWorkSnapshot({ revision: 3, locks: [] }));
  expect(entry.querySelector(".agent-file-lock")).toBeNull();
  expect(button("Переименовать").disabled).toBe(false);
});

it("renames a remote notebook by menu or F2 and preserves its new row through stale and failed directory reads", async () => {
  const original: JupyterEntry = {
    name: "work.ipynb",
    path: "reports/work.ipynb",
    type: "notebook",
    writable: true,
  };
  const readonly: JupyterEntry = {
    ...original,
    name: "read.ipynb",
    path: "reports/read.ipynb",
    writable: false,
  };
  const refreshed = Promise.withResolvers<unknown>();
  const listingCache: JupyterDirectoryCache = new Map();
  let refresh!: () => void;
  const renamed = Promise.withResolvers<void>();
  const rename = vi
    .fn<(name: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("Имя уже занято"))
    .mockReturnValueOnce(renamed.promise);
  vi.mocked(api)
    .mockReset()
    .mockResolvedValueOnce({ type: "directory", content: [original, readonly] })
    .mockReturnValueOnce(refreshed.promise)
    .mockRejectedValue(Object.assign(new Error("Service unavailable"), { status: 503 }));
  function Harness() {
    const [target, setTarget] = useState<{
      path: string;
      restoreFocus: (path: string) => void;
    }>();
    const [revision, setRevision] = useState(0);
    refresh = () => setRevision((value) => value + 1);
    return createElement(
      "div",
      { role: "tree", tabIndex: 0 },
      createElement(JupyterDirectory, {
        listingCache,
        workspace: {
          connection: { id: "c", host: "lab" },
          revision,
        } as NotebookWorkspace,
        directoryPath: "reports",
        onOpened: vi.fn(),
        onOpenFile: vi.fn(),
        onConnect: vi.fn(),
        filter: "",
        onRenameNotebook: (entry, restoreFocus) =>
          setTarget({ path: entry.path, restoreFocus }),
      }),
      target &&
        createElement(JupyterNotebookRenameDialog, {
          path: target.path,
          onClose: () => setTarget(undefined),
          onRestoreFocus: target.restoreFocus,
          onRename: async (name) => {
            await rename(name);
            applyJupyterDirectoryRename(listingCache, {
              name, path: "reports/" + name, previousPath: target.path,
              previousLastModified: "t1", lastModified: "t2",
            });
          },
        }),
    );
  }
  await act(async () => root.render(createElement(Harness)));
  await context(row(readonly.path));
  expect(menuItem("Переименовать").getAttribute("aria-disabled")).toBe("true");
  await act(async () =>
    menuItem("Переименовать").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await context(row(original.path));
  await click(menuItem("Переименовать"));
  const input = () => dialog().querySelector("input")!;
  expect(document.activeElement).toBe(input());
  expect(
    input().value.slice(input().selectionStart!, input().selectionEnd!),
  ).toBe("work");
  await click(button("Отмена"));
  await vi.waitFor(() =>
    expect(document.activeElement).toBe(row(original.path)),
  );
  await act(async () =>
    row(original.path).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "F2",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await setDialogName("../rename");
  await click(button("Переименовать"));
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain(
    "без пути",
  );
  expect(rename).not.toHaveBeenCalled();
  await setDialogName("итог.1");
  await click(button("Переименовать"));
  expect(rename).toHaveBeenLastCalledWith("итог.1.ipynb");
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
    "Имя уже занято",
  );
  expect(document.activeElement).toBe(input());
  await setDialogName("итог.2.ipynb");
  await click(button("Переименовать"));
  expect(rename).toHaveBeenLastCalledWith("итог.2.ipynb");
  expect(button("Переименовать").disabled).toBe(true);
  await act(async () => refresh());
  expect(api).toHaveBeenCalledTimes(2);
  await act(async () => renamed.resolve());
  expect(dialog()).toBeNull();
  const finalPath = "reports/итог.2.ipynb";
  await vi.waitFor(() => expect(document.activeElement).toBe(row(finalPath)));
  expect(container.querySelector(`[title="${original.path}"]`)).toBeNull();
  expect(api).toHaveBeenCalledTimes(2);
  await act(async () =>
    refreshed.resolve({
      type: "directory",
      content: [original, readonly],
    }),
  );
  expect(document.activeElement).toBe(row(finalPath));
  await act(async () => refresh());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Service unavailable");
  expect(document.activeElement).toBe(row(finalPath));
  expect(container.querySelector(`[title="${original.path}"]`)).toBeNull();
  expect(moved).not.toHaveBeenCalled();
});

it("reveals a remote file once per request, without opening it or loading unrelated folders", async () => {
  const path = "data2/2026/result.csv";
  const files: Record<string, JupyterEntry[]> = {
    "": [
      { type: "directory", name: "data10", path: "data10" },
      { type: "directory", name: "data2", path: "data2" },
    ],
    data2: [{ type: "directory", name: "2026", path: "data2/2026" }],
    "data2/2026": [{ type: "file", name: "result.csv", path }],
  };
  const listed: string[] = [];
  vi.mocked(api).mockImplementation(async (url) => {
    const directory = new URL(url, "http://localhost").searchParams.get("path")!;
    listed.push(directory);
    return { type: "directory", content: files[directory] };
  });
  const onOpenFile = vi.fn();
  const onNotify = vi.fn();
  const workspace = { connection: { id: "c", host: "lab" }, revision: 1 } as NotebookWorkspace;
  const reveal = (sequence: number) => act(async () => root.render(createElement(
    "div", { role: "tree", tabIndex: 0 },
    createElement("button", { role: "treeitem", title: "local.txt" }),
    createElement(JupyterDirectory, {
      workspace, onOpenFile, onNotify, onConnect: vi.fn(), onOpened: vi.fn(),
      mount: { actionsTarget: null }, filter: "", reveal: { path, sequence },
    }),
  )));
  await reveal(1);
  expect(listed).toEqual(["", "data2", "data2/2026"]);
  expect(container.querySelector<HTMLElement>("[data-remote-path]")?.title).toBe("data2");
  expect(row(path).tabIndex).toBe(-1);
  expect(row(path).getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(row(path));
  await act(async () => row("local.txt").focus());
  expect(row(path).getAttribute("aria-selected")).toBe("false");
  await click(row("data2"));
  await reveal(1);
  expect(row("data2").getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(row("local.txt"));
  await reveal(2);
  expect(document.activeElement).toBe(row(path));
  expect(onOpenFile).not.toHaveBeenCalled();
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await context(row(path));
  await click(menuItem("Копировать путь"));
  expect(writeText).toHaveBeenCalledExactlyOnceWith(path);
  expect(onNotify).toHaveBeenCalledWith("Путь скопирован", "success");
  await context(row(path));
  await click(menuItem("Открыть в новой вкладке"));
  expect(onOpenFile).toHaveBeenCalledExactlyOnceWith({ connectionId: "c", path }, true);
});
