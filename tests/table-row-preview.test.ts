// @vitest-environment jsdom
import type { GridApi } from "ag-grid-community";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import TableRowPreview from "../src/client/board/TableRowPreview";
import type { VisualTableRow } from "../src/shared/visual-table";

it("keeps the preview aligned with frozen and scrolled columns at half zoom", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const card = document.body.appendChild(document.createElement("article"));
  card.className = "board-artifact";
  const host = card.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const api = {
    isDestroyed: () => false,
    getHorizontalPixelRange: () => ({ left: host.scrollLeft, right: host.scrollLeft + 220 }),
    getAllDisplayedColumns: () => [50, 70, 100, 100, 90].map((width, index) => ({
      isPinned: () => index === 0,
      getActualWidth: () => width,
    })),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.spyOn(host, "getBoundingClientRect").mockReturnValue(new DOMRect(105, 20, 135, 80));
  vi.spyOn(SVGSVGElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(100, 100, 150, 16));
  try {
    host.scrollLeft = 80;
    await act(async () => root.render(createElement(TableRowPreview, {
      host, api: api as unknown as GridApi<VisualTableRow>, rowHeight: 32,
    })));
    const path = card.querySelector(":scope > .table-row-preview path")!;
    expect(path.getAttribute("d")).toBe("M0 0V32H300V0M60 0V32M150 0V32M250 0V32");

    host.scrollLeft = 20;
    host.dispatchEvent(new Event("scroll"));
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(path.getAttribute("d")).toBe("M0 0V32H300V0M60 0V32M110 0V32M210 0V32");
  } finally {
    await act(async () => root.unmount());
    card.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
