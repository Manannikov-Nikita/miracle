import { describe, expect, it } from "vitest";
import {
  orderedPanes,
  panesInTabGroup,
  placePaneTab,
  setPaneVisible,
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
