// @vitest-environment jsdom
import { act, createElement, Fragment, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ReactFlowProps } from "@xyflow/react";
import { ProjectSync, ProjectSyncContext } from "../src/client/agents/ProjectSync";
import type { ProjectDocumentOpener } from "../src/client/components/ProjectFileTree";
import App from "../src/client/App";
import type { Board, BoardKind } from "../src/shared/types";

vi.mock("../src/client/agents/AgentAssistant", () => ({ default: () => null }));
vi.mock("../src/client/components/Explorer", () => ({
  default: ({ onOpenDocument }: { onOpenDocument: ProjectDocumentOpener }) =>
    records.map(entry => createElement("button", {
      key: entry.id, "data-explorer-document": entry.id,
      onClick: (event: { altKey: boolean }) => void onOpenDocument(entry, false, new AbortController().signal, event.altKey),
    }, entry.name)),
}));
vi.mock("../src/client/components/SqlWorkspace", () => ({
  default: () => null,
}));
vi.mock("../src/client/agents/ProjectSync", async (original) => ({
  ...(await original<typeof import("../src/client/agents/ProjectSync")>()),
  ProjectSyncProvider: ({ children }: { children: ReactNode }) =>
    createElement(ProjectSyncContext.Provider, { value: projectEvents }, children),
}));
// Keep the actual canvas document loader and controls. jsdom has no layout
// geometry, so represent each canvas's rendered nodes without React Flow.
vi.mock("@xyflow/react", async (original) => {
  const viewport = { x: 0, y: 0, zoom: 1 };
  const controller = {
    getZoom: () => 1,
    getViewport: () => viewport,
    setViewport: async () => true,
    fitView: async () => true,
    fitBounds: async () => true,
    screenToFlowPosition: (point: { x: number; y: number }) => point,
  };
  return {
    ...(await original<typeof import("@xyflow/react")>()),
    ReactFlow: (props: ReactFlowProps) =>
      props.className === "presentation-readonly-flow"
        ? props.children
        : createElement(
            Fragment,
            null,
            createElement("output", {
              "data-flow-nodes": props.nodes?.map((node) => node.id).join(" "),
            }),
            createElement("button", {
              type: "button",
              "data-move-node": props.nodes?.[0]?.id,
              onClick: () =>
                props.nodes?.[0] &&
                props.onNodesChange?.([
                  {
                    id: props.nodes[0].id,
                    type: "position",
                    position: { x: 318, y: 404 },
                  },
                ]),
            }),
            props.children,
          ),
    useReactFlow: () => controller,
    useViewport: () => viewport,
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
    ViewportPortal: ({ children }: { children: ReactNode }) => children,
  };
});

const projectEvents = new ProjectSync();
const workspaceId = "real-canvas-tabs";
const records = [
  { kind: "board", id: "board-traffic", name: "Трафик" },
  { kind: "board", id: "board-sales", name: "Продажи" },
  { kind: "presentation", id: "slides-plan", name: "План квартала" },
  { kind: "presentation", id: "slides-results", name: "Итоги квартала" },
] as const;

function documentFixture(entry: (typeof records)[number]): Board {
  const { id, kind, name } = entry;
  const slideId = id + "-slide";
  return {
    id,
    name,
    updatedAt: "2026-12-07T07:00:00.000Z",
    revision: 1,
    document: {
      schemaVersion: 1,
      kind,
      ...(kind === "presentation" && {
        slides: [{ id: slideId, title: name + " — первый слайд" }],
      }),
      nodes: [
        {
          id: id + "-note",
          ...(kind === "presentation" && { slideId }),
          type: "artifact",
          position: { x: 45, y: 55 },
          data: { kind: "note", title: name, text: "Содержание " + name },
        },
      ],
      edges: [],
    },
  };
}

const tabSelector = '.workspace-tabs [role="tab"]';

function named(
  root: ParentNode,
  selector: string,
  name: string,
): HTMLButtonElement {
  const item = [...root.querySelectorAll<HTMLButtonElement>(selector)].find(
    (element) =>
      !element.closest("[hidden], [inert]") &&
      (element.getAttribute("aria-label") ?? element.textContent?.trim()) ===
        name,
  );
  expect(item, `missing ${selector} named "${name}"`).toBeDefined();
  return item!;
}

async function click(element: HTMLElement) {
  await act(async () => element.click());
}

async function openMenu(trigger: HTMLElement) {
  await act(async () => {
    trigger.focus();
    trigger.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

async function dragTab(source: HTMLElement, target: HTMLElement) {
  const data = new Map<string, string>();
  const dataTransfer = {
    get types() {
      return [...data.keys()];
    },
    getData: (type: string) => data.get(type) ?? "",
    setData: (type: string, value: string) => {
      data.set(type, value);
    },
  };
  await act(async () => {
    for (const [type, element] of [
      ["dragstart", source],
      ["dragover", target],
      ["drop", target],
    ] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      element.dispatchEvent(event);
    }
  });
}

it.each([
  {
    kind: "board" as const,
    paneMode: "split",
  },
  {
    kind: "presentation" as const,
    paneMode: "sql-presentation",
  },
])(
  "navigates independent $kind documents and keeps recovered drafts accessible",
  async ({ kind, paneMode }) => {
    const library = new Map(
      records.map((entry) => [entry.id as string, documentFixture(entry)]),
    );
    const [first, second] = records.filter((entry) => entry.kind === kind);
    const deleted: string[] = [];
    let rejectDocumentSaves = false;
    let conflictOnSave = false;
    let rejectCopy = false;
    const copyId = `${second.id}-recovered-copy`;
    let pendingRead: Promise<void> | undefined;
    let pendingWrite: Promise<void> | undefined;
    const summaries = (target: BoardKind) =>
      [...library.values()]
        .filter((entry) => entry.document.kind === target)
        .map(({ document, ...summary }) => ({
          ...summary,
          kind: document.kind,
        }));

    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("innerWidth", 1600);
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
      if (url === "/api/session")
        return Response.json({ workspaceId, csrfToken: "test-canvas-token" });
      if (url === "/api/boards" && options.method === "POST") {
        if (rejectCopy)
          return Response.json({ error: "Запись временно недоступна" }, { status: 503 });
        const { name, document } = JSON.parse(options.body as string);
        const copy = { ...documentFixture(second), id: copyId, name, document };
        library.set(copyId, copy);
        return Response.json(copy, { status: 201 });
      }
      if (url === "/api/boards") return Response.json(summaries("board"));
      if (url === "/api/boards?kind=presentation")
        return Response.json(summaries("presentation"));
      const id = /^\/api\/boards\/([^/?]+)$/.exec(url)?.[1];
      if (!id) return Response.json([]);
      if (id === second.id && !options.method && pendingRead) await pendingRead;
      const entry = library.get(id);
      if (!entry)
        return Response.json({ error: "Unknown board" }, { status: 404 });
      if (options.method === "DELETE") {
        deleted.push(id);
        library.delete(id);
        return new Response(null, { status: 204 });
      }
      if (options.method === "PATCH") {
        const patch = JSON.parse(options.body as string);
        if (patch.name) {
          entry.name = patch.name;
        }
        if (patch.document) {
          if (pendingWrite) await pendingWrite;
          if (conflictOnSave) return Response.json({ error: "Revision conflict" }, { status: 409 });
          if (rejectDocumentSaves)
            return Response.json(
              { error: "Запись временно недоступна" },
              { status: 503 },
            );
          entry.document = patch.document;
        }
        entry.revision++;
      }
      return Response.json(entry);
    });
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    localStorage.setItem("miracle.autosave.boards", "manual");
    localStorage.setItem(
      `miracle:view:${workspaceId}`,
      JSON.stringify({ paneMode, explorer: "queries", focusedPane: kind }),
    );
    localStorage.setItem(`miracle:selected-${kind}:${workspaceId}`, second.id);
    const host = document.createElement("div");
    document.body.append(host);
    let root = createRoot(host);
    const tab = (name: string) => named(host, tabSelector, name);
    const column = (name: string) =>
      tab(name).closest<HTMLElement>(".pane-host")!;
    const visibleColumns = () => [
      ...host.querySelectorAll<HTMLElement>(".pane-host:not([inert])"),
    ];
    const canvas = (id: string) =>
      [
        ...host.querySelectorAll<HTMLElement>(
          `[data-flow-nodes~="${id}-note"]`,
        ),
      ].find((element) => !element.closest("[hidden], [inert]"));
    const selectFromLibrary = async (
      position: ParentNode,
      name: string,
      append = false,
    ) => {
      const current = position.querySelector<HTMLElement>(".board-workspace:not([hidden])");
      if (current) await act(async () => { current.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
      const entry = records.find(entry => entry.name === name)!;
      const item = host.querySelector<HTMLElement>(`[data-explorer-document="${entry.id}"]`)!;
      await act(async () => { item.dispatchEvent(new MouseEvent("click", {
        bubbles: true, altKey: append,
      })); });
    };

    try {
      await act(async () => root.render(createElement(App)));
      await act(() => vi.dynamicImportSettled());
      expect(canvas(second.id)).toBeDefined();
      await selectFromLibrary(column(second.name), first.name);
      const read = Promise.withResolvers<void>();
      pendingRead = read.promise;
      await selectFromLibrary(column(first.name), second.name);
      expect(canvas(first.id)).toBeDefined();
      expect(
        [...host.querySelectorAll(tabSelector)].map((item) =>
          item.textContent?.trim(),
        ),
      ).not.toContain(second.name);
      await act(async () => {
        read.resolve();
      });
      pendingRead = undefined;
      await vi.waitFor(() =>
        expect(
          [...host.querySelectorAll(tabSelector)].map((item) =>
            item.textContent?.trim(),
          ),
        ).not.toContain(first.name),
      );
      await selectFromLibrary(
        column(second.name),
        first.name,
        true,
      );
      await click(tab(second.name));
      expect(column(first.name)).toBe(column(second.name));
      expect(tab(second.name).getAttribute("aria-selected")).toBe("true");
      expect(canvas(second.id)).toBeDefined();
      expect(canvas(first.id)).toBeUndefined();
      expect(host.querySelector(".board-workspace .workspace-tabs")).toBeNull();
      const names = [...host.querySelectorAll(tabSelector)].map((item) =>
        item.textContent?.trim(),
      );
      expect(names).not.toContain(kind === "board" ? "Доска" : "Презентация");
      expect(names.filter((name) => name === first.name)).toHaveLength(1);
      expect(names.filter((name) => name === second.name)).toHaveLength(1);

      await click(tab(first.name));
      expect(canvas(first.id)).toBeDefined();
      const saveDot = (name: string) => tab(name).parentElement!.querySelector<HTMLButtonElement>(".board-tab-save");
      expect(saveDot(first.name)).toBeNull();
      await click(column(first.name).querySelector<HTMLElement>(`[data-move-node="${first.id}-note"]`)!);
      expect(saveDot(first.name)?.dataset.saveState).toBe("dirty");
      expect(saveDot(first.name)?.getAttribute("aria-label")).toBe(
        `Сохранить ${kind === "board" ? "доску" : "презентацию"} «${first.name}»`,
      );
      await click(tab(second.name));
      expect(saveDot(first.name)?.dataset.saveState).toBe("dirty");
      expect(saveDot(second.name)).toBeNull();
      conflictOnSave = true;
      await click(saveDot(first.name)!);
      expect(saveDot(first.name)?.dataset.saveState).toBe("conflict");
      expect(saveDot(first.name)?.disabled).toBe(true);
      expect(saveDot(second.name)).toBeNull();
      conflictOnSave = false;
      await click(tab(first.name));
      await click(named(column(first.name), "button", "Загрузить серверную"));
      expect(saveDot(first.name)).toBeNull();
      await click(column(first.name).querySelector<HTMLElement>(`[data-move-node="${first.id}-note"]`)!);
      await click(tab(second.name));
      const ack = Promise.withResolvers<void>();
      pendingWrite = ack.promise;
      await click(saveDot(first.name)!);
      expect(saveDot(first.name)?.dataset.saveState).toBe("saving");
      expect(saveDot(first.name)?.disabled).toBe(true);
      expect(tab(second.name).getAttribute("aria-selected")).toBe("true");
      await act(async () => ack.resolve());
      pendingWrite = undefined;
      expect(saveDot(first.name)).toBeNull();
      expect(library.get(first.id)!.document.nodes[0].position).toEqual({ x: 318, y: 404 });
      await click(tab(second.name));
      const beforeDrag = canvas(second.id);
      const original = column(second.name);
      const target = visibleColumns().find((item) => item !== original);
      expect(target, "a second physical drop target").toBeDefined();
      await dragTab(tab(second.name), target!);
      expect(column(second.name)).not.toBe(column(first.name));
      expect(canvas(first.id)?.closest(".pane-host")).toBe(column(first.name));
      expect(canvas(second.id)?.closest(".pane-host")).toBe(
        column(second.name),
      );
      expect(canvas(second.id)).toBe(beforeDrag);

      const splitOrder = [first, second].map((entry) =>
        visibleColumns().indexOf(column(entry.name)),
      );
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      for (const [index, entry] of [first, second].entries()) {
        expect(visibleColumns().indexOf(column(entry.name))).toBe(
          splitOrder[index],
        );
        expect(tab(entry.name).getAttribute("aria-selected")).toBe("true");
        expect(canvas(entry.id)?.closest(".pane-host")).toBe(
          column(entry.name),
        );
      }

      const position = () => library.get(second.id)!.document.nodes[0].position;
      const previousPosition = { ...position() };
      await click(
        column(second.name).querySelector<HTMLElement>(
          `[data-move-node="${second.id}-note"]`,
        )!,
      );
      // The server still has the old position: the autosave interval hasn't elapsed.
      expect(position()).toEqual(previousPosition);
      rejectDocumentSaves = true;
      await click(
        named(column(second.name), "button", `Закрыть вкладку ${second.name}`),
      );
      expect(tab(second.name)).toBeDefined();
      expect(position()).toEqual(previousPosition);
      expect(host.textContent).toContain("Не удалось сохранить");
      rejectDocumentSaves = false;
      await click(
        named(column(second.name), "button", `Закрыть вкладку ${second.name}`),
      );
      expect(
        [...host.querySelectorAll(tabSelector)].some(
          (item) => item.textContent?.trim() === second.name,
        ),
      ).toBe(false);
      expect(position()).toEqual({ x: 318, y: 404 });
      expect(canvas(first.id)).toBeDefined();
      expect(deleted).toEqual([]);
      await selectFromLibrary(column(first.name), second.name, true);
      expect(canvas(second.id)).toBeDefined();

      const renamed = second.name + " — новая редакция";
      // Renames from the project explorer reach open canvases via the project stream.
      const entry = library.get(second.id)!;
      entry.name = renamed;
      entry.revision++;
      await act(async () => projectEvents.emit({
        id: 1, type: "board.updated", entityId: second.id, data: structuredClone(entry),
      }));
      expect(tab(renamed).getAttribute("aria-selected")).toBe("true");
      expect(tab(first.name)).toBeDefined();
      expect(canvas(second.id)).toBeDefined();

      // Closing every background document removes the empty canvas from the column.
      await openMenu(named(host, "button", "Вид и раскладка"));
      await click(named(document, '[role="menuitem"]', "Открыть чат в колонке"));
      await dragTab(tab("Чат с агентом"), column(renamed));
      expect(tab(renamed).getAttribute("aria-selected")).toBe("false");
      const peers = visibleColumns()
        .map((element) => element.dataset.pane)
        .filter((pane) => pane !== "chat");
      await click(
        named(column(renamed), "button", `Закрыть вкладку ${renamed}`),
      );
      await click(
        named(column(first.name), "button", `Закрыть вкладку ${first.name}`),
      );
      await openMenu(named(host, "button", "Действия колонки: Чат с агентом"));
      await click(named(document, '[role="menuitem"]', "Скрыть колонку"));
      expect(visibleColumns().map((element) => element.dataset.pane)).toEqual(
        peers,
      );
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      expect(visibleColumns().map((element) => element.dataset.pane)).toEqual(
        peers,
      );
      for (const name of [renamed, first.name])
        expect(
          [...host.querySelectorAll(tabSelector)].map(
            (item) => item.textContent,
          ),
        ).not.toContain(name);

      // On startup the saved tab points to a deleted document with local edits.
      await act(async () => root.unmount());
      const missing = library.get(second.id)!;
      const draft = structuredClone(missing.document);
      draft.nodes[0].position = { x: 602, y: 170 };
      library.delete(second.id);
      const draftKey = `miracle:board-draft:${workspaceId}:${second.id}`;
      localStorage.setItem(draftKey, JSON.stringify({
        baseRevision: missing.revision,
        document: draft,
      }));
      localStorage.setItem(`miracle:canvas-tabs:${workspaceId}`, JSON.stringify({
        version: 1,
        tabs: [{ id: second.id, name: second.name, kind, slot: kind }],
        selected: { board: null, presentation: null, [kind]: second.id },
        library: {},
      }));
      localStorage.setItem(`miracle:view:${workspaceId}`, JSON.stringify({
        paneMode, explorer: "queries", focusedPane: kind,
      }));
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      expect(canvas(second.id)).toBeDefined();
      const recoveredName = [...host.querySelectorAll(tabSelector)].find(
        (item) => item.getAttribute("aria-selected") === "true" &&
          item.parentElement?.querySelector(".board-tab-save"),
      )?.textContent?.trim();
      expect(recoveredName).toBeTruthy();

      await selectFromLibrary(column(recoveredName!), first.name);
      expect(tab(first.name).getAttribute("aria-selected")).toBe("true");
      expect(tab(recoveredName!).getAttribute("aria-selected")).toBe("false");
      expect(tab(recoveredName!).parentElement?.querySelector('[data-save-state="recovery"]'))
        .toBeTruthy();
      expect(localStorage.getItem(draftKey)).toContain("602");
      await click(tab(recoveredName!));
      expect(canvas(second.id)).toBeDefined();
      await click(tab(first.name));

      const closeRecovered = () =>
        click(named(column(recoveredName!), "button", `Закрыть вкладку ${recoveredName}`));
      await closeRecovered();
      const copyDialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
      await click(named(copyDialog(), "button", "Отмена"));
      expect(tab(recoveredName!)).toBeDefined();

      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      expect(tab(first.name).getAttribute("aria-selected")).toBe("true");
      expect(tab(recoveredName!).getAttribute("aria-selected")).toBe("false");

      await closeRecovered();
      rejectCopy = true;
      await click(named(copyDialog(), "button", "Сохранить"));
      expect(copyDialog()).toBeTruthy();
      expect(localStorage.getItem(draftKey)).toContain("602");
      expect(library.has(copyId)).toBe(false);
      rejectCopy = false;
      await click(named(copyDialog(), "button", "Сохранить"));
      expect(library.get(copyId)?.document.nodes[0].position).toEqual({ x: 602, y: 170 });
      expect(tab(library.get(copyId)!.name).getAttribute("aria-selected")).toBe("true");
      expect(library.has(second.id)).toBe(false);
      expect([...host.querySelectorAll(tabSelector)].map((item) => item.textContent))
        .not.toContain(recoveredName);
      await act(async () => root.unmount());
      root = createRoot(host);
      await act(async () => root.render(createElement(App)));
      expect(tab(library.get(copyId)!.name).getAttribute("aria-selected")).toBe("true");
      expect([...host.querySelectorAll(tabSelector)].map((item) => item.textContent))
        .not.toContain(recoveredName);
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
