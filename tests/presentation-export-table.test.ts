// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { createElement, useLayoutEffect, type ComponentProps } from "react";
import type { Board } from "../src/shared/types";
import { exportRenderedPresentation } from "../src/client/board/presentation-export";

const moduleGate = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock("../src/client/board/SqlTableView", async (original) => {
  await moduleGate.promise;
  const { default: SqlTableView } =
    await original<typeof import("../src/client/board/SqlTableView")>();
  // Model a theme sheet whose lifetime is exactly that of the mounted grid.
  function ThemedSqlTableView(props: ComponentProps<typeof SqlTableView>) {
    useLayoutEffect(() => {
      const sheet = document.createElement("style");
      sheet.dataset.exportTestTheme = "";
      sheet.textContent = ".sql-table-grid { --table-export-accent: #186e64; }";
      document.head.append(sheet);
      return () => sheet.remove();
    }, []);
    return createElement(SqlTableView, props);
  }
  return { default: ThemedSqlTableView };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("downloads accessible offline table cells only after the lazy table and its data have loaded", async () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  for (const [key, value] of [
    ["clientWidth", 640],
    ["offsetWidth", 640],
    ["offsetHeight", 280],
  ] as const)
    vi.spyOn(HTMLElement.prototype, key, "get").mockReturnValue(value);

  // jsdom does not reflect this browser property onto the serialized attribute.
  const inertDescriptor = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "inert",
  );
  if (!inertDescriptor)
    Object.defineProperty(HTMLElement.prototype, "inert", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("inert");
      },
      set(this: HTMLElement, value: boolean) {
        this.toggleAttribute("inert", value);
      },
    });
  const fontsDescriptor = Object.getOwnPropertyDescriptor(document, "fonts");
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
  const dataGate = Promise.withResolvers<Response>();
  const fetchTable = vi.fn(() => dataGate.promise);
  vi.stubGlobal("fetch", fetchTable);
  let file: Blob | undefined;
  const objectUrl = vi.fn((blob: Blob) => {
    file = blob;
    return "blob:export";
  });
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = objectUrl;
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

  const columns = [{ id: "name", name: "Устройство", type: "text" as const }];
  const board: Board = {
    id: "deck",
    name: "Итоги",
    updatedAt: "",
    revision: 1,
    document: {
      schemaVersion: 1,
      kind: "presentation",
      slides: [{ id: "s", title: "Реестр", background: "#ffffff" }],
      edges: [],
      nodes: [
        {
          id: "table",
          slideId: "s",
          type: "artifact",
          position: { x: 0, y: 0 },
          width: 640,
          height: 280,
          data: {
            kind: "table",
            title: "Ремонты",
            slideTable: {
              offset: 3,
              limit: 1,
              surface: {
                mode: "solid", color: "#172033",
                padding: { top: 8, right: 12, bottom: 16, left: 4 },
              },
            },
            visualTable: {
              version: 1, columns, rows: [], edits: [],
              formatting: [
                {
                  target: { kind: "column", columnId: "name" },
                  style: { fontFamily: "caveat", verticalAlign: "bottom" },
                },
              ],
            },
          },
        },
      ],
    },
  };
  const response = () =>
    Response.json({
      columns,
      rows: [
        { id: "r", values: { name: "Осциллограф" } },
        { id: "next", values: { name: "Мультиметр" } },
      ],
      summaries: {},
      totalRowCount: 5,
      sourceRowCount: 5,
      offset: 3,
      limit: 500,
      sql: "",
      parameters: [],
      elapsedMs: 1,
    });
  const exporting = exportRenderedPresentation(board, "s", "html");
  try {
    expect(
      document.querySelector(".board-loading[role=status]")?.textContent,
    ).toContain("Загрузка таблицы");
    expect(
      document
        .querySelector(".presentation-export-scene")
        ?.hasAttribute("inert"),
    ).toBe(true);
    // Keep the module unresolved across both paint boundaries used during capture.
    const paint = () =>
      new Promise<void>((done) => requestAnimationFrame(() => done()));
    await paint();
    await paint();
    expect(objectUrl).not.toHaveBeenCalled();
    moduleGate.resolve();
    await vi.waitFor(() => expect(fetchTable).toHaveBeenCalled(), {
      timeout: 5000,
    });
    expect(
      document.querySelector('.sql-table-grid[aria-busy="true"]'),
    ).not.toBeNull();
    expect(objectUrl).not.toHaveBeenCalled();
    expect(
      document.head.querySelector("style[data-export-test-theme]"),
    ).not.toBeNull();
    dataGate.resolve(response());
    await exporting;
    expect(
      document.head.querySelector("style[data-export-test-theme]"),
    ).toBeNull();

    const offline = new DOMParser().parseFromString(
      await file!.text(),
      "text/html",
    );
    const cell = [...offline.querySelectorAll<HTMLElement>('[role="gridcell"]')].find(
      (item) => item.textContent === "Осциллограф",
    );
    expect(cell).toBeDefined();
    expect(cell!.style.fontFamily).toContain("Caveat Variable");
    expect(cell!.style.alignContent).toBe("end");
    expect(offline.body.textContent).not.toContain("Мультиметр");
    const table = cell!.closest<HTMLElement>(".board-sql-table")!;
    expect(table.style.getPropertyValue("--table-surface")).toBe("#172033");
    expect(table.closest<HTMLElement>(".board-node-body")?.style.padding).toBe("8px 12px 16px 4px");
    expect(table.style.getPropertyValue("--table-row-font-size")).toBe("20px");
    expect(table.style.getPropertyValue("--table-header-font-size")).toBe(
      "22px",
    );
    expect(offline.querySelector(".slide-table-trigger")).toBeNull();
    expect(cell!.closest('[inert],[hidden],[aria-hidden="true"]')).toBeNull();
    expect(
      offline.querySelector('main [role="columnheader"]')?.textContent,
    ).toContain("Устройство");
    expect(offline.querySelector("main .board-loading")).toBeNull();
    expect(offline.head.querySelector("style")?.textContent).toContain(
      "--table-export-accent",
    );
  } finally {
    moduleGate.resolve();
    dataGate.resolve(response());
    await exporting.catch(() => {});
    if (!inertDescriptor)
      Reflect.deleteProperty(HTMLElement.prototype, "inert");
    if (fontsDescriptor)
      Object.defineProperty(document, "fonts", fontsDescriptor);
    else Reflect.deleteProperty(document, "fonts");
  }
});
