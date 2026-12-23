import {
  cp,
  mkdir,
  readFile,
  writeFile,
  rename,
  rm,
  readdir,
  realpath,
  chmod,
  stat,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import { pathToFileURL } from "node:url";
import { Agent, fetch as packageFetch } from "undici";
import { setupPath } from "./setup-path.mjs";

const terminal =
  process.stdout.isTTY &&
  process.stderr.isTTY &&
  process.env.TERM !== "dumb" &&
  !process.env.CI;
const color = terminal && process.env.NO_COLOR === undefined;
const paint = (text, style) => (color ? `\x1b[${style}m${text}\x1b[0m` : text);
const accent = (text) => paint(text, "38;2;161;201;185");
const strong = (text) => paint(text, "1");
const muted = (text) => paint(text, "2");
const platform =
  (process.platform === "darwin" ? "macOS" : "Linux") + " " + process.arch;

function showInstallation(version, previous, root, bin) {
  const title =
    previous === version
      ? `Miracle ${version} already installed.`
      : previous
        ? `Miracle updated. ${previous} → ${version}`
        : `Miracle ${version} installed.`;
  // The three slanted bars match the app icon. Keep paths absolute in logs.
  const second = (line) => paint(line, "38;2;188;216;203");
  const mark = terminal
    ? [
        `    ${accent("██")} ${second("▄▄")}     `,
        `   ${accent("██")} ${second("██")} ${paint("██", "38;2;130;158;148")}   `,
        `  ${accent("██")} ${second("▀▀")}       `,
      ]
    : ["", "", ""];
  const home = homedir();
  const location = (path) =>
    terminal && path.startsWith(home + "/")
      ? "~" + path.slice(home.length)
      : path;
  console.log(
    [
      (terminal ? "\n" : "") +
        mark[0] +
        strong(title) +
        muted("  ·  " + platform),
      mark[1] + muted("Location: ") + location(root),
      mark[2] + muted("Command:  ") + location(join(bin, "miracle")),
    ].join("\n"),
  );
}

function showCommands(stopped) {
  const next = stopped
    ? "Restart each stopped project from its directory"
    : "Next · in your project directory";
  console.log(
    [
      "\n  " + strong(next),
      `  ${accent("miracle start")}   Start in the background and print the URL`,
      `  ${accent("miracle open")}    Open the workspace in a browser`,
      `  ${accent("miracle list")}    Show running projects and URLs from any directory`,
      "\n  " +
        muted(
          "miracle status  ·  miracle stop  ·  miracle update --check  ·  miracle --help",
        ),
    ].join("\n"),
  );
}

async function install() {
  if (!["darwin", "linux"].includes(process.platform))
    throw new Error(
      "Miracle supports macOS and Linux. On Windows, run the Linux installer inside WSL2.",
    );
  if (process.platform === "darwin" && process.arch !== "arm64")
    throw new Error("Miracle supports macOS on Apple Silicon (ARM64) only.");

  const [sourceArgument, rootArgument, binArgument, ...options] =
    process.argv.slice(2);
  if (!sourceArgument || !rootArgument)
    throw new Error(
      "Usage: bundled-node install.mjs extracted-payload install-root [bin-directory] [--beta]",
    );
  const source = resolve(sourceArgument),
    root = resolve(rootArgument);
  const bin = resolve(binArgument || join(homedir(), ".local", "bin"));
  const version = JSON.parse(
    await readFile(join(source, "package.json"), "utf8"),
  ).version;
  // POSIX ERE syntax lets the shell launcher enforce the same path grammar.
  const versionPattern =
    /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-beta\.([1-9][0-9]*))?$/;
  function versionParts(value) {
    const match = typeof value === "string" && versionPattern.exec(value);
    if (!match || match[0] !== value)
      throw new Error(
        "Invalid installation version; inspect the version pointer before retrying.",
      );
    const parts = match.slice(1, 4).map(Number);
    if (match[5] !== undefined) parts.push(Number(match[5]));
    if (!parts.every(Number.isSafeInteger))
      throw new Error("Invalid installation version.");
    // A stable build ranks above every numbered beta of the same base version.
    return parts.length === 3 ? [...parts, Infinity] : parts;
  }
  const targetVersion = versionParts(version);
  // Internal handoff from the installed beta only. The public installer
  // accepts no rollback flags and ordinary updates still forbid downgrades.
  const rollback = options.length === 2 && options[0] === "--rollback" &&
    version === "0.25.3" && /^0\.26\.[01]-beta\.[1-9]\d*$/.test(options[1]);
  if (Number.isFinite(targetVersion[3])) {
    if (options.length !== 1 || options[0] !== "--beta")
      throw new Error("Beta installation requires exactly one --beta flag.");
  } else if (options.length && !rollback) {
    throw new Error(
      "This stable installer takes no flags. Use the versioned beta installer with --beta.",
    );
  }
  const nodeAt = (dir) => join(dir, "runtime/bin/node");
  const cliAt = (dir) => join(dir, "dist/server/server/cli.js");
  function validate(dir) {
    const result = spawnSync(nodeAt(dir), [cliAt(dir), "--version"], {
      encoding: "utf8",
      env: { ...process.env, MIRACLE_INSTALL_ROOT: root },
      timeout: 15000,
    });
    if (result.status !== 0 || result.stdout.trim() !== version)
      throw new Error(
        "Staged application validation failed; active installation unchanged.",
      );
  }
  validate(source);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await mkdir(join(root, "versions"), { recursive: true, mode: 0o700 });
  // Serialize installation operations. Never delete an unexplained lock after a crash.
  const lock = join(root, ".install-lock");
  try {
    await mkdir(lock, { mode: 0o700 });
  } catch {
    throw new Error(
      "Another installation is in progress. If an installer was interrupted, inspect and remove .install-lock before retrying.",
    );
  }
  async function assertStoppedStorage(dataDir) {
    const exists = await stat(join(dataDir, "miracle.sqlite")).then(
      () => true,
      (error) => (error.code === "ENOENT" ? false : Promise.reject(error)),
    );
    if (!exists) return;
    const { assertWorkspaceStopped } = await import(
      pathToFileURL(join(source, "dist/server/server/maintenance.js")).href
    );
    await assertWorkspaceStopped(dataDir);
  }
  let staging;
  let stopped = 0;
  // Use the bundled dependency's dispatcher, not Node 24's shared undici 7 pool.
  const controlAgent = new Agent({ allowH2: false });
  try {
    // Re-read under the same lock that protects activation. An update may have
    // spent minutes downloading while a newer release became active.
    const activeVersion = await readFile(
      join(root, "current-version"),
      "utf8",
    ).then(
      (value) => value.trim(),
      (error) => (error.code === "ENOENT" ? undefined : Promise.reject(error)),
    );
    if (rollback) {
      if (activeVersion !== options[1] ||
          import.meta.url !== pathToFileURL(await realpath(join(root, "versions", activeVersion, "install.mjs"))).href)
        throw new Error("The active installation changed. Rollback cancelled.");
    } else if (activeVersion !== undefined &&
               !(version === "0.26.0" && activeVersion === "0.26.1-beta.1")) {
      // The final 0.26.0 includes the later-numbered public preview.
      // All other installs must advance in normal version order.
      const active = versionParts(activeVersion);
      for (let index = 0; index < targetVersion.length; index++) {
        if (targetVersion[index] < active[index])
          throw new Error(
            `Refusing to downgrade Miracle ${activeVersion} to ${version}; running projects and the active installation are unchanged.`,
          );
        if (targetVersion[index] > active[index]) break;
      }
    }
    const dataDirectories = new Set([join(root, "data")]);
    const legacyWorkspaces = new Map();
    // Authenticate every saved instance, including custom data directories. A PID is never a signal target.
    for (const name of await readdir(join(root, "run")).catch((error) =>
      error.code === "ENOENT" ? [] : Promise.reject(error),
    )) {
      if (!name.endsWith(".json")) continue;
      const state = JSON.parse(await readFile(join(root, "run", name), "utf8"));
      if (
        !Number.isInteger(state.port) ||
        state.port < 1 ||
        state.port > 65535 ||
        !/^[a-f0-9]{64}$/.test(state.token) ||
        typeof state.dataDir !== "string"
      )
        throw new Error(
          "Invalid runtime state; inspect it before installation.",
        );
      dataDirectories.add(state.dataDir);
      // Old releases used one global workspace and browser drafts tied to its port.
      // Keep the reopen address before removing stopped runtime registrations.
      if (!state.projectRoot) legacyWorkspaces.set(state.dataDir, state.port);
      const control = async (action, allowShutdownDisconnect = false) => {
        try {
          const response = await packageFetch(
            `http://127.0.0.1:${state.port}/api/local/control`,
            {
              method: "POST",
              headers: {
                authorization: `Bearer ${state.token}`,
                "content-type": "application/json",
                connection: "close",
              },
              body: JSON.stringify({ action }),
              signal: AbortSignal.timeout(1500),
              redirect: "error",
              dispatcher: controlAgent,
            },
          );
          if (!response.ok || (await response.json()).ok !== true)
            throw new Error(
              "Cannot authenticate saved runtime state; inspect it before installation.",
            );
          return "running";
        } catch (error) {
          if (error.cause?.code === "ECONNREFUSED") return "stopped";
          // A listener may reset a pooled/closing socket during graceful shutdown.
          // It is still unknown until a fresh request is refused and SQLite releases.
          if (
            allowShutdownDisconnect &&
            ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"].includes(
              error.cause?.code,
            )
          )
            return "unknown";
          throw new Error(
            "Cannot authenticate or verify saved runtime state; active installation unchanged.",
            { cause: error },
          );
        }
      };
      if ((await control("status")) === "running") {
        if (stopped === 0)
          console.error("       Stopping running Miracle projects…");
        await control("stop");
        let finished = false;
        for (let attempt = 0; attempt < 200; attempt++) {
          if ((await control("status", true)) === "stopped") {
            finished = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!finished)
          throw new Error(
            "Timed out waiting for project shutdown; active installation unchanged.",
          );
        stopped++;
      }
      // A refused listener alone is insufficient while SQLite is still draining.
      for (let attempt = 0; ; attempt++) {
        try {
          await assertStoppedStorage(state.dataDir);
          break;
        } catch (error) {
          if (attempt >= 199 || error.cause?.errcode !== 5) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      await rm(join(root, "run", name), { force: true });
    }
    for (const dataDir of dataDirectories) await assertStoppedStorage(dataDir);
    if (
      !legacyWorkspaces.has(join(root, "data")) &&
      (await stat(join(root, "data", "miracle.sqlite")).then(
        () => true,
        (error) => (error.code === "ENOENT" ? false : Promise.reject(error)),
      ))
    )
      legacyWorkspaces.set(join(root, "data"), 3001);
    const destination = join(root, "versions", version);
    if (
      await stat(destination).then(
        () => true,
        (error) => (error.code === "ENOENT" ? false : Promise.reject(error)),
      )
    )
      validate(destination);
    else {
      staging = join(root, "versions", `.stage-${version}-${process.pid}`);
      await cp(source, staging, {
        recursive: true,
        errorOnExist: true,
        force: false,
      });
      validate(staging);
      await rename(staging, destination);
      staging = undefined;
    }
    await mkdir(bin, { recursive: true, mode: 0o700 });
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    const launcher = `#!/bin/sh
set -eu
MIRACLE_INSTALL_ROOT=${quote(root)}
MIRACLE_BIN_DIR=${quote(bin)}
export MIRACLE_INSTALL_ROOT MIRACLE_BIN_DIR
# Reject non-text bytes before awk, which may truncate a record at a NUL.
if ! miracle_version=$(
  PATH=/usr/bin:/bin LC_ALL=C tr -c '0123456789.beta\\n-' '?' < "$MIRACLE_INSTALL_ROOT/current-version" |
  PATH=/usr/bin:/bin LC_ALL=C awk -F '[.-]' '
    NR == 1 && /${versionPattern.source}/ {
      max = ${Number.MAX_SAFE_INTEGER}
      if ($1 + 0 <= max && $2 + 0 <= max && $3 + 0 <= max && $5 + 0 <= max) version = $0
    }
    END {
      if (NR != 1 || version == "") exit 1
      print version
    }
  '
); then
  echo 'Invalid Miracle version pointer' >&2
  exit 1
fi
exec "$MIRACLE_INSTALL_ROOT/versions/$miracle_version/runtime/bin/node" "$MIRACLE_INSTALL_ROOT/versions/$miracle_version/dist/server/server/cli.js" "$@"
`;
    await writeFile(join(bin, ".miracle.tmp"), launcher, { mode: 0o755 });
    await chmod(join(bin, ".miracle.tmp"), 0o755);
    await rename(join(bin, ".miracle.tmp"), join(bin, "miracle"));

    const installation = join(root, `.installation-${process.pid}.json`);
    await writeFile(
      installation,
      JSON.stringify({ version: 1, binDir: bin }) + "\n",
      { mode: 0o600 },
    );
    await rename(installation, join(root, "installation.json"));

    const pointer = join(root, `.current-version-${process.pid}`);
    await writeFile(pointer, version + "\n", { mode: 0o600 });
    await rename(pointer, join(root, "current-version"));
    showInstallation(version, activeVersion, root, bin);
    if (Number.isFinite(targetVersion[3]) && /^0\.26\.[01]-beta\./.test(version))
      console.log("Test release. Use a copy of your project. Run miracle rollback to return to 0.25.3. This switches the program only, without converting beta documents.");
    for (const [dataDir, port] of legacyWorkspaces) {
      console.log(
        `\nExisting workspace preserved: ${dataDir}\nOpen it at its previous browser address to import SQL drafts:\n  ${quote(join(bin, "miracle"))} open --data-dir ${quote(dataDir)} --port ${port}\nIf you used a different port, use that original port instead. Keep the old directory until you verify the migration.`,
      );
    }
  } finally {
    await controlAgent.destroy();
    if (staging) await rm(staging, { recursive: true, force: true });
    await rm(lock, { recursive: true, force: true });
  }
  // Optional shell setup must not hold the installation lock while awaiting input,
  // or turn an already successful application installation into a failed update.
  try {
    await setupPath(bin);
  } catch (error) {
    console.warn(
      `Miracle is installed, but PATH setup could not finish: ${error.message}`,
    );
    console.warn(`Use the full command path: ${join(bin, "miracle")}`);
  }
  showCommands(stopped);
}

try {
  await install();
} catch (error) {
  // A malformed state file may contain private credentials. Do not print
  // JSON parser excerpts, nested causes or Node internals in installer logs.
  const reason =
    error instanceof SyntaxError
      ? "Invalid installation metadata. Check the release archive and saved runtime state."
      : error.message;
  console.error(paint("Miracle installation failed", "31;1") + "  " + reason);
  process.exitCode = 1;
}
