import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { JupyterConnectionInput, JupyterHostKeyPreview } from "../shared/jupyter.js";
import { prepareKnownHostAddition, prepareKnownHostUpdate, sshFingerprint } from "./jupyter-known-hosts.js";
import { type JupyterHostKeyChanged, type JupyterHostKeyUnknown, sshClientArgs, userKnownHosts } from "./jupyter-ssh.js";
import { problem } from "./project-store.js";

type Entry = NonNullable<(JupyterHostKeyChanged | JupyterHostKeyUnknown)["entry"]>;
type Target = Pick<JupyterConnectionInput, "sshHost" | "sshPort">;
const fingerprint = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);
const previewInput = z.object({ attemptId: z.uuid(), fingerprint: fingerprint.nullable() }).strict();
const confirmInput = z.object({ challengeId: z.uuid(), fingerprint }).strict();
const stale = () => problem(409, "Данные проверки SSH устарели. Подключитесь к профилю заново и повторите сверку.");

// Unlike a changed-key warning, HOST_NEW doesn't identify the trust store.
// Check the effective SSH configuration for this alias before creating an
// entry in a file that other programs might trust.
async function checkKnownHostsFile(host: string, port?: number) {
  const args = ["-G", ...sshClientArgs(port), "--", host];
  const file = await new Promise<string | undefined>((resolve) => {
    execFile("ssh", args, { timeout: 15_000, maxBuffer: 256 * 1024, encoding: "utf8" },
      (error, output) => resolve(error ? undefined : /^userknownhostsfile[ \t]+(\S+)/mi.exec(output)?.[1]));
  });
  if (file !== userKnownHosts())
    throw problem(422, "Не удалось подтвердить, что OpenSSH использует ~/.ssh/known_hosts для этого сервера. Сверьте отпечаток и добавьте ключ вручную.");
}

// Probe using the same OpenSSH alias, port and jump hosts. OpenSSH expands
// the tokens into separate arguments after parsing the fixed command. The
// hook emits no trusted keys and aborts host verification before login.
async function probe(target: Target, entry: Entry) {
  if (!target.sshHost) throw stale();
  if (entry.fingerprint === null) await checkKnownHostsFile(target.sshHost, target.sshPort);
  const marker = randomUUID();
  const command = `KnownHostsCommand=/bin/sh -c 'if [ "$1" = HOSTNAME ]; then echo "${marker} $2 $3 $4 $5 $6" >&2; exit 1; fi' sh %I %H %h %p %t %K`;
  const args = [
    "-N", ...sshClientArgs(target.sshPort),
    "-o", "ClearAllForwardings=yes",
    "-o", "PreferredAuthentications=none",
    "-o", command, "--", target.sshHost,
  ];
  const stderr = await new Promise<string>((resolve) => {
    execFile("ssh", args, { timeout: 15_000, maxBuffer: 64 * 1024, encoding: "utf8" },
      (error, _, output) => resolve(error?.code === 255 ? output : ""));
  });
  const record = stderr.split(/\r?\n/).find((line) => line.startsWith(marker + " "));
  const [, lookup, host, port, keyType, key, ...extra] = record?.split(" ") ?? [];
  if (!host || !/^[a-z0-9._:%-]+$/i.test(host) || !/^\d{1,5}$/.test(port) ||
      Number(port) < 1 || Number(port) > 65535 || !keyType || !/^[\w@.-]+$/.test(keyType) ||
      !key || !/^[A-Za-z0-9+/]+={0,2}$/.test(key) || extra.length)
    throw problem(422, "Не удалось получить новый ключ через OpenSSH. Проверьте конфигурацию SSH и поддержку KnownHostsCommand.");
  const fingerprint = sshFingerprint(key);
  if (lookup !== entry.lookupHost || (entry.fingerprint !== null && fingerprint !== entry.fingerprint))
    throw problem(409, "Ключ или адрес SSH-сервера изменился во время проверки. Подключитесь заново и повторите сверку.");
  return { host, port: Number(port), keyType, key, fingerprint };
}

type Challenge = {
  id: string;
  fingerprint: string;
  confirm(checkCurrent: () => void): Promise<void>;
};
type Attempt = {
  id: string;
  session: string;
  revision: string;
  target: Target;
  entry: Entry;
  expires: number;
  timer: NodeJS.Timeout;
  challenge?: Challenge;
  busy?: boolean;
};

// Scoped to this workspace process. No client-supplied paths, line numbers
// or public keys, and no credentials in the short-lived confirmation state.
export function jupyterHostKeys(revision: (id: string) => string) {
  const lifetime = 5 * 60_000;
  const pending = new Map<string, Attempt>();
  function forget(id: string) {
    clearTimeout(pending.get(id)?.timer);
    pending.delete(id);
  }
  function remember(id: string, session: string, version: string, target: Target, entry: Entry) {
    forget(id);
    if (pending.size >= 8) forget(pending.keys().next().value!);
    const attempt: Attempt = {
      id: randomUUID(), session, revision: version,
      target: { sshHost: target.sshHost, sshPort: target.sshPort },
      entry, expires: Date.now() + lifetime,
      timer: setTimeout(() => forget(id), lifetime).unref(),
    };
    pending.set(id, attempt);
    return { attemptId: attempt.id, fingerprint: entry.fingerprint };
  }

  async function run(id: string, session: string, body: unknown, confirm: boolean) {
    const input = confirm ? confirmInput.parse(body) : previewInput.parse(body);
    const attempt = pending.get(id);
    if (!attempt || attempt.session !== session || attempt.busy) throw stale();
    const checkCurrent = () => {
      if (pending.get(id) !== attempt || Date.now() >= attempt.expires ||
          revision(id) !== attempt.revision) throw stale();
    };
    checkCurrent();
    attempt.busy = true;
    try {
      if ("challengeId" in input) {
        const challenge = attempt.challenge;
        if (!challenge || challenge.id !== input.challengeId || challenge.fingerprint !== input.fingerprint) throw stale();
        delete attempt.challenge;
        await challenge.confirm(checkCurrent);
        if (pending.get(id) === attempt) forget(id);
        return { ok: true };
      }
      if (attempt.id !== input.attemptId || attempt.entry.fingerprint !== input.fingerprint) throw stale();
      delete attempt.challenge;
      const { target, entry } = attempt;
      const { host, port, keyType, key, fingerprint } = await probe(target, entry);
      const update = entry.fingerprint === null
        ? { previousFingerprint: null, ...await prepareKnownHostAddition(userKnownHosts(), entry.lookupHost, keyType, key) }
        : await prepareKnownHostUpdate(userKnownHosts(), entry.lookupHost, entry.line, keyType, key);
      checkCurrent();
      const challengeId = randomUUID();
      attempt.challenge = {
        id: challengeId, fingerprint,
        async confirm(guard) {
          const current = await probe(target, entry);
          if (current.host !== host || current.port !== port ||
              current.keyType !== keyType || current.key !== key) throw stale();
          guard();
          await update.commit(guard);
        },
      };
      return {
        challengeId, host, port, keyType, lookupHost: entry.lookupHost, fingerprint,
        previousFingerprint: update.previousFingerprint,
      } satisfies JupyterHostKeyPreview;
    } finally {
      attempt.busy = false;
    }
  }
  return { remember, forget, run };
}
