// Run only against an already bundled, local macOS candidate. No real project is used.
import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";

if (process.platform !== "darwin")
  throw new Error("This smoke check requires macOS.");
const target = process.env.CARGO_TARGET_DIR || resolve(import.meta.dirname, "../desktop/target");
const app = resolve(target, "release/bundle/macos/Miracle.app");
const runtime = join(app, "Contents/Resources/runtime");
const node = join(runtime, "bin/node");
const root = await mkdtemp(join(tmpdir(), "miracle-desktop-"));
const project = join(root, "Проверка 026");
const install = join(root, "install");
const env = {
  HOME: root,
  PATH: "/usr/bin:/bin",
  MIRACLE_INSTALL_ROOT: install,
  TMPDIR: root,
};
const cli = (...args) =>
  execFileSync(node, [join(runtime, "dist/server/server/cli.js"), ...args], {
    cwd: project,
    env,
    encoding: "utf8",
    timeout: 25000,
  }).trim();
// WebKit runs its services outside the launcher's process tree. Report only
// newly observed WebKit PIDs, separately, since another app can start one too.
function processSample() {
  const rows = execFileSync("/bin/ps", ["-axo", "pid=,rss=,comm="], {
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
async function checkLaunch() {
  const baseline = (await requests()).length;
  const before = processSample();
  const started = Date.now();
  const child = spawn(
    join(app, "Contents/MacOS/miracle-desktop"),
    ["--project-dir", project],
    { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] },
  );
  try {
    let calls = [];
    while (
      Date.now() - started < 18000 &&
      child.exitCode === null &&
      !child.signalCode
    ) {
      await sleep(80);
      calls = (await requests()).slice(baseline);
      if (calls.includes("/api/connections")) break;
    }
    const elapsed = Date.now() - started;
    assert.ok(
      calls.includes("/api/session") && calls.includes("/api/connections"),
      "No client/session bootstrap in the native window. Observed: " +
        calls.slice(-12).join(", "),
    );
    const state = JSON.parse(cli("status", "--json"));
    assert.equal(state.status, "running");
    assert.equal(JSON.parse(cli("list", "--json")).length, 1);
    console.log("Desktop to connections request (ms):", elapsed);
    await sleep(2500);
    for (const [pid, row] of processSample())
      if (
        pid === child.pid ||
        pid === state.pid ||
        (!before.has(pid) && row.name.startsWith("com.apple.WebKit."))
      )
        console.log(row.name, "RSS MiB:", row.rssMiB);
    return state;
  } finally {
    if (child.exitCode === null && !child.signalCode) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      await exited;
    }
  }
}
try {
  await mkdir(project);
  const first = await checkLaunch();
  const second = await checkLaunch();
  assert.equal(first.url, second.url);
  assert.equal(first.pid, second.pid);
  console.log("Two native launches reused a single project server.");
} finally {
  // Only registrations created in this smoke check's private install root.
  if (JSON.parse(cli("list", "--json")).length > 0) cli("stop");
  await rm(root, { force: true, recursive: true });
}
