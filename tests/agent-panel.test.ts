// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  ProjectSync,
  ProjectSyncContext,
} from "../src/client/agents/ProjectSync";
import AgentAssistant from "../src/client/agents/AgentAssistant";
import { useAgentTabs } from "../src/client/agents/useAgentTabs";
import { WorkspaceFileTab } from "../src/client/components/WorkspaceFileTab";
import type { PaneView } from "../src/client/workspace-panes";
import { setMemoryPressure } from "../src/client/memory-pressure";
vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));
import { api } from "../src/client/api";
describe("local agent panel", () => {
  let host: HTMLDivElement, root: Root;
  let project: ProjectSync;
  beforeEach(() => {
    project = new ProjectSync();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.mocked(api).mockImplementation(async (path) => {
      if (path.endsWith("/sql-activity"))
        return { runs: [], activeCount: 0 } as never;
      if (path === "/api/project")
        return { projectRoot: "/work/project" } as never;
      if (path === "/api/agent-profiles")
        return [
          {
            id: "other",
            name: "Other Claude",
            provider: "claude",
            command: "claude",
            trusted: true,
          },
          {
            id: "profile",
            name: "Local Codex",
            provider: "codex",
            command: "codex --model test",
            trusted: true,
          },
        ] as never;
      if (path === "/api/chats")
        return [
          {
            id: "chat",
            title: "Analysis",
            profileId: "profile",
            provider: "codex",
          },
        ] as never;
      if (path === "/api/agent-state")
        return {
          activeTurn: { id: "turn", chatId: "chat", status: "waiting" },
        } as never;
      if (path === "/api/chats/chat")
        return {
          chat: {
            id: "chat",
            title: "Analysis",
            profileId: "profile",
            provider: "codex",
          },
          messages: [
            {
              id: "approval",
              turnId: "turn",
              role: "approval",
              content: "Run command?",
              details: { approvalId: "approve" },
            },
          ],
          turns: [],
        } as never;
      return {} as never;
    });
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    setMemoryPressure(false);
    vi.useRealTimers();
    host.remove();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });
  it.each([false, true])("suspends a hidden chat without losing drafts or events (pressure %s)", async low => {
    const render = (inactive: boolean) => act(async () => root.render(createElement(
      ProjectSyncContext.Provider, { value: project }, createElement(AgentAssistant, { inactive }),
    )));
    await render(false);
    await act(async () => host.querySelector<HTMLButtonElement>(".agent-toggle")!.click());
    const draft = host.querySelector("textarea")!;
    const message = (id: number) => project.emit({
      id, type: "agent.event", data: {
        id: "stream-" + id, chatId: "chat", turnId: "turn", role: "assistant",
        content: "Сообщение " + id, createdAt: "now",
      },
    });
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(draft, "Черновик");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
      for (let id = 1; id <= 100; id++) message(id);
    });
    draft.setSelectionRange(2, 5);
    vi.useFakeTimers();
    const panel = host.querySelector("#agent-panel")!;
    const size = panel.querySelectorAll("*").length;
    await render(true);
    expect(panel.querySelector("textarea")).toBe(draft);
    await act(async () => {
      if (low) setMemoryPressure(true);
      else await vi.advanceTimersByTimeAsync(5001);
    });
    expect(panel.querySelectorAll("*").length).toBeLessThan(size / 2);
    expect(panel.querySelector(".agent-log, textarea")).toBeNull();
    await act(async () => message(101));
    await render(false);
    expect(panel.querySelector(".agent-log")?.textContent).toContain("Сообщение 101");
    const restored = panel.querySelector("textarea")!;
    expect(restored.value).toBe("Черновик");
    expect([restored.selectionStart, restored.selectionEnd]).toEqual([2, 5]);
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/chats/chat")).toHaveLength(1);
  });
  it("moves the same live chat and draft between the floating window and a column", async () => {
    const column = document.body.appendChild(document.createElement("div"));
    const changeDock = vi.fn(),
      focusColumn = vi.fn();
    const subscribe = vi.spyOn(project, "subscribe");
    const render = (docked: boolean) =>
      act(async () =>
        root.render(
          createElement(
            ProjectSyncContext.Provider,
            { value: project },
            createElement(AgentAssistant, {
              docked,
              dockHost: column,
              onDockChange: changeDock,
              onDockFocus: focusColumn,
            }),
          ),
        ),
      );
    const click = async (container: HTMLElement, label: string) => {
      const button = container.querySelector<HTMLButtonElement>(
        `[aria-label="${label}"]`,
      );
      expect(button, label).toBeTruthy();
      await act(async () => button!.click());
    };
    try {
      await render(false);
      await act(async () =>
        host.querySelector<HTMLButtonElement>(".agent-toggle")!.click(),
      );
      const panel = host.querySelector("#agent-panel");
      const draft = host.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(draft, "Черновик про продажи");
        draft.dispatchEvent(new Event("input", { bubbles: true }));
      });
      draft.setSelectionRange(3, 8);
      const listeners = subscribe.mock.calls.length;
      await click(host, "Открыть в колонке");
      expect(changeDock).toHaveBeenLastCalledWith(true);
      await render(true);
      expect(column.querySelector("#agent-panel")).toBe(panel);
      expect(column.querySelector("textarea")).toBe(draft);
      expect(draft.value).toBe("Черновик про продажи");
      expect(draft.selectionStart).toBe(3);
      expect(draft.selectionEnd).toBe(8);
      expect(host.querySelector(".agent-toggle")).toBeNull();
      await act(async () => {
        draft.focus();
        draft.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
        project.emit({
          id: 1,
          type: "agent.event",
          data: {
            id: "stream",
            chatId: "chat",
            turnId: "turn",
            role: "assistant",
            content: "Данные готовы",
            createdAt: "now",
          },
        });
      });
      expect(focusColumn).toHaveBeenCalled();
      expect(column.querySelector(".agent-log")?.textContent).toContain(
        "Данные готовы",
      );
      await click(column, "Вернуть в плавающее окно");
      expect(changeDock).toHaveBeenLastCalledWith(false);
      await render(false);
      expect(host.querySelector("#agent-panel")).toBe(panel);
      expect(host.querySelector("textarea")).toBe(draft);
      expect(subscribe).toHaveBeenCalledTimes(listeners);
      await click(host, "Открыть в колонке");
      await render(true);
      expect(column.querySelector("[data-close-docked-chat]")).toBeNull();
      await act(async () => {
        draft.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(changeDock).toHaveBeenLastCalledWith(false);
      await render(false);
      expect(document.querySelector("#agent-panel")).toBeNull();
      await act(async () =>
        host.querySelector<HTMLButtonElement>(".agent-toggle")!.click(),
      );
      expect(host.querySelector("textarea")?.value).toBe(
        "Черновик про продажи",
      );
    } finally {
      column.remove();
    }
  });
  it("opens a restored chat column and collapses the launcher when another view replaces it", async () => {
    const column = document.body.appendChild(document.createElement("div"));
    project.register("board", {
      context: () => ({
        boardId: "sales",
        boardNodes: [
          { id: "kept", title: "Заказы" },
          { id: "omitted", title: "Возвраты" },
        ],
      }),
      flush: async () => {},
    });
    try {
      const render = (docked: boolean) =>
        act(async () =>
          root.render(
            createElement(
              ProjectSyncContext.Provider,
              { value: project },
              createElement(AgentAssistant, {
                docked,
                dockHost: column,
                onDockChange: vi.fn(),
              }),
            ),
          ),
        );
      await render(true);
      expect(
        column.querySelector('[aria-label="Чат локального агента"]'),
      ).not.toBeNull();
      const field = column.querySelector("textarea")!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(
          HTMLTextAreaElement.prototype,
          "value",
        )!.set!.call(field, "Сравни январь и февраль");
        field.dispatchEvent(new Event("input", { bubbles: true }));
        column
          .querySelector<HTMLButtonElement>(
            '[aria-label="Убрать из контекста Возвраты"]',
          )!
          .click();
      });
      await render(false);
      expect(document.querySelector("#agent-panel")).toBeNull();
      expect(
        host.querySelector(".agent-toggle")?.getAttribute("aria-expanded"),
      ).toBe("false");
      await render(true);
      expect(column.querySelector("textarea")?.value).toBe(
        "Сравни январь и февраль",
      );
      expect(
        column.querySelector(".agent-placement-bar")?.textContent,
      ).toContain("Analysis");
      expect(
        column.querySelector('[aria-label="Убрать из контекста Заказы"]'),
      ).not.toBeNull();
      expect(
        column.querySelector('[aria-label="Убрать из контекста Возвраты"]'),
      ).toBeNull();
    } finally {
      column.remove();
    }
  });
  it("keeps background agent outcomes until viewed, then times only visible results", async () => {
    vi.useFakeTimers();
    const column = document.createElement("div");
    const pane: PaneView = { mode: "chat", focusedPane: "chat" };
    function Window({ visible }: { visible: boolean }) {
      const [view, setView] = useState(pane);
      const agents = useAgentTabs(view, setView, () => {}, () => {});
      useEffect(() => {
        agents.restore({ tabs: [{ slot: "chat", key: "left", chatId: "chat" }] }, pane);
      }, []);
      const tab = agents.tabs[0];
      if (!tab) return null;
      return createElement(ProjectSyncContext.Provider, { value: project },
        createElement(AgentAssistant, {
          tab, inactive: !visible, docked: true, dockHost: column, onTabStatus: agents.reportStatus,
        }),
        createElement(WorkspaceFileTab, {
          chat: true, chatId: tab.chatId, chatStatus: agents.status(tab),
          active: visible, name: "Analysis", path: "Analysis", dirty: false,
          onClose: vi.fn(), onSelect: vi.fn(), onDragStart: vi.fn(),
        }),
      );
    }
    const render = (visible: boolean) => act(async () => root.render(createElement(Window, { visible })));
    const turn = (id: number, status: string) => act(async () => project.emit({
      id, type: "turn.updated", data: { id: id < 4 ? "turn" : "another", chatId: "chat", status },
    }));
    const status = () => host.querySelector<HTMLElement>(".query-tab")?.dataset.tabStatus;
    await render(false);
    await turn(1, "running");
    expect(status()).toBe("running");
    expect(host.querySelector(".tab-status-icon.spin")).not.toBeNull();
    expect(host.querySelector(".agent-emblem")).not.toBeNull();
    await turn(2, "waiting");
    expect(status()).toBe("waiting");
    expect(host.querySelector('[role="tab"]')?.getAttribute("aria-description")).toBe("Ожидает разрешения");
    await turn(3, "completed");
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(status()).toBe("success");
    await render(true);
    expect(status()).toBeUndefined();
    await turn(4, "running");
    await turn(5, "failed");
    await act(async () => vi.advanceTimersByTimeAsync(2999));
    expect(status()).toBe("error");
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(status()).toBeUndefined();
    expect(host.querySelector(".tab-status-icon")).toBeNull();
  });
  it("keeps a completed task on the floating launcher until the chat opens", async () => {
    vi.useFakeTimers();
    await act(async () => root.render(createElement(
      ProjectSyncContext.Provider, { value: project }, createElement(AgentAssistant, { onDockChange: vi.fn() }),
    )));
    const toggle = host.querySelector<HTMLButtonElement>(".agent-toggle")!;
    await act(async () => project.emit({
      id: 1, type: "turn.updated", data: { id: "turn", chatId: "chat", status: "completed" },
    }));
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(toggle.dataset.tabStatus).toBe("success");
    expect(toggle.getAttribute("aria-label")).toContain("Задача выполнена");
    await act(async () => toggle.click());
    expect(host.querySelector(".agent-placement-bar")?.hasAttribute("data-tab-status")).toBe(false);
    await act(async () => toggle.click());
    expect(toggle.dataset.tabStatus).toBeUndefined();
  });
  it("shows waiting state, native approvals and closes without cancelling the running agent", async () => {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(AgentAssistant),
        ),
      ),
    );
    const toggle = host.querySelector<HTMLButtonElement>(
      'button[aria-controls="agent-panel"]',
    )!;
    expect(toggle.getAttribute("aria-label")).toContain("Ожидает разрешения");
    expect(toggle.dataset.tabStatus).toBe("waiting");
    expect(toggle.querySelector(".tab-status-icon")).not.toBeNull();
    await act(async () => toggle.click());
    expect(host.querySelector('[role="complementary"]')).not.toBeNull();
    const allow = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Разрешить",
    )!;
    await act(async () => allow.click());
    expect(api).toHaveBeenCalledWith(
      "/api/agent-approvals/approve",
      expect.objectContaining({ method: "POST", body: '{"decision":"allow"}' }),
    );
    const close = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Закрыть чат агента"]',
    )!;
    await act(async () => close.click());
    expect(host.querySelector('[role="complementary"]')).toBeNull();
    expect(
      vi.mocked(api).mock.calls.some(([path]) => path.includes("/cancel")),
    ).toBe(false);
  });
  it("upserts streamed assistant text by message id and exposes unread completion while closed", async () => {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(AgentAssistant),
        ),
      ),
    );
    const toggle = host.querySelector<HTMLButtonElement>(
      'button[aria-controls="agent-panel"]',
    )!;
    await act(async () => toggle.click());
    const message = {
      id: "stream",
      chatId: "chat",
      turnId: "turn",
      role: "assistant",
      content: "First",
      createdAt: "now",
    };
    await act(async () => {
      project.emit({ id: 1, type: "agent.event", data: message });
      project.emit({
        id: 2,
        type: "agent.event",
        data: { ...message, content: "First and second" },
      });
    });
    expect(host.querySelectorAll("article.assistant")).toHaveLength(1);
    expect(host.querySelector("article.assistant")?.textContent).toContain(
      "First and second",
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Закрыть чат агента"]',
        )!
        .click(),
    );
    await act(async () =>
      project.emit({
        id: 3,
        type: "agent.event",
        data: { ...message, content: "Done" },
      }),
    );
    expect(host.querySelector('[aria-label="Новое сообщение"]')).not.toBeNull();
  });
  it("retains focus context even when focus changes while pending editor and board writes finish", async () => {
    let target = "original",
      finish!: () => void;
    const flush = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    project.register("editor", {
      context: () => ({ editorDocumentId: target, selection: "selected SQL" }),
      flush,
    });
    project.register("board", {
      context: () => ({ boardId: "board" }),
      flush: async () => {},
    });
    const pending = project.prepare();
    target = "another";
    finish();
    await expect(pending).resolves.toEqual({
      editorDocumentId: "original",
      selection: "selected SQL",
      boardId: "board",
    });
  });
  it("shows connection failure with a concrete retry control", async () => {
    vi.mocked(api).mockRejectedValue(new Error("CLI service unavailable"));
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(AgentAssistant),
        ),
      ),
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'button[aria-controls="agent-panel"]',
        )!
        .click(),
    );
    expect(host.textContent).toContain("CLI service unavailable");
    expect(
      [...host.querySelectorAll("button")].some(
        (b) => b.textContent === "Повторить подключение",
      ),
    ).toBe(true);
  });
  it("retries the selected transcript, even if its directory entry did not change", async () => {
    const original = vi.mocked(api).getMockImplementation()!;
    let failed = false;
    vi.mocked(api).mockImplementation((path, options) => {
      if (path === "/api/chats/chat" && !failed) {
        failed = true;
        return Promise.reject(new Error("Не удалось прочитать сообщения"));
      }
      return original(path, options);
    });
    await act(async () => root.render(createElement(AgentAssistant)));
    await act(async () => host.querySelector<HTMLButtonElement>(".agent-toggle")!.click());
    expect(host.textContent).toContain("Не удалось прочитать сообщения");
    expect(host.textContent).not.toContain("С чего начнём");
    const retry = [...host.querySelectorAll("button")].find(b => b.textContent === "Повторить подключение");
    await act(async () => retry!.click());
    expect(host.textContent).not.toContain("Не удалось прочитать сообщения");
    expect(host.textContent).toContain("Run command?");
    expect(vi.mocked(api).mock.calls.filter(([path]) => path === "/api/chats/chat")).toHaveLength(2);
  });
  it("does not resurrect a completed turn from a delayed active-state refresh", async () => {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(AgentAssistant),
        ),
      ),
    );
    const original = vi.mocked(api).getMockImplementation()!;
    let resolve!: (value: unknown) => void;
    vi.mocked(api).mockImplementation((path, options) =>
      path === "/api/agent-state"
        ? (new Promise((r) => {
            resolve = r;
          }) as never)
        : original(path, options),
    );
    await act(async () =>
      project.emit({ id: 1, type: "chat.updated", data: { id: "chat" } }),
    );
    await act(async () =>
      project.emit({
        id: 2,
        type: "turn.updated",
        data: { id: "turn", chatId: "chat", status: "completed" },
      }),
    );
    await act(async () =>
      resolve({
        activeTurn: { id: "turn", chatId: "chat", status: "running" },
      }),
    );
    expect(
      host
        .querySelector('button[aria-controls="agent-panel"]')
        ?.getAttribute("aria-label"),
    ).not.toContain("Работает");
  });
  it("keeps only unresolved native prompts actionable when one turn requests another approval", async () => {
    await act(async () =>
      root.render(
        createElement(
          ProjectSyncContext.Provider,
          { value: project },
          createElement(AgentAssistant),
        ),
      ),
    );
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'button[aria-controls="agent-panel"]',
        )!
        .click(),
    );
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent === "Разрешить")!
        .click(),
    );
    await act(async () =>
      project.emit({
        id: 1,
        type: "agent.event",
        data: {
          id: "second-approval",
          chatId: "chat",
          turnId: "turn",
          role: "approval",
          content: "Next permission",
          details: { approvalId: "second" },
        },
      }),
    );
    expect(
      [...host.querySelectorAll("button")].filter(
        (b) => b.textContent === "Разрешить",
      ),
    ).toHaveLength(1);
  });
  it.each(["close", "escape", "outside", "chat"])(
    "keeps a pending profile save mounted when dismissed through %s",
    async (dismissal) => {
      const original = vi.mocked(api).getMockImplementation()!;
      let rejectSave!: (error: Error) => void;
      vi.mocked(api).mockImplementation((path, options) =>
        path === "/api/agent-profiles/profile" && options?.method === "PATCH"
          ? (new Promise((_resolve, reject) => {
              rejectSave = reject;
            }) as never)
          : original(path, options),
      );
      await act(async () => root.render(createElement(AgentAssistant)));
      const toggle = host.querySelector<HTMLButtonElement>(
        'button[aria-controls="agent-panel"]',
      )!;
      await act(async () => toggle.click());
      const openSettings = async () => {
        await act(async () => {
          const trigger = host.querySelector<HTMLButtonElement>(
            'button[aria-label="Выбрать профиль агента"]',
          )!;
          expect(trigger.textContent).toContain("Local Codex");
          trigger.focus();
          trigger.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
          );
        });
        await act(async () =>
          [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
            .find((item) => item.textContent?.includes("Настроить агента"))!
            .click(),
        );
        const dialog = host.querySelector<HTMLElement>(
          ".agent-settings-dialog",
        )!;
        expect(dialog).not.toBeNull();
        expect(dialog.parentElement?.id).toBe("agent-panel");
        expect(
          dialog.querySelector('li[aria-current="true"]')?.textContent,
        ).toContain("Local Codex");
        expect(dialog.querySelector("input, textarea")).toBeNull();
        await act(async () =>
          dialog
            .querySelector<HTMLButtonElement>(
              'button[aria-label="Изменить профиль · Local Codex"]',
            )!
            .click(),
        );
        return dialog;
      };
      const dialog = await openSettings();
      await act(async () => {
        const name = dialog.querySelector("input")!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Renamed");
        name.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () =>
        [...dialog.querySelectorAll<HTMLButtonElement>("button")]
          .find((button) => button.textContent === "Сохранить и проверить")!
          .click(),
      );
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
      await act(async () => {
        if (dismissal === "close")
          dialog
            .querySelector<HTMLButtonElement>(
              'button[aria-label="Закрыть настройки"]',
            )!
            .click();
        else if (dismissal === "escape")
          dialog.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            }),
          );
        else if (dismissal === "outside")
          document.body.dispatchEvent(
            new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
          );
        else toggle.click();
      });
      expect(host.querySelector(".agent-settings-dialog")).toBe(dialog);
      expect(dialog.querySelector("input")!.matches(":disabled")).toBe(true);
      expect(
        vi
          .mocked(api)
          .mock.calls.filter(
            ([path, options]) =>
              path === "/api/agent-profiles/profile" &&
              options?.method === "PATCH",
          ),
      ).toHaveLength(1);
      await act(async () => rejectSave(new Error("Profile save failed")));
      expect(dialog.textContent).toContain("Profile save failed");
      expect(dialog.querySelector("input")!.matches(":disabled")).toBe(false);
      await act(async () =>
        dialog
          .querySelector<HTMLButtonElement>(
            'button[aria-label="Закрыть настройки"]',
          )!
          .click(),
      );
      expect(host.querySelector(".agent-settings-dialog")).toBeNull();
      // Radix restores focus asynchronously after the dialog unmounts.
      await act(async () =>
        vi.waitFor(() =>
          expect(document.activeElement).toBe(
            host.querySelector("#agent-message"),
          ),
        ),
      );
      const reopened = await openSettings();
      expect(reopened.querySelector("input")!.value).toBe("Local Codex");
      expect(
        vi
          .mocked(api)
          .mock.calls.filter(
            ([path, options]) =>
              path === "/api/agent-profiles/profile" &&
              options?.method === "PATCH",
          ),
      ).toHaveLength(1);
    },
  );
});
