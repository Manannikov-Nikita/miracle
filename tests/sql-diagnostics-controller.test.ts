import { afterEach, describe, expect, it, vi } from "vitest";
import { attachSqlDiagnostics } from "../src/client/sql-diagnostics-controller";
import type { SchemaTable } from "../src/shared/types";

function fixture(sql = "SELECT city, sum(amount) FROM sales") {
  const makeModel = (value: string) => ({
    value,
    disposed: false,
    getValue() {
      return this.value;
    },
    isDisposed() {
      return this.disposed;
    },
    getPositionAt(offset: number) {
      const lines = this.value.slice(0, offset).split("\n");
      return { lineNumber: lines.length, column: lines.at(-1)!.length + 1 };
    },
  });
  let model = makeModel(sql);
  const listeners = new Map<string, () => void>();
  const listen = (name: string, fn: () => void) => {
    listeners.set(name, fn);
    return { dispose: () => listeners.delete(name) };
  };
  const editor = {
    getModel: () => model,
    onDidChangeModel: (fn: () => void) => listen("model", fn),
    onDidChangeModelContent: (fn: () => void) => listen("content", fn),
    onDidDispose: (fn: () => void) => listen("dispose", fn),
  };
  const markers = vi.fn();
  const api = {
    editor: { setModelMarkers: markers },
    MarkerSeverity: { Error: 8, Warning: 4 },
  };
  let engine: "trino" | "clickhouse" = "trino";
  let tables: SchemaTable[] | undefined;
  const controller = attachSqlDiagnostics(editor as any, api as any, () => ({
    engine,
    tables,
  }));
  return {
    controller,
    api,
    markers,
    listeners,
    get model() {
      return model;
    },
    switchModel(value: string) {
      model = makeModel(value);
      listeners.get("model")?.();
    },
    type(value: string) {
      model.value = value;
      listeners.get("content")?.();
    },
    changeEngine(value: typeof engine) {
      engine = value;
      controller.refresh();
    },
    publishTables(value: SchemaTable[]) {
      tables = value;
      controller.metadataChanged();
    },
    disposeEditor() {
      listeners.get("dispose")?.();
    },
  };
}
afterEach(() => vi.useRealTimers());

describe("SQL diagnostics Monaco lifecycle", () => {
  it("adds and clears stale column markers while background metadata pages arrive", () => {
    vi.useFakeTimers();
    const f = fixture("SELECT price FROM sales");
    const sales = { name: "sales", schema: "demo" };
    vi.advanceTimersByTime(350);
    expect(f.markers).not.toHaveBeenCalled();
    const initial = [{ name: "id", type: "Int32" }];
    f.publishTables([{ ...sales, columns: initial }]);
    vi.advanceTimersByTime(250);
    f.publishTables([{ ...sales, columns: initial }]);
    vi.advanceTimersByTime(100);
    expect(f.markers.mock.lastCall![2]).toEqual([
      expect.objectContaining({ startColumn: 8, endColumn: 13, severity: 8 }),
    ]);
    f.publishTables([{ ...sales, columns: [...initial, { name: "price", type: "Int32" }] }]);
    expect(f.markers).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(350);
    expect(f.markers.mock.lastCall![2]).toEqual([]);
    f.controller.dispose();
  });

  it("debounces typing and publishes only the current text with precise markers", () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.advanceTimersByTime(200);
    expect(f.markers.mock.calls.some((call) => call[2].length)).toBe(false);
    f.type("SELECT\n  city, sum(amount)\nFROM sales");
    vi.advanceTimersByTime(349);
    expect(f.markers.mock.calls.some((call) => call[2].length)).toBe(false);
    vi.advanceTimersByTime(1);
    const result = f.markers.mock.lastCall!;
    expect(result[0]).toBe(f.model);
    expect(result[1]).toBe("miracle-sql-validation");
    expect(result[2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          startLineNumber: 2,
          startColumn: 3,
          endLineNumber: 2,
          endColumn: 7,
          message: expect.stringMatching(/GROUP BY/),
        }),
      ]),
    );
    f.controller.dispose();
  });

  it("clears obsolete markers immediately and removes the warning after correction", () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.advanceTimersByTime(350);
    expect(f.markers.mock.lastCall![2].length).toBeGreaterThan(0);
    f.type("SELECT city, sum(amount) FROM sales GROUP BY city");
    expect(f.markers.mock.lastCall![2]).toEqual([]);
    vi.advanceTimersByTime(350);
    expect(f.markers.mock.lastCall![2]).toEqual([]);
    f.controller.dispose();
  });

  it("clears the previous model on tab change", () => {
    vi.useFakeTimers();
    const f = fixture();
    const previous = f.model;
    vi.advanceTimersByTime(350);
    expect(f.markers.mock.lastCall![2].length).toBeGreaterThan(0);
    f.switchModel("SELECT 1");
    expect(f.markers).toHaveBeenCalledWith(
      previous,
      "miracle-sql-validation",
      [],
    );
    vi.advanceTimersByTime(350);
    expect(f.markers).toHaveBeenCalledTimes(2);
    f.controller.dispose();
  });

  it("rechecks the dialect without changing the SQL model", () => {
    vi.useFakeTimers();
    const f = fixture("SELECT max(b), sum(b) AS b FROM sales");
    vi.advanceTimersByTime(350);
    expect(f.markers).not.toHaveBeenCalled();
    f.changeEngine("clickhouse");
    vi.advanceTimersByTime(350);
    expect(f.markers.mock.lastCall![2]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: 4,
          message: expect.stringMatching(/алиас/i),
        }),
      ]),
    );
    expect(f.model.value).toBe("SELECT max(b), sum(b) AS b FROM sales");
    f.controller.dispose();
  });

  it("cancels pending validation and removes owned markers/listeners on editor disposal", () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.advanceTimersByTime(350);
    f.controller.refresh();
    f.disposeEditor();
    const calls = f.markers.mock.calls.length;
    vi.runAllTimers();
    expect(f.markers).toHaveBeenCalledWith(
      f.model,
      "miracle-sql-validation",
      [],
    );
    expect(f.markers).toHaveBeenCalledTimes(calls);
    expect(f.listeners.size).toBe(0);
    f.controller.dispose();
  });

  it("skips marker writes throughout a burst of edits in clean SQL", () => {
    vi.useFakeTimers();
    const f = fixture("SELECT 1");
    for (let i = 0; i < 30; i++) f.type(`SELECT ${i}`);
    vi.advanceTimersByTime(350);
    f.controller.dispose();
    expect(f.markers).not.toHaveBeenCalled();
  });

  it.each([0, 350])(
    "keeps the shared validation when one view leaves after %i ms",
    (elapsed) => {
      vi.useFakeTimers();
      const f = fixture();
      const listen = () => ({ dispose() {} });
      const sharedModel = f.model;
      const other = attachSqlDiagnostics(
        {
          getModel: () => sharedModel,
          onDidChangeModel: listen,
          onDidChangeModelContent: listen,
          onDidDispose: listen,
        } as any,
        f.api as any,
        () => ({ engine: "trino" }),
      );
      vi.advanceTimersByTime(elapsed);
      f.switchModel("SELECT 1");
      vi.advanceTimersByTime(350);
      expect(f.markers).toHaveBeenCalledTimes(1);
      expect(f.markers.mock.lastCall![0]).toBe(sharedModel);
      expect(f.markers.mock.lastCall![2].length).toBeGreaterThan(0);
      other.dispose();
      expect(f.markers).toHaveBeenLastCalledWith(
        sharedModel,
        "miracle-sql-validation",
        [],
      );
      f.disposeEditor();
    },
  );

  it("does not inspect or mark a model already disposed", () => {
    vi.useFakeTimers();
    const f = fixture();
    f.model.disposed = true;
    f.model.getValue = () => {
      throw new Error("disposed model read");
    };
    vi.advanceTimersByTime(350);
    f.controller.dispose();
    expect(f.markers.mock.calls.filter((call) => call[2].length)).toEqual([]);
  });
});
