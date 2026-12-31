import { describe, expect, it, vi } from "vitest";
import {
  CanvasWorkspace,
  type CanvasHandle,
} from "../src/client/canvas-workspace";
import type { ResultSet } from "../src/shared/types";
import type { BoardFragment } from "../src/client/board/clipboard";

const result = { id: "result" } as ResultSet;
const fragment = {
  version: 1,
  copyId: "copy",
  workspaceId: "workspace",
  boardId: "source",
  document: { schemaVersion: 1, nodes: [], edges: [] },
} as BoardFragment;

function setup() {
  const writes: string[] = [];
  let selected = {
    kind: "presentation" as const,
    boardId: "deck-a",
    slideId: "slide-a",
  };
  const handle: CanvasHandle = {
    destination: () => selected,
    insertResult: async (_result, target) => {
      await Promise.resolve();
      writes.push(`${target?.boardId}/${target?.slideId}`);
    },
    insertFragment: async (_fragment, target, point) => {
      writes.push(
        `${target?.boardId}/${target?.slideId}@${point?.x},${point?.y}`,
      );
    },
    containsPoint: (point) => point.x >= 500,
    screenToCanvas: (point) => ({ x: point.x - 500, y: point.y * 2 }),
  };
  const registry = new CanvasWorkspace({
    onOpen: () => {
      selected = {
        kind: "presentation",
        boardId: "deck-b",
        slideId: "slide-b",
      };
    },
    onTransfer: () => {},
  });
  registry.register("presentation", handle);
  return { registry, handle, writes };
}

describe("canvas destination routing", () => {
  it("passes explicit search tab behavior without changing command navigation", async () => {
    const calls: (boolean | undefined)[] = [];
    const { handle } = setup();
    const registry = new CanvasWorkspace({
      onOpen: (_kind, _id, _signal, append) => {
        calls.push(append);
      },
      onTransfer() {},
    });
    registry.register("board", { ...handle, openSearchResult: async () => {} });
    for (const append of [false, true]) {
      await registry.openSearchResult(
        { kind: "board", id: "board", revision: 1 },
        { append },
      );
    }
    await registry.open("board", "board");
    expect(calls).toEqual([false, true, undefined]);
  });

  it("requires a loaded document for replacement even if its empty panel is ready", async () => {
    const { handle } = setup();
    const registry = new CanvasWorkspace({
      documentTabs: true,
      onOpen() {},
      onTransfer() {},
    });
    registry.register(
      "board",
      { ...handle, ready: () => true, destination: () => null },
      "missing",
    );
    await expect(registry.waitForCanvas("board", "missing")).rejects.toThrow(
      "документ",
    );
  });

  it("reports a failed background read as soon as the document stops loading", async () => {
    const { handle } = setup();
    const registry = new CanvasWorkspace({
      documentTabs: true,
      onOpen() {},
      onTransfer() {},
    });
    let loading = true;
    registry.register(
      "board",
      {
        ...handle,
        ready: () => false,
        loading: () => loading,
        destination: () => null,
      },
      "unavailable",
    );
    const pending = registry.waitForCanvas("board", "unavailable");
    loading = false;
    registry.changed();
    await expect(pending).rejects.toThrow("документ");
  });

  it("allows closing a failed load once loading ends, keeping recovery and save guards", async () => {
    const { handle } = setup();
    const registry = new CanvasWorkspace({ documentTabs: true, onOpen() {}, onTransfer() {} });
    const flush = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
    let loading = true;
    let recovery = false;
    registry.register("board", {
      ...handle, ready: () => false, loading: () => loading, destination: () => null,
      tabSaveState: () => recovery ? "recovery" : "clean", flush,
    }, "failed");
    const pending = registry.flushDocument("board", "failed");
    await Promise.resolve();
    expect(flush).not.toHaveBeenCalled();
    loading = false;
    registry.changed();
    await expect(pending).resolves.toBe(true);
    expect(flush).toHaveBeenCalledOnce();
    flush.mockRejectedValueOnce(new Error("save failed"));
    await expect(registry.flushDocument("board", "failed")).rejects.toThrow("save failed");
    recovery = true;
    await expect(registry.flushDocument("board", "failed")).resolves.toBe(false);
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it("opens the correct canvas before navigating to a search result", async () => {
    const calls: string[] = [];
    const { handle } = setup();
    const registry = new CanvasWorkspace({
      onOpen: (kind) => calls.push(`open:${kind}`),
      onTransfer() {},
    });
    registry.register("presentation", {
      ...handle,
      // A populated collection may have no selected document after deletion or
      // an agent-created first document; search must still be able to select it.
      ready: () => false,
      openSearchResult: async (target, options) => {
        expect(options?.signal?.aborted).toBe(false);
        calls.push(`select:${target.id}/${target.nodeId}`);
      },
    });
    await registry.openSearchResult({
      kind: "presentation",
      id: "deck",
      revision: 1,
      nodeId: "note",
    });
    expect(calls).toEqual(["open:presentation", "select:deck/note"]);
  });

  it("cancels a previous search navigation when a new result is chosen", async () => {
    const { registry, handle } = setup();
    let previous: AbortSignal | undefined;
    registry.register("presentation", {
      ...handle,
      openSearchResult: async (_target, options) => {
        if (previous) expect(previous.aborted).toBe(true);
        previous = options?.signal;
      },
    });
    await registry.openSearchResult({
      kind: "presentation",
      id: "one",
      revision: 1,
    });
    await registry.openSearchResult({
      kind: "presentation",
      id: "two",
      revision: 1,
    });
    registry.cancelSearchNavigation();
    expect(previous?.aborted).toBe(true);
  });

  it("does not mistake a loading destination for an empty workspace", async () => {
    const { registry, handle, writes } = setup();
    registry.register("presentation", { ...handle, ready: () => false });
    await expect(registry.addResult("presentation", result)).rejects.toThrow(
      "загружается",
    );
    expect(writes).toEqual([]);
  });

  it("reuses the insertion identity after a lost acknowledgment and coalesces an in-flight action", async () => {
    const { registry, handle } = setup();
    const ids: string[] = [];
    let first = true;
    let finish!: () => void;
    registry.register("presentation", {
      ...handle,
      destination: () => ({
        kind: "presentation",
        boardId: "deck",
        slideId: "slide",
      }),
      insertResult: async (_result, _target, actionId) => {
        ids.push(actionId!);
        if (first) {
          first = false;
          throw new Error("lost acknowledgment");
        }
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
      },
    });
    await expect(registry.addResult("presentation", result)).rejects.toThrow(
      "lost acknowledgment",
    );
    const retry = registry.addResult("presentation", result);
    const doubleClick = registry.addResult("presentation", result);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    finish();
    await Promise.all([retry, doubleClick]);
  });

  it("captures result destination before opening or changing focus", async () => {
    const { registry, writes } = setup();
    await registry.addResult("presentation", result);
    expect(writes).toEqual(["deck-a/slide-a"]);
  });

  it("copies a drop only to the canvas under the pointer in its own coordinates", async () => {
    const { registry, writes } = setup();
    expect(await registry.drop(fragment, { x: 20, y: 40 })).toBe(false);
    expect(writes).toEqual([]);
    expect(await registry.drop(fragment, { x: 620, y: 40 })).toBe(true);
    expect(writes).toEqual(["deck-a/slide-a@120,80"]);
  });

  it("uses only the visible thumbnail's slide and leaves placement to the deck", async () => {
    const { registry, handle, writes } = setup();
    registry.register("presentation", {
      ...handle, active: () => true, visible: () => false,
      thumbnailSlideAt: () => "hidden",
    });
    expect(registry.hasVisiblePresentation()).toBe(false);
    registry.register("presentation", {
      ...handle,
      destination: () => ({ kind: "presentation", boardId: "other", slideId: "current" }),
      thumbnailSlideAt: point => point.x === 50 ? "chosen" : undefined,
    }, "other");
    expect(registry.hasVisiblePresentation()).toBe(true);
    expect(await registry.drop(fragment, { x: 50, y: 80 })).toBe(true);
    expect(await registry.drop(fragment, { x: 70, y: 80 })).toBe(false);
    expect(writes).toEqual(["other/chosen@undefined,undefined"]);
  });

  it("stale cleanup cannot unregister a newer canvas instance", () => {
    const { registry, handle } = setup();
    const release = registry.register("presentation", handle);
    const next = { ...handle };
    registry.register("presentation", next);
    release();
    expect(registry.getCanvas("presentation")).toBe(next);
  });

  it.each(["board","presentation"] as const)("routes a menu transfer into the named inactive %s tab", async (kind) => {
    const { handle } = setup();
    const writes: string[] = [];
    const registry = new CanvasWorkspace({documentTabs:true,onOpen(){},onTransfer(){}});
    for (const id of ["active","inactive"]) {
      registry.register(kind,{
        ...handle,
        active: () => id === "active",
        visible: () => id === "active",
        destination: () => ({kind,boardId:id,...(kind==="presentation"?{slideId:"slide-"+id}:{})}),
        insertResult: async (_result, dest) => { writes.push([dest?.boardId,dest?.slideId].filter(Boolean).join("/")); }
      },id);
    }
    await registry.addResult(kind,result,"inactive");
    expect(writes).toEqual([kind === "presentation" ? "inactive/slide-inactive" : "inactive"]);
  });

  it("uses the active named canvas for results and the presentation under the pointer for drops", async () => {
    const { handle } = setup();
    const writes: string[] = [];
    const registry = new CanvasWorkspace({
      documentTabs: true,
      onOpen() {},
      onTransfer() {},
    });
    function mount(id: string, side: "left" | "right") {
      registry.register(
        "presentation",
        {
          ...handle,
          active: () => side === "left",
          destination: () => ({ kind: "presentation", boardId: id }),
          containsPoint: ({ x }) => (side === "left" ? x < 500 : x >= 500),
          insertResult: async (_result, dest) => {
            writes.push("result:" + dest?.boardId);
          },
          insertFragment: async (_fragment, dest) => {
            writes.push("drop:" + dest?.boardId);
          },
        },
        id,
      );
    }
    mount("first", "left");
    mount("second", "right");
    await registry.addResult("presentation", result);
    await registry.drop(fragment, { x: 600, y: 100 });
    expect(writes).toEqual(["result:first", "drop:second"]);
  });

  it("waits for the addressed document to mount and load instead of navigating its same-kind sibling", async () => {
    const opened: string[] = [];
    const navigated: string[] = [];
    const { handle } = setup();
    const registry = new CanvasWorkspace({
      documentTabs: true,
      onOpen(_kind, id) {
        opened.push(id!);
      },
      onTransfer() {},
    });
    registry.register(
      "board",
      {
        ...handle,
        ready: () => true,
        openSearchResult: async () => {
          throw Error("wrong board");
        },
      },
      "source",
    );
    const request = registry.openSearchResult({
      kind: "board",
      id: "target",
      revision: 1,
    });
    await Promise.resolve();
    let loaded = false;
    registry.register(
      "board",
      {
        ...handle,
        ready: () => loaded,
        openSearchResult: async (target) => {
          navigated.push(target.id);
        },
      },
      "target",
    );
    await Promise.resolve();
    expect(navigated).toEqual([]);
    loaded = true;
    registry.changed();
    await request;
    expect(opened).toEqual(["target"]);
    expect(navigated).toEqual(["target"]);
  });

  it("cancels a pending tab mount when another search wins", async () => {
    const { handle } = setup();
    const selected: string[] = [];
    const registry = new CanvasWorkspace({
      documentTabs: true,
      onOpen() {},
      onTransfer() {},
    });
    const first = registry.openSearchResult({
      kind: "board",
      id: "one",
      revision: 1,
    });
    await Promise.resolve();
    const second = registry.openSearchResult({
      kind: "board",
      id: "two",
      revision: 1,
    });
    registry.register(
      "board",
      {
        ...handle,
        openSearchResult: async (target) => {
          selected.push(target.id);
        },
      },
      "two",
    );
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await second;
    expect(selected).toEqual(["two"]);
  });
  it("reports insertion failure without changing the transfer source", async () => {
    const { registry, handle } = setup();
    const before = structuredClone(fragment);
    registry.register("presentation", {
      ...handle,
      insertFragment: async () => {
        throw new Error("save failed");
      },
    });
    await expect(registry.drop(fragment, { x: 620, y: 40 })).rejects.toThrow(
      "save failed",
    );
    expect(fragment).toEqual(before);
  });
});
