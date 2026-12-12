import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node-pty";
import { expect, it, onTestFinished } from "vitest";

const version = "0.23.0";
const platform =
  (process.platform === "darwin" ? "macOS" : "Linux") + " " + process.arch;

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "miracle-terminal-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, ".local/bin");
  const root = join(home, "Miracle app");
  const script = join(home, "install.sh");
  const name = `miracle-${version}-${process.platform}-${process.arch}`;
  const source = join(home, name);
  const archive = join(home, name + ".tar.gz");
  const env = {
    PATH: bin + ":/usr/bin:/bin",
    HOME: home,
    TMPDIR: home,
    SHELL: "/bin/sh",
    TERM: "xterm-256color",
    MIRACLE_ARCHIVE: archive,
    MIRACLE_INSTALL_ROOT: root,
    MIRACLE_BIN_DIR: bin,
    COPYFILE_DISABLE: "1",
  };
  writeFileSync(
    script,
    readFileSync("release/install.sh", "utf8")
      .replaceAll("__VERSION__", version)
      .replaceAll("__REPOSITORY__", "owner/miracle"),
  );
  // The actual bootstrap and activation scripts see a small offline payload.
  // Only the runtime executable and app version response are stand-ins.
  mkdirSync(join(source, "runtime/bin"), { recursive: true });
  mkdirSync(join(source, "dist/server/server"), { recursive: true });
  const installer = pathToFileURL(resolve("release/install.mjs")).href;
  writeFileSync(
    join(source, "install.mjs"),
    `await import(${JSON.stringify(installer)});`,
  );
  writeFileSync(
    join(source, "runtime/bin/node"),
    "#!/bin/sh\nexec '" +
      process.execPath.replaceAll("'", "'\\''") +
      '\' "$@"\n',
    { mode: 0o755 },
  );
  writeFileSync(
    join(source, "dist/server/server/cli.js"),
    `console.log("${version}")`,
  );
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({ version, type: "module" }),
  );
  execFileSync("tar", ["-czf", archive, "-C", home, name], { env });
  writeFileSync(
    archive + ".sha256",
    createHash("sha256").update(readFileSync(archive)).digest("hex"),
  );
  function run(overrides: Record<string, string> = {}) {
    return spawnSync("/bin/sh", [script], {
      cwd: home,
      env: { ...env, ...overrides },
      encoding: "utf8",
      timeout: 10000,
    });
  }
  async function terminal(
    overrides: Record<string, string> = {},
    redirect = "",
  ) {
    // Match curl | sh: the script is on stdin but both output streams are TTYs.
    const child = spawn(
      "/bin/sh",
      ["-c", 'cat "$1" | /bin/sh' + redirect, "install", script],
      {
        cwd: home,
        env: { ...env, ...overrides },
        name: overrides.TERM || "xterm-256color",
        cols: 100,
        rows: 30,
      },
    );
    let text = "";
    child.onData((data) => {
      text += data;
      if (text.endsWith("[y/N] ")) child.write("\r");
    });
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        child.kill();
        reject(new Error("Installer did not exit"));
      }, 9000);
      child.onExit(({ exitCode }) => {
        clearTimeout(timeout);
        if (exitCode) reject(new Error(text));
        else resolve(text.replaceAll("\r", ""));
      });
    });
  }
  return { home, root, bin, archive, run, terminal };
}

it("shows ordered offline stages, locations and next commands without terminal output in logs", () => {
  const f = fixture();
  const result = f.run();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr.match(/\d\/4/g)).toEqual(["1/4", "2/4", "3/4", "4/4"]);
  expect(result.stderr).toContain("Verifying SHA-256");
  expect(result.stdout).toContain("Miracle 0.23.0 installed.");
  expect(result.stdout).toContain(platform);
  expect(result.stdout).toContain(f.root);
  expect(result.stdout).toContain(join(f.bin, "miracle"));
  expect(result.stdout).toMatch(/miracle start[\s\S]+miracle list/);
  expect(result.stdout + result.stderr).not.toMatch(/\x1b|\r|██/);
});

it("shows the mint icon in a terminal and honors NO_COLOR without reading the piped installer as consent", async () => {
  const f = fixture();
  const first = await f.terminal();
  expect(first).toContain("\x1b[38;2;161;201;185m██");
  expect(first).toContain("~/.local/bin/miracle");
  const repeat = await f.terminal({ NO_COLOR: "1", PATH: "/usr/bin:/bin" });
  expect(repeat).toContain("already installed");
  expect(repeat).toContain("██");
  expect(repeat).not.toContain("\x1b");
  // Some sandboxed terminals disallow /dev/tty. Both Enter at the prompt
  // and a missing controlling terminal must leave the profile untouched.
  expect(repeat).toContain('export PATH="$HOME/.local/bin:$PATH"');
  expect(repeat).toContain("Shell configuration unchanged.");
  expect(existsSync(join(f.home, ".profile"))).toBe(false);
}, 15000);

it("uses plain output for CI, a dumb terminal and separately redirected streams", async () => {
  const f = fixture();
  for (const options of [{ CI: "1" }, { TERM: "dumb" }]) {
    expect(await f.terminal(options)).not.toMatch(/\x1b|██/);
  }
  for (const fd of ["1", "2"]) {
    const text = await f.terminal({ PATH: "/usr/bin:/bin" }, " " + fd + ">out");
    const log = readFileSync(join(f.home, "out"), "utf8");
    expect(text + log).not.toMatch(/\x1b|██|\[y\/N\]/);
  }
}, 20000);

it("distinguishes an upgrade from a repeat and reports a rejected downgrade without a stack trace", () => {
  const f = fixture();
  mkdirSync(f.root);
  const pointer = join(f.root, "current-version");
  writeFileSync(pointer, "0.22.0\n");
  expect(f.run().stdout).toContain("0.22.0 → 0.23.0");
  expect(f.run().stdout).toContain("already installed");
  writeFileSync(pointer, "0.24.0\n");
  const rejected = f.run();
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain("Refusing to downgrade");
  expect(rejected.stderr).not.toMatch(/node:|at install|\x1b/);
  expect(rejected.stdout).not.toContain("miracle start");
  expect(readFileSync(pointer, "utf8")).toBe("0.24.0\n");
});

it("does not print an activation step, success or command guide on a bad checksum", () => {
  const f = fixture();
  writeFileSync(f.archive + ".sha256", "0".repeat(64));
  const result = f.run();
  expect(result.status).toBe(1);
  expect(result.stderr).toMatch(/installation failed.*checksum mismatch/i);
  expect(result.stderr).not.toMatch(/[34]\/4|\x1b/);
  expect(result.stdout).toBe("");
  expect(existsSync(f.root)).toBe(false);
});
