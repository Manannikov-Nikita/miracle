import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { isIP } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, request, WebSocket } from "undici";
import { z } from "zod";
import { problem } from "./project-store.js";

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
    parts.some(
      (p) => !p || p === "." || p === ".." || /[\\\x00-\x1f\x7f]/.test(p),
    )
  )
    throw problem(400, "Некорректный путь в каталоге Jupyter.");
  return ["api/contents", ...parts.map(encodeURIComponent)].join("/");
}

export function sshForwardArgs(
  input: ConnectionInput,
  url: URL,
  socketPath: string,
) {
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return [
    "-N",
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
    socketPath + ":" + url.hostname + ":" + port,
    "--",
    input.sshHost,
  ];
}

const sshFailed = () =>
  problem(
    422,
    "Не удалось открыть SSH-туннель. Проверьте адрес, ключ или SSH-агент и доверенный ключ хоста в known_hosts.",
  );

export async function openJupyterTunnel(input: ConnectionInput) {
  const base = jupyterBaseUrl(input.baseUrl);
  const dir = await mkdtemp(join(tmpdir(), "miracle-jp-"));
  const socketPath = join(dir, "ssh");
  const child = spawn("ssh", sshForwardArgs(input, base, socketPath), {
    shell: false,
    stdio: "ignore",
    windowsHide: true,
  });
  const dispatcher = new Agent({
    connect: { socketPath },
    allowH2: false,
    maxResponseSize: JUPYTER_MAX_BYTES,
    webSocket: { maxPayloadSize: JUPYTER_MAX_BYTES },
  });
  let stopped = false;
  const exited = () => {
    stopped = true;
  };
  child.once("error", exited);
  child.once("exit", exited);
  async function close() {
    child.kill();
    await dispatcher.destroy();
    await rm(dir, { recursive: true, force: true });
  }
  try {
    const deadline = Date.now() + 15_000;
    while (!(await stat(socketPath).catch(() => undefined))?.isSocket()) {
      if (stopped || Date.now() >= deadline) throw sshFailed();
      await delay(50);
    }
  } catch (error) {
    await close();
    throw error;
  }
  const headers: Record<string, string> = input.token
    ? { authorization: "token " + input.token }
    : {};
  return {
    serverKey: JSON.stringify([input.sshHost, input.sshPort, base.href]),
    close,
    async json(
      path: string,
      method: "GET" | "POST" | "DELETE" | "PUT" = "GET",
      data?: unknown,
      read?: JupyterReadOptions,
    ) {
      if (stopped) throw sshFailed();
      const url = new URL(path, base);
      try {
        const response = await request(url, {
          method,
          dispatcher,
          signal: read?.signal ?? AbortSignal.timeout(45_000),
          headers:
            data === undefined
              ? headers
              : { ...headers, "content-type": "application/json" },
          body: data === undefined ? undefined : JSON.stringify(data),
        });
        if (response.statusCode < 200 || response.statusCode >= 300) {
          await response.body.dump(
            read ? { limit: 1, signal: read.signal } : undefined,
          );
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
          throw problem(
            422,
            "Jupyter вернул HTTP " +
              response.statusCode +
              ". Проверьте базовый URL и состояние сервера.",
          );
        }
        if (response.statusCode === 204) {
          await response.body.dump();
          return null;
        }
        if (!read) return await response.body.json();
        const tooLarge = () =>
          problem(413, "Ответ Jupyter превышает ограничение поиска.");
        if (Number(response.headers["content-length"]) > read.maxBytes) {
          await response.body.dump({ limit: 1, signal: read.signal });
          throw tooLarge();
        }
        let length = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of response.body) {
          length += chunk.length;
          read.onBytes(chunk.length);
          if (length > read.maxBytes) throw tooLarge();
          chunks.push(chunk);
        }
        return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
      } catch (error) {
        if (error instanceof Error && "statusCode" in error) throw error;
        throw problem(
          422,
          "Не удалось прочитать ответ Jupyter через SSH. Проверьте URL, порт и доступность сервера.",
        );
      }
    },
    channels(path: string) {
      if (stopped) throw sshFailed();
      const url = new URL(path, base);
      url.protocol = base.protocol === "https:" ? "wss:" : "ws:";
      return new WebSocket(url, {
        dispatcher,
        headers: { ...headers, origin: base.origin },
      });
    },
  };
}

export type JupyterTunnel = Awaited<ReturnType<typeof openJupyterTunnel>>;
