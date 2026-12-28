import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { JupyterService } from "../src/server/jupyter-service.js";
import { problem } from "../src/server/project-store.js";
import { loadKey, SecretBox } from "../src/server/secrets.js";

const profiles = "/api/jupyter/profiles";
const oldToken = "fixture-secret-expired";
const token = "fixture-secret+new/=";
const sshProfile = { name: "Lab", sshHost: "alice@lab", sshPort: 2202, baseUrl: "http://localhost:8888/", token: oldToken };
let dir: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let headers: Record<string, string>;
let box: SecretBox;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "miracle-token-retry-"));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(dir, "install"));
  const host = "127.0.0.1:3001";
  const origin = "http://" + host;
  const dataDir = join(dir, ".miracle");
  app = await buildApp({ dataDir, projectRoot: dir, appOrigin: origin, serveStatic: false });
  box = new SecretBox(loadKey(dataDir, false));
  const session = await app.inject({ url: "/api/session", headers: { host } });
  headers = {
    host, origin, cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": session.json().csrfToken,
  };
});

afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const post = (url: string, payload?: object) => app.inject({ method: "POST", url, headers, payload });
const ciphertext = (id: string) => app.miracle.db.query(
  "SELECT value FROM app_settings WHERE key=?1", ["jupyter-profile:" + id],
).rows[0]?.value;
const read = (id: string) => JSON.parse(box.decrypt(ciphertext(id)));

it.each([401, 403])("recovers from Jupyter HTTP %s, saving only the token that actually opened the connection", async status => {
  const requests: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    requests.push(req.headers.authorization);
    if (req.url !== "/team/user/lab/api/kernelspecs") return res.writeHead(404).end();
    if (req.headers.authorization !== "token " + token)
      return res.writeHead(status).end("private-response " + req.headers.authorization);
    res.end(JSON.stringify({ kernelspecs: { python: { spec: { display_name: "Python", language: "python" } } } }));
  });
  try {
    await new Promise<void>((ready, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", ready);
    });
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/team/user/lab/`;
    const saved = status === 401 ? undefined : oldToken;
    const profile = (await post(profiles, {
      name: "Lab <A>", transport: "direct", baseUrl: root + "lab/tree/demo.ipynb", token: saved,
    })).json();
    const endpoint = profiles + "/" + profile.id + "/connect";
    const original = ciphertext(profile.id);
    const before = read(profile.id);
    const denied = await post(endpoint);
    expect(denied.statusCode).toBe(422);
    expect(denied.body).not.toMatch(/fixture-secret|private-response|<A>/);
    const { tokenRetry, code, error } = denied.json();
    expect(code).toBe("JUPYTER_API_ACCESS_DENIED");
    expect(error).toContain("HTTP " + status);
    expect(tokenRetry.profile).toEqual({ ...profile, baseUrl: root, hasToken: !!saved });
    const profileRevision = tokenRetry.revision;
    expect(profileRevision).toMatch(/^[a-f0-9]{64}$/);

    const rejected = await post(endpoint, { token: "fixture-secret-wrong", profileRevision });
    expect(rejected.statusCode).toBe(422);
    expect(rejected.body).not.toMatch(/fixture-secret|private-response/);
    expect(rejected.json().tokenRetry).toEqual(tokenRetry);
    expect(ciphertext(profile.id)).toBe(original);
    const accepted = await post(endpoint, { token, profileRevision });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.body).not.toContain("fixture-secret");
    expect(accepted.json().kernels).toEqual([{ name: "python", displayName: "Python" }]);
    expect(requests).toEqual([saved && "token " + saved, "token fixture-secret-wrong", "token " + token]);
    const { profileScope } = accepted.json();
    expect(profileScope).not.toBe(before.profileScope);
    expect(read(profile.id)).toEqual({ ...before, profileScope, token });
    expect(ciphertext(profile.id)).not.toContain("fixture-secret");
    expect((await post(endpoint, { token, profileRevision })).statusCode).toBe(409);
    const reopened = await post(endpoint, {});
    expect(reopened.json().profileScope).toBe(profileScope);
    expect(requests).toHaveLength(4);
    expect(requests.at(-1)).toBe("token " + token);
    const list = await app.inject({ url: profiles, headers });
    expect(list.json()).toEqual([{ ...profile, hasToken: true }]);
    expect(list.body).not.toContain("fixture-secret");
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function sshFailure() {
  const { id } = (await post(profiles, sshProfile)).json();
  const item = profiles + "/" + id;
  const endpoint = item + "/connect";
  const connect = vi.spyOn(JupyterService.prototype, "connect").mockRejectedValue(
    problem(422, "Jupyter HTTP 403", "JUPYTER_API_ACCESS_DENIED"),
  );
  const { tokenRetry } = (await post(endpoint)).json();
  return { id, item, endpoint, connect, retry: { token, profileRevision: tokenRetry.revision } };
}

it("rejects malformed, cross-profile and stale token submissions before contacting any server", async () => {
  const { endpoint, item, connect, retry } = await sshFailure();
  for (const payload of [
    { token }, { ...retry, token: "" }, { ...retry, token: "a\nb" }, { ...retry, token: "a".repeat(8193) },
    { ...retry, baseUrl: "https://other.invalid/" }, { ...retry, sshHost: "other" },
  ]) {
    const invalid = await post(endpoint, payload);
    expect(invalid.statusCode).toBe(400);
    expect(invalid.body).not.toContain(token);
  }
  const other = (await post(profiles, { ...sshProfile, sshHost: "other" })).json();
  expect((await post(profiles + "/" + other.id + "/connect", retry)).statusCode).toBe(409);
  const updated = await app.inject({ method: "PUT", url: item, headers, payload: { ...sshProfile, sshHost: "new" } });
  expect(updated.statusCode).toBe(200);
  expect((await post(endpoint, retry)).json().code).toBe("JUPYTER_PROFILE_CHANGED");
  expect(connect).toHaveBeenCalledTimes(1);
});

it.each(["edit", "delete"])("disconnects a successful retry after a concurrent profile %s", async change => {
  const { id, item, endpoint, connect, retry } = await sshFailure();
  const orphan = randomUUID();
  const disconnect = vi.spyOn(JupyterService.prototype, "disconnect").mockResolvedValue(undefined);
  connect.mockImplementationOnce(async (input, profileScope) => {
    const { name: _, ...original } = sshProfile;
    expect(input).toEqual({ ...original, token });
    if (change === "edit")
      await app.inject({ method: "PUT", url: item, headers, payload: { ...sshProfile, name: "Edited" } });
    else await app.inject({ method: "DELETE", url: item, headers });
    return { id: orphan, profileScope, fileScope: "fixture", kernels: [] };
  });
  const rejected = await post(endpoint, retry);
  expect(rejected.statusCode).toBe(409);
  expect(rejected.json().code).toBe("JUPYTER_PROFILE_CHANGED");
  expect(disconnect).toHaveBeenCalledExactlyOnceWith(orphan);
  if (change === "edit") expect(read(id)).toMatchObject({ name: "Edited", token: oldToken });
  else expect(ciphertext(id)).toBeUndefined();
});

it("preserves scope when a previously rejected SSH token is accepted unchanged", async () => {
  const { id, endpoint, connect, retry } = await sshFailure();
  const before = read(id);
  connect.mockImplementationOnce(async (_input, profileScope) =>
    ({ id: randomUUID(), profileScope, fileScope: "fixture", kernels: [] }));
  const accepted = await post(endpoint, { ...retry, token: oldToken });
  expect(accepted.json().profileScope).toBe(before.profileScope);
  expect(read(id)).toEqual(before);
});
