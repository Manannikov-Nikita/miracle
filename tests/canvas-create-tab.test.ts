// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { saveCanvasTabs } from "../src/client/canvas-tabs";
import { useCanvasTabs } from "../src/client/useCanvasTabs";
import {
  orderedPanes,
  panesInTabGroup,
  placePaneTab,
  type PaneView,
} from "../src/client/workspace-panes";
import { emptyPresentationDocument } from "../src/shared/presentation";
import type { Board, BoardKind } from "../src/shared/types";
vi.mock("../src/client/api", () => ({ api: vi.fn() }));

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
  canvases = useCanvasTabs(workspace, layout, setLayout);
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
  expect(bodies[0].mutationId).toBeTruthy();
  expect(bodies[0].document.slides[0].id).toBeTruthy();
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
