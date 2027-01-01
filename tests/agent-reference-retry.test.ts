// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import AgentAssistant from "../src/client/agents/AgentAssistant";
import { CommentProvider, draftAddress, useComments } from "../src/client/comments/Comments";
import type { AgentComment } from "../src/shared/agent-comments";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import type { AgentTargetContext } from "../src/shared/agents";
vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));
import { api } from "../src/client/api";

let root: Root, host: HTMLDivElement, project: ProjectSync;
let comments: NonNullable<ReturnType<typeof useComments>>;
const commentKey = draftAddress("default");
function Chat() {
  comments = useComments()!;
  return createElement(AgentAssistant);
}
let context: AgentTargetContext, finish: (() => void) | undefined;
let hold: boolean;
let failSend: boolean;
let sent: {
  content: string;
  context: AgentTargetContext;
  clientRequestId: string;
}[];
const chat = {
  id: "chat",
  title: "Analysis",
  profileId: "profile",
  provider: "codex",
};
beforeEach(async () => {
  localStorage.removeItem("miracle:comments:v1:agent-reference");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  project = new ProjectSync();
  context = {
    boardId: "board-a",
    boardNodes: [{ id: "chart-a", title: "Revenue" }],
  };
  hold = false;
  failSend = true;
  finish = undefined;
  sent = [];
  project.register("board", {
    context: () => context,
    flush: () =>
      hold
        ? new Promise<void>((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(),
  });
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path.endsWith("/sql-activity"))
      return { runs: [], activeCount: 0 } as never;
    if (path === "/api/project")
      return { projectRoot: "/work/project" } as never;
    if (path === "/api/agent-profiles")
      return [
        {
          id: "profile",
          provider: "codex",
          name: "Local Codex",
          trusted: true,
        },
      ] as never;
    if (path === "/api/chats")
      return (options?.method === "POST" ? chat : []) as never;
    if (path === "/api/agent-state") return { activeTurn: null } as never;
    if (path.startsWith("/api/project/files?"))
      return { files: ["sql/monthly trips.sql"], truncated: false } as never;
    if (path === "/api/chats/chat/messages") {
      const body = JSON.parse(String(options?.body));
      sent.push(body);
      if (failSend) throw new Error("lost response");
      return { id: "turn", chatId: chat.id, status: "running" } as never;
    }
    if (path === "/api/chats/chat")
      return {
        chat,
        turns: [],
        messages: sent.map((value, i) => ({
          id: `message-${i}`,
          role: "user",
          content: value.content,
          chatId: "chat",
          details: { context: value.context },
        })),
      } as never;
    return {} as never;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(CommentProvider, {
          workspaceId: "agent-reference", activeDraft: () => commentKey, children: createElement(Chat),
        }),
      ),
    ),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-controls="agent-panel"]')!
      .click(),
  );
});
afterEach(async () => {
  finish?.();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function type(value: string) {
  const field = host.querySelector("textarea")!;
  await act(async () => {
    field.focus();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )!.set!.call(field, value);
    field.setSelectionRange(value.length, value.length);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

it("pairs each comment with its own element, keeps failed drafts and waits for an explicit send", async () => {
  const box = { x: 15, y: 8, width: 0, height: 0 };
  const boardId = crypto.randomUUID();
  const first: AgentComment = {
    id: crypto.randomUUID(), text: "Сделай заголовок крупнее",
    target: { kind: "board", boardId, name: "План", box,
      nodes: [{ id: "title", kind: "text", label: "Итоги" }], edges: [] },
  };
  const second: AgentComment = {
    id: crypto.randomUUID(), text: "Добавь график сюда",
    target: { kind: "presentation", boardId: crypto.randomUUID(), name: "Отчёт",
      slideId: "intro", slideTitle: "Продажи", box: { ...box, width: 120, height: 80 }, nodes: [], edges: [] },
  };
  await act(async () => {
    comments.actions.save(first, commentKey, true);
    comments.actions.save(second, commentKey, true);
    comments.actions.save({ ...first, id: crypto.randomUUID(), text: "Личная заметка" }, commentKey, false);
  });
  const chip = () => host.querySelector(".agent-composer .comment-chip");
  expect(chip()?.textContent).toContain("+1");
  expect(sent).toHaveLength(0);
  const submit = () => act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!.click(),
  );
  await submit();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ content: "", context: { comments: [first, second] } });
  expect(chip()?.textContent).toContain(first.text);
  failSend = false;
  await submit();
  expect(sent).toHaveLength(2);
  expect(sent[1].clientRequestId).toBe(sent[0].clientRequestId);
  expect(sent[1].context.comments).toEqual([first, second]);
  expect(chip()).toBeNull();
  expect(host.querySelector(".agent-log .comment-chip")?.textContent).toContain(first.text);
  expect(comments.entries).toHaveLength(3);
  expect(comments.entries.every(item => !item.drafts.length)).toBe(true);
});

it("keeps dismissed target and idempotency token when a new-chat message is retried", async () => {
  await type("Explain");
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[aria-label="Убрать из контекста Revenue"]',
      )!
      .click(),
  );
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!
      .click(),
  );
  expect(sent[0].context.boardNodes).toEqual([]);
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!
      .click(),
  );
  expect(sent).toHaveLength(2);
  expect(sent[1].context.boardNodes).toEqual([]);
  expect(sent[1].clientRequestId).toBe(sent[0].clientRequestId);
});

it.each([false, true])("clears the original board selection only when the new chat accepts it (retry: %s)", async (retry) => {
  await act(async () => {
    context.boardEdges = [{ id: "edge", label: "Связь" }];
    project.contextChanged();
  });
  const chips = () => host.querySelector(".agent-composer .agent-context-chips");
  const send = () => act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!.click(),
  );
  await type("Объясни");
  if (retry) {
    await send();
    expect(chips()?.textContent).toContain("Revenue");
    expect(chips()?.textContent).toContain("Связь");
  }
  failSend = false;
  await send();
  expect(sent.at(-1)?.context).toMatchObject(context);
  expect(chips()).toBeNull();
  expect(host.querySelector(".agent-log .agent-context-chips")?.textContent).toContain("Revenue");
});

it("keeps edge dismissal separate from a node with the same ID across retries", async () => {
  await act(async () => {
    Object.assign(context, { boardEdges: [{ id: "chart-a", label: "Связь" }] });
    project.contextChanged();
  });
  await type("Explain");
  const remove = host.querySelector<HTMLButtonElement>(
    '[aria-label="Убрать стрелку Связь из контекста"]',
  );
  expect(remove).not.toBeNull();
  await act(async () => remove!.click());
  const submit = () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!
      .click();
  await act(async () => submit());
  await act(async () => submit());
  expect(sent).toHaveLength(2);
  for (const attempt of sent) {
    expect(attempt.context.boardEdges).toEqual([]);
    expect(attempt.context.boardNodes).toEqual([
      { id: "chart-a", title: "Revenue" },
    ]);
  }
  expect(sent[1].clientRequestId).toBe(sent[0].clientRequestId);
});

it("uses a fresh request identity when the same draft targets a different edge", async () => {
  const select = async (id: string) => {
    await act(async () => {
      Object.assign(context, { boardEdges: [{ id, label: "Стрелка" }] });
      project.contextChanged();
    });
  };
  const submit = () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Отправить сообщение"]')!
      .click();
  await select("first-edge");
  await type("Explain");
  await act(async () => submit());
  await select("second-edge");
  await act(async () => submit());
  expect(sent.map((attempt) => attempt.context.boardEdges?.[0]?.id)).toEqual([
    "first-edge",
    "second-edge",
  ]);
  expect(sent[1].clientRequestId).not.toBe(sent[0].clientRequestId);
});
