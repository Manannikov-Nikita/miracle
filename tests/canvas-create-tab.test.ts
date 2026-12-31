// @vitest-environment jsdom
import { act, createElement, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { readCanvasTabs, saveCanvasTabs } from "../src/client/canvas-tabs";
import type { CanvasWorkspace } from "../src/client/canvas-workspace";
import { WorkspaceCanvasTab } from "../src/client/components/WorkspaceFileTab";
import { useCanvasTabs } from "../src/client/useCanvasTabs";
import {
  orderedPanes,
  paneColumns,
  panesInTabGroup,
  placePaneTab,
  viewWithColumns,
  type PaneView,
} from "../src/client/workspace-panes";
import { emptyPresentationDocument } from "../src/shared/presentation";
import type { Board, BoardKind } from "../src/shared/types";
vi.mock("../src/client/api", () => ({ api: vi.fn() }));
vi.mock("../src/client/board/PresentationTemplatePreview", () => ({ default: () => null }));

const original: PaneView = {
  mode: "secondary-board",
  reversed: true,
  focusedPane: "board",
  tabGroups: [
    ["sql", "board"],
    ["secondary", "chat"],
  ],
};
const oldTab = {
  id: "original",
  name: "Открытая доска",
  kind: "board",
  slot: "board",
} as const;
let host: HTMLDivElement, root: Root;
let canvases: ReturnType<typeof useCanvasTabs>, view: PaneView;
let navigate: (next: PaneView) => void;

function Workspace({ workspace }: { workspace: string }) {
  const [layout, setLayout] = useState(original);
  view = layout;
  navigate = setLayout;
  canvases = useCanvasTabs(workspace, layout, setLayout, (_column, select) => select());
  return canvases.createDialog;
}
async function render(workspace = "first") {
  await act(async () => root.render(createElement(Workspace, { workspace })));
}
function submit() {
  document
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveCanvasTabs("first", {
    tabs: [oldTab],
    selected: { board: oldTab.id, presentation: null },
    library: {},
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.mocked(api).mockReset();
});

it("closes only the background namesake when the canvas provider reloads independently of the tabs", async () => {
  // Vite can refresh the canvas module while the tab strip still uses its previous import.
  const { CanvasWorkspaceProvider } = await vi.importActual<typeof import("../src/client/canvas-workspace")>(
    "../src/client/canvas-workspace.tsx?updated",
  );
  const registry = createRef<CanvasWorkspace>();
  const first = { ...oldTab, name: "Новая доска" };
  const second = { ...first, id: "second" };
  saveCanvasTabs("namesakes", {
    tabs: [first, second], selected: { board: second.id, presentation: null }, library: {},
  });
  const onError = vi.fn();
  function Tabs() {
    const [layout, setLayout] = useState(original);
    const documents = useCanvasTabs("namesakes", layout, setLayout, (_, select) => select());
    return createElement(CanvasWorkspaceProvider, {
      workspaceId: "namesakes", documentTabs: true, registryRef: registry,
      onOpen() {}, onTransferOpen() {}, onNotify() {},
      children: documents.layout.tabs.map(tab => createElement(WorkspaceCanvasTab, {
        key: tab.id, path: tab.name, name: tab.name, boardId: tab.id, canvasKind: tab.kind,
        active: documents.layout.selected.board === tab.id, onError,
        onClose: () => documents.close(tab.id), onSelect() {}, onDragStart() {},
      })),
    });
  }
  await act(async () => root.render(createElement(Tabs)));
  const flush = vi.fn<(id: string) => Promise<void>>().mockResolvedValue(undefined);
  await act(async () => {
    for (const tab of [first, second]) registry.current!.register("board", {
      destination: () => ({ kind: "board", boardId: tab.id }),
      flush: () => flush(tab.id),
      containsPoint: () => false, screenToCanvas: point => point,
      async insertResult() {}, async insertFragment() {},
    }, tab.id);
  });
  const buttons = host.querySelectorAll<HTMLButtonElement>('[aria-label="Закрыть вкладку Новая доска"]');
  expect(buttons).toHaveLength(2);
  await act(async () => buttons[0].click());
  expect(onError).not.toHaveBeenCalled();
  expect(flush).toHaveBeenCalledExactlyOnceWith(first.id);
  expect(readCanvasTabs("namesakes")).toMatchObject({ tabs: [second], selected: { board: second.id } });
  expect(host.querySelectorAll("[data-close-tab]")).toHaveLength(1);
  expect(host.querySelector('[role=tab]')?.getAttribute("aria-selected")).toBe("true");
});

it("keeps the third and fourth canvas slots independent of the two document kinds", async () => {
  await act(async () => navigate(viewWithColumns([["sql", "secondary"], ["tertiary", "quaternary"]], "sql")));
  await act(async () => canvases.openCreated(oldTab, "board", "sql"));
  await act(async () => canvases.openCreated({ id: "two", name: "Two" }, "board", "secondary"));
  await act(async () => canvases.openCreated({ id: "three", name: "Three" }, "presentation", "tertiary"));
  canvases.setCatalog("board", [{ id: "four", name: "Four", revision: 1, updatedAt: "" }]);
  await act(async () => canvases.openInColumn("board", "four", 3));
  expect(paneColumns(view)).toEqual([["board", "presentation"], ["canvas3", "canvas4"]]);
  expect(panesInTabGroup(view, "canvas3")).toEqual(["tertiary", "canvas3"]);
  expect(panesInTabGroup(view, "canvas4")).toEqual(["quaternary", "canvas4"]);
  expect(canvases.layout.selected).toEqual({ board: oldTab.id, presentation: "two", canvas3: "three", canvas4: "four" });
  expect(canvases.activeKind("presentation")).toBe("board");
  expect(canvases.activeKind("canvas3")).toBe("presentation");
  expect(readCanvasTabs("first")).toEqual(canvases.layout);
  expect(view.focusedPane).toBe("canvas4");
  await act(async () => canvases.close("three"));
  expect(paneColumns(view)).toEqual([["board", "presentation"], ["tertiary", "canvas4"]]);
  expect(view.focusedPane).toBe("canvas4");
});

it("splits a stack of boards vertically and horizontally without moving the other documents", async () => {
  const docs = [oldTab, ...["two", "three", "four"].map(id => ({ ...oldTab, id }))];
  saveCanvasTabs("stack", { tabs: docs, selected: { board: oldTab.id, presentation: null }, library: {} });
  await render("stack");
  await act(async () => navigate({ mode: "board", focusedPane: "board" }));
  await act(async () => canvases.drop("board", "board", "bottom", docs[1]));
  expect(paneColumns(view)).toEqual([["board", "presentation"]]);
  await act(async () => canvases.drop("board", "presentation", "right", docs[2]));
  expect(paneColumns(view)).toEqual([["board", "presentation"], ["canvas3"]]);
  await act(async () => canvases.drop("board", "canvas3", "top", docs[3]));
  expect(paneColumns(view)).toEqual([["board", "presentation"], ["canvas4", "canvas3"]]);
  expect(canvases.layout.selected).toEqual({ board: oldTab.id, presentation: "two", canvas3: "three", canvas4: "four" });
  const full = view;
  await act(async () => canvases.drop("board", "canvas3", "bottom", oldTab));
  expect(view).toEqual(full);
  expect(readCanvasTabs("stack")).toEqual(canvases.layout);
  await act(async () => canvases.dropSlot("canvas3", "canvas4"));
  expect(paneColumns(view)).toEqual([["board", "presentation"], ["canvas4"]]);
  expect(canvases.layout.tabs.filter(tab => tab.slot === "canvas4").map(tab => tab.id)).toEqual(["three", "four"]);
  expect(canvases.layout.selected.canvas4).toBe("three");
});

it("keeps a pending open in the fourth pane when an earlier pane closes", async () => {
  await act(async () => navigate(viewWithColumns([["sql", "secondary"], ["tertiary", "quaternary"]], "sql")));
  const ready = Promise.withResolvers<void>();
  const opening = canvases.openInColumn("board", oldTab.id, 3, undefined, () => ready.promise);
  await act(async () => navigate(viewWithColumns([["secondary"], ["tertiary", "quaternary"]], "secondary")));
  await act(async () => {
    ready.resolve();
    await opening;
  });
  expect(paneColumns(view)).toEqual([["secondary"], ["tertiary", "board"]]);
  expect(panesInTabGroup(view, "board")).toEqual(["quaternary", "board"]);
});

it("applies legacy presets to canvases hosted in the additional slots", async () => {
  const board = { ...oldTab, slot: "canvas3" } as const;
  const deck = { ...oldTab, slot: "canvas4", kind: "presentation", id: "slides" } as const;
  saveCanvasTabs("extra", {
    tabs: [board, deck],
    selected: { board: null, presentation: null, canvas3: board.id, canvas4: deck.id }, library: {},
  });
  await render("extra");
  await act(async () => canvases.preset("board-presentation"));
  expect(paneColumns(view)).toEqual([["canvas3"], ["canvas4"]]);
  expect(canvases.visibleMode).toBe("board-presentation");
  await act(async () => canvases.preset("split", true, "tertiary"));
  expect(paneColumns(view)).toEqual([["tertiary"], ["canvas3"]]);
  expect(canvases.visibleMode).toBe("split");
  expect(canvases.layout.tabs).toEqual([board, deck]);
});

it("does not accept canvas slot names as persisted document kinds", () => {
  localStorage.setItem("miracle:canvas-tabs:bad", JSON.stringify({
    version: 1, tabs: [{ ...oldTab, kind: "canvas3", slot: "canvas4" }], library: { canvas3: "canvas4" },
  }));
  expect(readCanvasTabs("bad")).toEqual({ tabs: [], selected: { board: null, presentation: null }, library: {} });
});

it.each<BoardKind>(["board", "presentation"])(
  "creates one %s in the clicked group after its active tab changes",
  async (kind) => {
    await act(async () => canvases.create(kind, "secondary"));
    expect(view).toEqual(original);
    let finish!: (board: Board) => void;
    vi.mocked(api).mockImplementation(
      () =>
        new Promise<Board>((resolve) => {
          finish = resolve;
        }),
    );
    await act(async () => {
      submit();
      submit();
    });
    expect(api).toHaveBeenCalledTimes(1);
    await act(async () => navigate(placePaneTab(view, "chat", "secondary")));
    const created: Board = {
      id: "new",
      name: "Новый документ",
      revision: 1,
      updatedAt: "now",
      document:
        kind === "presentation"
          ? emptyPresentationDocument()
          : { schemaVersion: 1, nodes: [], edges: [] },
    };
    await act(async () => finish(created));
    expect(orderedPanes(view)).toEqual(["board", "presentation"]);
    expect(panesInTabGroup(view, "board")).toEqual(["sql", "board"]);
    expect(panesInTabGroup(view, "presentation")).toEqual([
      "secondary",
      "chat",
      "presentation",
    ]);
    expect(canvases.layout.tabs).toEqual([
      oldTab,
      { id: "new", name: "Новый документ", kind, slot: "presentation" },
    ]);
    expect(canvases.layout.selected).toEqual({
      board: "original",
      presentation: "new",
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  },
);

it("creates a regular deck from a saved template and reuses the same copy on retry", async () => {
  const template: Board = {
    id: "sample", name: "Отчёт", revision: 1, updatedAt: "now",
    document: { ...emptyPresentationDocument(), isTemplate: true },
  };
  template.document.slides![0].speakerNotes = "Обсудить динамику";
  await act(async () => canvases.create("presentation", "board"));
  vi.mocked(api)
    .mockResolvedValueOnce([
      { id: "regular", name: "Доклад", kind: "presentation" },
      { id: template.id, name: template.name, kind: "presentation", isTemplate: true },
    ])
    .mockResolvedValueOnce(template)
    .mockRejectedValueOnce(new Error("Ответ потерян"))
    .mockImplementationOnce(async (_path, options) => ({
      ...template, id: "copy", document: JSON.parse(String(options?.body)).document,
    }));
  const mode = [...document.querySelectorAll("button")].find(button => button.textContent === "Из шаблона")!;
  await act(async () => mode.click());
  expect(api).toHaveBeenCalledWith("/api/boards/sample", expect.anything());
  expect(document.querySelector('[aria-label="Шаблон"]')?.textContent).toBe("Отчёт");
  await act(async () => submit());
  const payload = JSON.parse(String(vi.mocked(api).mock.calls.at(-1)![1]?.body));
  expect(payload.document.isTemplate).toBeUndefined();
  expect(payload.document.slides[0].id).not.toBe(template.document.slides![0].id);
  expect(payload.document.slides[0].speakerNotes).toBe("Обсудить динамику");
  await act(async () => submit());
  expect(JSON.parse(String(vi.mocked(api).mock.calls.at(-1)![1]?.body))).toEqual(payload);
  expect(canvases.layout.tabs.map(tab => tab.id)).toEqual([oldTab.id, "copy"]);
  expect(template.document.isTemplate).toBe(true);
});

it("does not submit a blank deck when the requested template is unavailable", async () => {
  await act(async () => canvases.create("presentation", "board"));
  vi.mocked(api).mockResolvedValueOnce([]);
  const mode = [...document.querySelectorAll("button")].find(button => button.textContent === "Из шаблона")!;
  await act(async () => mode.click());
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("пока нет шаблонов");
  expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await act(async () => submit());
  expect(api).toHaveBeenCalledTimes(1);
});

it("replays a failed creation with the same mutation and ignores its late success after switching projects", async () => {
  await act(async () => canvases.create("presentation", "board"));
  let finish!: (board: Board) => void;
  vi.mocked(api)
    .mockRejectedValueOnce(new Error("Ответ потерян"))
    .mockImplementationOnce(
      () =>
        new Promise<Board>((resolve) => {
          finish = resolve;
        }),
    );
  await act(async () => submit());
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  await act(async () => submit());
  const bodies = vi
    .mocked(api)
    .mock.calls.map(([, options]) => JSON.parse(String(options?.body)));
  expect(bodies).toHaveLength(2);
  expect(bodies[0].kind).toBe("presentation");
  expect(bodies[0].mutationId).toBeTruthy();
  // The server creates the first slide using the workspace's default grid.
  expect(bodies[0]).not.toHaveProperty("document");
  expect(bodies[1]).toEqual(bodies[0]);
  await render("second");
  await act(async () =>
    finish({
      id: "old-project",
      name: "Old",
      document: emptyPresentationDocument(),
      revision: 1,
      updatedAt: "now",
    }),
  );
  expect(canvases.layout.tabs).toEqual([]);
  expect(view).toEqual(original);
});

it("keeps all documents in a neighboring column that already groups both canvas slots", async () => {
  const deck = {
    id: "slides",
    name: "План",
    kind: "presentation",
    slot: "presentation",
  } as const;
  saveCanvasTabs("grouped", {
    tabs: [oldTab, deck],
    selected: { board: oldTab.id, presentation: deck.id },
    library: {},
  });
  await render("grouped");
  await act(async () =>
    navigate({
      mode: "sql-presentation",
      focusedPane: "sql",
      tabGroups: [["board", "presentation"]],
    }),
  );
  await act(async () => canvases.create("board", "sql"));
  vi.mocked(api).mockResolvedValue({
    id: "created",
    name: "Новая доска",
    revision: 1,
    updatedAt: "now",
    document: { schemaVersion: 1, nodes: [], edges: [] },
  });
  await act(async () => submit());
  expect(orderedPanes(view)).toEqual(["board", "presentation"]);
  expect(panesInTabGroup(view, "board")).toEqual(["sql", "board"]);
  expect(
    canvases.layout.tabs
      .filter((tab) => tab.slot === "presentation")
      .map((tab) => tab.id),
  ).toEqual([oldTab.id, deck.id]);
  expect(canvases.layout.selected).toEqual({
    board: "created",
    presentation: deck.id,
  });
});

it("reuses a document in the clicked physical column while retaining both neighboring canvas groups", async () => {
  const peer = {
    id: "peer",
    name: "План",
    slot: "presentation",
    kind: "presentation",
  } as const;
  const other = { ...oldTab, id: "other", name: "Эскиз" };
  saveCanvasTabs("grouped", {
    tabs: [oldTab, other, peer],
    selected: { board: oldTab.id, presentation: peer.id },
    library: {},
  });
  await render("grouped");
  await act(async () =>
    navigate({
      mode: "sql-presentation",
      reversed: true,
      focusedPane: "sql",
      tabGroups: [["board", "presentation"]],
    }),
  );
  await act(async () => canvases.openInColumn("board", oldTab.id, 1));
  expect(api).not.toHaveBeenCalled();
  expect(orderedPanes(view)).toEqual(["presentation", "board"]);
  expect(panesInTabGroup(view, "board")).toEqual(["sql", "board"]);
  expect(canvases.layout.tabs).toEqual([
    oldTab,
    { ...other, slot: "presentation" },
    peer,
  ]);
  expect(canvases.layout.selected).toEqual({
    board: oldTab.id,
    presentation: peer.id,
  });
  expect(readCanvasTabs("grouped")).toEqual(canvases.layout);
});

it("keeps the target focused when a moved document leaves its old column on another tab", async () => {
  await act(async () => canvases.openInColumn("board", oldTab.id, 1));
  expect(orderedPanes(view)).toEqual(["sql", "presentation"]);
  expect(view.focusedPane).toBe("presentation");
  expect(canvases.layout.tabs).toEqual([{ ...oldTab, slot: "presentation" }]);
  expect(panesInTabGroup(view, "presentation")).toEqual([
    "secondary",
    "chat",
    "presentation",
  ]);
});

it("removes a replaced canvas tab after the target column activates a different document type", async () => {
  await act(async () => {
    navigate(placePaneTab(view, "sql", "board"));
    canvases.close(oldTab.id);
  });
  expect(orderedPanes(view)).toEqual(["sql", "secondary"]);
  expect(view.focusedPane).toBe("sql");
  expect(panesInTabGroup(view, "sql")).toEqual(["sql"]);
  expect(readCanvasTabs("first").tabs).toEqual([]);
  await render("other");
  await render();
  canvases.changed(
    { ...oldTab, revision: 1, updatedAt: "" },
    "board",
    "board",
    oldTab.id,
  );
  expect(canvases.layout.tabs).toEqual([]);
});

it("places a fetched document in the remaining column when a split closes during lookup", async () => {
  let resolve!: (docs: unknown[]) => void;
  vi.mocked(api).mockImplementation(
    () =>
      new Promise<unknown[]>((done) => {
        resolve = done;
      }),
  );
  const opening = canvases.openInColumn("presentation", "deck", 1);
  await act(async () =>
    navigate({ mode: "secondary", focusedPane: "secondary" }),
  );
  await act(async () => {
    resolve([{ id: "deck", kind: "presentation", name: "Отчёт" }]);
    await opening;
  });
  expect(orderedPanes(view)).toEqual(["presentation"]);
  expect(panesInTabGroup(view, "presentation")).toEqual([
    "secondary",
    "presentation",
  ]);
  expect(canvases.layout.tabs).toEqual([
    oldTab,
    { id: "deck", kind: "presentation", slot: "presentation", name: "Отчёт" },
  ]);
});

it("leaves the previous document in place when the lookup fails or is superseded", async () => {
  vi.mocked(api).mockResolvedValueOnce([]);
  await expect(
    canvases.openInColumn("presentation", "missing", 0),
  ).rejects.toThrow("доступен");
  const controller = new AbortController();
  let resolve!: (docs: unknown[]) => void;
  vi.mocked(api).mockImplementation(
    () =>
      new Promise<unknown[]>((done) => {
        resolve = done;
      }),
  );
  const opening = canvases.openInColumn(
    "presentation",
    "deck",
    0,
    controller.signal,
  );
  controller.abort();
  resolve([{ id: "deck", name: "Отчёт" }]);
  await expect(opening).rejects.toMatchObject({ name: "AbortError" });
  expect(view).toEqual(original);
  expect(canvases.layout.tabs).toEqual([oldTab]);
});

it("loads a replacement behind the selected canvas and commits its position only when ready", async () => {
  const first = { ...oldTab, id: "first" },
    last = { ...oldTab, id: "last" };
  saveCanvasTabs("replace", {
    tabs: [first, oldTab, last],
    selected: { board: oldTab.id, presentation: null },
    library: {},
  });
  await render("replace");
  const next = {
    id: "new",
    name: "Новая",
    kind: "presentation" as const,
    updatedAt: "",
    revision: 1,
  };
  canvases.setCatalog("presentation", [next]);
  const ready = Promise.withResolvers<void>();
  let opening!: Promise<void>;
  await act(async () => {
    opening = canvases.openInColumn(
      "presentation",
      next.id,
      0,
      undefined,
      () => ready.promise,
      oldTab.id,
    );
  });
  expect(canvases.layout.selected.board).toBe(oldTab.id);
  expect(canvases.layout.tabs.map((tab) => tab.id)).toEqual([
    first.id,
    oldTab.id,
    last.id,
  ]);
  expect(canvases.documentBodies.map((tab) => tab.id)).toContain(next.id);
  expect(readCanvasTabs("replace")).toEqual(canvases.layout);
  await act(async () => {
    ready.resolve();
    await opening;
  });
  expect(canvases.layout.tabs.map((tab) => tab.id)).toEqual([
    first.id,
    next.id,
    last.id,
  ]);
  expect(canvases.layout.selected.board).toBe(next.id);
  expect(canvases.documentBodies).toEqual(canvases.layout.tabs);
  expect(readCanvasTabs("replace")).toEqual(canvases.layout);
});

it("discards a failed or cancelled preparation and leaves the visible document mounted", async () => {
  const next = { id: "new", name: "Новая", updatedAt: "", revision: 1 };
  canvases.setCatalog("board", [next]);
  const controller = new AbortController();
  const ready = Promise.withResolvers<void>();
  let opening!: Promise<void>;
  await act(async () => {
    opening = canvases.openInColumn(
      "board",
      next.id,
      0,
      controller.signal,
      () => ready.promise,
      oldTab.id,
    );
  });
  expect(canvases.documentBodies).toHaveLength(2);
  await act(async () => {
    controller.abort();
    ready.resolve();
    await expect(opening).rejects.toMatchObject({ name: "AbortError" });
    await expect(
      canvases.openInColumn(
        "board",
        next.id,
        0,
        undefined,
        async () => {
          throw Error("load failed");
        },
        oldTab.id,
      ),
    ).rejects.toThrow("load failed");
  });
  expect(canvases.documentBodies).toEqual([oldTab]);
  expect(readCanvasTabs("first").tabs).toEqual([oldTab]);
  expect(view).toEqual(original);
});

it("reuses a document from another canvas group at the exact position of the replaced tab", async () => {
  const first = { ...oldTab, id: "first" },
    last = { ...oldTab, id: "last" };
  const deck = {
    ...oldTab,
    id: "deck",
    kind: "presentation",
    slot: "presentation",
  } as const;
  const sibling = { ...deck, id: "other-deck" };
  saveCanvasTabs("mixed", {
    tabs: [first, oldTab, last, deck, sibling],
    selected: { board: oldTab.id, presentation: sibling.id },
    library: {},
  });
  await render("mixed");
  await act(async () =>
    navigate({
      mode: "split",
      focusedPane: "board",
      tabGroups: [["board", "presentation"]],
    }),
  );
  await act(async () =>
    canvases.openInColumn(
      "presentation",
      deck.id,
      1,
      undefined,
      async () => {},
      oldTab.id,
    ),
  );
  expect(canvases.layout.tabs.map(({ id, slot }) => [id, slot])).toEqual([
    [first.id, "board"],
    [deck.id, "board"],
    [last.id, "board"],
    [sibling.id, "presentation"],
  ]);
  expect(canvases.layout.selected).toEqual({
    board: deck.id,
    presentation: sibling.id,
  });
  expect(orderedPanes(view)).toEqual(["sql", "board"]);
});

it("ignores a late library selection that would reopen an explicitly placed and closed tab", async () => {
  const deck = {
    ...oldTab,
    id: "deck",
    kind: "presentation",
    slot: "presentation",
  } as const;
  const doc = { ...oldTab, id: "file", revision: 1, updatedAt: "" };
  saveCanvasTabs("bootstrap", {
    tabs: [deck],
    selected: { board: null, presentation: deck.id },
    library: { board: "board" },
  });
  await render("bootstrap");
  await act(async () =>
    navigate({ mode: "sql-presentation", focusedPane: "presentation" }),
  );
  canvases.setCatalog("board", [doc]);
  await act(async () => canvases.openInColumn("board", doc.id, 1));
  await act(async () => canvases.changed(doc, "board", "board"));
  expect(canvases.layout.tabs.find((tab) => tab.id === doc.id)?.slot).toBe(
    "presentation",
  );
  await act(async () => canvases.close(doc.id));
  await act(async () => canvases.changed(doc, "board", "board"));
  expect(readCanvasTabs("bootstrap").tabs).toEqual([deck]);
  expect(readCanvasTabs("bootstrap").library.board).toBeUndefined();
});
