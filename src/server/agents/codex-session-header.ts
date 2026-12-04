import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { estimateContextText } from "./context-tokenizer.js";

const sessionIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const sessionFile =
  /^(\d{4})\/(\d{2})\/(\d{2})\/rollout-\1-\2-\3T\d{2}-\d{2}-\d{2}-([0-9a-f-]+)\.jsonl$/i;
const headerLimit = 128 * 1024;

function firstLine(fd: number): string | undefined {
  const buffer = Buffer.allocUnsafe(headerLimit);
  let offset = 0;
  while (offset < buffer.length) {
    const n = readSync(
      fd,
      buffer,
      offset,
      Math.min(4096, buffer.length - offset),
      offset,
    );
    if (!n) return;
    const end = buffer.subarray(offset, offset + n).indexOf(10);
    if (end !== -1) return buffer.toString("utf8", 0, offset + end);
    offset += n;
  }
}

/** Optional local evidence from the exact rollout returned by thread/start or
 * thread/resume. Only the first session_meta record is decoded. */
export function codexSessionInstructionTokens(
  path: unknown,
  sessionId: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): number | undefined {
  if (
    typeof path !== "string" ||
    path.length > 4096 ||
    !isAbsolute(path) ||
    !sessionIdPattern.test(sessionId) ||
    !basename(path).endsWith(`-${sessionId}.jsonl`)
  )
    return;
  const home = env.CODEX_HOME || join(env.HOME || homedir(), ".codex");
  if (!isAbsolute(home)) return;
  let fd: number | undefined;
  try {
    const sessions = join(realpathSync.native(home), "sessions");
    const from = path.startsWith(join(home, "sessions") + "/")
      ? join(home, "sessions")
      : sessions;
    const file = relative(from, path);
    if (sessionFile.exec(file)?.[4] !== sessionId) return;
    const expected = join(sessions, file);
    if (realpathSync.native(path) !== expected || !lstatSync(expected).isFile())
      return;

    fd = openSync(
      expected,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const opened = fstatSync(fd);
    if (
      !opened.isFile() ||
      opened.nlink !== 1 ||
      realpathSync.native(path) !== expected
    )
      return;
    const current = lstatSync(expected);
    if (opened.dev !== current.dev || opened.ino !== current.ino) return;
    const line = firstLine(fd);
    if (!line) return;
    const header = JSON.parse(line);
    if (
      header?.type !== "session_meta" ||
      header.payload?.id !== sessionId ||
      typeof header.payload.cwd !== "string" ||
      !isAbsolute(header.payload.cwd) ||
      ![resolve(cwd), realpathSync.native(cwd)].includes(
        resolve(header.payload.cwd),
      ) ||
      typeof header.payload.base_instructions?.text !== "string"
    )
      return;
    return estimateContextText(header.payload.base_instructions.text);
  } catch {
    // Older, ephemeral and remote CLIs may not expose a compatible local file.
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
