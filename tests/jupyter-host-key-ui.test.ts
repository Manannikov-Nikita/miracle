// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Connections from "../src/client/components/Connections";
import { useJupyterConnection } from "../src/client/jupyter/useJupyterConnection";
import {
  useNotebookEditor,
  withConnection,
} from "../src/client/jupyter/useJupyterNotebook";
import { rememberJupyterProfile } from "../src/client/jupyter/jupyter-profile-selection";
import type { JupyterProfile } from "../src/shared/jupyter";

const profile: JupyterProfile = {
  id: "lab-2",
  name: "Analysis",
  sshHost: "alias",
  sshPort: 22,
  baseUrl: "http://localhost:8888/",
  hasToken: true,
};
const other = { ...profile, id: "lab-1", name: "Other" };
const base = "/api/jupyter/profiles/" + profile.id;
const attempt = {
  attemptId: "attempt",
  fingerprint: "SHA256:" + "A".repeat(43),
};
const preview = {
  challengeId: "challenge",
  fingerprint: attempt.fingerprint,
  previousFingerprint: "SHA256:" + "B".repeat(43),
  host: "lab.example",
  lookupHost: "test-alias",
  port: 2202,
  keyType: "ssh-ed25519",
};
const changed = {
  code: "JUPYTER_SSH_HOST_KEY_CHANGED",
  error:
    "Ключ SSH-сервера изменился. Проверьте новый отпечаток " +
    attempt.fingerprint,
  hostKey: attempt,
};
const unknownHost = {
  code: "JUPYTER_SSH_HOST_KEY_UNKNOWN",
  error: "Ключ SSH-сервера ещё не сохранён.",
  hostKey: { attemptId: "first", fingerprint: null },
};
const firstPreview = { ...preview, previousFingerprint: null };
const response = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const request = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const opened = vi.fn();
const notify = vi.fn();
const refresh = vi.fn();
let host: HTMLDivElement, root: Root;

function Workspace({ target }: { target: JupyterProfile }) {
  const profiles = [other, target];
  const session = useJupyterConnection("project", profiles);
  const editor = useNotebookEditor(session);
  return createElement(Connections, {
    open: true,
    onClose: vi.fn(),
    connections: [],
    onChanged: vi.fn(),
    onNotify: notify,
    onJupyterOpened: opened,
    jupyter: withConnection(editor, session, [editor]),
    savedJupyter: {
      profiles,
      ready: true,
      refresh,
      remove: vi.fn(),
      error: undefined,
    },
  });
}
const render = (target = profile) =>
  act(async () => root.render(createElement(Workspace, { target })));
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (button) =>
      button.textContent?.trim() === label ||
      button.getAttribute("aria-label") === label,
  )!;
const click = (label: string) => act(async () => button(label).click());
const checkbox = () =>
  document.querySelector<HTMLInputElement>(
    '.jupyter-host-key input[type="checkbox"]',
  )!;
const check = () => act(async () => checkbox().click());
const calls = () =>
  request.mock.calls.map(([path, options]) => [
    path,
    options.method,
    options.body ? JSON.parse(options.body as string) : undefined,
  ]);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("navigator", {
    clipboard: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it.each(["manual", "restore"])(
  "checks an independent fingerprint before updating and reconnecting exactly once (%s)",
  async (mode) => {
    request
      .mockResolvedValueOnce(response(changed, 422))
      .mockResolvedValueOnce(response(preview))
      .mockResolvedValueOnce(response({ ok: true }))
      .mockResolvedValueOnce(
        response({ id: "connected", kernels: [], fileScope: "files" }),
      )
      .mockResolvedValue(response({}));
    if (mode === "restore") rememberJupyterProfile("project", profile.id);
    await render();
    if (mode === "manual") await click("Подключить Analysis");
    expect(calls()).toEqual([[base + "/connect", "POST", undefined]]);
    expect(
      button("Обновить ключ…").closest(".connection-item")?.textContent,
    ).toContain(profile.name);
    await click("Обновить ключ…");
    const dialog = document.querySelector(".jupyter-host-key")!;
    for (const value of [
      profile.name,
      preview.host,
      preview.lookupHost,
      String(preview.port),
      preview.keyType,
      preview.fingerprint,
      preview.previousFingerprint,
      "known_hosts",
      "независимому каналу",
    ])
      expect(dialog.textContent).toContain(value);
    expect(checkbox().checked).toBe(false);
    await click("Скопировать новый отпечаток");
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(
      preview.fingerprint,
    );
    expect(button("Обновить ключ").disabled).toBe(true);
    await click("Обновить ключ");
    expect(calls()).toHaveLength(2);
    await check();
    expect(button("Обновить ключ").disabled).toBe(false);
    await click("Обновить ключ");
    expect(calls()).toEqual([
      [base + "/connect", "POST", undefined],
      [base + "/host-key/preview", "POST", attempt],
      [
        base + "/host-key/confirm",
        "POST",
        { challengeId: preview.challengeId, fingerprint: attempt.fingerprint },
      ],
      [base + "/connect", "POST", undefined],
    ]);
    expect(opened).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith("Ключ SSH-сервера обновлён", "success");
    expect(document.querySelector(".jupyter-host-key")).toBeNull();
  },
);

it.each(["manual", "restore"])(
  "adds a first key only after confirming the preview fingerprint (%s)",
  async (mode) => {
    request
      .mockResolvedValueOnce(response(unknownHost, 422))
      .mockResolvedValueOnce(response(firstPreview))
      .mockResolvedValueOnce(response({ ok: true }))
      .mockResolvedValueOnce(
        response({ id: "connected", kernels: [], fileScope: "files" }),
      )
      .mockResolvedValue(response({}));
    if (mode === "restore") rememberJupyterProfile("project", profile.id);
    await render();
    if (mode === "manual") await click("Подключить Analysis");
    expect(button("Обновить ключ…")).toBeUndefined();
    expect(button("Добавить ключ…").closest(".connection-item")?.textContent)
      .toContain(profile.name);
    await click("Добавить ключ…");
    const dialog = document.querySelector(".jupyter-host-key")!;
    expect(dialog.textContent).toContain("Добавить ключ SSH-сервера?");
    expect(dialog.textContent).toContain(firstPreview.lookupHost);
    expect(dialog.textContent).toContain(firstPreview.fingerprint);
    expect(dialog.textContent).toContain("независимому каналу");
    expect(dialog.textContent).not.toContain("Прежний отпечаток");
    expect(dialog.querySelectorAll(".jupyter-fingerprint")).toHaveLength(1);
    expect(checkbox().checked).toBe(false);
    expect(button("Добавить ключ").disabled).toBe(true);
    await check();
    await click("Добавить ключ");
    expect(calls()).toEqual([
      [base + "/connect", "POST", undefined],
      [base + "/host-key/preview", "POST", unknownHost.hostKey],
      [
        base + "/host-key/confirm",
        "POST",
        { challengeId: firstPreview.challengeId, fingerprint: firstPreview.fingerprint },
      ],
      [base + "/connect", "POST", undefined],
    ]);
    expect(opened).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith("Ключ SSH-сервера добавлен", "success");
    expect(document.querySelector(".jupyter-host-key")).toBeNull();
  },
);

it("discards first-use confirmation on cancellation and checks the new preview", async () => {
  request
    .mockResolvedValueOnce(response(unknownHost, 422))
    .mockResolvedValueOnce(response(firstPreview))
    .mockResolvedValueOnce(response({ ...firstPreview, fingerprint: preview.previousFingerprint }));
  await render();
  await click("Подключить Analysis");
  await click("Добавить ключ…");
  await check();
  await click("Отмена");
  expect(calls()).toHaveLength(2);
  await click("Добавить ключ…");
  expect(checkbox().checked).toBe(false);
  expect(button("Добавить ключ").disabled).toBe(true);
  expect(document.querySelector(".jupyter-fingerprint")?.textContent)
    .toContain(preview.previousFingerprint);
  expect(calls()[2]).toEqual([base + "/host-key/preview", "POST", unknownHost.hostKey]);
});

it.each([
  [unknownHost, preview, "Добавить ключ…"],
  [unknownHost, { ...firstPreview, fingerprint: "SHA256:short" }, "Добавить ключ…"],
  [unknownHost, { ...firstPreview, fingerprint: null }, "Добавить ключ…"],
  [unknownHost, { ...firstPreview, previousFingerprint: undefined }, "Добавить ключ…"],
  [changed, firstPreview, "Обновить ключ…"],
] as const)("blocks malformed and mismatched previews for %s", async (failure, data, trigger) => {
  request
    .mockResolvedValueOnce(response(failure, 422))
    .mockResolvedValueOnce(response(data));
  await render();
  await click("Подключить Analysis");
  await click(trigger);
  expect(checkbox()).toBeNull();
  expect(document.querySelector(".jupyter-host-key")?.textContent)
    .toContain("Не удалось подтвердить отпечаток.");
  expect(calls()).toHaveLength(2);
});

it.each([
  { ...changed, hostKey: undefined },
  { ...changed, hostKey: { ...attempt, fingerprint: "SHA256:short" } },
  { ...changed, hostKey: { ...attempt, attemptId: "" } },
  { ...changed, hostKey: unknownHost.hostKey },
  { ...changed, code: unknownHost.code },
  { ...changed, code: unknownHost.code, hostKey: { attemptId: "first" } },
  { ...changed, code: "OTHER" },
])(
  "never offers a write from a matching message without a valid server attempt",
  async (error) => {
    request.mockResolvedValueOnce(response(error, 422));
    await render();
    await click("Подключить Analysis");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Ключ SSH-сервера изменился.",
    );
    expect(button("Обновить ключ…")).toBeUndefined();
    expect(button("Добавить ключ…")).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
  },
);

it("blocks a second confirmation and dismissal while the update is pending", async () => {
  let release!: (response: Response) => void;
  request
    .mockResolvedValueOnce(response(changed, 422))
    .mockResolvedValueOnce(response(preview))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce(response({ error: "Соединение недоступно." }, 422));
  await render();
  await click("Подключить Analysis");
  await click("Обновить ключ…");
  await check();
  const confirm = button("Обновить ключ");
  await act(async () => {
    confirm.click();
    confirm.click();
  });
  expect(calls()).toHaveLength(3);
  expect(checkbox().disabled).toBe(true);
  expect(button("Отмена").disabled).toBe(true);
  expect(
    document.querySelector<HTMLButtonElement>(
      '.jupyter-host-key [aria-label="Закрыть"]',
    )?.disabled,
  ).toBe(true);
  await act(async () => release(response({ ok: true })));
  expect(calls()).toHaveLength(4);
  expect(opened).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "Соединение недоступно.",
  );
  expect(button("Обновить ключ…")).toBeUndefined();
});

it("discards a late preview after cancellation and closes when the SSH target changes", async () => {
  let release!: (response: Response) => void;
  request
    .mockResolvedValueOnce(response(changed, 422))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce(response(preview));
  await render();
  await click("Подключить Analysis");
  await click("Обновить ключ…");
  await click("Отмена");
  expect(request.mock.calls[1][1].signal?.aborted).toBe(true);
  await click("Обновить ключ…");
  await act(async () => release(response({ ...preview, host: "expired" })));
  expect(document.querySelector(".jupyter-host-key")?.textContent).toContain(
    preview.host,
  );
  await check();
  await render({ ...profile, sshHost: "different" });
  expect(button("Обновить ключ…")).toBeUndefined();
  expect(document.querySelector(".jupyter-host-key")).toBeNull();
  expect(calls()).toHaveLength(3);
});

it("offers an explicit reconnect when the server no longer accepts the original attempt", async () => {
  request
    .mockResolvedValueOnce(response(changed, 422))
    .mockResolvedValueOnce(
      response({ error: "Данные проверки SSH устарели." }, 409),
    )
    .mockResolvedValueOnce(
      response(
        { ...changed, hostKey: { ...attempt, attemptId: "fresh" } },
        422,
      ),
    )
    .mockResolvedValueOnce(response(preview));
  await render();
  await click("Подключить Analysis");
  await click("Обновить ключ…");
  expect(calls()).toHaveLength(2);
  await click("Подключиться заново");
  await click("Обновить ключ…");
  expect(calls().slice(2)).toEqual([
    [base + "/connect", "POST", undefined],
    [base + "/host-key/preview", "POST", { ...attempt, attemptId: "fresh" }],
  ]);
  expect(checkbox().checked).toBe(false);
  expect(notify).not.toHaveBeenCalled();
});

it("rejects a different fingerprint and requires a fresh challenge and explicit confirmation after refusal", async () => {
  request
    .mockResolvedValueOnce(response(changed, 422))
    .mockResolvedValueOnce(
      response({ ...preview, fingerprint: preview.previousFingerprint }),
    )
    .mockResolvedValueOnce(response(preview))
    .mockResolvedValueOnce(
      response({ error: "Срок подтверждения истёк." }, 409),
    )
    .mockResolvedValueOnce(response({ ...preview, challengeId: "renewed" }));
  await render();
  await click("Подключить Analysis");
  await click("Обновить ключ…");
  expect(checkbox()).toBeNull();
  await click("Обновить данные");
  await check();
  await click("Обновить ключ");
  expect(document.querySelector(".jupyter-host-key")?.textContent).toContain(
    "Срок подтверждения истёк.",
  );
  expect(opened).not.toHaveBeenCalled();
  await click("Обновить данные");
  expect(checkbox().checked).toBe(false);
  expect(button("Обновить ключ").disabled).toBe(true);
  await click("Отмена");
  expect(calls()).toHaveLength(5);
  expect(notify).not.toHaveBeenCalled();
});

const profileRevision = "a".repeat(64);
const denied = (target: JupyterProfile, status = 403) => ({
  code: "JUPYTER_API_ACCESS_DENIED",
  error: `Jupyter отклонил запрос списка доступных ядер (HTTP ${status}). Проверьте токен Jupyter.`,
  tokenRetry: { revision: profileRevision, profile: target },
});
const retry = "Повторить подключение";
const tokenField = () => document.querySelector<HTMLInputElement>('input[type="password"]')!;
async function enterToken(value: string) {
  const field = tokenField();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function expectPrivate(token: string) {
  expect(document.body.innerHTML).not.toContain(token);
  expect(JSON.stringify([localStorage, sessionStorage, notify.mock.calls])).not.toContain(token);
}

it.each([
  { mode: "manual", status: 403, target: { ...profile, hasToken: false } },
  { mode: "restore", status: 401, target: {
    ...profile, transport: "direct" as const, baseUrl: "https://lab.test/user/demo/",
    sshHost: undefined, sshPort: undefined,
  } },
])("retries the rejected profile with a masked token ($mode, $status)", async ({ target, mode, status }) => {
  request
    .mockResolvedValueOnce(response(denied(target, status), 422))
    .mockResolvedValueOnce(response({ id: "connected", kernels: [], fileScope: "files" }))
    .mockResolvedValue(response({}));
  if (mode === "restore") rememberJupyterProfile("project", target.id);
  await render(target);
  if (mode === "manual") await click("Подключить Analysis");
  expect(tokenField().closest(".connection-item")?.textContent).toContain(target.name);
  expect(tokenField().labels?.[0]?.textContent ?? tokenField().getAttribute("aria-label"))
    .toContain(target.hasToken ? "Новый токен Jupyter" : "Токен Jupyter");
  expect(tokenField().value).toBe("");
  expect(button(retry).disabled).toBe(true);
  for (const invalid of ["   ", "invalid token"]) {
    await enterToken(invalid);
    expect(button(retry).disabled).toBe(true);
    await click(retry);
  }
  expect(tokenField().getAttribute("aria-invalid")).toBe("true");
  expect(request).toHaveBeenCalledOnce();
  const token = "new-fixture-token";
  await enterToken(" " + token + " ");
  expectPrivate(token);
  refresh.mockClear();
  await click(retry);
  expect(calls()).toEqual([
    [base + "/connect", "POST", undefined],
    [base + "/connect", "POST", { profileRevision, token }],
  ]);
  expect(opened).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
  expect(tokenField()).toBeNull();
  expectPrivate(token);
});

it("clears a rejected token and allows another attempt without saving or displaying it", async () => {
  request
    .mockResolvedValueOnce(response(denied(profile, 401), 422))
    .mockResolvedValueOnce(response(denied(profile, 403), 422))
    .mockResolvedValueOnce(response({ id: "connected", kernels: [], fileScope: "files" }))
    .mockResolvedValue(response({}));
  await render();
  await click("Подключить Analysis");
  await enterToken("rejected-fixture");
  await click(retry);
  expect(opened).not.toHaveBeenCalled();
  expect(tokenField().value).toBe("");
  expect(button(retry).disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("HTTP 403");
  expectPrivate("rejected-fixture");
  await enterToken("accepted-fixture");
  await click(retry);
  expect(calls().slice(1)).toEqual([
    [base + "/connect", "POST", { profileRevision, token: "rejected-fixture" }],
    [base + "/connect", "POST", { profileRevision, token: "accepted-fixture" }],
  ]);
  expect(opened).toHaveBeenCalledOnce();
});

it.each([
  { ...denied(profile), code: "OTHER" },
  { ...denied(profile), tokenRetry: undefined },
  { ...denied(profile), tokenRetry: { profile, revision: "invalid" } },
  { ...denied(profile), tokenRetry: {
    profile: { ...profile, token: "unexpected-fixture" }, revision: profileRevision,
  } },
  denied(other),
  denied({ ...profile, baseUrl: "http://localhost:9000/" }),
  denied({ ...profile, sshHost: "another-host" }),
])("does not ask for a token without a matching server rejection", async error => {
  request.mockResolvedValueOnce(response(error, 422));
  await render();
  await click("Подключить Analysis");
  expect(tokenField()).toBeNull();
  expect(button(retry)).toBeUndefined();
  expectPrivate("unexpected-fixture");
  expect(request).toHaveBeenCalledOnce();
});

it("drops the token draft when the profile destination changes", async () => {
  request.mockResolvedValueOnce(response(denied(profile), 422));
  await render();
  await click("Подключить Analysis");
  await enterToken("draft-fixture");
  await render({ ...profile, sshPort: 2222 });
  expect(tokenField()).toBeNull();
  await render();
  expect(tokenField()?.value ?? "").toBe("");
  expectPrivate("draft-fixture");
  expect(request).toHaveBeenCalledOnce();
});
