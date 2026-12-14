// @vitest-environment jsdom
import { currentCompletions, completionStatus, startCompletion } from "@codemirror/autocomplete";
import { history, undo } from "@codemirror/commands";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, runScopeHandlers } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import { markdownWikiCompletion } from "../src/client/board/markdown-wiki-completion";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

let view: EditorView;
const access = new Compartment();
function open(doc: string, pos = doc.length, readOnly = false) {
  view = new EditorView({
    parent: document.body,
    doc,
    selection: { anchor: pos },
    extensions: [
      history(),
      access.of(EditorState.readOnly.of(readOnly)),
      markdownWikiCompletion({ path: "docs/Итоги.md", scope: "project", connectionId: "lab" }),
    ],
  });
  view.focus();
}
function key(key: string, ctrlKey = false) {
  return runScopeHandlers(view, new KeyboardEvent("keydown", { key, ctrlKey }), "editor");
}
const ready = () => vi.waitFor(() => expect(completionStatus(view.state)).toBe("active"));

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
  vi.mocked(api).mockReset().mockImplementation(async path => ({
    files: path.startsWith("/api/project/") ? ["docs/Март.md"] : ["team/Март.ipynb"],
  }));
});
afterEach(() => {
  view.destroy();
  Reflect.deleteProperty(Range.prototype, "getClientRects");
  Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
  vi.unstubAllGlobals();
});

it("offers both file sources while typing and replaces only the link in a single undo step", async () => {
  const before = "См. [[ма";
  open("См. ");
  view.dispatch({ changes: { from: 4, insert: "[[ма" }, selection: { anchor: before.length }, userEvent: "input.type" });
  await ready();
  expect(currentCompletions(view.state).map(option => [option.label, option.detail, option.type])).toEqual([
    ["Март.md", "docs", "project"], ["Март.ipynb", "team", "jupyter"],
  ]);
  expect(key("ArrowDown")).toBe(true);
  expect(key("Tab")).toBe(true);
  expect(view.state.doc.toString()).toBe("См. [[jupyter:team/Март.ipynb]]");
  expect(view.state.selection.main.head).toBe(view.state.doc.length);
  expect(undo(view)).toBe(true);
  expect(view.state.doc.toString()).toBe(before);
});

it("offers project files even when Jupyter is still loading", async () => {
  const slow = Promise.withResolvers<{ files: string[] }>();
  vi.mocked(api).mockImplementation(async path => path.startsWith("/api/project/")
    ? { files: ["docs/Март.md"] } : slow.promise);
  open("[[Ма");
  startCompletion(view);
  // CodeMirror keeps the overall status pending while any source is loading.
  const labels = () => currentCompletions(view.state).map(option => option.label);
  await vi.waitFor(() => expect(labels()).toEqual(["Март.md"]));
  slow.resolve({ files: ["team/Март.ipynb"] });
  await ready();
  expect(labels()).toEqual(["Март.md", "Март.ipynb"]);
});

it("keeps a custom alias and trailing text when Ctrl+Space completes a partial path", async () => {
  const doc = "📌 [[Ма старый|Месячный отчёт]] далее";
  open(doc, doc.indexOf(" старый"));
  expect(key(" ", true)).toBe(true);
  await ready();
  expect(key("Enter")).toBe(true);
  expect(view.state.doc.toString()).toBe("📌 [[./Март.md|Месячный отчёт]] далее");
  expect(view.state.sliceDoc(view.state.selection.main.head)).toBe(" далее");
});

it("preserves the escaped alias separator when changing a file inside a Markdown table", async () => {
  const doc = "| Файл |\n| --- |\n| [[Ма старый\\|Отчёт]] |";
  open(doc, doc.indexOf(" старый"));
  startCompletion(view);
  await ready();
  expect(key("Tab")).toBe(true);
  expect(view.state.doc.toString()).toBe(doc.replace("Ма старый", "./Март.md"));
});

it("shows the folder and source and accepts a mouse click on the chosen file", async () => {
  open("[[");
  startCompletion(view);
  await ready();
  const rows = document.querySelectorAll(".markdown-wiki-menu [role=option]");
  expect(rows[0].textContent).toContain("Проект");
  expect(rows[1].textContent).toContain("team");
  expect(rows[1].textContent).toContain("Jupyter");
  rows[1].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  expect(view.state.doc.toString()).toBe("[[jupyter:team/Март.ipynb]]");
});

it("cancels dismissed requests, ignores stale results and closes on read-only changes", async () => {
  const pending = Promise.withResolvers<{ files: string[] }>();
  vi.mocked(api).mockImplementationOnce(() => pending.promise);
  open("[[");
  startCompletion(view);
  await vi.waitFor(() => expect(api).toHaveBeenCalled());
  const signal = vi.mocked(api).mock.calls[0][1]!.signal!;
  expect(key("Escape")).toBe(true);
  expect(signal.aborted).toBe(true);
  pending.resolve({ files: ["late.md"] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(completionStatus(view.state)).toBeNull();
  startCompletion(view);
  await ready();
  expect(currentCompletions(view.state).map(option => option.label)).not.toContain("late.md");
  view.dispatch({ effects: access.reconfigure(EditorState.readOnly.of(true)) });
  await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
  expect(view.state.doc.toString()).toBe("[[");
});

it.each([
  ["---\ntitle: [[ма\n---\n", false], ["`[[ма`", false], ["~~~\n[[ма", false],
  ["$[[ма$", false], ["[[ма", true],
] as const)("skips metadata, code, math and locked files (%s)", async (doc, readOnly) => {
  open(doc, doc.indexOf("ма") + 2, readOnly);
  startCompletion(view);
  await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
  expect(api).not.toHaveBeenCalled();
});
