import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildApp } from "../src/server/app.js";
import { JupyterService } from "../src/server/jupyter-service.js";
import { sshFingerprint } from "../src/server/jupyter-known-hosts.js";
import { JupyterHostKeyChanged, JupyterHostKeyUnknown, userKnownHosts } from "../src/server/jupyter-ssh.js";

const fixture = vi.hoisted(() => ({ home: "", file: "", key: "", port: 2202, calls: [] as string[][] }));
vi.mock("node:os", async (load) => ({
  ...await load<typeof import("node:os")>(),
  homedir: () => fixture.home,
}));
vi.mock("node:child_process", async (load) => {
  const real = await load<typeof import("node:child_process")>();
  return {
    ...real,
    execFile(...args: Parameters<typeof real.execFile>) {
      if (args[0] !== "ssh") return real.execFile(...args);
      const flags = args[1] as string[];
      fixture.calls.push(flags);
      const callback = args.at(-1) as (error: {code: number} | null, stdout: string, stderr: string) => void;
      if (flags.includes("-G")) return callback(null, `hostname internal.test\nuserknownhostsfile ${fixture.file}\n`, "");
      const marker = flags.find(arg => arg.startsWith("KnownHostsCommand="))!.match(/[a-f0-9-]{36}/)![0];
      callback({ code: 255 }, "", `${marker} lab internal.test ${fixture.port} ssh-ed25519 ${fixture.key}\n`);
    },
  };
});

const key = (n: number) => Buffer.concat([
  Buffer.from("0000000b7373682d6564323535313900000020", "hex"), Buffer.alloc(32, n),
]).toString("base64");
const fingerprint = sshFingerprint(key(2));
const record = (n: number) => `lab ssh-ed25519 ${key(n)}\n`;
const profile = { name: "test", baseUrl: "http://localhost:8888/", sshHost: "alice@lab", token: "private-token" };
const profiles = "/api/jupyter/profiles";
let app: Awaited<ReturnType<typeof buildApp>>;
let headers: Record<string, string>;
let item: string;
let file: string;
const post = (path: string, payload?: object, extra = {}) =>
  app.inject({ method: "POST", url: path, headers: { ...headers, ...extra }, payload });
const preview = (body: object) => post(item + "/host-key/preview", body);
const confirm = (body: object) => post(item + "/host-key/confirm", body);

beforeEach(async () => {
  fixture.home = mkdtempSync(join(tmpdir(), "miracle-ssh-check-"));
  vi.stubEnv("MIRACLE_INSTALL_ROOT", join(fixture.home, "install"));
  fixture.calls.length = 0;
  fixture.port = 2202;
  fixture.key = key(2);
  file = join(fixture.home, ".ssh", "known_hosts");
  fixture.file = file;
  expect(userKnownHosts()).toBe(file);
  mkdirSync(join(fixture.home, ".ssh"), { mode: 0o700 });
  writeFileSync(file, record(1), { mode: 0o600 });
  const host = "127.0.0.1:3001";
  const origin = "http://" + host;
  app = await buildApp({
    dataDir: join(fixture.home, ".miracle"), projectRoot: fixture.home,
    appOrigin: origin, serveStatic: false,
  });
  const session = await app.inject({ url: "/api/session", headers: { host } });
  const { csrfToken, workspaceId, workspaceBinding, instanceId } = session.json();
  headers = {
    host, origin, cookie: String(session.headers["set-cookie"]).split(";")[0],
    "x-csrf-token": csrfToken, "x-miracle-workspace": workspaceId,
    "x-miracle-instance": instanceId,
    ...(workspaceBinding && { "x-miracle-workspace-binding": workspaceBinding }),
  };
  item = profiles + "/" + (await post(profiles, profile)).json().id;
  vi.spyOn(JupyterService.prototype, "connect").mockRejectedValue(new JupyterHostKeyChanged(
    "REMOTE HOST IDENTIFICATION HAS CHANGED!\n" +
    `The fingerprint for the ED25519 key sent by the remote host is\n${fingerprint}.\n` +
    `Offending ED25519 key in ${file}:1\nHost key for lab has changed and you have requested strict checking.\n`,
  ));
});
afterEach(async () => {
  await app?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(fixture.home, { recursive: true, force: true });
});

async function failedAttempt() {
  const failure = await post(item + "/connect");
  expect(failure.statusCode).toBe(422);
  expect(failure.body).not.toContain(file);
  expect(failure.json().hostKey).toMatchObject({ fingerprint, attemptId: expect.any(String) });
  return failure.json().hostKey;
}

async function firstAttempt(lookupHost = "lab") {
  vi.mocked(JupyterService.prototype.connect).mockRejectedValue(new JupyterHostKeyUnknown(lookupHost));
  const failure = await post(item + "/connect");
  expect(failure.statusCode).toBe(422);
  expect(failure.json()).toMatchObject({
    code: "JUPYTER_SSH_HOST_KEY_UNKNOWN",
    hostKey: { attemptId: expect.any(String), fingerprint: null },
  });
  return failure.json().hostKey;
}

it("creates known_hosts only after explicit confirmation of the probed first-use fingerprint", async () => {
  rmSync(join(fixture.home, ".ssh"), { recursive: true });
  const attempt = await firstAttempt();
  expect((await preview({ ...attempt, fingerprint })).statusCode).toBe(409);
  expect((await preview({ ...attempt, lookupHost: "other" })).statusCode).toBe(400);
  expect(fixture.calls).toHaveLength(0);
  const response = await preview(attempt);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toMatchObject({
    host: "internal.test", lookupHost: "lab", port: 2202, keyType: "ssh-ed25519",
    fingerprint, previousFingerprint: null,
  });
  expect(response.body).not.toContain(fixture.key);
  const approval = { challengeId: response.json().challengeId, fingerprint };
  expect((await confirm({ ...approval, fingerprint: null })).statusCode).toBe(400);
  expect((await confirm({ ...approval, fingerprint: sshFingerprint(key(3)) })).statusCode).toBe(409);
  expect(existsSync(join(fixture.home, ".ssh"))).toBe(false);
  expect((await confirm(approval)).json()).toEqual({ ok: true });
  expect((await confirm(approval)).statusCode).toBe(409);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, "utf8")).toMatch(/^\|1\|/);
  expect(readFileSync(file, "utf8")).toContain(" ssh-ed25519 " + key(2));
  expect(fixture.calls.filter(args => args.includes("-G"))).toHaveLength(2);
  expect(fixture.calls.filter(args => args.includes("-N"))).toHaveLength(2);
  for (const flags of fixture.calls) {
    expect(flags.slice(-2)).toEqual(["--", "alice@lab"]);
    expect(flags).toContain("StrictHostKeyChecking=yes");
    expect(flags).toContain("UpdateHostKeys=no");
    expect(flags).not.toContain(profile.token);
  }
});

it("does not turn a first-use request into replacement or use a different SSH file or host", async () => {
  expect((await preview(await firstAttempt())).statusCode).toBe(422);
  expect((await preview(await firstAttempt("other"))).statusCode).toBe(409);
  for (fixture.file of ["none", file + ".custom", "/dev/null"]) {
    const result = await preview(await firstAttempt());
    expect(result.statusCode).toBe(422);
    expect(result.body).not.toContain(fixture.home);
  }
  expect(readFileSync(file, "utf8")).toBe(record(1));
});

it.each(["key", "trust store", "concurrent addition"])("rejects first-use approval after a change to %s", async change => {
  const original = record(1).replace("lab ", "other ");
  writeFileSync(file, original);
  const response = await preview(await firstAttempt());
  expect(response.statusCode).toBe(200);
  const approval = { challengeId: response.json().challengeId, fingerprint };
  if (change === "key") fixture.key = key(3);
  if (change === "trust store") fixture.file = "none";
  if (change === "concurrent addition") writeFileSync(file, original + record(4));
  expect((await confirm(approval)).statusCode).toBe(change === "trust store" ? 422 : 409);
  expect((await confirm(approval)).statusCode).toBe(409);
  expect(readFileSync(file, "utf8")).toBe(change === "concurrent addition" ? original + record(4) : original);
});

it("binds two strict SSH probes to the failed profile, writes on confirmation only and rejects replays", async () => {
  const attempt = await failedAttempt();
  const result = await preview(attempt);
  expect(result.statusCode).toBe(200);
  expect(result.json()).toMatchObject({
    host: "internal.test", lookupHost: "lab", port: 2202, keyType: "ssh-ed25519", fingerprint, previousFingerprint: sshFingerprint(key(1)),
  });
  expect(result.body).not.toContain(fixture.key);
  expect(readFileSync(file, "utf8")).toBe(record(1));
  const approval = { challengeId: result.json().challengeId, fingerprint };
  expect((await confirm({ ...approval, key: key(3) })).statusCode).toBe(400);
  expect((await confirm({ ...approval, fingerprint: sshFingerprint(key(3)) })).statusCode).toBe(409);
  expect(readFileSync(file, "utf8")).toBe(record(1));
  expect((await confirm(approval)).json()).toEqual({ ok: true });
  expect(readFileSync(file, "utf8")).toBe(record(2));
  expect((await confirm(approval)).statusCode).toBe(409);
  expect(fixture.calls).toHaveLength(2);
  for (const flags of fixture.calls) {
    expect(flags.slice(-2)).toEqual(["--", "alice@lab"]);
    expect(flags).toContain("StrictHostKeyChecking=yes");
    expect(flags).toContain("UpdateHostKeys=no");
    expect(flags).not.toContain(profile.token);
  }
});

it("requires the local window, a matching failed attempt and a server-selected file", async () => {
  const attempt = await failedAttempt();
  const path = item + "/host-key/preview";
  const { origin: _, ...unbound } = headers;
  expect((await app.inject({ method: "POST", url: path, headers: unbound, payload: attempt })).statusCode).toBe(403);
  expect((await post(path, attempt, { "x-csrf-token": "invalid" })).statusCode).toBe(403);
  expect((await post(path, attempt, { "x-miracle-instance": "other" })).statusCode).toBe(409);
  const other = (await post(profiles, { ...profile, name: "other" })).json().id;
  expect((await post(profiles + "/" + other + "/host-key/preview", attempt)).statusCode).toBe(409);
  expect((await preview({ ...attempt, file: "arbitrary" })).statusCode).toBe(400);
  await failedAttempt();
  expect((await preview(attempt)).statusCode).toBe(409);
  expect(fixture.calls).toHaveLength(0);
});

it.each(["key", "port", "profile", "file", "expiry"])("refuses confirmation after a change to %s", async change => {
  const attempt = await failedAttempt();
  const { challengeId } = (await preview(attempt)).json();
  const approval = { challengeId, fingerprint };
  if (change === "key") fixture.key = key(3);
  if (change === "port") fixture.port++;
  if (change === "profile")
    await app.inject({ method: "PUT", url: item, headers, payload: { ...profile, name: "edited" } });
  if (change === "file") writeFileSync(file, record(4));
  if (change === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  expect((await confirm(approval)).statusCode).toBe(409);
  expect((await confirm(approval)).statusCode).toBe(409);
  expect(readFileSync(file, "utf8")).toBe(record(change === "file" ? 4 : 1));
});
