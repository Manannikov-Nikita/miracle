// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  WorkspaceGrid,
  type GridSizes,
  type WorkspaceGridHandle,
} from "../src/client/components/WorkspaceGrid";
import { readPaneLayout, viewWithColumns, type Pane } from "../src/client/workspace-panes";

const gridRef = createRef<WorkspaceGridHandle>();
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  // The actual resizable groups sum the two panel sizes on each axis.
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(500);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(columns: Pane[][], workspaceId = "demo") {
  await act(async () => root.render(createElement(WorkspaceGrid, {
    workspaceId, gridRef, dividerLabel: "Columns",
    view: viewWithColumns(columns, null),
    children: (pane: Pane) => pane,
  })));
}

async function resize(sizes: GridSizes) {
  await act(async () => gridRef.current!.resize(sizes));
}

it("reports constrained sizes and stores the requested percentage for each ordered pair", async () => {
  await render([["sql"], ["board"]]);
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 45 });
  await resize({ leftPercent: 10 });
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 34 });
  expect(readPaneLayout("demo", "split")).toMatchObject({ sql: 10, board: 90 });
  await render([["board"], ["sql"]]);
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 66 });
  await resize({ leftPercent: 54 });
  await render([["sql"], ["board"]]);
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 46 });
  await render([["sql"], ["board"]], "another");
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 45 });
});

it("keeps all three dividers independent, restores them and skips missing axes", async () => {
  const columns: Pane[][] = [["board", "sql"], ["chat", "secondary"]];
  await render(columns);
  const initial = gridRef.current!.sizes();
  expect(initial).toEqual({ leftPercent: 50, topLeftPercent: 50, topRightPercent: 50 });
  await resize({ leftPercent: 57, topLeftPercent: 10, topRightPercent: 65 });
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 57, topLeftPercent: 25, topRightPercent: 65 });
  await render([["sql"]]);
  expect(gridRef.current!.sizes()).toEqual({});
  await render([["board", "sql"]]);
  expect(gridRef.current!.sizes()).toEqual({ topLeftPercent: 25 });
  await resize({ topLeftPercent: 60 });
  await render(columns);
  expect(gridRef.current!.sizes()).toEqual({ leftPercent: 57, topLeftPercent: 60, topRightPercent: 65 });
  await resize(initial);
  expect(gridRef.current!.sizes()).toEqual(initial);
});

it("rejects unavailable or invalid sizes without partially resizing the workspace", async () => {
  await render([["sql"], ["chat", "board"]]);
  const original = gridRef.current!.sizes();
  expect(() => gridRef.current!.resize({ leftPercent: 56, topLeftPercent: 54 })).toThrow(/topLeftPercent/);
  expect(() => gridRef.current!.resize({ leftPercent: 56, topRightPercent: NaN })).toThrow(/topRightPercent/);
  expect(gridRef.current!.sizes()).toEqual(original);
});
