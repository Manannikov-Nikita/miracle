// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  useAgentChat,
  type AgentChatState,
} from "../src/client/agents/useAgentChat";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import type { AgentContextSnapshot } from "../src/shared/agent-context";
import type { AgentConversation } from "../src/shared/agents";

vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));
import { api } from "../src/client/api";

const usage = (usedTokens: number): AgentContextSnapshot => ({
  provider: "codex",
  usedTokens,
  contextWindow: 128000,
  measuredAt: "2026-11-11T20:00:00Z",
  estimates: { conversation: 500, project: 200, tools: 100, instructions: 100 },
});
const saved = (): AgentConversation => ({
  chat: {
    id: "chat",
    profileId: "profile",
    provider: "codex",
    title: "Context",
    createdAt: "now",
    updatedAt: "now",
  },
  messages: [
    {
      id: "user",
      chatId: "chat",
      turnId: "turn",
      role: "user",
      content: "Read my project",
      createdAt: "now",
      details: {
        context: { filePaths: ["report.sql"] },
        contextUsage: usage(1000),
      },
    },
  ],
  turns: [],
});
let host: HTMLDivElement,
  root: Root,
  state: AgentChatState,
  project: ProjectSync;
let delayed: ((value: AgentConversation) => void) | undefined;
let delayReads = false;
function Probe() {
  state = useAgentChat();
  return null;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  project = new ProjectSync();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  delayReads = false;
  delayed = undefined;
  vi.mocked(api).mockImplementation(async (path) => {
    if (path === "/api/project") return { projectRoot: "/fixture" } as never;
    if (path === "/api/agent-profiles") return [] as never;
    if (path === "/api/chats") return [saved().chat] as never;
    if (path === "/api/agent-state") return { activeTurn: null } as never;
    if (path === "/api/chats/chat")
      return (
        delayReads
          ? new Promise((resolve) => {
              delayed = resolve;
            })
          : saved()
      ) as never;
    throw new Error(path);
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
async function mount() {
  await act(async () =>
    root.render(
      createElement(
        ProjectSyncContext.Provider,
        { value: project },
        createElement(Probe),
      ),
    ),
  );
}
async function update(
  contextUsage: AgentContextSnapshot | null,
  chatId = "chat",
) {
  await act(async () =>
    project.emit({
      id: 2,
      type: "agent.context.updated",
      data: { chatId, messageId: "user", contextUsage },
    }),
  );
}

it("updates the list and selected transcript from complete chat and turn events without rereading history", async () => {
  await mount();
  vi.mocked(api).mockClear();
  const originalChat = saved().chat;
  const other = { ...originalChat, id: "another", title: "From another window" };
  const chat = { ...originalChat, title: "Live title", updatedAt: "2099-01-01" };
  const turn = { id: "turn", chatId: chat.id, context: {}, createdAt: "now" };
  await act(async () => {
    project.emit({ id: 1, type: "chat.updated", data: other });
    project.emit({ id: 2, type: "chat.updated", data: chat });
    for (const [index, status] of ["running", "waiting", "running", "completed"].entries()) {
      project.emit({ id: 3 + index, type: "turn.updated", data: { ...turn, status } });
    }
  });
  expect(vi.mocked(api).mock.calls.map(([url]) => url)).toEqual([]);
  expect(state.conversation?.turns).toEqual([{ ...turn, status: "completed" }]);
  expect(state.conversation?.chat).toEqual(chat);
  expect(state.chats).toContainEqual(other);
  expect(state.active).toBeNull();
});

it("shares the startup read with the first handshake and refreshes the transcript once on reconnect", async () => {
  await mount();
  vi.mocked(api).mockClear();
  await act(async () => project.rehydrate(Promise.resolve(true)));
  expect(vi.mocked(api).mock.calls).toHaveLength(0);
  await act(async () => project.rehydrate());
  const paths = vi.mocked(api).mock.calls.map(([url]) => url);
  expect(paths.filter(url => url === "/api/chats")).toHaveLength(1);
  expect(paths.filter(url => url === "/api/chats/chat")).toHaveLength(1);
});

it("retains newly streamed turns, chat metadata and messages while the reconnect snapshots arrive", async () => {
  await mount();
  const old = saved();
  const fetch = vi.mocked(api).getMockImplementation()!;
  let returnList!: (value: unknown) => void;
  vi.mocked(api).mockImplementation((path, options) => path === "/api/chats"
    ? new Promise(resolve => { returnList = resolve; }) as never : fetch(path, options));
  delayReads = true;
  await act(async () => project.rehydrate());
  const incomingChat = { ...old.chat, title: "During reconnect" };
  await act(async () => {
    project.emit({ id: 2, type: "chat.updated", data: incomingChat });
    returnList([old.chat]);
  });
  const turn = { id: "turn", chatId: "chat", status: "completed", createdAt: "now", context: {} };
  const msg = { id: "new", role: "assistant", turnId: turn.id, chatId: "chat", content: "Arrived", createdAt: "now" };
  await act(async () => {
    project.emit({ id: 3, type: "agent.event", data: msg });
    project.emit({ id: 4, type: "turn.updated", data: turn });
    delayed!({ ...old, chat: incomingChat });
  });
  expect(state.chats[0].title).toBe("During reconnect");
  expect(state.conversation?.messages.at(-1)).toEqual(msg);
  expect(state.conversation?.turns).toEqual([turn]);
  expect(state.active).toBeNull();
});

it("keeps a snapshot ahead of replayed turn, chat and message events on either side of the HTTP response", async () => {
  await mount();
  const old = saved();
  const freshChat = { ...old.chat, title: "Authoritative title", permissionMode: "auto" as const };
  const turn = { id: "turn", chatId: "chat", status: "completed" as const, context: {}, createdAt: "now" };
  const answer = { id: "assistant", chatId: "chat", turnId: turn.id, role: "assistant" as const,
    content: "Complete answer", createdAt: "now" };
  const conversation = { chat: freshChat, turns: [turn], messages: [...old.messages, answer] };
  const original = vi.mocked(api).getMockImplementation()!;
  let finishList!: () => void, finishTranscript!: () => void;
  vi.mocked(api).mockImplementation(async (path, options) => {
    const read = (value: unknown) => {
      (options as { onEventCursor?: (id: number) => void })?.onEventCursor?.(20);
      return value as never;
    };
    if (path === "/api/chats") {
      await new Promise<void>(resolve => { finishList = resolve; });
      return read([freshChat]);
    }
    if (path === "/api/chats/chat") {
      await new Promise<void>(resolve => { finishTranscript = resolve; });
      return read(conversation);
    }
    if (path === "/api/agent-state") return read({ activeTurn: null });
    return original(path, options);
  });
  const replay = (id: number) => {
    project.emit({ id, type: "turn.updated", data: { ...turn, status: "running" } });
    project.emit({ id: id+1, type: "agent.event", data: { ...answer, content: "Comp" } });
    project.emit({ id: id+2, type: "chat.updated", data: old.chat });
  };
  await act(async () => project.rehydrate());
  await act(async () => { replay(1); finishList(); });
  await act(async () => { replay(4); finishTranscript(); });
  const verify = () => {
    expect(state.active).toBeNull();
    expect(state.conversation?.turns).toEqual([turn]);
    expect(state.conversation?.messages.at(-1)).toEqual(answer);
    expect(state.chats[0]).toEqual(freshChat);
    expect(state.conversation?.chat).toEqual(freshChat);
  };
  verify();
  await act(async () => replay(8));
  verify();
  await act(async () => project.emit({ id: 21, type: "agent.event", data: { ...answer, content: "Edited" } }));
  expect(state.conversation?.messages.at(-1)?.content).toBe("Edited");
});

it.each(["running", "waiting"] as const)("retains the newer %s status across different state and conversation cursors", async (status) => {
  await mount();
  const olderStatus = status === "running" ? "waiting" : "running";
  const old = saved();
  const turn = { id: "turn", chatId: "chat", status, context: {}, createdAt: "now" };
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/agent-state" || path === "/api/chats/chat") {
      const isHistory = path === "/api/chats/chat";
      options?.onEventCursor?.(isHistory ? 12 : 4);
      return (isHistory ? { ...old, turns: [turn] } : { activeTurn: { ...turn, status: olderStatus } }) as never;
    }
    return original(path, options);
  });
  await act(async () => project.rehydrate());
  await act(async () => project.emit({ id: 8, type: "turn.updated", data: { ...turn, status: olderStatus } }));
  expect(state.active?.status).toBe(status);
  expect(state.conversation?.turns[0].status).toBe(status);
  await act(async () => project.emit({ id: 13, type: "turn.updated", data: { ...turn, status: olderStatus } }));
  expect(state.active?.status).toBe(olderStatus);
  expect(state.conversation?.turns[0].status).toBe(olderStatus);
});

it("updates context in place without unread notifications or changing user content", async () => {
  await mount();
  await update(usage(2400));
  expect(state.unread).toBe(false);
  expect(state.conversation?.messages).toHaveLength(1);
  expect(state.conversation?.messages[0]).toMatchObject({
    content: "Read my project",
    details: {
      context: { filePaths: ["report.sql"] },
      contextUsage: { usedTokens: 2400 },
    },
  });
});

it("retains a measurement received before the first conversation response", async () => {
  delayReads = true;
  await mount();
  expect(state.conversation).toBeNull();
  await update(usage(3000));
  await act(async () => delayed!(saved()));
  expect(
    state.conversation?.messages[0].details?.contextUsage?.usedTokens,
  ).toBe(3000);
});

it("keeps invalidation ahead of a stale fetch after reconnect", async () => {
  await mount();
  delayReads = true;
  await act(async () => project.rehydrate());
  await update(null);
  await act(async () => delayed!(saved()));
  expect(state.conversation?.messages[0].details?.contextUsage).toBeNull();
  expect(state.unread).toBe(false);
});

it("does not overwrite selected chat metadata with another chat's measurement", async () => {
  await mount();
  await update(usage(9000), "another");
  expect(
    state.conversation?.messages[0].details?.contextUsage?.usedTokens,
  ).toBe(1000);
  expect(state.unread).toBe(false);
});

it("preserves live context metadata when a full message update follows", async () => {
  await mount();
  await update(usage(4000));
  await act(async () =>
    project.emit({
      id: 3,
      type: "agent.event",
      data: {
        ...saved().messages[0],
        details: { context: { filePaths: ["report.sql"] }, additional: true },
      },
    }),
  );
  expect(state.conversation?.messages[0].details).toMatchObject({
    additional: true,
    contextUsage: { usedTokens: 4000 },
  });
});

it("accepts a newer fetched measurement after reconnect instead of pinning cached usage", async () => {
  await mount();
  await update(usage(4000));
  const original = vi.mocked(api).getMockImplementation()!;
  vi.mocked(api).mockImplementation(async (path, options) => {
    if (path === "/api/chats/chat") {
      const value = saved();
      value.messages[0].details!.contextUsage = usage(700);
      return value as never;
    }
    return original(path, options);
  });
  await act(async () => project.rehydrate());
  expect(
    state.conversation?.messages[0].details?.contextUsage?.usedTokens,
  ).toBe(700);
});
