import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { basename, delimiter, isAbsolute } from "node:path";
import type { AgentProvider, buildAgentCommand } from "./command.js";

type Launch = ReturnType<typeof buildAgentCommand>;
const lifetimeMs = 5 * 60_000;
const limit = 64;
const entries = new Map<string, { version: string; expires: number }>();
const plainNodeFlags = new Set([
  "--no-warnings",
  "--no-deprecation",
  "--enable-source-maps",
  "--trace-warnings",
  "--",
]);

async function fileIdentity(path: string, executable: boolean) {
  const file = await stat(path, { bigint: true });
  if (!file.isFile()) return;
  await access(path, executable ? constants.X_OK : constants.R_OK);
  return [path, file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].map(
    String,
  );
}

/** Match spawn's POSIX lookup without rewriting the launch or retaining argv or env. */
export async function compatibilityKey(
  provider: AgentProvider,
  built: Launch,
  cwd: string,
  env: NodeJS.ProcessEnv,
) {
  // Windows installations run the server in WSL. Native Windows has different lookup rules.
  if (process.platform === "win32") return;
  const { executable, prefixArgs } = built;
  const local = (file: string) => (isAbsolute(file) ? file : `${cwd}/${file}`);
  try {
    let script;
    if (prefixArgs.length) {
      // Only a plain Node entrypoint has an unambiguous second file to fingerprint.
      // Package launchers, positional wrappers and custom loaders must be probed.
      if (
        !/^(node|nodejs)$/.test(basename(executable)) ||
        prefixArgs.slice(0, -1).some((arg) => !plainNodeFlags.has(arg))
      )
        return;
      script = await fileIdentity(local(prefixArgs.at(-1)!), false);
      if (!script) return;
    }
    const dir = await stat(cwd, { bigint: true });
    if (!dir.isDirectory()) return;
    const paths = executable.includes("/")
      ? [executable]
      : (env.PATH ?? "/usr/bin:/bin")
          .split(delimiter)
          .map((dir) => (dir ? `${dir}/${executable}` : executable));
    for (const path of paths) {
      const binary = await fileIdentity(local(path), true).catch(
        () => undefined,
      );
      if (!binary) continue;
      return createHash("sha256")
        .update(
          JSON.stringify([
            provider,
            executable,
            built.args,
            env,
            cwd,
            String(dir.dev),
            String(dir.ino),
            binary,
            script,
          ]),
        )
        .digest("hex");
    }
  } catch {
    // Let the usual probes diagnose unavailable files and preserve their error messages.
  }
}

export function cachedVersion(key: string, reuse: boolean) {
  const entry = entries.get(key);
  if (reuse && entry && entry.expires > performance.now()) return entry.version;
  // Explicit validation must invalidate a previous success even when the new probe fails.
  entries.delete(key);
}

export function rememberVersion(key: string, version: string) {
  entries.delete(key);
  if (entries.size >= limit) entries.delete(entries.keys().next().value!);
  entries.set(key, { version, expires: performance.now() + lifetimeMs });
}
