// @vitest-environment jsdom
import { expireDeletes, startDeleteClock } from "./delete-clock";
import { act, createElement, useState, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import AgentMcpSettingsEditor from "../src/client/agents/AgentMcpSettings";
import type { AgentMcpSettings } from "../src/shared/agents";
import { api } from "../src/client/api";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));

let root: Root, host: HTMLDivElement;
const settings = vi.fn(),
  editing = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.resetAllMocks();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function Editor({
  initial,
  ...props
}: Partial<ComponentProps<typeof AgentMcpSettingsEditor>> & {
  initial?: AgentMcpSettings;
}) {
  const [value, setValue] = useState(initial ?? { servers: [], disabled: [] });
  return createElement(AgentMcpSettingsEditor, {
    value,
    provider: "codex",
    disabled: false,
    defaultOpen: true,
    profileId: "p1",
    onEditingChange: editing,
    onChange(next) {
      setValue(next);
      settings(next);
    },
    ...props,
  });
}
const render = (props: Parameters<typeof Editor>[0] = {}) =>
  act(async () => root.render(createElement(Editor, props)));
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (node) =>
      node.getAttribute("aria-label") === name ||
      node.textContent?.trim() === name,
  )!;
const click = (name: string) => act(async () => button(name).click());
async function fill(label: string, text: string) {
  const field = [...host.querySelectorAll("label")]
    .find((node) => node.textContent?.trim() === label)!
    .querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("shows command, address and referenced variables when reviewing an untrusted profile", async () => {
  await render({
    defaultOpen: false,
    review: true,
    profileId: undefined,
    initial: {
      servers: [
        {
          name: "contract",
          type: "http",
          enabled: true,
          url: "https://service.test/mcp",
          tokenEnv: "SERVICE_TOKEN",
        },
        {
          name: "local",
          type: "stdio",
          enabled: true,
          command: 'node "/path with spaces/server.js"',
          env: ["LOCAL_API_KEY", "HOST"],
        },
      ],
      disabled: [],
    },
  });
  expect(button("MCP-подключения").getAttribute("aria-expanded")).toBe("true");
  expect(host.textContent).toContain("https://service.test/mcp");
  expect(host.textContent).toContain("SERVICE_TOKEN");
  expect(host.textContent).toContain('node "/path with spaces/server.js"');
  expect(host.textContent).toContain("LOCAL_API_KEY, HOST");
  expect(api).not.toHaveBeenCalled();
});

it("keeps Miracle locked and only applies profile edits on confirmation", async () => {
  await render({ defaultOpen: false, profileId: undefined });
  expect(button("MCP-подключения").getAttribute("aria-expanded")).toBe("false");
  await click("MCP-подключения");
  expect(host.textContent).toContain("Miracle");
  expect(button("Показать из CLI")).toBeUndefined();
  expect(host.querySelector('[role="switch"]')).toBeNull();
  await click("Добавить MCP-сервер");
  expect(editing).toHaveBeenLastCalledWith(true);
  expect(button("MCP-подключения").disabled).toBe(true);
  await fill("Имя MCP-сервера", "docs");
  await fill("Адрес сервера", "https://example.test/mcp");
  await fill("Переменная с Bearer-токеном", "DOCS_TOKEN");
  expect(settings).not.toHaveBeenCalled();
  await click("Добавить");
  expect(editing).toHaveBeenLastCalledWith(false);
  const added = {
    type: "http",
    enabled: true,
    name: "docs",
    url: "https://example.test/mcp",
    tokenEnv: "DOCS_TOKEN",
  };
  expect(settings).toHaveBeenLastCalledWith({ servers: [added], disabled: [] });
  await click("Сервер профиля · docs");
  expect(settings).toHaveBeenLastCalledWith({
    servers: [{ ...added, enabled: false }],
    disabled: [],
  });
  await click("Изменить MCP-сервер · docs");
  await fill("Имя MCP-сервера", "edited");
  await click("Отмена");
  expect(button("Сервер профиля · docs").getAttribute("aria-checked")).toBe(
    "false",
  );
  await click("Изменить MCP-сервер · docs");
  await click("stdio");
  await fill("Команда с аргументами", 'node "my server.js"');
  await fill("Переменные окружения через запятую", "KEY,  HOST");
  await click("Применить");
  expect(settings).toHaveBeenLastCalledWith({
    servers: [
      {
        name: "docs",
        enabled: false,
        type: "stdio",
        command: 'node "my server.js"',
        env: ["KEY", "HOST"],
      },
    ],
    disabled: [],
  });
  startDeleteClock();
  await click("Удалить MCP-сервер · docs");
  expect(editing).toHaveBeenLastCalledWith(false);
  await click("Отменить");
  await expireDeletes();
  expect(button("Сервер профиля · docs")).toBeTruthy();
  await click("Удалить MCP-сервер · docs");
  await expireDeletes();
  expect(editing).toHaveBeenLastCalledWith(false);
  expect(settings).toHaveBeenLastCalledWith({ servers: [], disabled: [] });
  expect(api).not.toHaveBeenCalled();
});

it("rejects reserved and repeated names, inline secrets and invalid environment keys", async () => {
  await render({
    initial: {
      servers: [
        { name: "docs", type: "stdio", command: "server", enabled: true },
      ],
      disabled: ["reports"],
    },
  });
  await click("Добавить MCP-сервер");
  await fill("Адрес сервера", "http://127.0.0.1:8000/mcp");
  for (const id of [
    "Miracle",
    "-bad",
    "__proto__",
    "DOcS",
    "Reports",
    "bad.name",
  ]) {
    await fill("Имя MCP-сервера", id);
    expect(button("Добавить").disabled).toBe(true);
  }
  await fill("Имя MCP-сервера", "issues");
  for (const address of [
    "file:///tmp",
    "https://user:pass@local",
    "https://example.test/mcp?token=abc",
    "https://example.test/#auth",
  ]) {
    await fill("Адрес сервера", address);
    expect(button("Добавить").disabled).toBe(true);
  }
  await fill("Адрес сервера", "https://example.test/mcp");
  await fill("Переменная с Bearer-токеном", "miracle_agent_mcp_token");
  expect(button("Добавить").disabled).toBe(true);
  await click("stdio");
  for (const command of ["ENV=value node mcp.js", "node mcp.js --password=x"]) {
    await fill("Команда с аргументами", command);
    expect(button("Добавить").disabled).toBe(true);
  }
  await fill("Команда с аргументами", "node mcp.js");
  for (const names of [
    "A, B, A",
    "MIRACLE_TOKEN",
    "TOKEN=abc",
    Array.from({ length: 21 }, (_, i) => "KEY" + i).join(","),
  ]) {
    await fill("Переменные окружения через запятую", names);
    expect(button("Добавить").disabled).toBe(true);
  }
  await fill("Переменные окружения через запятую", "API_KEY");
  expect(button("Добавить").disabled).toBe(false);
  expect(settings).not.toHaveBeenCalled();
});

it("reads the CLI only on request, preserves overrides and does not enable servers disabled at source", async () => {
  await render({ initial: { servers: [], disabled: ["repo", "old"] } });
  expect(api).not.toHaveBeenCalled();
  expect(host.textContent).toContain("repo");
  vi.mocked(api).mockResolvedValue({
    servers: [
      { name: "miracle", enabled: true, type: "http" },
      { name: "repo", enabled: true, type: "stdio" },
      { name: "legacy", enabled: false, type: "sse" },
    ],
  });
  await click("Показать из CLI");
  expect(api).toHaveBeenCalledWith("/api/agent-profiles/p1/mcp-sources", {
    signal: expect.anything(),
  });
  expect(button("Сервер CLI · miracle")).toBeUndefined();
  expect(button("Сервер CLI · legacy").disabled).toBe(true);
  expect(button("MCP-подключения").textContent).toContain("1 из 3");
  expect(button("Сервер CLI · repo").getAttribute("aria-checked")).toBe(
    "false",
  );
  await click("Сервер CLI · repo");
  expect(button("MCP-подключения").textContent).toContain("2 из 3");
  expect(settings).toHaveBeenLastCalledWith({ servers: [], disabled: ["old"] });
  await click("Снять запрет · old");
  await click("Сервер CLI · repo");
  expect(settings).toHaveBeenLastCalledWith({
    servers: [],
    disabled: ["repo"],
  });
  expect(api).toHaveBeenCalledTimes(1);
});

it("has a separate Claude-only switch without discarding the opt-out list", async () => {
  await render({
    provider: "claude",
    initial: { servers: [], disabled: ["docs"] },
  });
  await click("Только серверы профиля");
  expect(settings).toHaveBeenLastCalledWith({
    servers: [],
    disabled: ["docs"],
    exclusive: true,
  });
  expect(button("Показать из CLI")).toBeUndefined();
  await click("Только серверы профиля");
  expect(button("Снять запрет · docs")).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});

it("cancels stale CLI reads and retries after a failure", async () => {
  await render();
  expect(button("Только серверы профиля")).toBeUndefined();
  vi.mocked(api)
    .mockRejectedValueOnce(new Error("CLI недоступен"))
    .mockImplementation(() => new Promise(() => {}));
  await click("Показать из CLI");
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "CLI недоступен",
  );
  await click("Показать из CLI");
  const signal = vi.mocked(api).mock.calls[1][1]?.signal;
  expect(signal?.aborted).toBe(false);
  await click("MCP-подключения");
  expect(signal?.aborted).toBe(true);
});
