import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, request, WebSocket } from "undici";
import { z } from "zod";
import { parseJupyterAddress } from "../shared/jupyter.js";
import { problem } from "./project-store.js";
import { connectionTlsOptions, isLoopbackHostname, loopbackLookup } from "./tlsTrust.js";
import { localJupyterRelay } from "./jupyter-local-relay.js";

export const JUPYTER_MAX_BYTES = 16 * 1024 * 1024;
export interface JupyterReadOptions {
  signal: AbortSignal;
  maxBytes: number;
  onBytes: (length: number) => void;
}
const invalidUrl = () =>
  problem(
    400,
    "Введите HTTP(S)-адрес Jupyter без логина и пароля. Из параметров разрешён только token.",
  );
const hostName = /^[a-z\d][a-z\d._-]*$/i;
function validSshHost(value: string) {
  const match = /^(?:([A-Za-z0-9_][A-Za-z0-9_.-]*)@)?([^@]+)$/.exec(value);
  return Boolean(match && (hostName.test(match[2]) || isIP(match[2]) === 6));
}

export const connectionFields = z
  .object({
    transport: z.enum(["ssh", "direct"]).optional(),
    sshHost: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine(validSshHost, "Введите SSH-хост или user@host.").optional(),
    sshPort: z.number().int().min(1).max(65535).optional(),
    baseUrl: z.string().trim().min(1).max(32768),
    token: z
      .string()
      .max(8192)
      .regex(/^[\x21-\x7e]*$/, "Недопустимый токен Jupyter.")
      .optional(),
  })
  .strict();

export function requireSecureDirectJupyter(url: URL) {
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopbackHostname(url.hostname)))
    throw problem(400, "Для прямого подключения к удалённому Jupyter требуется HTTPS.");
}

export function normalizeJupyterConnection<T extends z.infer<typeof connectionFields>>(fields: T, canonical = false): T {
  const result = { ...fields };
  try {
    const address = parseJupyterAddress(fields.baseUrl, canonical ? "root" : fields.transport === "direct" ? "landing" : "ssh");
    result.baseUrl = address.baseUrl;
    if (result.baseUrl.length > 2048) throw invalidUrl();
    if (address.token !== undefined && result.token === undefined) result.token = address.token;
  } catch {
    throw invalidUrl();
  }
  if (fields.transport === "direct") {
    requireSecureDirectJupyter(new URL(result.baseUrl));
    delete result.sshHost;
    delete result.sshPort;
  } else if (!fields.sshHost) {
    throw problem(400, "Введите SSH-хост или user@host.");
  }
  return result;
}

export const connectionInput = connectionFields.transform((fields, ctx) => {
  try {
    return normalizeJupyterConnection(fields);
  } catch (error) {
    ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : invalidUrl().message });
    return z.NEVER;
  }
});
type ConnectionInput = z.infer<typeof connectionFields>;
export function jupyterBaseUrl(value: string) {
  // Transport code accepts only a credential-free, already parsed address.
  if (value.includes("?") || value.includes("#")) throw invalidUrl();
  try {
    return new URL(parseJupyterAddress(value, "root").baseUrl);
  } catch {
    throw invalidUrl();
  }
}

export function contentsPath(path: string) {
  const parts = path ? path.split("/") : [];
  if (
    path.length > 4096 ||
    /[\uD800-\uDFFF]/u.test(path) ||
    parts.some(
      (p) => !p || p === "." || p === ".." || /[\\\x00-\x1f\x7f]/.test(p),
    )
  )
    throw problem(400, "Некорректный путь в каталоге Jupyter.");
  const encoded = parts.map((part) => {
    // Jupyter matches its action routes before decoding the file path.
    if (part === "checkpoints") return "%63heckpoints";
    if (part === "trust") return "%74rust";
    return encodeURIComponent(part);
  });
  return ["api/contents", ...encoded].join("/");
}

const requiresLocalRelay = (url: URL) =>
  url.protocol === "http:" && !isLoopbackHostname(url.hostname);

const relayUnavailable = () =>
  problem(
    422,
    "Не удалось подтвердить локальный HTTP-адрес Jupyter. Проверьте SSH-подключение, возможность запуска python3 и пересылку Unix-сокетов. Также можно использовать HTTPS.",
  );

// OpenSSH joins the remote command's arguments for the user's login shell.
const quoteRemote = (value: string) =>
  "'" + value.replaceAll("'", "'\\''") + "'";

export function sshClientArgs(sshPort?: number) {
  return [
    "-T",
    "-a",
    "-x",
    "-S",
    "none",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=yes",
    "-o",
    "UpdateHostKeys=no",
    "-o",
    "FingerprintHash=sha256",
    "-o",
    "LogLevel=ERROR",
    "-o",
    "PermitLocalCommand=no",
    "-o",
    "ForkAfterAuthentication=no",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "ConnectTimeout=12",
    "-o",
    "ServerAliveInterval=20",
    "-o",
    "ServerAliveCountMax=2",
    ...(sshPort ? ["-p", String(sshPort)] : []),
  ];
}

export function sshForwardArgs(
  input: ConnectionInput,
  url: URL,
  socketPath: string,
  relayDirectory?: string,
) {
  if (!input.sshHost) throw problem(400, "Введите SSH-хост Jupyter.");
  if (requiresLocalRelay(url) !== Boolean(relayDirectory))
    throw relayUnavailable();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const host =
    url.protocol === "http:" && url.hostname === "localhost"
      ? "127.0.0.1"
      : url.hostname;
  return [
    ...(relayDirectory ? [] : ["-N"]),
    ...sshClientArgs(input.sshPort),
    "-L",
    relayDirectory
      ? socketPath + ":" + relayDirectory + "/relay"
      : socketPath + ":" + host + ":" + port,
    "--",
    input.sshHost,
    ...(relayDirectory
      ? [
          "exec",
          "python3",
          "-I",
          "-u",
          "-c",
          quoteRemote(localJupyterRelay),
          quoteRemote(host.replace(/^\[|\]$/g, "")),
          port,
          quoteRemote(relayDirectory),
        ]
      : []),
  ];
}

const sshFailed = () =>
  problem(
    422,
    "Не удалось открыть SSH-туннель. Проверьте адрес, ключ или SSH-агент и доверенный ключ хоста в known_hosts.",
  );

export const userKnownHosts = () => join(homedir(), ".ssh", "known_hosts");

export class JupyterHostKeyUnknown extends Error {
  readonly statusCode = 422;
  readonly code = "JUPYTER_SSH_HOST_KEY_UNKNOWN";
  readonly entry: { fingerprint: null; lookupHost: string };

  constructor(lookupHost: string) {
    super(
      "Ключ SSH-сервера ещё не сохранён. Сверьте отпечаток с администратором по независимому каналу перед добавлением в known_hosts.",
    );
    this.entry = { fingerprint: null, lookupHost };
  }
}

export class JupyterHostKeyChanged extends Error {
  readonly statusCode = 422;
  readonly code = "JUPYTER_SSH_HOST_KEY_CHANGED";
  readonly entry?: { fingerprint: string; lookupHost: string; line: number };

  constructor(stderr: string) {
    const fingerprint =
      /The fingerprint for the [\w@.-]+ key sent by the remote host is\s+(SHA256:[A-Za-z0-9+/]{43})\.?\r?$/m
        .exec(stderr)?.[1];
    super(
      "Ключ SSH-сервера изменился. Проверьте новый отпечаток" +
        (fingerprint ? " " + fingerprint : "") +
        " у администратора по независимому каналу. Обновите known_hosts только при совпадении.",
    );
    // Never use a diagnostic as a file path. Only the user's default file
    // can be updated, and the reported line is independently checked.
    const offending = /^Offending [\w@.-]+ key in (.+):([1-9]\d*)\r?$/m.exec(stderr);
    const lookupHost = /^Host key for (\S+) has changed and you have requested strict checking\.\r?$/m.exec(stderr)?.[1];
    if (fingerprint && lookupHost && offending?.[1] === userKnownHosts())
      this.entry = { fingerprint, lookupHost, line: Number(offending[2]) };
  }
}

function sshStartupFailure(stderr: string, relay: boolean) {
  // "Host key verification failed" alone can also mean a first connection.
  if (
    stderr.includes("REMOTE HOST IDENTIFICATION HAS CHANGED!") ||
    /Host key for [^\r\n]+ has changed and you have requested strict checking\./.test(stderr)
  ) return new JupyterHostKeyChanged(stderr);
  // Only an explicit HOST_NEW rejection can start enrollment. Generic
  // verification failures (including revoked keys) must never be treated as new.
  const unknown = /^No [\w@.-]+ host key is known for (\S+) and you have requested strict checking\.\r?$/m.exec(stderr);
  if (unknown && !stderr.includes("REVOKED HOST KEY DETECTED!"))
    return new JupyterHostKeyUnknown(unknown[1]);
  if (stderr.includes("Host key verification failed."))
    return problem(
      422,
      "OpenSSH не смог подтвердить ключ SSH-сервера. Проверьте отпечаток у администратора по независимому каналу и запись сервера в known_hosts.",
    );
  return relay ? relayUnavailable() : sshFailed();
}

export async function openJupyterTunnel(input: ConnectionInput) {
  const base = jupyterBaseUrl(input.baseUrl);
  // macOS sockaddr_un.sun_path has 104 bytes, including the terminator.
  const tempRoot =
    Buffer.byteLength(join(tmpdir(), "miracle-jp-XXXXXX/ssh")) < 104
      ? tmpdir()
      : "/tmp";
  const dir = await mkdtemp(join(tempRoot, "miracle-jp-"));
  const socketPath = join(dir, "ssh");
  const relayDirectory = requiresLocalRelay(base)
    ? "/tmp/miracle-jp-" + randomUUID()
    : undefined;
  const child = spawn(
    "ssh",
    sshForwardArgs(input, base, socketPath, relayDirectory),
    {
      shell: false,
      stdio: relayDirectory ? ["pipe", "pipe", "pipe"] : ["ignore", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  let ready = !relayDirectory;
  let rejected = false;
  let otherHost = false;
  let reply = "";
  let diagnostics = "";
  const capture = (data: Buffer) => {
    diagnostics = (diagnostics + data.toString("latin1")).slice(-16 * 1024);
  };
  child.stderr?.on("data", capture);
  child.stdout?.on("data", (data: Buffer) => {
    if (ready || rejected) return;
    if (reply.length + data.length > 128) {
      rejected = true;
      return;
    }
    reply += data.toString("latin1");
    if (reply.includes("\n")) {
      otherHost = reply === "DENIED\n";
      const match = /^READY ([a-fA-F0-9:.]+)\n$/.exec(reply);
      ready = !!match && isIP(match[1]) !== 0;
      rejected = !ready;
    }
  });
  const dispatcher = jupyterDispatcher(base, socketPath);
  let stopped = false;
  const exited = () => {
    stopped = true;
  };
  child.once("error", exited);
  // The final warning may arrive on stderr after the process exits.
  child.once("close", exited);
  async function close() {
    child.stdin?.end();
    child.kill();
    await dispatcher.destroy();
    await rm(dir, { recursive: true, force: true });
  }
  try {
    const deadline = Date.now() + 15_000;
    while (
      !ready ||
      !(await stat(socketPath).catch(() => undefined))?.isSocket()
    ) {
      if (otherHost)
        throw problem(
          422,
          "Адрес Jupyter не назначен интерфейсу SSH-хоста. Для другого узла укажите HTTPS или подключитесь по SSH к самому серверу Jupyter.",
        );
      if (rejected || stopped || Date.now() >= deadline)
        throw sshStartupFailure(diagnostics, !!relayDirectory);
      await delay(50);
    }
  } catch (error) {
    await close();
    throw error;
  } finally {
    child.stderr?.off("data", capture);
    child.stderr?.resume();
    diagnostics = "";
  }
  return jupyterTransport(base, input.token, dispatcher, {
    serverKey: JSON.stringify([input.sshHost, input.sshPort, base.href]),
    close,
    checkOpen() { if (stopped) throw sshFailed(); },
    unreadable: relayDirectory
      ? "Не удалось прочитать ответ Jupyter через SSH. Проверьте URL, порт, доступность сервера и разрешена ли пересылка Unix-сокетов."
      : "Не удалось прочитать ответ Jupyter через SSH. Проверьте URL, порт и доступность сервера.",
  });
}

function jupyterDispatcher(base: URL, socketPath?: string) {
  return new Agent({
    connect: {
      ...(socketPath && { socketPath }),
      ...(!socketPath && base.protocol === "http:" && base.hostname === "localhost" && { lookup: loopbackLookup }),
      ...(base.protocol === "https:" && connectionTlsOptions()),
    },
    allowH2: false,
    webSocket: { maxPayloadSize: JUPYTER_MAX_BYTES },
  });
}

export function openDirectJupyter(input: { baseUrl: string; token?: string }) {
  const base = jupyterBaseUrl(input.baseUrl);
  requireSecureDirectJupyter(base);
  const dispatcher = jupyterDispatcher(base);
  return jupyterTransport(base, input.token, dispatcher, {
    serverKey: JSON.stringify(["direct", base.href]),
    close: () => dispatcher.destroy(),
    unreadable: "Не удалось прочитать ответ Jupyter. Проверьте адрес, доступность сервера из Miracle и сертификат при подключении по HTTPS.",
  });
}

function jupyterTransport(base: URL, token: string | undefined, dispatcher: Agent, options: {
  serverKey: string;
  close(): Promise<void>;
  checkOpen?(): void;
  unreadable: string;
}) {
  const headers: Record<string, string> = token ? { authorization: "token " + token } : {};
  function target(path: string) {
    const url = new URL(path, base);
    if (
      url.origin !== base.origin ||
      url.username ||
      url.password ||
      !url.pathname.startsWith(base.pathname)
    )
      throw problem(400, "Путь находится вне выбранного сервера Jupyter.");
    return url;
  }
  async function send(
    path: string,
    method: "GET" | "POST" | "DELETE" | "PUT" | "PATCH",
    data: unknown,
    signal: AbortSignal,
    encoded?: string,
  ) {
    options.checkOpen?.();
    const response = await request(target(path), {
      method,
      dispatcher,
      signal,
      headersTimeout: 45_000,
      bodyTimeout: 45_000,
      headers:
        data === undefined
          ? headers
          : { ...headers, "content-type": "application/json" },
      body: data === undefined ? undefined : encoded ?? JSON.stringify(data),
    });
    if (response.statusCode >= 200 && response.statusCode < 300)
      return response;
    await response.body.dump({ limit: 1, signal }).catch(() => {});
    // undici.request and the WebSocket handshake both disable redirect following.
    if (response.statusCode >= 300 && response.statusCode < 400)
      throw problem(422, "Jupyter вернул перенаправление. Укажите конечный URL пользовательского сервера.");
    if ([401, 403].includes(response.statusCode)) {
      const tunnel = options.checkOpen ? "SSH-туннель открыт. " : "";
      const operation = path === "api/kernelspecs" ? "запрос списка доступных ядер" : "запрос к API";
      const hint = token
        ? "Проверьте срок действия токена Jupyter и права доступа к серверу."
        : "Добавьте API-токен Jupyter в профиль подключения.";
      throw problem(
        422,
        `${tunnel}Jupyter отклонил ${operation} (HTTP ${response.statusCode}). ${hint}`,
        "JUPYTER_API_ACCESS_DENIED",
      );
    }
    if (response.statusCode === 404)
      throw problem(
        404,
        "Ресурс Jupyter не найден. Проверьте путь к серверу или файлу.",
      );
    if (method === "PATCH" && response.statusCode === 409)
      throw problem(409, "В Jupyter уже есть файл или папка с таким именем.");
    if (method === "DELETE" && path.startsWith("api/contents/") && response.statusCode === 400)
      throw problem(422, "Jupyter отклонил удаление. Проверьте права на запись. Сервер может запрещать удаление непустых папок.");
    throw problem(
      422,
      "Jupyter вернул HTTP " +
        response.statusCode +
        ". Проверьте базовый URL и состояние сервера.",
    );
  }
  return {
    serverKey: options.serverKey,
    close: options.close,
    async json(
      path: string,
      method: "GET" | "POST" | "DELETE" | "PUT" | "PATCH" = "GET",
      data?: unknown,
      read?: JupyterReadOptions,
      encoded?: string,
    ) {
      const signal = read?.signal ?? AbortSignal.timeout(45_000);
      try {
        const response = await send(path, method, data, signal, encoded);
        if (response.statusCode === 204) {
          await response.body.dump();
          return null;
        }
        const maxBytes = read?.maxBytes ?? JUPYTER_MAX_BYTES;
        const tooLarge = () =>
          problem(413, "Ответ Jupyter превышает допустимый размер.");
        if (Number(response.headers["content-length"]) > maxBytes) {
          await response.body.dump({ limit: 1, signal }).catch(() => {});
          throw tooLarge();
        }
        let length = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of response.body) {
          length += chunk.length;
          read?.onBytes(chunk.length);
          if (length > maxBytes) throw tooLarge();
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      } catch (error) {
        if (error instanceof Error && "statusCode" in error) throw error;
        throw problem(422, options.unreadable);
      }
    },
    async download(path: string, signal: AbortSignal): Promise<Readable> {
      try {
        return (await send(path, "GET", undefined, signal)).body;
      } catch (error) {
        if (error instanceof Error && "statusCode" in error) throw error;
        throw problem(422, options.unreadable);
      }
    },
    channels(path: string) {
      options.checkOpen?.();
      const url = target(path);
      url.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      return new WebSocket(url, {
        dispatcher,
        headers: { ...headers, origin: base.origin },
      });
    },
  };
}

export type JupyterTunnel = Awaited<ReturnType<typeof openJupyterTunnel>>;
