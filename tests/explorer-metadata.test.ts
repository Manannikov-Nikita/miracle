// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import Explorer, { type ProjectExplorerView } from "../src/client/components/Explorer";
import SourceSchemaTree from "../src/client/components/SourceSchemaTree";
import type { Connection } from "../src/shared/types";
import { api } from "../src/client/api";
import {
  createMetadataStore,
  type MetadataStore,
} from "../src/client/metadata-store";

vi.mock("../src/client/api", () => ({
  api: vi.fn(async (path: string) =>
    path.startsWith("/api/project/tree")
      ? { path: "", entries: [], truncated: false }
      : path.startsWith("/api/project/files")
        ? { files: [], truncated: false }
        : [],
  ),
}));

const connections: Connection[] = ["a", "b"].map((id) => ({
  id,
  name: `Source ${id}`,
  engine: "clickhouse",
  url: `http://${id}`,
  username: "reader",
  hasPassword: false,
}));

function readySchema(schema: string, count = 1) {
  return {
    schema,
    status: "ready" as const,
    complete: true,
    columnsComplete: true,
    tables: Array.from({ length: count }, (_, index) => ({
      schema,
      name: `${schema}_table_${index}`,
      columns: [{ name: `hidden_column_${index}`, type: "String" }],
    })),
  };
}

// The external store supplies immutable snapshots; this fixture keeps the UI
// tests independent of request scheduling, which has separate store tests.
function fixtureStore() {
  const snapshots = new Map(
    connections.map(({ id }) => [
      id,
      {
        status: "ready" as const,
        schemas: [readySchema(`${id}_schema`)],
        background: false,
        complete: true,
      },
    ]),
  );
  const listeners = new Map<string, Set<() => void>>();
  return {
    snapshots,
    getSnapshot: (id: string) => snapshots.get(id)!,
    subscribe(id: string, callback: () => void) {
      if (!listeners.has(id)) listeners.set(id, new Set());
      listeners.get(id)!.add(callback);
      return () => listeners.get(id)!.delete(callback);
    },
    activate() {},
    async loadTables() {},
    async loadMoreTables() {},
    async loadColumns() {},
    getColumnError() {
      return undefined;
    },
    refresh() {},
    invalidate() {},
    dispose() {},
    getTables: (id: string) =>
      snapshots.get(id)!.schemas.flatMap((s) => s.tables),
    publish(id: string) {
      listeners.get(id)?.forEach((callback) => callback());
    },
  };
}

describe("schema explorer", () => {
  let container: HTMLDivElement;
  let root: Root;
  let store: ReturnType<typeof fixtureStore>;
  let realStore: MetadataStore | undefined;
  let activeConnectionId: string;
  let views: Map<string, unknown>;
  async function render(kind: "sources" | "queries" | "history" = "sources", fileView?: ProjectExplorerView) {
    await act(async () => {
      root.render(
        createElement(Explorer, {
          kind,
          fileView,
          connections,
          activeConnectionId,
          onConnectionChange: (id: string) => {
            activeConnectionId = id;
          },
          metadata: realStore || store,
          sourceViews: views,
          onOpenConnections() {},
          onOpenFile() {},
          onOpenSource() {},
          queryRevision: 0,
          onNotify() {},
        } as unknown as ComponentProps<typeof Explorer>),
      );
    });
  }
  async function click(label: string) {
    const button = [...container.querySelectorAll("button")].find(
      (node) =>
        node.getAttribute("aria-label") === label ||
        node.textContent?.trim() === label,
    );
    expect(button, `Missing button ${label}`).toBeTruthy();
    await act(async () => {
      button!.click();
    });
  }
  async function search(value: string) {
    const input = container.querySelector("input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    store = fixtureStore();
    activeConnectionId = "a";
    views = new Map();
    realStore = undefined;
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    realStore?.dispose();
    container.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each([
    { engine: "duckdb", table: "events", path: "analytics.events" },
    {
      engine: "duckdb",
      table: "order details",
      path: 'analytics."order details"',
    },
    { engine: "clickhouse", table: "events", path: '"analytics"."events"' },
    {
      engine: "trino",
      table: "events",
      activeCatalog: "iceberg",
      tableCatalog: "iceberg",
      path: "analytics.events",
    },
    {
      engine: "trino",
      table: "events",
      activeCatalog: "iceberg",
      tableCatalog: "hive",
      path: "hive.analytics.events",
    },
    {
      engine: "trino",
      table: "events",
      tableCatalog: "iceberg",
      path: "iceberg.analytics.events",
    },
    {
      engine: "trino",
      table: "order",
      activeCatalog: "ICEBERG",
      tableCatalog: "iceberg",
      path: 'analytics."order"',
    },
    {
      engine: "trino",
      table: 'orders$partitions"active',
      activeCatalog: "iceberg",
      tableCatalog: "custom-catalog",
      path: '"custom-catalog".analytics."orders$partitions""active"',
    },
  ] satisfies {
    engine: Connection["engine"];
    table: string;
    path: string;
    activeCatalog?: string;
    tableCatalog?: string;
  }[])(
    "opens $engine table $table with the appropriate identifier quotes",
    async ({ engine, table, path, activeCatalog, tableCatalog }) => {
      const onOpenSource = vi.fn();
      const scope = {
        ...readySchema("analytics"),
        catalog: tableCatalog,
        tables: [{ catalog: tableCatalog, schema: "analytics", name: table }],
      };
      await act(async () => {
        root.render(
          createElement(SourceSchemaTree, {
            source: { ...connections[0], engine, catalog: activeCatalog },
            metadata: store as unknown as MetadataStore,
            snapshot: {
              status: "ready",
              schemas: [scope],
              background: false,
              complete: true,
            },
            views: new Map(),
            filter: table,
            onOpenSource,
          }),
        );
      });
      const button = container.querySelector("button.table-tree-item");
      expect(button).toBeTruthy();
      await act(async () => {
        button!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(onOpenSource).toHaveBeenCalledWith(
        expect.objectContaining({
          catalog: tableCatalog ?? activeCatalog,
          sql: `SELECT *\nFROM ${path}\nLIMIT 100;`,
        }),
      );
    },
  );

  it("keeps the file list and its refresh control ready when leaving a pending history request", async () => {
    let finishHistory!: () => void;
    let historySignal: AbortSignal | null | undefined;
    vi.mocked(api).mockImplementationOnce((_url, options) => {
      historySignal = options?.signal;
      return new Promise((resolve) => {
        finishHistory = () => resolve([]);
      });
    });
    const refresh = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Обновить список"]',
      )!;
    await render("history");
    expect(refresh().disabled).toBe(true);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "Загрузка",
    );

    await render("queries");
    expect(historySignal?.aborted).toBe(true);
    expect(refresh().disabled).toBe(false);
    expect(refresh().querySelector(".spin")).toBeNull();
    expect(container.querySelector('[role="status"]')).toBeNull();
    vi.mocked(api).mockClear();
    await click("Обновить список");
    expect(
      vi
        .mocked(api)
        .mock.calls.filter(([url]) => url.startsWith("/api/project/tree")),
    ).toHaveLength(1);
    await act(async () => finishHistory());
    expect(container.querySelector('[role="status"]')).toBeNull();
  });

  it("waits for the local match on a fast Down and returns focus to the tree on Escape", async () => {
    vi.useFakeTimers();
    await render("queries");
    const input = container.querySelector("input")!;
    input.focus();
    vi.mocked(api).mockResolvedValueOnce({
      files: ["queries/report.sql"],
      truncated: false,
    });
    await search("report");
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}));
      await vi.advanceTimersByTimeAsync(180);
    });
    const row = container.querySelector<HTMLButtonElement>('[title="queries/report.sql"]')!;
    expect(row.querySelector("mark")?.textContent).toBe("report");
    expect(document.activeElement).toBe(row);
    await act(async () => {
      row.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}));
    });
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(container.querySelector('[role="tree"]'));
  });

  it("restores the file viewport without adopting scroll events from another sidebar panel", async () => {
    const view: ProjectExplorerView = {
      listings: new Map(), selected: "", selectedDirectory: "", scrollTop: 0,
    };
    await render("queries", view);
    const body = container.querySelector<HTMLElement>(".explorer-body")!;
    expect(body.matches(".explorer-files-body")).toBe(true);
    body.scrollTop = 650;
    body.dispatchEvent(new Event("scroll"));
    expect(view.scrollTop).toBe(650);
    await render("sources", view);
    expect(body.matches(".explorer-files-body")).toBe(false);
    body.scrollTop = 0;
    body.dispatchEvent(new Event("scroll"));
    await render("queries", view);
    expect(body.matches(".explorer-files-body")).toBe(true);
    expect(body.scrollTop).toBe(650);
  });

  it.each(["queries", "history"] as const)(
    "shows a concise %s loading error with retained details and retry",
    async (kind) => {
      vi.mocked(api).mockRejectedValueOnce(
        Object.assign(new Error("Не удалось загрузить список"), {
          details: "SQLITE_IOERR: workspace metadata read failed",
        }),
      );
      if (kind === "queries")
        vi.mocked(api).mockResolvedValueOnce({
          path: "",
          entries: [],
          truncated: false,
        });
      await render(kind);
      const alert = container.querySelector('[role="alert"]')!;
      const details = alert.querySelector<HTMLDetailsElement>("details");
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(details?.querySelector("pre")?.textContent).toContain(
        "SQLITE_IOERR: workspace metadata read failed",
      );
      expect(alert.querySelector(".error-title")?.textContent).toContain(
        kind === "queries" ? "каталог" : "историю",
      );
      await act(async () => alert.querySelector("button")!.click());
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(
        container.querySelector<HTMLButtonElement>(
          'button[aria-label="Обновить список"]',
        )?.disabled,
      ).toBe(false);
      if (kind === "history")
        expect(container.textContent).toContain("История начнётся");
    },
  );

  it.each(["schemas", "tables"])(
    "retains %s diagnostics behind a disclosure and recovers through the existing retry",
    async (target) => {
      vi.useFakeTimers();
      let failing = true;
      realStore = createMetadataStore(async <T>(path: string): Promise<T> => {
        const url = new URL(path, "http://miracle.test");
        if (url.pathname.endsWith(`/${target}`) && failing)
          throw Object.assign(new Error("Не удалось загрузить метаданные"), {
            details: "DB::Exception: ACCESS_DENIED for warehouse",
          });
        return {
          items: url.pathname.endsWith("/schemas")
            ? [{ schema: "warehouse" }]
            : url.pathname.endsWith("/tables")
              ? [{ schema: "warehouse", name: "orders" }]
              : [],
        } as T;
      });
      await render();
      await act(async () => vi.runAllTimersAsync());
      if (target === "tables") await click("Схема warehouse");
      const details = container.querySelector<HTMLDetailsElement>("details");
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(details?.querySelector("pre")?.textContent).toContain(
        "DB::Exception: ACCESS_DENIED for warehouse",
      );
      expect(details?.closest('[role="alert"]')?.textContent).toContain(
        "Проверьте права пользователя",
      );
      failing = false;
      await act(async () =>
        details!.closest('[role="alert"]')!.querySelector("button")!.click(),
      );
      await act(async () => vi.runAllTimersAsync());
      expect(container.querySelector('[role="alert"]')).toBeNull();
      if (target === "schemas") await click("Схема warehouse");
      expect(container.textContent).toContain("orders");
    },
  );

  it("keeps tables hidden until their schema is expanded", async () => {
    await render();
    expect(container.textContent).toContain("a_schema");
    expect(container.textContent).not.toContain("a_schema_table_0");
    await click("Схема a_schema");
    expect(container.textContent).toContain("a_schema_table_0");
    expect(container.textContent).not.toContain("hidden_column_0");
    await click("Таблица a_schema.a_schema_table_0");
    expect(container.textContent).toContain("hidden_column_0");
  });

  it("restores expanded schemas after switching sources and remounting", async () => {
    await render();
    await click("Схема a_schema");
    activeConnectionId = "b";
    await render();
    expect(container.textContent).not.toContain("a_schema_table_0");
    expect(container.textContent).not.toContain("b_schema_table_0");
    activeConnectionId = "a";
    await render();
    expect(container.textContent).toContain("a_schema_table_0");
    await act(async () => root.render(null));
    await render();
    expect(container.textContent).toContain("a_schema_table_0");
  });

  it("finds columns in an unopened schema loaded in the background", async () => {
    await render();
    await search("hidden_column_0");
    expect(container.textContent).toContain("a_schema_table_0");
    expect(container.textContent).toContain("hidden_column_0");
    await search("");
    expect(container.textContent).not.toContain("a_schema_table_0");
  });

  it("keeps search scoped to each explorer and clears it without losing keyboard focus", async () => {
    await render();
    await search("hidden_column_0");
    await render("queries");
    expect(container.querySelector("input")?.value).toBe("");
    await render("sources");
    expect(container.querySelector("input")?.value).toBe("hidden_column_0");
    await click("Очистить поиск");
    expect(container.querySelector("input")?.value).toBe("");
    expect(document.activeElement).toBe(container.querySelector("input"));
  });

  it("retains the source-only full-name toggle across views without changing search or expansion", async () => {
    const toggleSelector = 'button[aria-label="Показывать названия целиком"]';
    await render();
    expect(
      container.querySelector(toggleSelector)?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(container.querySelector(".explorer-full-names")).toBeNull();
    await click("Схема a_schema");
    await click("Таблица a_schema.a_schema_table_0");
    await search("hidden_column_0");
    await click("Показывать названия целиком");
    expect(
      container.querySelector(toggleSelector)?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(container.querySelector(".explorer-full-names")).not.toBeNull();
    expect(container.querySelector("input")?.value).toBe("hidden_column_0");

    await render("history");
    expect(container.querySelector(toggleSelector)).toBeNull();
    expect(container.querySelector(".explorer-full-names")).toBeNull();
    expect(container.querySelector("input")?.value).toBe("");

    await render("sources");
    expect(
      container.querySelector(toggleSelector)?.getAttribute("aria-pressed"),
    ).toBe("true");
    expect(container.querySelector(".explorer-full-names")).not.toBeNull();
    expect(container.querySelector("input")?.value).toBe("hidden_column_0");
    expect(container.textContent).toContain("hidden_column_0");
    await click("Очистить поиск");
    await click("Показывать названия целиком");
    expect(
      container.querySelector(toggleSelector)?.getAttribute("aria-pressed"),
    ).toBe("false");
    expect(container.querySelector(".explorer-full-names")).toBeNull();
    expect(
      container
        .querySelector('[aria-label="Схема a_schema"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(
      container
        .querySelector('[aria-label="Таблица a_schema.a_schema_table_0"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("true");
    expect(container.textContent).toContain("hidden_column_0");
  });

  it("highlights case-insensitive search matches in catalog, schema, table, column and type labels", async () => {
    const scope = {
      ...readySchema("Sales_schema"),
      catalog: "Sales_catalog",
      tables: [
        {
          catalog: "Sales_catalog",
          schema: "Sales_schema",
          name: "raw_SALES_orders",
          columns: [{ name: "net_SaLeS_amount", type: "Nullable(SalesType)" }],
        },
      ],
    };
    store.snapshots.set("a", {
      status: "ready",
      schemas: [scope],
      background: false,
      complete: true,
    });
    await render();
    await search(" sAlEs ");

    const catalog = container.querySelector(".schema-catalog");
    const schema = container.querySelector(
      '[aria-label="Схема Sales_catalog.Sales_schema"]',
    );
    const table = container.querySelector(
      '[aria-label="Таблица Sales_catalog.Sales_schema.raw_SALES_orders"]',
    );
    const column = container.querySelector(
      '[title="net_SaLeS_amount: Nullable(SalesType)"]',
    );
    expect(catalog?.textContent).toBe("Sales_catalog");
    expect(catalog?.querySelector("mark")?.textContent).toBe("Sales");
    expect(schema?.querySelector("mark")?.textContent).toBe("Sales");
    expect(table?.textContent).toBe("raw_SALES_orders");
    expect(table?.querySelector("mark")?.textContent).toBe("SALES");
    expect(column?.textContent).toContain("net_SaLeS_amount");
    expect(column?.textContent).toContain("Nullable(SalesType)");
    expect(
      [...(column?.querySelectorAll("mark") ?? [])].map(
        (match) => match.textContent,
      ),
    ).toEqual(["SaLeS", "Sales"]);

    await click("Очистить поиск");
    expect(container.querySelector("mark")).toBeNull();
    expect(container.querySelector(".table-tree-item")).toBeNull();
  });

  it("limits a large schema until the user asks for more", async () => {
    store.snapshots.set("a", {
      status: "ready",
      schemas: [readySchema("a_schema", 1200)],
      background: false,
      complete: true,
    });
    await render();
    await click("Схема a_schema");
    expect(
      container.querySelectorAll(".table-tree-item").length,
    ).toBeLessThanOrEqual(100);
    expect(container.textContent).not.toContain("a_schema_table_150");
    await click("Показать ещё таблицы в a_schema");
    expect(container.textContent).toContain("a_schema_table_150");
    expect(
      container.querySelectorAll(".table-tree-item").length,
    ).toBeLessThanOrEqual(200);
  });

  it("keeps cached metadata across source switches and an Explorer remount", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    realStore = createMetadataStore(async <T>(path: string): Promise<T> => {
      requests.push(path);
      const url = new URL(path, "http://miracle.test");
      const id = path.includes("/a/") ? "a" : "b";
      const schema = `${id}_schema`;
      return {
        items: url.pathname.endsWith("/schemas")
          ? [{ schema }]
          : url.pathname.endsWith("/tables")
            ? [{ schema, name: `${schema}_table_0` }]
            : [
                {
                  table: `${schema}_table_0`,
                  name: "secret_column",
                  type: "String",
                  position: 1,
                },
              ],
      } as T;
    });
    await render();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    await click("Схема a_schema");
    expect(container.textContent).toContain("a_schema_table_0");
    activeConnectionId = "b";
    await render();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    activeConnectionId = "a";
    await render();
    await act(async () => root.render(null));
    await render();
    expect(container.textContent).toContain("a_schema_table_0");
    expect(
      requests.filter((path) => path === "/api/connections/a/metadata/schemas"),
    ).toHaveLength(1);
    expect(
      requests.filter((path) =>
        path.startsWith("/api/connections/a/metadata/tables"),
      ),
    ).toHaveLength(1);
  });

  it("adds unopened background columns to the current search results", async () => {
    vi.useFakeTimers();
    realStore = createMetadataStore(async <T>(path: string): Promise<T> => {
      const url = new URL(path, "http://miracle.test");
      return {
        items: url.pathname.endsWith("/schemas")
          ? [{ schema: "warehouse" }]
          : url.pathname.endsWith("/tables")
            ? [{ schema: "warehouse", name: "orders" }]
            : [
                {
                  table: "orders",
                  name: "customer_email",
                  type: "String",
                  position: 1,
                },
              ],
      } as T;
    });
    await render();
    await search("customer_email");
    expect(container.textContent).not.toContain("orders");
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(container.textContent).toContain("orders");
    expect(container.textContent).toContain("customer_email");
    await search("");
    expect(container.textContent).not.toContain("orders");
  });

  it("reports background failures for a collapsed schema and retries without clearing other metadata", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    let columnCalls = 0;
    realStore = createMetadataStore(async <T>(path: string): Promise<T> => {
      requests.push(path);
      const url = new URL(path, "http://miracle.test");
      if (url.pathname.endsWith("/columns") && ++columnCalls === 1)
        throw new Error("Metadata unavailable");
      return {
        items: url.pathname.endsWith("/schemas")
          ? [{ schema: "warehouse" }]
          : url.pathname.endsWith("/tables")
            ? [{ schema: "warehouse", name: "orders" }]
            : [
                {
                  table: "orders",
                  name: "customer_email",
                  type: "String",
                  position: 1,
                },
              ],
      } as T;
    });
    await render();
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(container.textContent).toContain("Не удалось полностью загрузить");
    expect(container.textContent).not.toContain("orders");
    await click("Повторить загрузку");
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(container.textContent).not.toContain(
      "Не удалось полностью загрузить",
    );
    await search("customer_email");
    expect(container.textContent).toContain("orders");
    expect(requests.filter((path) => path.endsWith("/schemas"))).toHaveLength(
      1,
    );
    expect(
      requests.filter((path) =>
        new URL(path, "http://miracle.test").pathname.endsWith("/tables"),
      ),
    ).toHaveLength(1);
  });

  it("keeps a broad column search bounded instead of rendering every matching column", async () => {
    const scope = readySchema("warehouse", 500);
    for (const table of scope.tables)
      table.columns = Array.from({ length: 50 }, (_, index) => ({
        name: `customer_${index}`,
        type: "String",
      }));
    store.snapshots.set("a", {
      status: "ready",
      schemas: [scope],
      background: false,
      complete: true,
    });
    await render();
    await search("customer");
    expect(
      container.querySelectorAll(".table-tree-item").length,
    ).toBeLessThanOrEqual(100);
    expect(
      container.querySelectorAll(".columns-tree > div").length,
    ).toBeLessThanOrEqual(100);
    expect(container.textContent).toContain("Показать ещё результаты");
  });

  it("shows a later column-page failure beside partial columns and retries the missing page", async () => {
    vi.useFakeTimers();
    let tailCalls = 0;
    realStore = createMetadataStore(async <T>(path: string): Promise<T> => {
      const url = new URL(path, "http://miracle.test");
      if (url.pathname.endsWith("/schemas"))
        return { items: [{ schema: "warehouse" }] } as T;
      if (url.pathname.endsWith("/tables"))
        return { items: [{ schema: "warehouse", name: "orders" }] } as T;
      if (url.searchParams.get("cursor") === "tail") {
        if (++tailCalls === 1)
          throw Object.assign(new Error("Column page unavailable"), {
            details: "HTTP 503: column-page storage unavailable",
          });
        return {
          items: [
            {
              table: "orders",
              name: "customer_email",
              type: "String",
              position: 2,
            },
          ],
        } as T;
      }
      return {
        items: [
          { table: "orders", name: "order_id", type: "Int64", position: 1 },
        ],
        nextCursor: "tail",
      } as T;
    });
    await render();
    await click("Схема warehouse");
    await click("Таблица warehouse.orders");
    expect(container.textContent).toContain("order_id");
    expect(container.textContent).toContain("Column page unavailable");
    const details = container.querySelector<HTMLDetailsElement>(
      ".column-error details",
    );
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.querySelector("pre")?.textContent).toContain(
      "HTTP 503: column-page storage unavailable",
    );
    expect(container.textContent).not.toContain("customer_email");
    await click("Повторить");
    expect(container.textContent).toContain("order_id");
    expect(container.textContent).toContain("customer_email");
    expect(container.textContent).not.toContain("Column page unavailable");
  });
});
