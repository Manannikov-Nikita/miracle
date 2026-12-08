// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentMessage } from "../src/shared/agents";
import type { AgentChatState } from "../src/client/agents/useAgentChat";
import AgentWalkthrough from "../src/client/agents/AgentWalkthrough";

const focus = vi.hoisted(() => vi.fn(async (_target: unknown) => {}));
vi.mock("../src/client/agents/AgentWindowBridge", () => ({
  agentBrowserViewId: "view-a",
  requestAgentFocus: focus,
}));
let root: Root, host: HTMLElement;
const interact = vi.fn(async () => {});
const state = { interactWalkthrough: interact } as unknown as AgentChatState;
function message(
  index: number,
  viewId = "view-a",
  status: "active" | "completed" = "active",
): AgentMessage {
  return {
    id: "message",
    turnId: "turn",
    chatId: "chat",
    role: "walkthrough",
    createdAt: "now",
    content: "",
    details: {
      walkthrough: {
        index,
        revision: index,
        status,
        viewId,
        steps: ["Первый график", "Второй график"].map((text, i) => ({
          target: { windowId: "board", nodeId: String(i) },
          text,
        })),
      },
    },
  };
}
const render = (m: AgentMessage) =>
  act(async () =>
    root.render(createElement(AgentWalkthrough, { state, message: m })),
  );
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("section");
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
it("shows one narrated block and waits for Next, keeps its highlight across duplicate updates, then clears on finish", async () => {
  const first = message(0);
  await render(first);
  expect(host.textContent).toContain("Первый график");
  expect(host.textContent).not.toContain("Второй график");
  expect(focus).toHaveBeenLastCalledWith(
    expect.objectContaining({ nodeId: "0" }),
  );
  await render(message(0));
  expect(focus).toHaveBeenCalledTimes(1);
  expect(interact).not.toHaveBeenCalled();
  await act(async () => host.querySelector("button")!.click());
  expect(interact).toHaveBeenLastCalledWith(first, "next", "view-a");
  expect(focus).toHaveBeenCalledTimes(1);
  await render(message(1));
  expect(host.textContent).toContain("Второй график");
  expect(focus).toHaveBeenLastCalledWith(
    expect.objectContaining({ nodeId: "1" }),
  );
  await render(message(1, "view-a", "completed"));
  expect(focus).toHaveBeenLastCalledWith(null);
  expect(host.querySelector("button")).toBeNull();
});
it("only focuses a restored chat in another page after an explicit resume", async () => {
  const other = message(1, "view-b");
  await render(other);
  expect(focus).not.toHaveBeenCalled();
  expect(host.querySelector("button")!.textContent).toBe(
    "Показать в этом окне",
  );
  await act(async () => host.querySelector("button")!.click());
  expect(interact).toHaveBeenCalledWith(other, "resume", "view-a");
  await render(message(1));
  expect(focus).toHaveBeenLastCalledWith(
    expect.objectContaining({ nodeId: "1" }),
  );
});
it("lets the reader retry an unavailable target without advancing", async () => {
  focus.mockRejectedValueOnce(new Error("Вкладка закрыта"));
  await render(message(0));
  expect(host.textContent).toContain("Вкладка закрыта");
  const retry = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === "Показать снова",
  )!;
  await act(async () => retry.click());
  expect(host.textContent).not.toContain("Вкладка закрыта");
  expect(interact).not.toHaveBeenCalled();
  expect(focus).toHaveBeenLastCalledWith(
    expect.objectContaining({ nodeId: "0" }),
  );
});
