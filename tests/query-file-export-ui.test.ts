// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import Connections from "../src/client/components/Connections";
import { LOCAL_DUCKDB_ID } from "../src/shared/local-duckdb";
import SqlQueryExport from "../src/client/components/SqlQueryExport";
import { api } from "../src/client/api";

vi.mock("../src/client/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/client/api")>()),
  api: vi.fn(),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("exports the captured SQL into a project subfolder and reports the resulting file", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const source = {
    connectionId: "warehouse",
    sql: "select 1",
    database: "sales",
  };
  const onComplete = vi.fn();
  const receipt = { path: "exports/daily/sales.parquet", rowCount: 52_000 };
  vi.mocked(api).mockResolvedValue(receipt);
  try {
    await act(async () => {
      root.render(
        createElement(SqlQueryExport, {
          source,
          name: "sales.sql",
          onClose: vi.fn(),
          onComplete,
        }),
      );
    });
    const folder = host.querySelector<HTMLInputElement>(
      'input[name="folder"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(folder, "daily");
      folder.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector("form")!.requestSubmit());
    const [url, options] = vi.mocked(api).mock.calls[0];
    expect(url).toBe("/api/query-exports");
    expect(options?.method).toBe("POST");
    expect(JSON.parse(String(options?.body))).toEqual({
      source,
      path: "daily/sales.parquet",
    });
    expect(onComplete).toHaveBeenCalledWith(receipt);
    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      receipt.path,
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("configures the Parquet folder and limits in the built-in DuckDB connection", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const MiB = 1024 * 1024;
  vi.mocked(api)
    .mockResolvedValueOnce({
      exportFolder: "reports/current",
      maxRows: 100_000,
      maxBytes: 128 * MiB,
    })
    .mockResolvedValueOnce({ maxRows: 75_000, maxBytes: 256.5 * MiB });
  try {
    await act(async () => {
      root.render(
        createElement(Connections, {
          open: true,
          onClose: vi.fn(),
          onChanged: vi.fn(),
          onNotify: vi.fn(),
          connections: [
            {
              id: LOCAL_DUCKDB_ID,
              name: "DuckDB",
              engine: "duckdb",
              url: "",
              username: "",
              hasPassword: false,
            },
          ],
        }),
      );
    });
    const edit = document.querySelector<HTMLButtonElement>(
      '[aria-label="Настроить DuckDB"]',
    );
    expect(edit).toBeTruthy();
    await act(async () => edit!.click());
    const folder = document.querySelector<HTMLInputElement>(
      'input[name="exportFolder"]',
    )!;
    expect(folder.value).toBe("reports/current");
    const rows = document.querySelector<HTMLInputElement>(
      'input[name="maxRows"]',
    )!;
    const size = document.querySelector<HTMLInputElement>(
      'input[name="maxSize"]',
    )!;
    expect(rows.value).toBe("100000");
    expect(size.value).toBe("128");
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    await act(async () => {
      setValue.call(folder, "exports/next");
      setValue.call(rows, "75000");
      rows.dispatchEvent(new Event("input", { bubbles: true }));
      setValue.call(size, "256.5");
      size.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => rows.form!.requestSubmit());
    const [url, options] = vi.mocked(api).mock.calls[1];
    expect(url).toBe("/api/settings/query-exports");
    expect(options?.method).toBe("PUT");
    expect(JSON.parse(String(options?.body))).toEqual({
      exportFolder: "exports/next",
      maxRows: 75_000,
      maxBytes: 256.5 * MiB,
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("exports the captured snapshot by default and never includes SQL in its request", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.mocked(api).mockResolvedValue({ path: "exports/sales.parquet", rowCount: 777 });
  try {
    await act(async () => {
      root.render(createElement(SqlQueryExport, {
        name: "sales.sql",
        snapshot: { id: "stored", rowCount: 777 },
        source: { connectionId: "gone", sql: "select a from an_old_table" },
        onClose: vi.fn(),
        onComplete: vi.fn(),
      }));
    });
    expect(host.querySelector('[role="combobox"][aria-label="Данные для экспорта"]')?.textContent)
      .toContain("Сохранённый снимок");
    expect(host.textContent).toContain("777");
    await act(async () => host.querySelector("form")!.requestSubmit());
    const [url, options] = vi.mocked(api).mock.calls[0];
    expect(url).toBe("/api/query-exports");
    expect(JSON.parse(String(options?.body))).toEqual({
      resultSetId: "stored", path: "sales.parquet",
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
