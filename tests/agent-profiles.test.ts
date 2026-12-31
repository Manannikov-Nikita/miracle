// @vitest-environment jsdom
import { expireDeletes, startDeleteClock } from "./delete-clock";
import * as Dialog from "@radix-ui/react-dialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentProfiles from "../src/client/agents/AgentProfiles";
import type { AgentProfile, ClaudeProjectTrust } from "../src/shared/agents";

type Api = typeof import("../src/client/api").api;
const { api, loadProject, discover, launchers } = vi.hoisted(() => ({
  api: vi.fn<Api>(),
  launchers: vi.fn<Api>(),
  loadProject: vi.fn<() => Promise<ClaudeProjectTrust>>(),
  discover: vi.fn<Api>(),
}));
vi.mock("../src/client/api", () => ({
  api: (...args: Parameters<Api>) =>
    args[0] === "/api/agent-profiles/claude-project"
      ? loadProject()
      : args[0].startsWith("/api/agent-launchers")
        ? launchers(...args)
        : args[0].startsWith("/api/agent-providers")
          ? discover(...args)
          : api(...args),
  json: JSON.stringify,
}));

const project: ClaudeProjectTrust = {
  revision: "project-v1",
  root: "/demo/analysis",
  files: [],
  trusted: true,
};

const profiles: AgentProfile[] = [
  {
    id: "codex",
    name: "Local Codex",
    provider: "codex",
    command: "codex",
    trusted: true,
    createdAt: "now",
  },
  {
    id: "claude",
    name: "Analysis Claude",
    provider: "claude",
    command: "claude --model sonnet",
    trusted: true,
    createdAt: "now",
  },
];
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  host.id = "agent-panel";
  document.body.append(host);
  root = createRoot(host);
  vi.mocked(api).mockReset();
  launchers.mockReset().mockResolvedValue([]);
  loadProject.mockReset().mockResolvedValue(project);
  discover.mockReset().mockResolvedValue([
    { provider: "codex", command: "codex", status: "signed-in" },
    { provider: "claude", command: "claude", status: "missing" },
  ]);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(
  currentProfileId = "claude",
  values = profiles,
  hasChat = true,
) {
  const onChanged = vi.fn(async () => {});
  const onBusyChange = vi.fn();
  const onOpenChange = vi.fn();
  await act(async () =>
    root.render(
      createElement(
        Dialog.Root,
        { open: true, onOpenChange },
        createElement(AgentProfiles, {
          profiles: values,
          currentProfileId,
          hasChat,
          onChanged,
          onBusyChange,
        }),
      ),
    ),
  );
  return { onChanged, onBusyChange, onOpenChange };
}
function button(name: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.getAttribute("aria-label") === name ||
      item.textContent?.trim() === name,
  )!;
}
const click = (name: string) => act(async () => button(name).click());
const edit = (name: string) => click(`Изменить профиль · ${name}`);
const current = () => host.querySelector('li[aria-current="true"]');
const nameInput = () => host.querySelector("input")!;
const commandInput = () => host.querySelector("textarea")!;
const argsInput = () => host.querySelectorAll("textarea")[1]!;
const invocation = () =>
  host.querySelector('pre[aria-label="Команда чата с аргументами Miracle"]')
    ?.textContent;
const hooksInput = () =>
  host.querySelector<HTMLInputElement>(
    '.agent-profile-hooks input[type="checkbox"]',
  );
const projectDetails = () =>
  host.querySelector<HTMLDetailsElement>(".agent-project-access details")!;
async function fill(
  field: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const ready = () =>
  [...host.querySelectorAll('[role="status"]')].some((status) =>
    status.textContent?.includes("Команда проверена"),
  );
const validation = {
  version: "v1",
  commandPreview: "codex app-server",
  executable: "codex",
};

it("closes an unchanged trusted profile without running or claiming a successful check", async () => {
  const { onOpenChange } = await render("codex");
  expect(ready()).toBe(false);
  await edit("Local Codex");
  expect(ready()).toBe(false);
  expect(button("Готово").matches(".primary")).toBe(true);
  expect(button("Проверить").matches(".primary")).toBe(false);
  await click("Готово");
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(api).not.toHaveBeenCalled();
});

it("closes settings after saving and validating changes without running the CLI again", async () => {
  const updated = { ...profiles[0], command: "codex --model example" };
  vi.mocked(api)
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(validation);
  await render("codex");
  await edit("Local Codex");
  await fill(commandInput(), updated.command);
  expect(button("Готово")).toBeUndefined();
  await click("Сохранить и проверить");
  const { onOpenChange } = await render("codex", [updated]);
  expect(ready()).toBe(true);
  expect(button("Сохранить и проверить")).toBeUndefined();
  expect(button("Готово").matches(".primary")).toBe(true);
  await click("Готово");
  expect(onOpenChange).toHaveBeenCalledWith(false);
  expect(
    vi.mocked(api).mock.calls.map(([path, opts]) => [opts?.method, path]),
  ).toEqual([
    ["PATCH", "/api/agent-profiles/codex"],
    ["POST", "/api/agent-profiles/codex/validate"],
  ]);
});

it("reports readiness only after validation succeeds and withdraws it while rechecking or after failure", async () => {
  let resolveValidation!: (value: unknown) => void;
  let rejectValidation!: (error: Error) => void;
  vi.mocked(api).mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        resolveValidation = resolve;
        rejectValidation = reject;
      }) as never,
  );
  const { onChanged } = await render("codex");
  await edit("Local Codex");
  await click("Проверить");
  expect(ready()).toBe(false);
  expect(button("Проверяем…").disabled).toBe(true);
  expect(button("Готово").disabled).toBe(true);
  await act(async () => resolveValidation(validation));
  expect(ready()).toBe(true);
  expect(button("Готово").disabled).toBe(false);

  await click("Проверить");
  expect(ready()).toBe(false);
  await act(async () => rejectValidation(new Error("Invalid configuration")));
  expect(vi.mocked(api).mock.calls).toEqual([
    ["/api/agent-profiles/codex/validate", { method: "POST" }],
    ["/api/agent-profiles/codex/validate", { method: "POST" }],
  ]);
  expect(onChanged).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Invalid configuration");
  expect(host.textContent).not.toContain("Профиль сохранён");
  expect(ready()).toBe(false);
  expect(
    host.querySelector('[aria-label="Фактическая команда запуска"]'),
  ).toBeNull();
  // Other dialog actions clear the error; they must not restore stale readiness.
  await click("Удалить профиль");
  await click("Отменить");
  expect(ready()).toBe(false);
});

it("invalidates a successful validation when the command changes", async () => {
  vi.mocked(api).mockResolvedValueOnce(validation);
  await render("codex");
  await edit("Local Codex");
  await click("Проверить");
  expect(ready()).toBe(true);
  await fill(commandInput(), "codex --model different");
  expect(ready()).toBe(false);
  expect(button("Сохранить и проверить")).toBeTruthy();
  await fill(commandInput(), "codex");
  expect(ready()).toBe(false);
  expect(button("Готово")).toBeTruthy();
});

it("keeps the Claude hooks explanation separate from the permission checkbox", async () => {
  await render();
  await edit("Analysis Claude");
  const checkbox = hooksInput()!;
  const toggle = host.querySelector<HTMLButtonElement>(
    ".agent-profile-hooks button[aria-expanded]",
  )!;
  const hint = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(hint.hidden).toBe(true);
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(hint.hidden).toBe(false);
  expect(checkbox.checked).toBe(true);
  expect(hint.textContent).toContain("выполнять команды");
  await act(async () => checkbox.click());
  expect(hint.hidden).toBe(false);
  expect(hint.textContent).toContain("disableAllHooks");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(hint.hidden).toBe(true);
  expect(checkbox.checked).toBe(false);
  expect(api).not.toHaveBeenCalled();
});

it("opts out of Claude hooks explicitly and invalidates the previous validation", async () => {
  const updated = { ...profiles[1], allowClaudeHooks: false };
  vi.mocked(api)
    .mockResolvedValueOnce(validation)
    .mockResolvedValueOnce(updated)
    .mockResolvedValueOnce(validation);
  await render();
  await edit("Analysis Claude");
  const checkbox = hooksInput()!;
  expect(checkbox.checked).toBe(true);
  expect(checkbox.labels![0].textContent).toContain(
    "Разрешить хуки Claude Code",
  );
  const hint = document.getElementById(
    checkbox.getAttribute("aria-describedby")!,
  );
  expect(hint?.textContent).toContain("выполнять команды");
  await click("Проверить");
  expect(ready()).toBe(true);
  await act(async () => checkbox.click());
  expect(ready()).toBe(false);
  expect(button("Проверить")).toBeUndefined();
  await click("Сохранить и проверить");
  expect(api).toHaveBeenNthCalledWith(2, "/api/agent-profiles/claude", {
    method: "PATCH",
    body: JSON.stringify({
      name: updated.name,
      provider: "claude",
      command: updated.command,
      allowClaudeHooks: false,
      claudeProjectRevision: project.revision,
    }),
  });
  await render("claude", [updated]);
  expect(hooksInput()!.checked).toBe(false);
  expect(button("Готово")).toBeTruthy();
  expect(ready()).toBe(true);
});

it("lets users turn off hooks before trusting a transferred Claude profile", async () => {
  const imported = { ...profiles[1], trusted: false, allowClaudeHooks: true };
  await render("claude", [imported]);
  await edit("Analysis Claude");
  expect(hooksInput()!.checked).toBe(true);
  expect(button("Доверять и проверить")).toBeTruthy();
  await act(async () => hooksInput()!.click());
  expect(button("Доверять и проверить")).toBeUndefined();
  vi.mocked(api)
    .mockResolvedValueOnce({ ...profiles[1], allowClaudeHooks: false })
    .mockResolvedValueOnce(validation);
  await click("Сохранить и доверять");
  expect(api).toHaveBeenNthCalledWith(1, "/api/agent-profiles/claude", {
    method: "PATCH",
    body: JSON.stringify({
      name: imported.name,
      provider: "claude",
      command: imported.command,
      allowClaudeHooks: false,
      claudeProjectRevision: project.revision,
    }),
  });
  await render("claude", [{ ...profiles[1], allowClaudeHooks: false }]);
  expect(hooksInput()!.checked).toBe(false);
  expect(button("Готово")).toBeTruthy();
});

it("keeps the Claude hooks draft separate when creating a Codex profile", async () => {
  await render("", []);
  await click("Своя команда и настройки");
  await fill(nameInput(), "Local Codex");
  expect(hooksInput()).toBeNull();
  await click("Claude CLI");
  expect(hooksInput()!.checked).toBe(true);
  expect(invocation()).not.toContain("disableAllHooks");
  await act(async () => hooksInput()!.click());
  await click("Codex CLI");
  expect(hooksInput()).toBeNull();
  await click("Claude CLI");
  expect(hooksInput()!.checked).toBe(false);
  await click("Codex CLI");
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockResolvedValueOnce(validation);
  await click("Создать и проверить");
  expect(api).toHaveBeenNthCalledWith(1, "/api/agent-profiles", {
    method: "POST",
    body: JSON.stringify({
      name: "Local Codex",
      provider: "codex",
      command: "codex",
    }),
  });
});

it("requires a save for MCP changes until the previous settings are restored", async () => {
  const server = {
    name: "docs",
    type: "http" as const,
    enabled: true,
    url: "https://example.com/mcp",
  };
  await render("codex", [
    { ...profiles[0], mcpSettings: { servers: [server], disabled: [] } },
  ]);
  await edit("Local Codex");
  await click("MCP-подключения");
  await click("Сервер профиля · docs");
  expect(button("Готово")).toBeUndefined();
  expect(button("Проверить")).toBeUndefined();
  expect(button("Сохранить и проверить")).toBeTruthy();
  await click("Сервер профиля · docs");
  expect(button("Готово")).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});

it("trusts an unchanged untrusted profile before validating it without a PATCH", async () => {
  const untrusted = profiles.map((profile) => ({ ...profile, trusted: false }));
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockResolvedValueOnce(validation);
  const { onChanged } = await render("codex", untrusted);
  await edit("Local Codex");
  expect(ready()).toBe(false);
  expect(button("Проверить")).toBeUndefined();
  await click("Доверять и проверить");
  expect(vi.mocked(api).mock.calls).toEqual([
    ["/api/agent-profiles/codex/trust", { method: "POST" }],
    ["/api/agent-profiles/codex/validate", { method: "POST" }],
  ]);
  expect(onChanged).toHaveBeenCalledOnce();
  await render("codex");
  expect(ready()).toBe(true);
  expect(button("Готово")).toBeTruthy();
});

it("marks only the chat or draft profile in the list and never substitutes another for a missing id", async () => {
  await render();
  expect(host.querySelector("input, textarea, select")).toBeNull();
  expect(host.querySelectorAll('li[aria-current="true"]')).toHaveLength(1);
  expect(current()?.textContent).toContain("Analysis Claude");
  expect(current()?.textContent).toContain("В этом чате");
  await render("codex", profiles, false);
  expect(current()?.textContent).toContain("Local Codex");
  expect(current()?.textContent).toContain("Для нового чата");
  await render("deleted");
  expect(current()).toBeNull();
  expect(button("Изменить профиль · Local Codex")).toBeTruthy();
  expect(button("Изменить профиль · Analysis Claude")).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});

it("edits a different profile without implicitly switching the active chat", async () => {
  const { onChanged } = await render();
  await edit("Local Codex");
  expect(host.textContent).toContain("Изменить «Local Codex»");
  expect(host.textContent).toContain("Analysis Claude");
  expect(nameInput().value).toBe("Local Codex");
  await fill(nameInput(), "Unsaved");
  await click("К списку профилей");
  expect(document.activeElement).toBe(button("Изменить профиль · Local Codex"));
  expect(current()?.textContent).toContain("Analysis Claude");
  await edit("Analysis Claude");
  expect(nameInput().value).toBe("Analysis Claude");
  expect(commandInput().value).toBe("claude");
  expect(argsInput().value).toBe("--model sonnet");
  expect(onChanged).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});

it("offers detected providers and an explicit connection without a name field", async () => {
  await render("", [], false);
  expect(host.textContent).toContain("Подключить агента");
  expect(host.textContent).toContain("Вход выполнен");
  expect(host.textContent).toContain("CLI не найден");
  expect(commandInput()).toBeNull();
  expect(button("К списку профилей")).toBeUndefined();
  expect(api).not.toHaveBeenCalled();
  api
    .mockResolvedValueOnce({ ...profiles[0], name: "Codex" })
    .mockResolvedValueOnce({ ...validation, authStatus: "signed-in" });
  await click("Подключить");
  expect(JSON.parse(api.mock.calls[0][1]!.body as string)).toEqual({
    name: "Codex",
    provider: "codex",
    command: "codex",
  });
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/codex/validate", {
    method: "POST",
  });
  expect(ready()).toBe(true);
  expect(commandInput()).toBeNull();
  await click("Настройки профиля");
  expect(commandInput().value).toBe("codex");
});

it("opens a detected alias as an editable draft without launching it or granting project trust", async () => {
  launchers.mockResolvedValueOnce([
    { source: "alias", alias: "office", provider: "claude", command: "custom_agent claude start" },
  ]);
  loadProject.mockResolvedValueOnce({ ...project, trusted: false });
  await render("", [], false);
  expect(host.textContent).toContain("Алиас office");
  await click("Настроить команду · custom_agent claude start");
  expect(commandInput().value).toBe("custom_agent claude start");
  expect(nameInput().value).toBe("Claude");
  expect(invocation()).toContain("custom_agent claude start -p");
  expect(button("Создать и доверять")).toBeTruthy();
  await click("К выбору агента");
  expect(host.textContent).toContain("Подключить агента");
  expect(commandInput()).toBeNull();
  expect(api).not.toHaveBeenCalled();
});

it("retains a generic PATH wrapper when changing CLI and checks only on explicit save", async () => {
  launchers.mockResolvedValueOnce([{ source: "path", command: "custom_agent" }]);
  await render("", [], false);
  await click("Настроить команду · custom_agent");
  await click("Claude CLI");
  expect(commandInput().value).toBe("custom_agent");
  await fill(commandInput(), "custom_agent claude start");
  expect(api).not.toHaveBeenCalled();
  api.mockResolvedValueOnce({ ...profiles[1], command: "custom_agent claude start" })
    .mockResolvedValueOnce(validation);
  await click("Создать и проверить");
  expect(JSON.parse(api.mock.calls[0][1]!.body as string)).toMatchObject({
    provider: "claude", command: "custom_agent claude start",
  });
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/claude/validate", { method: "POST" });
});

it("reads history on demand only, deduplicates results and forgets them on refresh", async () => {
  const command = "custom_agent claude start";
  launchers.mockResolvedValueOnce([{ source: "alias", alias: "team", command }])
    .mockResolvedValueOnce([{ source: "history", command }, { source: "history", command: "proxy codex" }]);
  await render("", [], false);
  expect(launchers).toHaveBeenCalledTimes(1);
  expect(launchers.mock.calls[0][0]).toBe("/api/agent-launchers");
  await click("Искать в истории терминала");
  expect(launchers).toHaveBeenLastCalledWith("/api/agent-launchers/history", expect.objectContaining({
    method: "POST", body: JSON.stringify({ readHistory: true }),
  }));
  expect(host.querySelectorAll(".agent-launcher-item")).toHaveLength(2);
  expect(button("Настроить команду · proxy codex")).toBeTruthy();
  await click("Обновить");
  expect(launchers.mock.calls.map(([url]) => url)).toEqual([
    "/api/agent-launchers", "/api/agent-launchers/history", "/api/agent-launchers",
  ]);
  expect(host.textContent).not.toContain("proxy codex");
  expect(api).not.toHaveBeenCalled();
});

it("links saved profiles by identity, keeping their settings and trust out of new drafts", async () => {
  await render("codex", [{ ...profiles[0], command: "TOKEN=private proxy codex", trusted: false }]);
  await click("Новый профиль");
  expect(host.textContent).not.toContain("private");
  expect(button("Открыть профиль · Local Codex").textContent).toContain("proxy codex");
  await click("Открыть профиль · Local Codex");
  expect(commandInput().value).toBe("proxy codex");
  expect(nameInput().value).toBe("Local Codex");
  expect(button("Доверять и проверить")).toBeTruthy();
  expect(api).not.toHaveBeenCalled();
});

it("refreshes login and requires explicit Claude project approval before a quick connection", async () => {
  const command = "'/Applications/User Tools/claude'";
  const claude = { provider: "claude", command, status: "signed-out" };
  discover
    .mockResolvedValueOnce([claude])
    .mockResolvedValueOnce([{ ...claude, status: "signed-in" }]);
  loadProject.mockResolvedValueOnce({ ...project, trusted: false });
  await render("", [], false);
  expect(host.textContent).toContain(command + " auth login");
  expect(button("Подключить и доверять").disabled).toBe(true);
  await click("Обновить");
  expect(discover).toHaveBeenLastCalledWith(
    "/api/agent-providers?refresh=1",
    expect.objectContaining({ signal: expect.anything() }),
  );
  expect(host.textContent).toContain("Вход выполнен");
  expect(api).not.toHaveBeenCalled();
  await act(async () => hooksInput()!.click());
  api
    .mockResolvedValueOnce({
      ...profiles[1],
      command,
      name: "Claude",
      allowClaudeHooks: false,
    })
    .mockResolvedValueOnce({ ...validation, authStatus: "signed-in" });
  await click("Подключить и доверять");
  expect(JSON.parse(api.mock.calls[0][1]!.body as string)).toEqual({
    name: "Claude",
    provider: "claude",
    command,
    allowClaudeHooks: false,
    claudeProjectRevision: project.revision,
  });
  expect(ready()).toBe(true);
});

it("never marks a signed-out CLI as ready, keeps its profile and rechecks just that profile", async () => {
  await render("codex", [{ ...profiles[0], name: "Codex" }]);
  await click("Новый профиль");
  const created = { ...profiles[0], name: "Codex (2)", id: "other" };
  api
    .mockResolvedValueOnce(created)
    .mockResolvedValueOnce({ ...validation, authStatus: "signed-out" })
    .mockResolvedValueOnce({ ...validation, authStatus: "signed-in" });
  await click("Подключить");
  expect(JSON.parse(api.mock.calls[0][1]!.body as string).name).toBe(
    created.name,
  );
  expect(host.textContent).toContain("codex login");
  expect(button("Готово")).toBeUndefined();
  expect(ready()).toBe(false);
  await click("Проверить");
  expect(ready()).toBe(true);
  expect(api.mock.calls.map(([url]) => url)).toEqual([
    "/api/agent-profiles",
    "/api/agent-profiles/other/validate",
    "/api/agent-profiles/other/validate",
  ]);
});

it("keeps manual commands available when provider lookup fails", async () => {
  discover.mockRejectedValueOnce(new Error("offline"));
  await render("", [], false);
  expect(button("Подключить").disabled).toBe(true);
  await click("Своя команда и настройки");
  expect(commandInput().value).toBe("codex");
  expect(api).not.toHaveBeenCalled();
});

it("keeps a missing provider selectable for diagnostics and respects the selection on refresh", async () => {
  await render("", [], false);
  const claude = host.querySelectorAll<HTMLButtonElement>(".agent-provider-option")[1];
  await act(async () => claude.click());
  expect(host.textContent).toContain("Установите Claude CLI");
  expect(button("Подключить").disabled).toBe(true);
  discover.mockResolvedValueOnce([
    {provider:"codex",command:"codex",status:"signed-in"},
    {provider:"claude",command:"/opt/claude",status:"unknown",version:"2.0.0"},
  ]);
  await click("Обновить");
  expect(claude.getAttribute("aria-pressed")).toBe("true");
  expect(claude.textContent).toContain("Вход не проверен");
  await click("Своя команда и настройки");
  expect(nameInput().value).toBe("Claude");
  expect(commandInput().value).toBe("/opt/claude");
  expect(api).not.toHaveBeenCalled();
});

it("withdraws a profile check when its saved command or project approval changes elsewhere", async () => {
  const saved = {...profiles[1], claudeProjectRevision:"rev-1"};
  await render(saved.id, [saved]);
  await edit(saved.name);
  api.mockResolvedValueOnce({...validation, authStatus:"signed-in"});
  await click("Проверить");
  await click("К списку профилей");
  expect(current()?.textContent).toContain("Вход выполнен");
  for (const change of [{command:"/other/claude"}, {claudeProjectRevision:"rev-2"}]) {
    await render(saved.id, [{...saved,...change}]);
    expect(current()?.textContent).toContain("Не проверено");
    expect(current()?.textContent).not.toContain("Вход выполнен");
  }
});

it("retries a failed first validation on the saved id instead of creating a duplicate", async () => {
  await render("", [], false);
  await click("Своя команда и настройки");
  await fill(nameInput(), "Local Codex");
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockRejectedValueOnce(new Error("CLI not found"))
    .mockResolvedValueOnce(validation);
  await click("Создать и проверить");
  expect(host.textContent).toContain("Профиль сохранён");
  expect(host.textContent).toContain("CLI not found");
  expect(button("Готово")).toBeUndefined();
  expect(ready()).toBe(false);
  await click("Проверить");
  expect(
    vi.mocked(api).mock.calls.map(([path, opts]) => [opts?.method, path]),
  ).toEqual([
    ["POST", "/api/agent-profiles"],
    ["POST", "/api/agent-profiles/codex/validate"],
    ["POST", "/api/agent-profiles/codex/validate"],
  ]);
  expect(ready()).toBe(true);
  expect(button("Готово")).toBeTruthy();
});

const missingProgram = (executablePaths: string[]) =>
  Object.assign(new Error("Программа не найдена"), {
    code: "AGENT_EXECUTABLE_NOT_FOUND",
    status: 400,
    executablePaths,
  });

it("keeps a suggested launcher in the draft until the user saves and checks it", async () => {
  const command = "MODE='two words' launcher agent codex --model example";
  const profile = { ...profiles[0], command };
  const path = "/Users/demo/Agent Tools/launcher";
  vi.mocked(api).mockRejectedValueOnce(
    missingProgram([path, "/Users/demo/bin/launcher"]),
  );
  await render("codex", [profile]);
  await edit(profile.name);
  await click("Проверить");
  expect(commandInput().value).toBe("launcher agent codex");
  expect(argsInput().value).toBe("--model example");
  expect(invocation()).not.toContain("two words");
  expect(ready()).toBe(false);
  const suggested = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(path),
  )!;
  await act(async () => suggested.click());
  const updated =
    "MODE='two words' '/Users/demo/Agent Tools/launcher' agent codex --model example";
  expect(commandInput().value).toBe(
    "'/Users/demo/Agent Tools/launcher' agent codex",
  );
  expect(argsInput().value).toBe("--model example");
  expect(api).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain("Программа не найдена");
  vi.mocked(api)
    .mockResolvedValueOnce({ ...profile, command: updated })
    .mockResolvedValueOnce(validation);
  await click("Сохранить и проверить");
  expect(
    JSON.parse(vi.mocked(api).mock.calls[1][1]!.body as string),
  ).toMatchObject({
    command: updated,
  });
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/codex/validate", {
    method: "POST",
  });
});

it("lets users enter a literal path and discards suggestions after editing the command", async () => {
  vi.mocked(api).mockRejectedValueOnce(missingProgram([]));
  await render("codex");
  await edit("Local Codex");
  await click("Проверить");
  const field = host.querySelector<HTMLInputElement>(
    '[aria-label="Полный путь к программе агента"]',
  )!;
  await fill(field, "relative");
  await click("Подставить");
  expect(commandInput().value).toBe("codex");
  expect(host.textContent).toContain("начиная с /");
  await fill(field, "/opt/my tools/codex");
  await click("Подставить");
  expect(commandInput().value).toBe("'/opt/my tools/codex'");
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockRejectedValueOnce(missingProgram(["/opt/other/codex"]));
  await click("Сохранить и проверить");
  expect(host.textContent).toContain("/opt/other/codex");
  await fill(commandInput(), "custom-wrapper");
  expect(host.textContent).not.toContain("/opt/other/codex");
});

it("does not commit or run the macOS picker selection, and treats cancellation as a no-op", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("/opt/bin/codex");
  vi.stubGlobal("__MIRACLE_MACOS_PROJECT__", "demo");
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.mocked(api).mockRejectedValueOnce(missingProgram([]));
  await render("codex");
  await edit("Local Codex");
  await click("Проверить");
  await click("Выбрать файл…");
  expect(invoke).toHaveBeenCalledWith("choose_agent_executable");
  expect(commandInput().value).toBe("codex");
  await click("Выбрать файл…");
  expect(commandInput().value).toBe("/opt/bin/codex");
  expect(api).toHaveBeenCalledOnce();
});

it("creates and validates a separate profile without overwriting or selecting it for the current chat", async () => {
  const { onChanged } = await render();
  await click("Новый профиль");
  await click("Своя команда и настройки");
  expect(nameInput().value).toBe("Codex");
  expect(commandInput().value).toBe("codex");
  expect(button("Codex CLI").getAttribute("aria-pressed")).toBe("true");
  expect(button("Claude CLI").getAttribute("aria-pressed")).toBe("false");
  await click("Claude CLI");
  expect(button("Claude CLI").getAttribute("aria-pressed")).toBe("true");
  expect(commandInput().value).toBe("claude");
  const fields = {
    name: "Research",
    provider: "claude",
    command: "claude --model opus",
    allowClaudeHooks: true,
    claudeProjectRevision: project.revision,
  } as const;
  await fill(nameInput(), fields.name);
  await fill(commandInput(), fields.command);
  await click("Codex CLI");
  expect(commandInput().value).toBe("codex");
  await click("Claude CLI");
  expect(commandInput().value).toBe(fields.command);
  expect(api).not.toHaveBeenCalled();
  const created = { ...profiles[1], ...fields, id: "research" };
  vi.mocked(api).mockResolvedValueOnce(created).mockResolvedValueOnce({
    version: "v1",
    commandPreview: fields.command,
    executable: "claude",
  });
  await click("Создать и проверить");
  expect(vi.mocked(api).mock.calls).toEqual([
    ["/api/agent-profiles", { method: "POST", body: JSON.stringify(fields) }],
    ["/api/agent-profiles/research/validate", { method: "POST" }],
  ]);
  expect(onChanged).toHaveBeenCalledOnce();
  await render("claude", [...profiles, created]);
  expect(ready()).toBe(true);
  await click("К списку профилей");
  expect(current()?.textContent).toContain("Analysis Claude");
  expect(button("Изменить профиль · Research")).toBeTruthy();
});

it("offers inline undo before deleting a profile and allows a second attempt", async () => {
  const { onChanged } = await render("codex");
  await edit("Analysis Claude");
  startDeleteClock();
  await click("Удалить профиль");
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(button("Отменить").getAttribute("aria-label")).toContain("Analysis Claude");
  await click("Отменить");
  await expireDeletes();
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValue({} as never);
  await click("Удалить профиль");
  expect(api).not.toHaveBeenCalled();
  await expireDeletes();
  expect(api).toHaveBeenCalledWith("/api/agent-profiles/claude", {
    method: "DELETE",
  });
  expect(onChanged).toHaveBeenCalledOnce();
  expect(host.querySelector("input, textarea")).toBeNull();
  expect(button("Изменить профиль · Local Codex")).toBeTruthy();
  expect(current()?.textContent).toContain("Local Codex");
});

it("keeps a pending deletion when leaving the editor without interrupting the next profile", async () => {
  const { onChanged } = await render("codex");
  await edit("Analysis Claude");
  startDeleteClock();
  await click("Удалить профиль");
  await click("К списку профилей");
  expect(button("Отменить")).toBeTruthy();
  await edit("Local Codex");
  vi.mocked(api).mockResolvedValueOnce({} as never);
  await expireDeletes();
  expect(api).toHaveBeenCalledWith("/api/agent-profiles/claude", { method: "DELETE" });
  expect(onChanged).toHaveBeenCalledOnce();
  expect(nameInput().value).toBe("Local Codex");
});

it("locks profile navigation and editing through both PATCH and validation", async () => {
  let finishSave!: (value: unknown) => void;
  let finishCheck!: (value: unknown) => void;
  vi.mocked(api).mockImplementation(
    (path) =>
      new Promise((resolve) => {
        if (path.endsWith("/validate")) finishCheck = resolve;
        else finishSave = resolve;
      }) as never,
  );
  const { onChanged, onBusyChange } = await render();
  await edit("Local Codex");
  await fill(nameInput(), "Renamed");
  await click("Сохранить и проверить");
  expect(api).toHaveBeenCalledOnce();
  expect(api).toHaveBeenCalledWith("/api/agent-profiles/codex", {
    method: "PATCH",
    body: JSON.stringify({
      name: "Renamed",
      provider: "codex",
      command: "codex",
    }),
  });
  const expectLocked = () => {
    expect(onBusyChange).toHaveBeenLastCalledWith(true);
    for (const field of [
      nameInput(),
      commandInput(),
      button("К списку профилей"),
      button("Удалить профиль"),
    ])
      expect(field.matches(":disabled")).toBe(true);
  };
  expectLocked();
  await click("К списку профилей");
  expect(nameInput().value).toBe("Renamed");
  await act(async () => finishSave({ ...profiles[0], name: "Renamed" }));
  expect(onChanged).toHaveBeenCalledOnce();
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/codex/validate", {
    method: "POST",
  });
  expectLocked();
  await act(async () => finishCheck(validation));
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(nameInput().matches(":disabled")).toBe(false);
  await click("К списку профилей");
  expect(current()?.textContent).toContain("Analysis Claude");
});

it("previews Claude launch flags as hooks and arguments change, without running a process", async () => {
  const profile = {
    ...profiles[1],
    allowClaudeHooks: false,
    command:
      "MODE='two words' o3 agent claude --permission-mode auto --token private",
  };
  await render("claude", [profile]);
  expect(host.querySelector(".agent-profile-command")?.textContent).toContain(
    "o3 agent claude --permission-mode auto",
  );
  expect(host.textContent).not.toMatch(/two words|private/);
  await edit(profile.name);
  expect(commandInput().value).toBe("o3 agent claude");
  expect(argsInput().value).toBe("--permission-mode auto --token private");
  expect(invocation()).toContain("disableAllHooks");
  expect(invocation()).not.toMatch(/two words|private/);
  await act(async () => hooksInput()!.click());
  await fill(argsInput(), "--permission-mode auto --model sonnet");
  expect(invocation()).toContain("o3 agent claude --model sonnet -p");
  expect(invocation()).toContain("--permission-mode default");
  expect(invocation()).not.toContain("--permission-mode auto");
  expect(invocation()).not.toContain("disableAllHooks");
  expect(invocation()).toContain("--setting-sources 'user,project,local'");
  expect(invocation()).toContain("--mcp-config");
  expect(api).not.toHaveBeenCalled();
  await click("Сбросить");
  expect(commandInput().value).toBe("claude");
  expect(argsInput().value).toBe("--permission-mode auto --model sonnet");
});

it("edits profile variables as literal values, blocks invalid names, and hides secrets", async () => {
  await render("codex");
  await edit("Local Codex");
  await click("Добавить переменную окружения");
  const input = (label: string) =>
    host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  await fill(input("Имя переменной 1"), "NOT VALID");
  expect(button("Сохранить и проверить").disabled).toBe(true);
  await fill(input("Имя переменной 1"), "MODE");
  expect(input("Значение переменной 1").type).toBe("password");
  await fill(input("Значение переменной 1"), "two words");
  await fill(argsInput(), "--model demo");
  expect(invocation()).toContain("MODE=<redacted> codex app-server");
  expect(invocation()).toContain('model="demo"');
  expect(invocation()).toContain('sandbox_mode="read-only"');
  expect(invocation()).not.toContain("two words");
  const command = "MODE='two words' codex --model demo";
  vi.mocked(api)
    .mockResolvedValueOnce({ ...profiles[0], command })
    .mockResolvedValueOnce(validation);
  await click("Сохранить и проверить");
  expect(
    JSON.parse(vi.mocked(api).mock.calls[0][1]!.body as string),
  ).toMatchObject({ command });
  await click("Удалить переменную MODE");
  expect(invocation()).not.toContain("MODE=");
  expect(ready()).toBe(false);
});

it("keeps a working profile unchanged while quotes in a draft are incomplete", async () => {
  await render();
  await edit("Analysis Claude");
  await fill(argsInput(), "--model 'unfinished");
  expect(button("Сохранить и проверить").disabled).toBe(true);
  expect(invocation()).toBeUndefined();
  expect(api).not.toHaveBeenCalled();
  await fill(argsInput(), "--model sonnet");
  expect(button("Готово")).toBeTruthy();
});

it("replaces old arguments when a complete command is pasted into the launcher", async () => {
  await render();
  await edit("Analysis Claude");
  const field = commandInput();
  await act(async () => {
    field.select();
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", {
      value: { getData: () => "MODE=test o3 agent claude --model opus" },
    });
    field.dispatchEvent(paste);
  });
  expect(commandInput().value).toBe("o3 agent claude");
  expect(argsInput().value).toBe("--model opus");
  expect(invocation()).not.toContain("sonnet");
  expect(invocation()).toContain("MODE=<redacted>");
});

it("requests one trust confirmation for an older Claude profile before checking the CLI", async () => {
  const profile = { ...profiles[1], allowClaudeHooks: true };
  await render("claude", [{ ...profile, trusted: false }]);
  expect(host.textContent).toContain("Нужно подтверждение");
  await edit(profile.name);
  expect(host.textContent).toContain("Один раз подтвердите");
  expect(hooksInput()!.checked).toBe(true);
  expect(invocation()).not.toContain("disableAllHooks");
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockResolvedValueOnce(validation);
  await click("Доверять и проверить");
  expect(api).toHaveBeenNthCalledWith(1, "/api/agent-profiles/claude/trust", {
    method: "POST",
    body: JSON.stringify({ claudeProjectRevision: project.revision }),
  });
  expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual([
    "/api/agent-profiles/claude/trust",
    "/api/agent-profiles/claude/validate",
  ]);
  await render("claude", [profile]);
  expect(button("Доверять и проверить")).toBeUndefined();
  expect(button("Готово")).toBeTruthy();
});

it("shows only the Claude folder name until the user expands an empty project review", async () => {
  loadProject.mockResolvedValueOnce({ ...project, trusted: false });
  await render("", []);
  await click("Своя команда и настройки");
  await click("Claude CLI");
  const details = projectDetails();
  const summary = details.querySelector("summary")!;
  expect(details.open).toBe(false);
  expect(summary.textContent).toContain("analysis");
  expect(summary.textContent).not.toContain(project.root);
  expect(summary.textContent).not.toContain("Подтверждая доверие");
  await act(async () => summary.click());
  expect(details.open).toBe(true);
  expect(details.textContent).toContain(project.root);
  expect(details.textContent).toContain("Подтверждая доверие");
  expect(loadProject).toHaveBeenCalledOnce();
  expect(api).not.toHaveBeenCalled();
});

it("reviews Claude project settings on each provider switch before the first save", async () => {
  const review = {
    ...project,
    trusted: false,
    files: [
      { path: ".claude/settings.json", hooks: ["PreToolUse", "SessionStart"] },
      { path: ".claude/settings.local.json", hooks: [] },
      { path: ".claude/hooks/", hooks: [] },
    ],
  };
  loadProject.mockResolvedValueOnce(project).mockResolvedValueOnce(review);
  await render("", []);
  await click("Своя команда и настройки");
  await fill(nameInput(), "Research");
  expect(loadProject).not.toHaveBeenCalled();
  await click("Claude CLI");
  await click("Codex CLI");
  expect(host.textContent).not.toContain(project.root);
  await click("Claude CLI");
  expect(loadProject).toHaveBeenCalledTimes(2);
  expect(projectDetails().open).toBe(true);
  expect(host.textContent).toContain(project.root);
  for (const file of review.files) {
    expect(host.textContent).toContain(file.path);
    for (const event of file.hooks) expect(host.textContent).toContain(event);
  }
  expect(host.textContent).toContain("Подтверждая доверие");
  expect(api).not.toHaveBeenCalled();
  api
    .mockResolvedValueOnce({
      ...profiles[1],
      name: "Research",
      command: "claude",
    })
    .mockResolvedValueOnce(validation);
  await click("Создать и доверять");
  expect(api).toHaveBeenNthCalledWith(1, "/api/agent-profiles", {
    method: "POST",
    body: JSON.stringify({
      name: "Research",
      provider: "claude",
      command: "claude",
      allowClaudeHooks: true,
      claudeProjectRevision: review.revision,
    }),
  });
  expect(button("Готово")).toBeTruthy();
  expect(host.textContent).not.toContain("Подтверждая доверие");
  expect(loadProject).toHaveBeenCalledTimes(2);
});

const linkedProject = {
  ...project,
  trusted: false,
  links: [{ path: ".claude", target: "/shared/team/claude" }],
};
const reviewedProject = {
  ...linkedProject,
  trusted: true,
  revision: "project-with-hook-events",
  files: [{ path: ".claude/settings.json", hooks: ["SessionStart"] }],
};
const projectChanged = () =>
  Object.assign(new Error("Changed"), {
    code: "AGENT_CLAUDE_PROJECT_CHANGED",
    status: 409,
  });

it("shows Claude link targets before creating a profile and uses the reviewed revision for later edits", async () => {
  loadProject
    .mockResolvedValueOnce(linkedProject)
    .mockResolvedValue(reviewedProject);
  const profile = { ...profiles[1], command: "claude" };
  await render("", []);
  await click("Своя команда и настройки");
  await fill(nameInput(), profile.name);
  await click("Claude CLI");
  const section = host.querySelector(".agent-project-access")!;
  expect(projectDetails().open).toBe(true);
  expect(section.textContent).toContain(".claude → /shared/team/claude");
  expect(section.textContent).toContain("за пределами проекта");
  expect(section.textContent).toContain("Хуки могут выполнять команды");
  expect(section.textContent).not.toContain("SessionStart");
  expect(loadProject).toHaveBeenCalledOnce();
  expect(api).not.toHaveBeenCalled();

  api.mockResolvedValueOnce(profile).mockResolvedValueOnce(validation);
  await click("Создать и доверять");
  expect(loadProject).toHaveBeenCalledTimes(2);
  expect(section.textContent).toContain("SessionStart");
  expect(section.textContent).not.toContain("Подтверждая доверие");
  expect(ready()).toBe(true);

  await fill(nameInput(), "Renamed");
  api
    .mockResolvedValueOnce({ ...profile, name: "Renamed" })
    .mockResolvedValueOnce(validation);
  await click("Сохранить и проверить");
  expect(api).toHaveBeenNthCalledWith(3, "/api/agent-profiles/claude", {
    method: "PATCH",
    body: expect.stringContaining(reviewedProject.revision),
  });
});

it("requires another confirmation for newly discovered nested Claude links before validating an existing profile", async () => {
  const nested = {
    ...linkedProject,
    revision: "project-with-nested-link",
    links: [
      ...linkedProject.links,
      { path: ".claude/hooks", target: "/shared/scripts" },
    ],
  };
  loadProject
    .mockResolvedValueOnce(linkedProject)
    .mockResolvedValueOnce(nested)
    .mockResolvedValueOnce({ ...reviewedProject, links: nested.links });
  api
    .mockRejectedValueOnce(projectChanged())
    .mockResolvedValueOnce(profiles[1])
    .mockResolvedValueOnce(validation);
  await render();
  await edit("Analysis Claude");
  await click("Доверять и проверить");
  expect(host.textContent).toContain(".claude/hooks → /shared/scripts");
  expect(api).toHaveBeenCalledOnce();
  await click("Доверять и проверить");
  expect(api).toHaveBeenNthCalledWith(2, "/api/agent-profiles/claude/trust", {
    method: "POST",
    body: JSON.stringify({ claudeProjectRevision: nested.revision }),
  });
  expect(host.textContent).toContain("SessionStart");
  expect(ready()).toBe(true);
});

it("shows the specific Claude link error after a conflict and blocks saves until refreshing", async () => {
  const error =
    "Не удалось прочитать .claude/settings.json → /shared/team/claude/settings.json. Нет доступа.";
  loadProject
    .mockResolvedValueOnce(linkedProject)
    .mockResolvedValueOnce({ ...linkedProject, revision: "", error })
    .mockResolvedValueOnce(linkedProject);
  api.mockRejectedValueOnce(projectChanged());
  await render();
  await edit("Analysis Claude");
  await click("Доверять и проверить");
  expect(
    host.querySelector('.agent-project-access [role="alert"]')?.textContent,
  ).toBe(error);
  expect(button("Доверять и проверить").disabled).toBe(true);
  await click("Доверять и проверить");
  expect(api).toHaveBeenCalledOnce();
  await click("Обновить");
  expect(host.textContent).not.toContain(error);
  expect(button("Доверять и проверить").disabled).toBe(false);
  expect(api).toHaveBeenCalledOnce();
});

it("keeps a newly saved profile without running Claude if the linked review fails after saving", async () => {
  loadProject.mockResolvedValueOnce(linkedProject).mockResolvedValueOnce({
    ...linkedProject,
    error: "Нет доступа к /shared/team/claude",
  });
  const { onChanged } = await render("", []);
  await click("Своя команда и настройки");
  await fill(nameInput(), "Analysis Claude");
  await click("Claude CLI");
  api.mockResolvedValueOnce({ ...profiles[1], command: "claude" });
  await click("Создать и доверять");
  expect(onChanged).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Нет доступа к /shared/team/claude");
  expect(button("Доверять и проверить").disabled).toBe(true);
  expect(api).toHaveBeenCalledOnce();
});

it("blocks checks and saves until a failed Claude project review succeeds", async () => {
  let reject!: (e: Error) => void;
  loadProject
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValueOnce({
      ...project,
      error: "Исправьте .claude/settings.json",
    });
  await render();
  await edit("Analysis Claude");
  expect(button("Проверить").disabled).toBe(true);
  await click("Проверить");
  await fill(nameInput(), "New name");
  expect(button("Сохранить и проверить").disabled).toBe(true);
  await act(async () => reject(new Error("offline")));
  expect(button("Сохранить и проверить").disabled).toBe(true);
  await click("Обновить");
  expect(host.textContent).toContain("Исправьте .claude/settings.json");
  await click("Сохранить и проверить");
  expect(api).not.toHaveBeenCalled();
  await click("Обновить");
  expect(button("Сохранить и проверить").disabled).toBe(false);
});

it("rechecks a changed Claude project and requires a fresh click even for a cached trusted profile", async () => {
  const next = {
    ...project,
    revision: "project-v2",
    trusted: false,
    files: [{ path: ".claude/settings.json", hooks: ["PostToolUse"] }],
  };
  loadProject
    .mockResolvedValueOnce({ ...project, trusted: false })
    .mockResolvedValueOnce(next);
  api
    .mockRejectedValueOnce(projectChanged())
    .mockResolvedValueOnce(profiles[1])
    .mockResolvedValueOnce(validation);
  await render();
  await edit("Analysis Claude");
  expect(button("Проверить")).toBeUndefined();
  await click("Доверять и проверить");
  expect(loadProject).toHaveBeenCalledTimes(2);
  expect(projectDetails().open).toBe(true);
  expect(
    host.querySelector('.agent-project-access [role="alert"]')?.textContent,
  ).toContain("Настройки проекта изменились");
  expect(host.textContent).toContain("PostToolUse");
  expect(api).toHaveBeenCalledOnce();
  await click("Доверять и проверить");
  expect(api).toHaveBeenNthCalledWith(2, "/api/agent-profiles/claude/trust", {
    method: "POST",
    body: JSON.stringify({ claudeProjectRevision: next.revision }),
  });
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/claude/validate", {
    method: "POST",
  });
  expect(host.textContent).not.toContain("Настройки проекта изменились");
  expect(button("Готово")).toBeTruthy();
});
