import { describe, expect, it } from "vitest";
import {
  canSplitPane,
  gridPreset,
  neighborPane,
  orderedPanes,
  paneColumns,
  panesInTabGroup,
  placePaneTab,
  readPaneView,
  setPaneVisible,
  swapPaneColumns,
  viewWithColumns,
  type PaneView,
} from "../src/client/workspace-panes";

const initial: PaneView = { mode: "split", focusedPane: "sql" };
describe("workspace tab groups", () => {
  it("adds a launcher to the dropped column and retains its previous tab", () => {
    const view = placePaneTab(initial, "presentation", "board");
    expect(orderedPanes(view)).toEqual(["sql", "presentation"]);
    expect(panesInTabGroup(view, "presentation")).toEqual([
      "board",
      "presentation",
    ]);
    const selected = setPaneVisible(view, "board", true);
    expect(orderedPanes(selected)).toEqual(["sql", "board"]);
    expect(panesInTabGroup(selected, "board")).toEqual([
      "board",
      "presentation",
    ]);
  });
  it("moves only the dragged tab and selects its former neighbor", () => {
    const grouped = placePaneTab(initial, "presentation", "board");
    const moved = placePaneTab(grouped, "presentation", "sql");
    expect(orderedPanes(moved)).toEqual(["presentation", "board"]);
    expect(panesInTabGroup(moved, "presentation")).toEqual([
      "sql",
      "presentation",
    ]);
    expect(panesInTabGroup(moved, "board")).toEqual(["board"]);
    expect(orderedPanes(setPaneVisible(moved, "presentation", false))).toEqual([
      "sql",
      "board",
    ]);
  });
  it("splits a lone stack at the requested edge and keeps its remaining tab", () => {
    const stacked = placePaneTab(initial, "board", "sql");
    expect(orderedPanes(stacked)).toEqual(["board"]);
    expect(
      orderedPanes(placePaneTab(stacked, "sql", "board", "right")),
    ).toEqual(["board", "sql"]);
  });
});

describe("workspace grid", () => {
  it("uses the last available space in the other column and stops at four", () => {
    const three = viewWithColumns([["sql", "secondary"], ["tertiary"]], "sql");
    const four = setPaneVisible(three, "quaternary", true);
    expect(paneColumns(four)).toEqual([["sql", "secondary"], ["tertiary", "quaternary"]]);
    expect(neighborPane(four, "secondary")).toBe("quaternary");
    expect(canSplitPane(four, "tertiary", "top")).toBe(false);
    expect(placePaneTab(four, "chat", "sql", "left")).toBe(four);
    expect(paneColumns(swapPaneColumns(four))).toEqual([["tertiary", "quaternary"], ["sql", "secondary"]]);
    expect(setPaneVisible({ ...four, focusedPane: "quaternary" }, "quaternary", false).focusedPane).toBe("tertiary");
  });

  it("keeps background editors with their tabs when adding empty panes", () => {
    const grouped = placePaneTab(initial, "chat", "sql");
    const three = gridPreset(grouped, 3);
    const four = gridPreset(three, 4);
    expect(paneColumns(four)).toEqual([["chat", "tertiary"], ["board", "secondary"]]);
    expect(panesInTabGroup(four, "chat")).toEqual(["sql", "chat"]);
    expect(paneColumns(setPaneVisible(four, "chat", false))).toEqual([
      ["sql", "tertiary"], ["board", "secondary"],
    ]);
  });

  it("keeps the active tab when shrinking a grid and restores the hidden pane on expansion", () => {
    const grid = viewWithColumns([["board", "chat"], ["sql", "presentation"]], "chat");
    const three = gridPreset(grid, 3);
    expect(paneColumns(three)).toEqual([["chat"], ["sql", "presentation"]]);
    expect(gridPreset(three, 4)).toEqual(grid);
  });

  it("restores vertical splits and ignores invalid or duplicate saved panes", () => {
    const stack = placePaneTab({ mode: "sql", focusedPane: "sql" }, "chat2", "sql", "top");
    expect(paneColumns(readPaneView(stack))).toEqual([["chat2", "sql"]]);
    expect(paneColumns(setPaneVisible(stack, "chat2", false))).toEqual([["sql"]]);
    expect(readPaneView({ mode: "grid", columns: [["sql"], ["sql"]] }).mode).toBe("split");
    expect(readPaneView({ mode: "grid", columns: [["sql", "board", "chat"]] }).mode).toBe("split");
  });
});
