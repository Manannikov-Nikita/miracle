// Run only against an already bundled, local macOS candidate. No real project is used.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

if (process.platform !== "darwin")
  throw new Error("This smoke check requires macOS.");
const [mode, prefix] = process.argv.slice(2);
if (
  mode !== undefined &&
  (mode !== "--homebrew" || !prefix || !isAbsolute(prefix) || process.argv.length !== 4)
)
  throw new Error("Usage: node tests/desktop-macos-smoke.mjs [--homebrew /absolute/formula/prefix]");
const keg = prefix ? await realpath(prefix) : null;
const target = process.env.CARGO_TARGET_DIR || resolve(import.meta.dirname, "../desktop/target");
const app = keg
  ? join(keg, "libexec/Miracle.app")
  : resolve(target, "release/bundle/macos/Miracle.app");
const executable = join(app, "Contents/MacOS/miracle-desktop");
const runtime = join(app, "Contents/Resources/runtime");
const node = join(runtime, "bin/node");
const root = await realpath(await mkdtemp(join(tmpdir(), "miracle-desktop-")));
const project = join(root, "Проверка 026");
const install = join(root, "install");
const env = {
  HOME: root,
  PATH: "/usr/bin:/bin",
  MIRACLE_INSTALL_ROOT: install,
  TMPDIR: root,
};
const cliOptions = { cwd: project, env, encoding: "utf8", timeout: 25000 };
const bundledCli = (...args) =>
  execFileSync(node, [join(runtime, "dist/server/server/cli.js"), ...args], cliOptions).trim();
const cli = keg
  ? (...args) => execFileSync(join(keg, "bin/miracle"), args, cliOptions).trim()
  : bundledCli;
// WebKit runs its services outside the launcher's process tree. Report only
// newly observed WebKit PIDs, separately, since another app can start one too.
function processSample() {
  const rows = execFileSync("/bin/ps", ["-ww", "-axo", "pid=,rss=,comm="], {
    encoding: "utf8",
  });
  const sample = new Map();
  for (const row of rows.split("\n")) {
    const match = row.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const [, pid, rss, path] = match;
    const name = path.split("/").at(-1);
    if (
      name.startsWith("com.apple.WebKit.") ||
      name === "miracle-desktop" ||
      name === "node"
    )
      sample.set(Number(pid), {
        name,
        path,
        rssMiB: Math.round(Number(rss) / 102.4) / 10,
      });
  }
  return sample;
}
async function requests() {
  const dir = join(install, "logs");
  const files = await readdir(dir).catch(() => []);
  const urls = [];
  for (const file of files) {
    const data = await readFile(join(dir, file), "utf8");
    for (const line of data.split("\n")) {
      if (!line.startsWith("{")) continue;
      try {
        const url = JSON.parse(line).req?.url;
        if (url) urls.push(url.split("?")[0]);
      } catch {
        /* a partial log line */
      }
    }
  }
  return urls;
}
// LaunchServices, rather than the open subprocess, owns the app. A cask with
// the same bundle identifier may already be running. Never match it by name.
function launchedPid(before) {
  for (const [pid, row] of processSample()) {
    if (before.has(pid) || row.path !== executable) continue;
    // The process may exit between the two ps calls during cleanup.
    const command = spawnSync("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], {
      encoding: "utf8",
    });
    if (command.error) throw command.error;
    if (command.status === 0 && command.stdout.trim() === `${executable} --project-dir ${project}`)
      return pid;
  }
}

async function checkLaunch(attempt) {
  const baseline = (await requests()).length;
  const before = processSample();
  const started = Date.now();
  const args = ["--project-dir", project];
  if (keg) args.unshift(
    "-n", "-W",
    ...Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
    app, "--args",
  );
  const child = spawn(keg ? "/usr/bin/open" : executable, args, {
    cwd: root, env, stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    let calls = [];
    while (
      Date.now() - started < (keg ? 30000 : 18000) &&
      child.exitCode === null &&
      !child.signalCode
    ) {
      await sleep(80);
      calls = (await requests()).slice(baseline);
      if (calls.includes("/api/session") && calls.includes("/api/connections")) break;
    }
    const elapsed = Date.now() - started;
    const pid = keg ? launchedPid(before) : child.pid;
    if (keg) console.log(
      `Launch ${attempt}: app=${app}, pid=${pid ?? "missing"}, requests=${calls.length}, ` +
      `session=${calls.filter(url => url === "/api/session").length}, ` +
      `connections=${calls.filter(url => url === "/api/connections").length}`,
    );
    assert.ok(
      calls.includes("/api/session") && calls.includes("/api/connections"),
      "No client/session bootstrap in the native window. Observed: " +
        calls.slice(-12).join(", "),
    );
    // No CLI execution until the first normal macOS launch has bootstrapped.
    assert.ok(pid, "Could not identify the expected native application process.");
    const version = keg && cli("--version");
    const state = JSON.parse(cli("status", "--json", "--project-dir", project));
    assert.equal(state.status, "running");
    const list = JSON.parse(cli("list", "--json"));
    assert.equal(list.length, 1);
    if (keg) {
      const expected = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
      assert.equal(version, expected.version);
      assert.equal(state.version, version);
      assert.equal(state.projectRoot, project);
      assert.equal(state.dataDir, join(project, ".miracle"));
      assert.equal(processSample().get(state.pid)?.path, node);
      const reused = JSON.parse(cli("start", "--json", "--project-dir", project));
      assert.equal(reused.started, false);
      assert.equal(reused.pid, state.pid);
      for (const instance of [list[0], reused]) {
        assert.equal(instance.id, state.id);
        assert.equal(instance.projectRoot, project);
        assert.equal(instance.url, state.url);
      }
      console.log(`CLI ${version} reused server pid=${state.pid} at ${state.url}`);
    }
    console.log("Desktop to connections request (ms):", elapsed);
    await sleep(2500);
    for (const [samplePid, row] of processSample())
      if (
        samplePid === pid ||
        samplePid === state.pid ||
        (!before.has(samplePid) && row.name.startsWith("com.apple.WebKit."))
      )
        console.log(row.name, "RSS MiB:", row.rssMiB);
    return state;
  } finally {
    try {
      const owned = keg && launchedPid(before);
      if (owned) {
        process.kill(owned, "SIGTERM");
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline && launchedPid(before) === owned) await sleep(100);
        assert.notEqual(launchedPid(before), owned, "Test application did not close.");
      }
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        const exited = once(child, "exit", { signal: AbortSignal.timeout(5000) });
        child.kill("SIGTERM");
        await exited;
      }
    }
  }
}
try {
  await mkdir(project);
  const first = await checkLaunch(1);
  const second = await checkLaunch(2);
  assert.equal(first.url, second.url);
  assert.equal(first.pid, second.pid);
  console.log("Two native launches reused a single project server.");
} finally {
  // Only registrations created in this smoke check's private install root.
  if (keg) {
    // A denied launch may never have started the embedded runtime. If the
    // formula's CLI wrapper failed, use the bundled CLI for cleanup only.
    const files = await readdir(join(install, "run")).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    if (files.some((file) => file.endsWith(".json"))) {
      for (const item of JSON.parse(bundledCli("list", "--json"))) {
        assert.equal(item.projectRoot, project);
        assert.equal(item.dataDir, join(project, ".miracle"));
        assert.ok(item.id);
        bundledCli("stop", "--id", item.id);
      }
      assert.equal(JSON.parse(bundledCli("list", "--json")).length, 0);
    }
  } else if (JSON.parse(cli("list", "--json")).length > 0) cli("stop");
  await rm(root, { force: true, recursive: true });
}
