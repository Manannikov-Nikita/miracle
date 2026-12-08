// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import ResultCanvasActions from "../src/client/components/ResultCanvasActions";
import {
  CanvasWorkspaceProvider,
  useCanvasWorkspace,
  type CanvasDestination,
} from "../src/client/canvas-workspace";
import type { ResultSet } from "../src/shared/types";

describe("SQL result destinations", () => {
  let cleanup = async () => {};
  afterEach(async () => {
    await cleanup();
    vi.unstubAllGlobals();
  });
  it("lists open canvases and Markdown files and inserts only into the chosen destination", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    cleanup = async () => {
      await act(async () => root.unmount());
      host.remove();
    };
    const inserted: CanvasDestination[] = [];
    const onMarkdown = vi.fn(async () => {});
    function Content() {
      const registry = useCanvasWorkspace()!;
      for (const kind of ["board", "presentation"] as const)
        registry.register(kind, {
          destination: () => ({
            kind,
            boardId: `${kind}-doc`,
            ...(kind === "presentation" ? { slideId: "slide" } : {}),
          }),
          insertResult: async (_result, target) => {
            inserted.push(target!);
          },
          insertFragment: async () => {},
          containsPoint: () => false,
          screenToCanvas: (p) => p,
        });
      return createElement(ResultCanvasActions, {
        result: { id: "r" } as ResultSet,
        disabled: false,
        targets: [
          { kind: "board", id: "board-doc", name: "Inventory" },
          {
            kind: "presentation",
            id: "presentation-doc",
            name: "Quarterly slides",
          },
          {
            kind: "markdown",
            id: "file-1",
            name: "report.md",
            path: "reports/report.md",
          },
        ],
        onMarkdown,
        onNotify: () => {},
      });
    }
    await act(async () =>
      root.render(
        createElement(CanvasWorkspaceProvider, {
          workspaceId: "w",
          onOpen: () => {},
          onTransferOpen: () => {},
          onNotify: () => {},
          children: createElement(Content),
        }),
      ),
    );
    const trigger = host.querySelector<HTMLButtonElement>(
      '[aria-label="Перенести результат"]',
    )!;
    async function choose(label: string) {
      await act(async () =>
        trigger.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        ),
      );
      const item = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].find((item) => item.textContent === label);
      expect(item).toBeTruthy();
      await act(async () => item!.click());
    }
    await choose("Quarterly slides");
    expect(inserted).toEqual([
      { kind: "presentation", boardId: "presentation-doc", slideId: "slide" },
    ]);
    await choose("Inventory");
    expect(inserted[1]).toEqual({ kind: "board", boardId: "board-doc" });
    await choose("reports/report.md");
    expect(onMarkdown).toHaveBeenCalledWith("file-1", { id: "r" });
  });
});
