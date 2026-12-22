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
import { extract } from "tar";

// Keep the GUI and CLI on the same version of Node, native modules and web
// assets. The release builder verifies the pinned Node archive before use.
const root = resolve(import.meta.dirname, "..");
const target = `${process.platform}-${process.arch}`;
if (target !== "darwin-arm64")
  throw new Error("Build Miracle.app on macOS with an arm64 Node.js.");
if (process.argv.length > 3)
  throw new Error(
    "Usage: node scripts/desktop-runtime.mjs [node-archive.tar.gz]",
  );
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const checksums = JSON.parse(
  await readFile(join(root, "release/node-checksums.json"), "utf8"),
);
const local = join(root, ".local");
const cached = join(
  local,
  "desktop-toolchain",
  `node-v${checksums.version}-${target}.tar.gz`,
);
const archive = process.argv[2]
  ? resolve(process.argv[2])
  : existsSync(cached)
    ? cached
    : null;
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
for (const path of assets) {
  if (!existsSync(join(root, path)))
    throw new Error(
      `Missing ${path}. Run npm run build before packaging the desktop runtime.`,
    );
}

await mkdir(local, { recursive: true });
const work = await mkdtemp(join(local, "desktop-runtime-"));
try {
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
  const name = `miracle-${version}-${target}`;
  // Only runtime files belong in the app. No CLI installer, npm cache,
  // development dependencies or local workspace contents.
  await extract(
    { file: join(work, name + ".tar.gz"), cwd: work, strict: true },
    [
      "dist",
      "runtime",
      "node_modules",
      "package.json",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ].map((file) => name + "/" + file),
  );
  const stage = join(work, name);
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
