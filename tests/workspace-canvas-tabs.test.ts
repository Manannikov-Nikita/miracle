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
    records.filter(entry => entry.kind === "board").map(entry => createElement("button", {
      key: entry.id, "data-explorer-board": entry.id,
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
    ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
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
    openLabel: "Открыть доску",
    actionsLabel: "Действия с доской",
    renameLabel: "Переименовать доску",
  },
  {
    kind: "presentation" as const,
    paneMode: "sql-presentation",
    openLabel: "Открыть презентацию",
    actionsLabel: "Действия с презентацией",
    renameLabel: "Переименовать презентацию",
  },
])(
  "moves independent $kind documents by their real title and keeps their content by ID",
  async ({ kind, paneMode, openLabel, actionsLabel, renameLabel }) => {
    const library = new Map(
      records.map((entry) => [entry.id as string, documentFixture(entry)]),
    );
    const [first, second] = records.filter((entry) => entry.kind === kind);
    const changed: { id: string; name: string }[] = [];
    const deleted: string[] = [];
    let rejectDocumentSaves = false;
    let conflictOnSave = false;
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
          changed.push({ id, name: patch.name });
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
      JSON.stringify({ paneMode, explorer: kind === "board" ? "queries" : null, focusedPane: kind }),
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
      action: "click" | "Alt+click" | "Alt+Enter" = "click",
    ) => {
      if (kind === "board") {
        const current = position.querySelector<HTMLElement>('.board-workspace:not([hidden])');
        if (current) await act(async () => { current.dispatchEvent(new Event("pointerdown", { bubbles: true })); });
        const board = records.find(entry => entry.name === name)!;
        const item = host.querySelector<HTMLElement>(`[data-explorer-board="${board.id}"]`)!;
        await act(async () => { item.dispatchEvent(new MouseEvent("click", {
          bubbles: true, altKey: action === "Alt+click",
        })); });
        return;
      }
      await openMenu(named(position, "button", openLabel));
      const item = named(document, '[role="menuitem"]', name);
      if (action === "click") return click(item);
      await act(async () => {
        const options = { altKey: true, bubbles: true, cancelable: true };
        if (action === "Alt+Enter") {
          item.focus();
          item.dispatchEvent(
            new KeyboardEvent("keydown", { ...options, key: "Enter" }),
          );
          item.dispatchEvent(
            new KeyboardEvent("keyup", { key: "Alt", bubbles: true }),
          );
        } else
          item.dispatchEvent(
            new MouseEvent("click", { ...options, detail: 1 }),
          );
      });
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
        kind === "board" ? "Alt+click" : "Alt+Enter",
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
      if (kind === "board") {
        const saveDot = (name: string) => tab(name).parentElement!.querySelector<HTMLButtonElement>(".board-tab-save");
        expect(saveDot(first.name)).toBeNull();
        await click(column(first.name).querySelector<HTMLElement>(`[data-move-node="${first.id}-note"]`)!);
        expect(saveDot(first.name)?.dataset.saveState).toBe("dirty");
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
      }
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
      await selectFromLibrary(column(first.name), second.name, "Alt+click");
      expect(canvas(second.id)).toBeDefined();

      const renamed = second.name + " — новая редакция";
      if (kind === "board") {
        // Renames from the project explorer reach open boards via the project stream.
        const entry = library.get(second.id)!;
        entry.name = renamed;
        entry.revision++;
        await act(async () => projectEvents.emit({
          id: 1, type: "board.updated", entityId: second.id, data: structuredClone(entry),
        }));
      } else {
        await openMenu(named(column(second.name), "button", actionsLabel));
        await click(named(document, '[role="menuitem"]', renameLabel));
        const form = document.querySelector<HTMLFormElement>(
          '[role="dialog"] form',
        )!;
        const input = form.querySelector<HTMLInputElement>("input")!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          )!.set!.call(input, renamed);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await click(
          form.querySelector<HTMLButtonElement>('button[type="submit"]')!,
        );
        expect(changed).toEqual([{ id: second.id, name: renamed }]);
      }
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
    } finally {
      await act(async () => root.unmount());
      host.remove();
      vi.unstubAllGlobals();
    }
  },
);
