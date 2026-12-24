// @vitest-environment jsdom
import * as Dialog from "@radix-ui/react-dialog";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AgentProfiles from "../src/client/agents/AgentProfiles";
import type { AgentProfile } from "../src/shared/agents";
vi.mock("../src/client/api", () => ({ api: vi.fn(), json: JSON.stringify }));
import { api } from "../src/client/api";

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
  await act(async () =>
    root.render(
      createElement(
        Dialog.Root,
        { open: true },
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
  return { onChanged, onBusyChange };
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

it("does not report a trusted profile ready before validating its current command", async () => {
  await render("codex");
  expect(ready()).toBe(false);
  await edit("Local Codex");
  expect(ready()).toBe(false);
  expect(api).not.toHaveBeenCalled();
});

it("reports readiness only after validation succeeds and withdraws it while rechecking or after failure", async () => {
  let resolveValidation!: (value: unknown) => void;
  let rejectValidation!: (error: Error) => void;
  vi.mocked(api).mockImplementation((path) =>
    path.endsWith("/validate")
      ? (new Promise((resolve, reject) => {
          resolveValidation = resolve;
          rejectValidation = reject;
        }) as never)
      : (Promise.resolve(profiles[0]) as never),
  );
  await render("codex");
  await edit("Local Codex");
  await click("Сохранить и проверить");
  expect(ready()).toBe(false);
  await act(async () => resolveValidation(validation));
  expect(ready()).toBe(true);

  await click("Сохранить и проверить");
  expect(ready()).toBe(false);
  await act(async () => rejectValidation(new Error("Invalid configuration")));
  expect(host.textContent).toContain("Invalid configuration");
  expect(ready()).toBe(false);
  expect(
    host.querySelector('[aria-label="Фактическая команда запуска"]'),
  ).toBeNull();
  // Other dialog actions clear the error; they must not restore stale readiness.
  await click("Удалить профиль");
  await click("Отмена");
  expect(ready()).toBe(false);
});

it("invalidates a successful validation when the command changes", async () => {
  vi.mocked(api).mockImplementation(
    (path) =>
      Promise.resolve(
        path.endsWith("/validate") ? validation : profiles[0],
      ) as never,
  );
  await render("codex");
  await edit("Local Codex");
  await click("Сохранить и проверить");
  expect(ready()).toBe(true);
  await fill(commandInput(), "codex --model different");
  expect(ready()).toBe(false);
  await fill(commandInput(), "codex");
  expect(ready()).toBe(false);
});

it("trusts an unchanged untrusted profile before validating it without a PATCH", async () => {
  const untrusted = profiles.map((profile) => ({ ...profile, trusted: false }));
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockResolvedValueOnce(validation);
  const { onChanged } = await render("codex", untrusted);
  await edit("Local Codex");
  expect(ready()).toBe(false);
  await click("Доверять и проверить");
  expect(vi.mocked(api).mock.calls).toEqual([
    ["/api/agent-profiles/codex/trust", { method: "POST" }],
    ["/api/agent-profiles/codex/validate", { method: "POST" }],
  ]);
  expect(onChanged).toHaveBeenCalledOnce();
  await render("codex");
  expect(ready()).toBe(true);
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
  expect(commandInput().value).toBe("claude --model sonnet");
  expect(onChanged).not.toHaveBeenCalled();
  expect(api).not.toHaveBeenCalled();
});

it("starts directly in the new profile form only for an empty list", async () => {
  await render("", [], false);
  expect(host.textContent).toContain("Новый профиль");
  expect(nameInput().value).toBe("");
  expect(commandInput().value).toBe("codex");
  expect(button("К списку профилей")).toBeUndefined();
  expect(button("Создать и проверить").matches(":disabled")).toBe(true);
});

it("retries a failed first validation on the saved id instead of creating a duplicate", async () => {
  await render("", [], false);
  await fill(nameInput(), "Local Codex");
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockRejectedValueOnce(new Error("CLI not found"))
    .mockResolvedValueOnce(profiles[0])
    .mockResolvedValueOnce(validation);
  await click("Создать и проверить");
  expect(host.textContent).toContain("Профиль сохранён");
  expect(host.textContent).toContain("CLI not found");
  expect(ready()).toBe(false);
  await click("Сохранить и проверить");
  expect(
    vi.mocked(api).mock.calls.map(([path, opts]) => [opts?.method, path]),
  ).toEqual([
    ["POST", "/api/agent-profiles"],
    ["POST", "/api/agent-profiles/codex/validate"],
    ["PATCH", "/api/agent-profiles/codex"],
    ["POST", "/api/agent-profiles/codex/validate"],
  ]);
  expect(ready()).toBe(true);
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
  vi.mocked(api)
    .mockResolvedValueOnce(profile)
    .mockRejectedValueOnce(missingProgram([path, "/Users/demo/bin/launcher"]));
  await render("codex", [profile]);
  await edit(profile.name);
  await click("Сохранить и проверить");
  expect(commandInput().value).toBe(command);
  expect(ready()).toBe(false);
  const suggested = [...host.querySelectorAll("button")].find((item) =>
    item.textContent?.includes(path),
  )!;
  await act(async () => suggested.click());
  const updated =
    "MODE='two words' '/Users/demo/Agent Tools/launcher' agent codex --model example";
  expect(commandInput().value).toBe(updated);
  expect(api).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("Программа не найдена");
  vi.mocked(api)
    .mockResolvedValueOnce({ ...profile, command: updated })
    .mockResolvedValueOnce(validation);
  await click("Сохранить и проверить");
  expect(
    JSON.parse(vi.mocked(api).mock.calls[2][1]!.body as string),
  ).toMatchObject({
    command: updated,
  });
  expect(api).toHaveBeenLastCalledWith("/api/agent-profiles/codex/validate", {
    method: "POST",
  });
});

it("lets users enter a literal path and discards suggestions after editing the command", async () => {
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockRejectedValueOnce(missingProgram([]));
  await render("codex");
  await edit("Local Codex");
  await click("Сохранить и проверить");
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
  vi.mocked(api)
    .mockResolvedValueOnce(profiles[0])
    .mockRejectedValueOnce(missingProgram([]));
  await render("codex");
  await edit("Local Codex");
  await click("Сохранить и проверить");
  await click("Выбрать файл…");
  expect(invoke).toHaveBeenCalledWith("choose_agent_executable");
  expect(commandInput().value).toBe("codex");
  await click("Выбрать файл…");
  expect(commandInput().value).toBe("/opt/bin/codex");
  expect(api).toHaveBeenCalledTimes(2);
});

it("creates and validates a separate profile without overwriting or selecting it for the current chat", async () => {
  const { onChanged } = await render();
  await click("Новый профиль");
  expect(nameInput().value).toBe("");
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

it("requires deletion confirmation and restores the trigger after cancelling", async () => {
  const { onChanged } = await render("codex");
  await edit("Analysis Claude");
  const trigger = button("Удалить профиль");
  await act(async () => trigger.click());
  expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
    "Analysis Claude",
  );
  expect(api).not.toHaveBeenCalled();
  await click("Отмена");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(document.activeElement).toBe(trigger);
  expect(api).not.toHaveBeenCalled();
  vi.mocked(api).mockResolvedValue({} as never);
  await act(async () => trigger.click());
  await click("Удалить");
  expect(api).toHaveBeenCalledWith("/api/agent-profiles/claude", {
    method: "DELETE",
  });
  expect(onChanged).toHaveBeenCalledOnce();
  expect(host.querySelector("input, textarea")).toBeNull();
  expect(button("Изменить профиль · Local Codex")).toBeTruthy();
  expect(current()?.textContent).toContain("Local Codex");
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
