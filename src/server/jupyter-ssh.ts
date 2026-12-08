import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, request, WebSocket } from "undici";
import { z } from "zod";
import { problem } from "./project-store.js";
import { connectionTlsOptions, isLoopbackHostname } from "./tlsTrust.js";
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
    "Введите HTTP(S)-адрес Jupyter без логина, пароля и параметров. Токен указывается отдельно.",
  );
const hostName = /^[a-z\d][a-z\d._-]*$/i;
function validSshHost(value: string) {
  const match = /^(?:([A-Za-z0-9_][A-Za-z0-9_.-]*)@)?([^@]+)$/.exec(value);
  return Boolean(match && (hostName.test(match[2]) || isIP(match[2]) === 6));
}

export const connectionInput = z
  .object({
    sshHost: z
      .string()
      .trim()
      .min(1)
      .max(255)
      .refine(validSshHost, "Введите SSH-хост или user@host."),
    sshPort: z.number().int().min(1).max(65535).optional(),
    baseUrl: z.string().trim().min(1).max(2048),
    token: z
      .string()
      .max(8192)
      .regex(/^[\x21-\x7e]*$/, "Недопустимый токен Jupyter.")
      .optional(),
  })
  .strict();

type ConnectionInput = z.infer<typeof connectionInput>;
export function jupyterBaseUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidUrl();
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.port === "0" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (!hostName.test(url.hostname) &&
      !isIP(url.hostname.replace(/^\[|\]$/g, "")))
  )
    throw invalidUrl();
  // JupyterLab's landing page and the Hub single-user server share one API prefix.
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.at(-1) === "lab" && parts.at(-2) !== "user") parts.pop();
  url.pathname = "/" + parts.map((part) => part + "/").join("");
  return url;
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

export function sshForwardArgs(
  input: ConnectionInput,
  url: URL,
  socketPath: string,
  relayDirectory?: string,
) {
  if (requiresLocalRelay(url) !== Boolean(relayDirectory))
    throw relayUnavailable();
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const host =
    url.protocol === "http:" && url.hostname === "localhost"
      ? "127.0.0.1"
      : url.hostname;
  return [
    ...(relayDirectory ? [] : ["-N"]),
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
    ...(input.sshPort ? ["-p", String(input.sshPort)] : []),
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
      stdio: relayDirectory ? ["pipe", "pipe", "ignore"] : "ignore",
      windowsHide: true,
    },
  );
  let ready = !relayDirectory;
  let rejected = false;
  let otherHost = false;
  let reply = "";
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
  const dispatcher = new Agent({
    connect: {
      socketPath,
      ...(base.protocol === "https:" && connectionTlsOptions()),
    },
    allowH2: false,
    webSocket: { maxPayloadSize: JUPYTER_MAX_BYTES },
  });
  let stopped = false;
  const exited = () => {
    stopped = true;
  };
  child.once("error", exited);
  child.once("exit", exited);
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
        throw relayDirectory ? relayUnavailable() : sshFailed();
      await delay(50);
    }
  } catch (error) {
    await close();
    throw error;
  }
  const headers: Record<string, string> = input.token
    ? { authorization: "token " + input.token }
    : {};
  const unreadable = () =>
    problem(
      422,
      relayDirectory
        ? "Не удалось прочитать ответ Jupyter через SSH. Проверьте URL, порт, доступность сервера и разрешена ли пересылка Unix-сокетов."
        : "Не удалось прочитать ответ Jupyter через SSH. Проверьте URL, порт и доступность сервера.",
    );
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
  ) {
    if (stopped) throw sshFailed();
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
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    if (response.statusCode >= 200 && response.statusCode < 300)
      return response;
    await response.body.dump({ limit: 1, signal }).catch(() => {});
    if ([401, 403].includes(response.statusCode))
      throw problem(
        422,
        "Jupyter отклонил запрос. Проверьте токен и права на пользовательский сервер.",
      );
    if (response.statusCode === 404)
      throw problem(
        404,
        "Ресурс Jupyter не найден. Проверьте путь к серверу или файлу.",
      );
    if (method === "PATCH" && response.statusCode === 409)
      throw problem(409, "Файл с таким именем уже существует в Jupyter.");
    throw problem(
      422,
      "Jupyter вернул HTTP " +
        response.statusCode +
        ". Проверьте базовый URL и состояние сервера.",
    );
  }
  return {
    serverKey: JSON.stringify([input.sshHost, input.sshPort, base.href]),
    close,
    async json(
      path: string,
      method: "GET" | "POST" | "DELETE" | "PUT" | "PATCH" = "GET",
      data?: unknown,
      read?: JupyterReadOptions,
    ) {
      const signal = read?.signal ?? AbortSignal.timeout(45_000);
      try {
        const response = await send(path, method, data, signal);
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
        throw unreadable();
      }
    },
    async download(path: string, signal: AbortSignal): Promise<Readable> {
      try {
        return (await send(path, "GET", undefined, signal)).body;
      } catch (error) {
        if (error instanceof Error && "statusCode" in error) throw error;
        throw unreadable();
      }
    },
    channels(path: string) {
      if (stopped) throw sshFailed();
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
