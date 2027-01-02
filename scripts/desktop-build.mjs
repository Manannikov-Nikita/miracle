import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const desktop = join(root, "desktop");
// Allow an isolated build when a project is still served from the previous bundle.
const target = resolve(process.env.CARGO_TARGET_DIR || join(desktop, "target"));
const out = join(root, ".local/desktop");
const cross = process.argv.includes("--windows-gnu");
const mac = !cross && process.platform === "darwin" && process.arch === "arm64";
const homebrew = process.argv.includes("--homebrew");
if (homebrew && !mac) throw new Error("Homebrew builds require macOS arm64.");
if (
  !mac &&
  !cross &&
  !(process.platform === "win32" && process.arch === "x64")
) {
  throw new Error("Desktop builds support macOS arm64 or Windows x64.");
}
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
const platform = mac ? "macos-arm64" : "windows-x64";
const archive = join(out, `Miracle-${version}-${platform}.zip`);
const cargo = await readFile(join(desktop, "Cargo.toml"), "utf8");
if (!cargo.split(/\r?\n/).includes(`version = "${version}"`)) {
  throw new Error("Desktop and server versions must match.");
}
const tauri = join(desktop, "node_modules/@tauri-apps/cli/tauri.js");
const run = (binary, args, cwd = root) =>
  execFileSync(binary, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, CARGO_TARGET_DIR: target },
  });
await mkdir(out, { recursive: true });

if (mac) {
  if (!homebrew && !existsSync(tauri))
    throw new Error("Run npm ci --prefix desktop first.");
  if (!process.argv.includes("--reuse-runtime")) {
    run("npm", ["run", "build"]);
    run(process.execPath, ["scripts/desktop-runtime.mjs"]);
  }
  const runtime = join(desktop, "runtime");
  const runtimeVersion = execFileSync(
    join(runtime, "bin/node"),
    [join(runtime, "dist/server/server/cli.js"), "--version"],
    { encoding: "utf8" },
  ).trim();
  if (runtimeVersion !== version) throw new Error("Stale desktop runtime.");
}

const triple = "x86_64-pc-windows-gnu";
run(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--features",
    "custom-protocol",
    ...(cross ? ["--target", triple] : []),
  ],
  desktop,
);

if (mac) {
  // Package resources once. Keep large runtime assets out of cargo test and
  // incremental shell rebuilds. This local build never needs a developer ID.
  const app = join(target, "release/bundle/macos/Miracle.app");
  if (homebrew) await bundleHomebrewApp(app);
  else
    run(
      process.execPath,
      [
        tauri,
        "bundle",
        "--bundles",
        "app",
        "--no-sign",
        "--no-binary-patching",
        "--config",
        JSON.stringify({ bundle: { resources: { "runtime/": "runtime/" } } }),
      ],
      desktop,
    );
  const shell = join(
    app,
    "Contents/Resources/runtime/dist/server/server/terminal-shell/.zshenv",
  );
  if (!existsSync(shell))
    throw new Error("Terminal resources missing from Miracle.app");
  run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", app]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  console.log(app);
  if (homebrew) process.exit(0);
  run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, archive]);
} else {
  const built = join(target, ...(cross ? [triple] : []), "release");
  const dir = await mkdtemp(join(out, "windows-"));
  try {
    await copyFile(
      join(built, "miracle-desktop.exe"),
      join(dir, "Miracle.exe"),
    );
    // The GNU target links the WebView2 loader dynamically, MSVC statically.
    const loader = join(built, "WebView2Loader.dll");
    if (cross || existsSync(loader))
      await copyFile(loader, join(dir, "WebView2Loader.dll"));
    await copyFile(join(root, "LICENSE"), join(dir, "LICENSE"));
    await copyFile(join(root, "docs/desktop.md"), join(dir, "README.md"));
    if (process.platform === "win32") {
      run("tar.exe", ["-a", "-c", "-f", archive, "."], dir);
    } else {
      run("/usr/bin/ditto", [
        "-c",
        "-k",
        "--norsrc",
        "--noextattr",
        dir,
        archive,
      ]);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const hash = createHash("sha256");
for await (const chunk of createReadStream(archive)) hash.update(chunk);
await writeFile(
  archive + ".sha256",
  `${hash.digest("hex")}  ${basename(archive)}\n`,
);
console.log(archive, archive + ".sha256");

// Tauri CLI 2.13 opens an FSEvents watcher on Cargo.toml even for "bundle".
// Homebrew's build sandbox forbids it. Assemble the same native app from the
// locked Cargo build and the shared runtime using macOS packaging tools.
async function bundleHomebrewApp(app) {
  const config = JSON.parse(
    await readFile(join(desktop, "tauri.conf.json"), "utf8"),
  );
  const { bundle } = JSON.parse(
    await readFile(join(desktop, "tauri.macos.conf.json"), "utf8"),
  );
  const icon = config.bundle.icon.find((file) => file.endsWith(".icns"));
  const executable = "miracle-desktop";
  const contents = join(app, "Contents");
  const defaults = JSON.parse(
    execFileSync(
      "/usr/bin/plutil",
      ["-convert", "json", "-o", "-", join(desktop, "Info.plist")],
      { encoding: "utf8" },
    ),
  );
  const info = {
    CFBundleDevelopmentRegion: "English",
    CFBundleDisplayName: config.productName,
    CFBundleExecutable: executable,
    CFBundleIconFile: basename(icon),
    CFBundleIdentifier: config.identifier,
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: config.productName,
    CFBundlePackageType: "APPL",
    CFBundleShortVersionString: version,
    CFBundleVersion: version,
    CSResourcesFileMapped: true,
    LSApplicationCategoryType: "public.app-category.developer-tools",
    LSMinimumSystemVersion: bundle.macOS.minimumSystemVersion,
    LSRequiresCarbon: true,
    NSHighResolutionCapable: true,
    ...defaults,
  };
  await rm(app, { recursive: true, force: true });
  await mkdir(join(contents, "MacOS"), { recursive: true });
  await mkdir(join(contents, "Resources"), { recursive: true });
  execFileSync(
    "/usr/bin/plutil",
    ["-convert", "xml1", "-o", join(contents, "Info.plist"), "-"],
    {
      input: JSON.stringify(info),
    },
  );
  await copyFile(
    join(target, "release", executable),
    join(contents, "MacOS", executable),
  );
  await copyFile(
    join(desktop, icon),
    join(contents, "Resources", basename(icon)),
  );
  run("/usr/bin/ditto", [
    join(desktop, "runtime"),
    join(contents, "Resources/runtime"),
  ]);
}
