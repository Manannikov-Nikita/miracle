// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JupyterProfile } from "../src/shared/jupyter";
import { api } from "../src/client/api";
import { JupyterConnectionForm } from "../src/client/jupyter/JupyterConnectionForm";
import { jupyterConnectionLabel } from "../src/client/jupyter/jupyter-connection-label";

vi.mock("../src/client/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/client/api")>(),
  api: vi.fn(),
}));

let host: HTMLDivElement;
let root: Root;
const saved = vi.fn();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});
async function render(profile?: JupyterProfile) {
  await act(async () => root.render(createElement(JupyterConnectionForm, {
    profile,
    busy: false,
    onBusy: vi.fn(),
    onBack: vi.fn(),
    onSaved: saved,
  })));
}
function field(name: string) {
  return [...host.querySelectorAll("label")].find(label =>
    label.textContent?.includes(name),
  )!.querySelector("input")!;
}
async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function paste(input: HTMLInputElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text } });
  await act(async () => input.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
}
async function submit() {
  await act(async () => host.querySelector("form")!.dispatchEvent(
    new Event("submit", { bubbles: true, cancelable: true }),
  ));
}
const request = () => vi.mocked(api).mock.lastCall!;
const body = () => JSON.parse(request()[1]!.body as string);

it("defaults legacy profiles to SSH and keeps their saved token hidden during editing", async () => {
  await render({
    id: "legacy", name: "Lab", sshHost: "alice@lab", sshPort: 2222,
    baseUrl: "http://localhost:8888/", hasToken: true,
  });
  expect(field("SSH").checked).toBe(true);
  expect(field("SSH-хост").value).toBe("alice@lab");
  expect(field("Порт SSH").value).toBe("2222");
  expect(field("Токен Jupyter").value).toBe("");
  await submit();
  expect(request()[0]).toBe("/api/jupyter/profiles/legacy");
  expect(body()).toEqual({
    name: "Lab", transport: "ssh", sshHost: "alice@lab", sshPort: 2222,
    baseUrl: "http://localhost:8888/",
  });
});

it("moves pasted direct-URL credentials into the hidden field and sends a clean address without SSH fields", async () => {
  await render();
  await type(field("Название"), "Direct lab");
  await type(field("SSH-хост"), "unused-host");
  await act(async () => field("Прямое подключение").click());
  expect(host.textContent).not.toContain("SSH-хост");
  expect(host.textContent).not.toContain("Порт SSH");
  const url = field("URL сервера Jupyter");
  const token = field("Токен Jupyter");
  await paste(url, "https://jupyter.example/user/qa/lab/tree/Work.ipynb?token=first-test-token");
  expect(url.value).toBe("https://jupyter.example/user/qa/");
  expect(token.type).toBe("password");
  expect(token.value).toBe("first-test-token");
  await type(url, "https://jupyter.example/user/qa/tree");
  expect(token.value).toBe("first-test-token");
  await paste(url, "https://second.example/user/qa/tree?token=second-test-token");
  expect(token.value).toBe("second-test-token");
  await type(token, "explicit-test-token");
  await paste(url, "https://jupyter.example/user/qa/lab?token=other-test-token");
  expect(token.value).toBe("explicit-test-token");
  await submit();
  expect(request()[0]).toBe("/api/jupyter/profiles");
  expect(body()).toEqual({
    name: "Direct lab", transport: "direct", baseUrl: "https://jupyter.example/user/qa/",
    token: "explicit-test-token",
  });
  expect(saved).toHaveBeenCalledOnce();
  expect(token.value).toBe("");
});

it.each(["address", "transport"])("drops a pasted token when the %s changes", async (change) => {
  await render();
  await type(field("Название"), "Changed destination");
  await type(field("SSH-хост"), "qa-ssh-host");
  await act(async () => field("Прямое подключение").click());
  const url = field("URL сервера Jupyter");
  const token = field("Токен Jupyter");
  await paste(url, "https://first.example/lab?token=only-for-first");
  expect(token.value).toBe("only-for-first");
  if (change === "address") {
    await type(url, "https://second.example/lab");
  } else {
    await act(async () => field("SSH").click());
  }
  expect(token.value).toBe("");
  await submit();
  expect(body().transport).toBe(change === "address" ? "direct" : "ssh");
  expect(body()).not.toHaveProperty("token");
});

it("restores a direct profile's transport and removes only an explicitly cleared saved token", async () => {
  await render({
    id: "direct", name: "Direct lab", transport: "direct",
    baseUrl: "https://jupyter.example/", hasToken: true,
  });
  expect(field("Прямое подключение").checked).toBe(true);
  expect(field("Токен Jupyter").value).toBe("");
  await submit();
  expect(body()).not.toHaveProperty("token");
  await act(async () => field("Удалить сохранённый токен").click());
  await submit();
  expect(body()).toMatchObject({ transport: "direct", token: "" });
});

it("displays only the host and a credential-free URL for a direct connection", () => {
  expect(jupyterConnectionLabel({
    transport: "direct",
    baseUrl: "https://jupyter.example:8443/user/qa/?token=temporary-test-token",
  })).toEqual({
    transport: "direct",
    host: "jupyter.example:8443",
    address: "https://jupyter.example:8443/user/qa/",
  });
});
