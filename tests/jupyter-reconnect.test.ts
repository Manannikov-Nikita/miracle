// @vitest-environment jsdom
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../src/client/api";
import {
  useJupyterConnection,
  type NotebookConnection,
} from "../src/client/jupyter/useJupyterConnection";
import {
  rememberJupyterProfile,
  lastJupyterProfile,
  forgetJupyterProfile,
} from "../src/client/jupyter/jupyter-profile-selection";
import type { JupyterProfile } from "../src/shared/jupyter";

vi.mock("../src/client/api", () => ({ api: vi.fn() }));
const profile: JupyterProfile = {
  id: "p",
  name: "Lab",
  sshHost: "lab",
  baseUrl: "http://localhost:8888/",
  hasToken: true,
};
const endpoint = "/api/jupyter/profiles/p/connect";
const roots: ReturnType<typeof createRoot>[] = [];

async function windowSession(id = "project", profiles = [profile]) {
  const root = createRoot(document.createElement("div"));
  roots.push(root);
  let current: NotebookConnection;
  function Window({ entries }: { entries: JupyterProfile[] }) {
    current = useJupyterConnection(id, entries);
    return null;
  }
  const render = async (entries: JupyterProfile[]) =>
    act(async () => {
      root.render(
        createElement(StrictMode, {}, createElement(Window, { entries })),
      );
    });
  await render(profiles);
  return { session: () => current, render };
}
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  localStorage.clear();
  vi.resetAllMocks();
});
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it("connects the sole profile once per window even without a saved selection, and stays disconnected until the next start", async () => {
  vi.mocked(api).mockResolvedValue({ id: "automatic", kernels: [] });
  const active = await windowSession();
  expect(active.session().scope.connection?.profileId).toBe(profile.id);
  expect(api).toHaveBeenCalledTimes(1);
  await act(async () => {
    await active.session().disconnect([]);
  });
  await active.render([profile]);
  expect(active.session().scope.connection).toBeNull();
  expect((await windowSession()).session().scope.connection?.id).toBe(
    "automatic",
  );
});

it("uses the only remaining profile if a remembered profile was deleted", async () => {
  rememberJupyterProfile("project", "deleted");
  vi.mocked(api).mockResolvedValue({ id: "replacement", kernels: [] });
  const active = await windowSession();
  expect(active.session().scope.connection?.profileId).toBe(profile.id);
  expect(lastJupyterProfile("project")).not.toBe("deleted");
});

it("restores a saved direct profile by ID and derives a host without credentials", async () => {
  const direct: JupyterProfile = {
    id: "direct",
    name: "Direct lab",
    transport: "direct",
    baseUrl: "https://jupyter.example:8443/user/qa/",
    hasToken: true,
  };
  rememberJupyterProfile("project", direct.id);
  vi.mocked(api).mockResolvedValue({ id: "restored-direct", kernels: [] });
  const active = await windowSession("project", [profile, direct]);
  expect(vi.mocked(api).mock.calls[0]).toEqual([
    "/api/jupyter/profiles/direct/connect", { method: "POST", body: undefined },
  ]);
  expect(active.session().scope.connection).toMatchObject({
    id: "restored-direct", host: "jupyter.example:8443", transport: "direct",
    profileId: "direct",
  });
});

it("keeps a transient direct connection's tokenized URL out of the visible host", async () => {
  vi.mocked(api).mockResolvedValue({ id: "transient", kernels: [] });
  const active = await windowSession("project", []);
  await act(async () => {
    await active.session().connect({
      transport: "direct", baseUrl: "http://localhost:8888/lab?token=temporary-test-token",
    });
  });
  expect(active.session().scope.connection).toMatchObject({
    id: "transient", transport: "direct", host: "localhost:8888",
  });
  expect(JSON.stringify(active.session().scope.connection)).not.toContain("temporary-test-token");
  expect(lastJupyterProfile("project")).toBeNull();
});

it("restores one independent tunnel per window, and an explicit disconnect clears only the selected profile when several exist", async () => {
  const profiles = [profile, { ...profile, id: "second" }];
  let opened = 0;
  vi.mocked(api).mockImplementation(async (url) =>
    url === endpoint ? { id: "live-" + ++opened, kernels: [] } : {},
  );
  rememberJupyterProfile("project", profile.id);
  const a = await windowSession("project", profiles);
  const b = await windowSession("project", profiles);
  expect(a.session().scope.connection?.id).toBe("live-1");
  expect(b.session().scope.connection?.id).toBe("live-2");
  await a.render(profiles);
  expect(opened).toBe(2);
  await act(async () => {
    await a.session().disconnect([]);
  });
  expect(b.session().scope.connection?.id).toBe("live-2");
  expect(lastJupyterProfile("project")).toBeNull();
  expect(
    (await windowSession("project", profiles)).session().scope.connection,
  ).toBeNull();
  rememberJupyterProfile("project", "another");
  await act(async () => {
    await b.session().disconnect([]);
  });
  expect(lastJupyterProfile("project")).toBe("another");
  expect(opened).toBe(2);
});

it("tries an unavailable SSH server once without blocking mount or later manual reconnect", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(api)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValue({ id: "manual", kernels: [] });
  rememberJupyterProfile("project", profile.id);
  const active = await windowSession();
  expect(active.session().scope.busy).toBe("restore");
  await act(async () => fail(new Error("SSH offline")));
  await active.render([profile]);
  expect(active.session().scope.failure).toMatchObject({
    kind: "restore",
    message: "SSH offline",
  });
  expect(vi.mocked(api)).toHaveBeenCalledTimes(1);
  await act(async () => {
    await active.session().connect(profile);
  });
  expect(active.session().scope.connection?.id).toBe("manual");
});

it("skips a deleted profile and releases a pending tunnel if another window forgets the preference", async () => {
  rememberJupyterProfile("project", profile.id);
  await windowSession("project", []);
  expect(lastJupyterProfile("project")).toBeNull();
  expect(api).not.toHaveBeenCalled();
  rememberJupyterProfile("project", profile.id);
  let finish!: (value: unknown) => void;
  vi.mocked(api)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue({});
  const active = await windowSession();
  forgetJupyterProfile("project", profile.id);
  await act(async () => finish({ id: "late", kernels: [] }));
  expect(active.session().scope.connection).toBeNull();
  expect(api).toHaveBeenCalledWith("/api/jupyter/connections/late", {
    method: "DELETE",
    keepalive: true,
  });
});
