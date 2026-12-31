// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommentProvider, draftAddress, useCommentDraft, useComments } from "../src/client/comments/Comments";
import CommentChips from "../src/client/comments/CommentChips";
import CommentOverlay from "../src/client/comments/CommentOverlay";
import type { AgentComment } from "../src/shared/agent-comments";

vi.mock("../src/client/agents/AgentWindowBridge", () => ({ openAgentObjectLink: async () => {} }));

const key = draftAddress("one");
const other = draftAddress("two", "other");
const boardId = crypto.randomUUID();
const note = (text: string): AgentComment => ({
  id: crypto.randomUUID(), text, target: {
    kind: "board", boardId, name: "План", box: { x: 10, y: 30, width: 0, height: 0 },
    nodes: [], edges: [],
  },
});
let host: HTMLDivElement, root: Root;
let store: NonNullable<ReturnType<typeof useComments>>;
function Draft() {
  store = useComments()!;
  const notes = useCommentDraft(key);
  return createElement(CommentChips, { notes, draft: key });
}
async function render(workspaceId = "one") {
  await act(async () => root.render(createElement(CommentProvider, {
    key: workspaceId, workspaceId, activeDraft: () => key, children: createElement(Draft),
  })));
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps pins off the working surface, shows block comments at the edge and preserves free points", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  const table = note("Проверить итог"), free = note("Добавить пояснение");
  if (table.target.kind !== "board") throw new Error("Expected board");
  table.target.nodes = [{ id: "table", label: "Таблица", kind: "result" }];
  const outline = { x: 100, y: 80, width: 400, height: 240 };
  table.target.box = { x: 300, y: 200, width: 0, height: 0 };
  free.target.box = { x: 65, y: 340, width: 0, height: 0 };
  await act(async () => {
    store.actions.save(table, key, true);
    store.actions.save(free, key, false);
  });
  const show = async (enabled: boolean) => {
    await act(async () => root.render(createElement(CommentProvider, {
      key: "one", workspaceId: "one", activeDraft: () => key,
      children: createElement(CommentOverlay, {
        scope: boardId, enabled, matches: () => true,
        project: target => ({ ...target.box, outlines: target.kind === "board" && target.nodes.length ? [outline] : [] }),
        hit: () => undefined, selected: () => undefined, finish: vi.fn(), restore: vi.fn(), reveal: vi.fn(),
      }),
    })));
  };
  const pins = () => [...host.querySelectorAll<HTMLButtonElement>(".comment-pin")];
  await show(true);
  expect(pins()).toHaveLength(2);
  expect(parseFloat(pins()[0].style.left)).toBeGreaterThanOrEqual(outline.x + outline.width);
  expect(parseFloat(pins()[0].style.top)).toBeLessThanOrEqual(outline.y);
  expect(pins()[1].style.left).toBe("65px");
  expect(pins()[1].style.top).toBe("340px");
  await show(false);
  expect(pins()).toHaveLength(0);
  await act(async () => store.actions.show(table));
  expect(pins()).toHaveLength(1);
  const field = host.querySelector("textarea")!;
  expect(field.rows).toBe(1);
  expect(field.value).toBe(table.text);
  expect(field.form?.getAttribute("aria-label")).toContain("Таблица");
  expect(field.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(false);
  expect(field.form?.querySelector(".comment-editor-header")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Закрыть"]')!.click());
  expect(pins()).toHaveLength(0);
  await show(true);
  expect(pins()).toHaveLength(2);
});

it("persists local comments per project and only attaches notes checked for this chat", async () => {
  const personal = note("Только мне"), message = note("В чат"), another = note("Другой чат");
  await act(async () => {
    store.actions.save(personal, key, false);
    store.actions.save(message, key, true);
    store.actions.save(another, other, true);
  });
  expect(host.textContent).toBe("В чат");
  await render("two");
  expect(store.entries).toHaveLength(0);
  await render();
  expect(store.entries).toHaveLength(3);
  expect(host.textContent).toBe("В чат");
  await act(async () => store.actions.detach(key));
  expect(host.querySelector(".comment-chip")).toBeNull();
  expect(store.entries).toHaveLength(3);
  expect(store.entries[2].drafts).toEqual([other]);
});

it("leaves later edits and additions in the draft when the previous send completes", async () => {
  const a = note("А"), b = note("Б"), c = note("В");
  await act(async () => {
    store.actions.save(a, key, true);
    store.actions.save(b, key, true);
    store.actions.save({ ...a, text: "Уточнение" }, key, true);
    store.actions.save(c, key, true);
    store.actions.sent([key], [a, b]);
  });
  const button = host.querySelector<HTMLButtonElement>(".comment-chip")!;
  expect(button.textContent).toBe("Уточнение+1");
  button.getBoundingClientRect = () => new DOMRect(30, 500, 140, 30);
  await act(async () => button.click());
  const list = document.querySelector<HTMLElement>(".comment-list")!;
  expect([...list.querySelectorAll("p")].map(p => p.textContent)).toEqual(["Уточнение", "В"]);
  await act(async () => list.querySelector<HTMLButtonElement>('[aria-label="Убрать из сообщения"]')!.click());
  expect(host.textContent).toBe("В");
  expect(store.entries.map(item => item.note.text)).toEqual(["Уточнение", "Б", "В"]);
});
