// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { measureTableColumns } from "../src/client/board/table-column-widths";
import TableView from "../src/client/board/TableView";
import { createTableSpec } from "../src/shared/tableModel";
import type { TableSpec } from "../src/shared/tableTypes";

vi.mock("../src/client/api", () => ({ api: vi.fn(), getResultRows: vi.fn() }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () => Array.from({ length: count }, (_, index) => ({
      index, key: index, start: index * 28, end: (index + 1) * 28,
    })),
    getTotalSize: () => count * 28,
    measure: () => {},
    measureElement: () => {},
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([false, true])("preserves nested toggles and hidden subgroups (boardGrid=%s)", async (boardGrid) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", undefined);
  const rows = [
    ["total", "total", "total", 70],
    ["25-10", "total", "total", 70],
    ["25-10", "iOS", "total", 30],
    ["25-10", "iOS", "US", 30],
    ["25-10", "Android", "total", 40],
    ["25-10", "Android", "FR", 40],
  ];
  const columns = ["date", "platform", "region", "dau"].map(id => ({
    id, name: id, type: id === "dau" ? "Int64" : "String",
  }));
  const result = { id: `nested-view-${boardGrid}`, columns, rowCount: rows.length };
  const spec: TableSpec = {
    ...createTableSpec(columns),
    nesting: { groupBy: ["date", "platform"], column: "region", root: "total", multilevel: true },
  };
  vi.mocked(api).mockResolvedValue({ rows });
  const host = document.createElement("div");
  document.body.append(host);
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true, value: vi.fn(),
  });
  const root = createRoot(host);
  const render = (spec: TableSpec) => act(async () => {
    root.render(createElement(TableView, { boardGrid, result, initialRows: rows, spec }));
  });
  const buttons = () => [...host.querySelectorAll<HTMLButtonElement>(".table-branch-toggle")];
  const states = () => buttons().map(button => button.getAttribute("aria-expanded"));
  const toggle = async (index: number) => act(async () => buttons()[index].click());
  try {
    if (boardGrid) await import("../src/client/board/SnapshotTableGrid");
    await render(spec);
    await vi.waitFor(() => expect(states()).toEqual(["true", "true", "true", "true"]));
    expect(buttons()[2].getAttribute("aria-label")).toContain("25-10 / iOS / total");
    expect(buttons()[3].getAttribute("aria-label")).toContain("25-10 / Android / total");
    expect(host.querySelector<HTMLElement>(".table-branch-child")?.parentElement?.style
      .getPropertyValue("--table-branch-depth")).toBe("3");
    await toggle(2);
    await vi.waitFor(() => expect(states()).toEqual(["true", "true", "false", "true"]));
    await toggle(0);
    await vi.waitFor(() => expect(states()).toEqual(["false"]));
    await toggle(0);
    await vi.waitFor(() => expect(states()).toEqual(["true", "true", "false", "true"]));
    expect(host.querySelectorAll(".table-branch-child")).toHaveLength(1);
    await render({ ...spec, columns: { date: { hidden: true } } });
    await vi.waitFor(() => expect(buttons()[2]?.getAttribute("aria-label"))
      .toContain("«iOS / total»"));
    await render({ ...spec, nesting: undefined });
    await vi.waitFor(() => expect(buttons()).toHaveLength(0));
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

it("includes the depth of each row in the automatic column width", () => {
  vi.stubGlobal("CanvasRenderingContext2D", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    measureText: (text: string) => ({ width: text.length * 10 }),
  } as CanvasRenderingContext2D);
  const host = document.createElement("div");
  host.innerHTML = '<button class="table-header-sort"></button><table><tr class="table-view-row"><td style="font-size: 15px"></td></tr></table>';
  const widths = measureTableColumns(host, [
    { name: "date", values: () => ["", "25-10"], extraWidthEm: i => i ? 4 : 2 },
    { name: "date", values: () => ["25-10"] },
  ], 300);
  expect(widths?.preferred).toEqual([134, 74]);
});
