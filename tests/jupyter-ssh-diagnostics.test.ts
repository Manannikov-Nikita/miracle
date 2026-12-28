import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { describeError } from "../src/client/error-message.js";
import { openJupyterTunnel } from "../src/server/jupyter-ssh.js";

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

const fingerprint = "SHA256:" + Buffer.alloc(32, 0xfa).toString("base64").replace(/=$/, "");
const changed = (key: string) =>
  "@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\n" +
  "The fingerprint for the ED25519 key sent by the remote host is\r\n" +
  key + ".\r\nOffending RSA key in /private/fixture/known_hosts:42\r\nHost key verification failed.\r\n";

async function startupError(diagnostic: string, relay = false) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: () => true,
  });
  vi.mocked(spawn).mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.stderr.write("private-diagnostic\n" + diagnostic.slice(0, 19));
      child.emit("exit", 255, null);
      // Pipes can deliver data after exit, even after the first tunnel readiness poll.
      setTimeout(() => {
        child.stderr.write(diagnostic.slice(19, 145));
        child.stderr.end(diagnostic.slice(145));
        child.stdout.end();
        setImmediate(() => child.emit("close", 255, null));
      }, 75);
    });
    return child as unknown as ChildProcess;
  });
  const result = await openJupyterTunnel({
    sshHost: "fixture",
    baseUrl: relay ? "http://notebook.test:8888/" : "http://127.0.0.1:8888/",
  }).catch((error: Error) => error);
  expect(result).toMatchObject({ statusCode: 422 });
  const [command, args, options] = vi.mocked(spawn).mock.calls.at(-1)!;
  expect(command).toBe("ssh");
  expect(args).toEqual(expect.arrayContaining(["StrictHostKeyChecking=yes", "FingerprintHash=sha256"]));
  expect(args.includes("python3")).toBe(relay);
  expect(Array.isArray(options.stdio) ? options.stdio[2] : options.stdio).toBe("pipe");
  const { message } = result as Error;
  expect(message).not.toMatch(/private-diagnostic|Offending RSA|\/private\/fixture|Host key verification failed/);
  return result as Error;
}

async function failure(diagnostic: string, relay = false) {
  return (await startupError(diagnostic, relay)).message;
}

it.each([false, true])("reports a changed SSH key after draining stderr (relay=%s)", async relay => {
  const message = await failure(changed(fingerprint), relay);
  expect(message).toContain("Ключ SSH-сервера изменился");
  expect(message).toMatch(/отпечаток/i);
  expect(message).toMatch(/независимому каналу|независимого источника/i);
  expect(message).toContain(fingerprint);
  const { title, hint } = describeError(message);
  expect(title).toContain("Ключ SSH-сервера изменился");
  expect(hint).toContain(fingerprint);
});

it("omits a malformed fingerprint even when the host key changed", async () => {
  const message = await failure(changed("SHA256:invalid-data"));
  expect(message).toContain("Ключ SSH-сервера изменился");
  expect(message).not.toMatch(/SHA256:|invalid-data/);
});

it("recognizes the strict checking error without a full banner", async () => {
  const message = await failure("Host key for fixture has changed and you have requested strict checking.\n");
  expect(message).toContain("Ключ SSH-сервера изменился");
  expect(message).not.toContain("SHA256:");
});

it("distinguishes an unknown key and a login failure from a key change", async () => {
  const unknown = await failure("No ED25519 host key is known for fixture.\nHost key verification failed.\n");
  expect(unknown).toContain("не смог подтвердить ключ");
  expect(unknown).not.toContain("изменился");
  const denied = await failure("Permission denied (publickey).\n");
  expect(denied).toContain("Не удалось открыть SSH-туннель");
  expect(denied).not.toContain("Permission denied");
});

it.each(["lab", "[127.0.0.1]:2202", "[2001:db8::1]:2202"])("offers first use only for an explicit new-host rejection for %s", async host => {
  const error = await startupError(
    `No ED25519 host key is known for ${host} and you have requested strict checking.\r\nHost key verification failed.\r\n`,
    host === "lab",
  );
  expect(error).toMatchObject({
    code: "JUPYTER_SSH_HOST_KEY_UNKNOWN",
    entry: { lookupHost: host, fingerprint: null },
  });
  expect(describeError(error)).toMatchObject({
    title: "Ключ SSH-сервера ещё не сохранён.",
    hint: expect.stringContaining("независимому каналу"),
  });
  expect(error.message).not.toContain(host);
});

it.each([
  "Host key verification failed.",
  "WARNING: REVOKED HOST KEY DETECTED!\nHost key verification failed.",
  "No ED25519 host key is known for lab and you have requested strict checking.\n" + changed(fingerprint),
])("never offers first use for a generic, revoked or changed host key", async diagnostic => {
  expect(await startupError(diagnostic)).not.toMatchObject({ code: "JUPYTER_SSH_HOST_KEY_UNKNOWN" });
});
