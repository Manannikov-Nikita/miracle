import { describe, expect, it } from "vitest";
import { moveBoardLayers, moveEdgeLayer, type LayerMove } from "../src/client/board/board-layers";
import type { BoardEdge, BoardNode } from "../src/shared/types";

const note = (id: string, groupId?: string): BoardNode => ({
  id, groupId, type: "artifact", position: { x: 20, y: 30 }, width: 80, height: 40,
  data: { kind: "note", title: id },
});
const frame = (id: string, ...childIds: string[]): BoardNode => ({
  ...note(id),
  data: {
    kind: "frame", title: id,
    frame: { childIds, layout: "row", padding: 10, gap: 5, background: "#ffffff" },
  },
});
const line = (id: string, slideId?: string, groupId?: string): BoardEdge => ({
  id, slideId, groupId, sourcePoint: { x: 0, y: 0 }, targetPoint: { x: 10, y: 15 },
});
const ids = (items: (BoardNode | BoardEdge)[]) => items.map(item => item.id);
const move = (nodes: BoardNode[], selection: string[], action: LayerMove) =>
  moveBoardLayers(nodes, undefined, new Set(selection), action);

describe("board layer order", () => {
  it("blocks both directions for the only visible object on its slide", () => {
    const source = note("source");
    source.data.sourceOnly = true;
    const nodes = [source, note("only"), { ...note("other"), slideId: "other" }];
    expect(move(nodes, ["only"], "up")).toBe(nodes);
    expect(move(nodes, ["only"], "down")).toBe(nodes);
  });

  it("blocks the whole selection when any selected or grouped member is at the limit", () => {
    const nodes = [note("a", "g"), note("b"), note("c", "g"), note("d")];
    expect(move(nodes, ["b", "d"], "up")).toBe(nodes);
    expect(move(nodes, ["c"], "down")).toBe(nodes);
    const raised = move(nodes, ["a"], "up");
    expect(ids(raised)).toEqual([..."badc"]);
    expect(move(raised, ["a"], "up")).toBe(raised);
  });

  it("skips data-only sources without shifting their positions", () => {
    const source = note("source");
    source.data.sourceOnly = true;
    const nodes = [note("a"), source, note("b")];
    expect(ids(move(nodes, ["a"], "up"))).toEqual(["b", "source", "a"]);
    expect(move(nodes, ["source"], "up")).toBe(nodes);
  });

  it("moves each selected run one step, retaining its original order", () => {
    const nodes = [..."abcdef"].map(id => note(id));
    const selected = ["b", "c", "e"];
    expect(ids(move(nodes, selected, "up"))).toEqual([..."adbcfe"]);
    expect(ids(move(nodes, selected, "down"))).toEqual([..."bcaedf"]);
    expect(ids(nodes)).toEqual([..."abcdef"]);
    expect(move(nodes, ["f"], "up")).toBe(nodes);
    expect(move(nodes, ["a"], "down")).toBe(nodes);
    expect(move(nodes, ["missing"], "up")).toBe(nodes);
  });

  it("moves and crosses adjacent group members as one unit", () => {
    const nodes = [note("a"), note("b", "left"), note("c", "left"),
      note("d", "right"), note("e", "right"), note("f")];
    expect(ids(move(nodes, ["b"], "up"))).toEqual([..."adebcf"]);
    expect(ids(move(nodes, ["a"], "up"))).toEqual([..."bcadef"]);
    expect(ids(move(nodes, ["f"], "down"))).toEqual([..."abcfde"]);
  });

  it("does not collect distant group members across unrelated objects", () => {
    const nodes = [note("a"), note("b", "g"), note("c"), note("d"), note("e", "g"), note("f")];
    expect(ids(move(nodes, ["b"], "up"))).toEqual([..."acbdfe"]);
    expect(ids(move(nodes, ["a"], "up"))).toEqual([..."bacdef"]);
    expect(ids(move(nodes, ["f"], "down"))).toEqual([..."abcdfe"]);
  });

  it("keeps slide slots intact even with matching group IDs on other slides", () => {
    const nodes = ["a", "b", "c", "d", "e"].map((id, i) => ({
      ...note(id, i < 2 ? "group" : undefined), slideId: i % 2 ? "other" : "active",
    }));
    const selection = new Set(["a", "d"]);
    const next = moveBoardLayers(nodes, "active", selection, "up");
    expect(ids(next)).toEqual([..."cbade"]);
    expect(next[1]).toBe(nodes[1]);
    expect(next[3]).toBe(nodes[3]);
  });

  it("moves frames only within their depth without changing automatic layout or coordinates", () => {
    const outer = frame("outer", "inner", "sibling");
    const inner = frame("inner", "a", "b");
    const nodes = [inner, note("a"), outer, note("b"), frame("sibling"), frame("other")];
    expect(move(nodes, ["sibling"], "up")).toBe(nodes);
    expect(move(nodes, ["outer"], "down")).toBe(nodes);
    expect(move(nodes, ["a", "sibling"], "up")).toBe(nodes);
    expect(move(nodes, ["b", "outer"], "down")).toBe(nodes);
    const next = move(nodes, ["a", "inner"], "up");
    expect(ids(next)).toEqual(["sibling", "b", "outer", "a", "inner", "other"]);
    expect(next[4]).toBe(inner);
    expect(inner.data).toMatchObject({ frame: { childIds: ["a", "b"], layout: "row" } });
    expect(next[3]).toBe(nodes[1]);
  });
});

it("moves just the chosen connector by one step on its slide", () => {
  const edges = [line("a", "s", "g"), line("x", "other"), line("b", "s", "g"), line("c", "s")];
  const next = moveEdgeLayer(edges, "s", "a", "up");
  expect(ids(next)).toEqual([..."bxac"]);
  expect(next[1]).toBe(edges[1]);
  expect(next[2]).toBe(edges[0]);
  expect(ids(moveEdgeLayer(edges, "s", "c", "down"))).toEqual([..."axcb"]);
  expect(moveEdgeLayer(edges, "s", "c", "up")).toBe(edges);
  expect(moveEdgeLayer(edges, "s", "a", "down")).toBe(edges);
  expect(moveEdgeLayer(edges, "other", "x", "up")).toBe(edges);
  expect(moveEdgeLayer(edges, "other", "x", "down")).toBe(edges);
  expect(moveEdgeLayer(edges, "s", "x", "up")).toBe(edges);
  expect(ids(edges)).toEqual([..."axbc"]);
});
