// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createSqlModelRetention, SQL_IDLE_MS } from "../src/client/components/sql-model-retention";
import { setMemoryPressure } from "../src/client/memory-pressure";

let monaco: typeof import("monaco-editor/editor/editor.api.js");
const documents = new Map<string, string>();
function lookup(path: string) {
  return monaco.editor.getModel(monaco.Uri.parse(path));
}
const retention = createSqlModelRetention(lookup, path => documents.get(path));
function create(id: number, sql = "select 1") {
  const path = `miracle-query://test/query-${id}.sql`;
  documents.set(path, sql);
  const model = monaco.editor.createModel(sql, "plaintext", monaco.Uri.parse(path));
  return { path, model };
}
beforeAll(async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  monaco = await import("monaco-editor/editor/editor.api.js");
});
beforeEach(() => {
  vi.useFakeTimers();
  return retention.listen();
});
afterEach(() => {
  setMemoryPressure(false);
  for (const model of monaco.editor.getModels()) model.dispose();
  documents.clear();
  vi.useRealTimers();
});

it("reclaims inactive SQL models after the grace period while keeping the open documents", () => {
  const count = 20;
  for (let id = 0; id < count; id++) {
    const { path } = create(id, "select id, name from demo;\n".repeat(5000));
    if (id !== count - 1) retention.idle(path);
  }
  vi.advanceTimersByTime(SQL_IDLE_MS - 1);
  expect(monaco.editor.getModels()).toHaveLength(count);
  vi.advanceTimersByTime(1);
  expect(monaco.editor.getModels()).toHaveLength(1);
  expect(documents.size).toBe(count);
});

it("preserves Monaco undo and redo when memory is low", async () => {
  const { model, path } = create(1);
  model.pushEditOperations(null, [{ range: model.getFullModelRange(), text: "select 2" }], () => null);
  model.pushStackElement();
  documents.set(path, "select 2");
  retention.idle(path);
  setMemoryPressure(true);
  expect(lookup(path)).toBe(model);
  await model.undo();
  expect(model.getValue()).toBe("select 1");
  documents.set(path, model.getValue());
  retention.idle(path);
  vi.advanceTimersByTime(0);
  expect(lookup(path)).toBe(model);
  await model.redo();
  expect(model.getValue()).toBe("select 2");
});
