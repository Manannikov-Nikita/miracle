import { execFileSync } from "node:child_process";
import { constants, existsSync } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { extractDesktopRuntime } from "./desktop-runtime-archive.mjs";

// Keep the GUI and CLI on the same version of Node, native modules and web
// assets. The release builder verifies the pinned Node archive before use.
const root = resolve(import.meta.dirname, "..");
const target = `${process.platform}-${process.arch}`;
if (target !== "darwin-arm64")
  throw new Error("Build Miracle.app on macOS with an arm64 Node.js.");
const args = process.argv.slice(2);
const fromRelease = args[0] === "--from-release";
if (fromRelease ? args.length !== 2 || !args[1] : args.length > 1)
  throw new Error(
    "Usage: node scripts/desktop-runtime.mjs [node-archive.tar.gz | --from-release miracle-VERSION-darwin-arm64.tar.gz]",
  );
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const checksums = JSON.parse(
  await readFile(join(root, "release/node-checksums.json"), "utf8"),
);
const local = join(root, ".local");
const destination = join(root, "desktop/runtime");
const cli = "dist/server/server/cli.js";
const assets = [
  cli,
  "dist/server/server/index.js",
  "dist/server/server/jdbc/MiracleJdbc.java",
  "dist/server/server/terminal-shell/.zshenv",
  "dist/server/server/terminal-shell/bashrc",
  "dist/client/index.html",
];
function buildArchive(work) {
  for (const path of assets) {
    if (!existsSync(join(root, path)))
      throw new Error(
        `Missing ${path}. Run npm run build before packaging the desktop runtime.`,
      );
  }
  const cached = join(
    local,
    "desktop-toolchain",
    `node-v${checksums.version}-${target}.tar.gz`,
  );
  const archive = args[0] ? resolve(args[0]) : existsSync(cached) ? cached : null;
  execFileSync(
    process.execPath,
    [
      join(root, "scripts/build-release.mjs"),
      "Manannikov-Nikita/miracle",
      version,
      work,
      target,
      ...(archive ? [archive] : []),
    ],
    {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, npm_config_prefer_offline: "true" },
    },
  );
  return join(work, `miracle-${version}-${target}.tar.gz`);
}

await mkdir(local, { recursive: true });
const work = await mkdtemp(join(local, "desktop-runtime-"));
try {
  const archive = fromRelease ? resolve(args[1]) : buildArchive(work);
  const stage = await extractDesktopRuntime(archive, work, version, target);
  await rename(join(stage, "runtime/bin"), join(stage, "bin"));
  await rename(join(stage, "runtime/LICENSE"), join(stage, "LICENSE-node"));
  await rm(join(stage, "runtime"), { recursive: true });
  const notices = join(stage, "THIRD_PARTY_NOTICES.md");
  await writeFile(
    notices,
    (await readFile(notices, "utf8")).replace(
      "runtime/LICENSE",
      "LICENSE-node",
    ),
  );

  // Fail before replacing a usable runtime if a native dependency, shell
  // resource or executable mode was lost during packaging.
  for (const path of assets) await access(join(stage, path));
  const pty = join(stage, "node_modules/node-pty/prebuilds", target);
  await access(join(pty, "spawn-helper"), constants.X_OK);
  await access(join(pty, "pty.node"));
  const node = join(stage, "bin/node");
  const run = (...args) =>
    execFileSync(node, args, {
      cwd: stage,
      encoding: "utf8",
      env: { PATH: "/usr/bin:/bin" },
    }).trim();
  if (
    run("--version") !== "v" + checksums.version ||
    run(cli, "--version") !== version
  )
    throw new Error("Unexpected desktop runtime version.");
  run(
    "--input-type=commonjs",
    "-e",
    `
    for (const name of ["node-pty", "@duckdb/node-api", "@duckdb/node-bindings", "@duckdb/node-bindings-${target}/duckdb.node"]) {
      if (!require.resolve(name).startsWith(process.cwd() + "/node_modules/"))
        throw new Error("Not bundled: " + name);
      require(name);
    }
  `,
  );

  const previous = join(work, "previous");
  const replace = existsSync(destination);
  if (replace) await rename(destination, previous);
  try {
    await rename(stage, destination);
  } catch (error) {
    if (replace) await rename(previous, destination);
    throw error;
  }
  console.log(`Miracle ${version} desktop runtime: ${destination}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
