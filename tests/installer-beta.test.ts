import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "miracle beta installer "));
  roots.push(root);
  const payload = join(root, "payload");
  const installation = join(root, "installation");
  const bin = join(root, "bin");
  const pointer = join(installation, "current-version");
  mkdirSync(join(payload, "runtime/bin"), { recursive: true });
  mkdirSync(join(payload, "dist/server/server"), { recursive: true });
  symlinkSync(process.execPath, join(payload, "runtime/bin/node"));
  function install(version: string, ...args: string[]) {
    writeFileSync(join(payload, "package.json"), JSON.stringify({ version }));
    writeFileSync(
      join(payload, "dist/server/server/cli.js"),
      `console.log(${JSON.stringify(version)})`,
    );
    return spawnSync(
      process.execPath,
      [resolve("release/install.mjs"), payload, installation, bin, ...args],
      { encoding: "utf8" },
    );
  }
  function launch() {
    return spawnSync(join(bin, "miracle"), ["--version"], {
      encoding: "utf8",
      env: { ...process.env, PATH: "" },
    });
  }
  return { root, installation, bin, pointer, install, launch };
}

it("prints the command guide after activation and keeps piped output plain", () => {
  const f = fixture();
  const result = f.install("0.19.0");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("Miracle 0.19.0 installed.");
  for (const command of ["open", "status", "stop", "update --check", "--help"])
    expect(result.stdout).toContain("miracle " + command);
  expect(result.stdout).not.toContain("\x1b[");
  expect(result.stdout).not.toContain("████");
});

it.each(["archive", "checksum"])(
  "reports a 403 on the %s before touching an installation",
  (denied) => {
    const f = fixture();
    const script = join(f.root, "install.sh");
    writeFileSync(
      script,
      readFileSync("release/install.sh", "utf8")
        .replaceAll("__VERSION__", "0.19.0")
        .replaceAll("__REPOSITORY__", "owner/miracle"),
    );
    const tools = join(f.root, "tools");
    mkdirSync(tools);
    writeFileSync(
      join(tools, "curl"),
      `#!/bin/sh
case "$*" in *--silent*) ;; *) exit 99;; esac
while [ "$1" != "-o" ]; do shift; done
case "$3" in
  *.sha256) ;;
  *) if [ "$MIRACLE_TEST_DENIED" = checksum ]; then printf archive > "$2"; printf 200; exit 0; fi;;
esac
printf 403
exit 22
`,
      { mode: 0o755 },
    );
    const result = spawnSync("/bin/sh", [script], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: tools + ":" + process.env.PATH,
        MIRACLE_INSTALL_ROOT: f.installation,
        MIRACLE_BIN_DIR: f.bin,
        MIRACLE_TEST_DENIED: denied,
        MIRACLE_ARCHIVE: "",
        CI: "1",
      },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      denied === "archive"
        ? /tar\.gz \(HTTP 403\)/
        : /tar\.gz\.sha256 \(HTTP 403\)/,
    );
    expect(result.stderr).toContain(
      "https://github.com/owner/miracle/releases/tag/v0.19.0",
    );
    expect(result.stderr).toContain("MIRACLE_ARCHIVE");
    expect(existsSync(f.installation)).toBe(false);
  },
);

it.each([
  { version: "0.12.0-beta.1", args: [] },
  { version: "0.12.0-beta.1", args: ["--beta", "--beta"] },
  { version: "0.12.0-beta.1", args: ["--beta", "--unknown"] },
  { version: "0.11.1", args: ["--beta"] },
])(
  "rejects bootstrap invocation $version $args before platform or download work",
  ({ version, args }) => {
    const f = fixture();
    const marker = join(f.root, "attempted-bootstrap-work");
    const bootstrap = readFileSync("release/install.sh", "utf8")
      .replaceAll("__VERSION__", version)
      .replaceAll("__REPOSITORY__", "owner/repository");
    const script = join(f.root, "install.sh");
    const tools = join(f.root, "tools");
    mkdirSync(tools);
    writeFileSync(script, bootstrap);
    for (const tool of ["uname", "curl", "mktemp"])
      writeFileSync(
        join(tools, tool),
        '#!/bin/sh\nprintf attempted > "$MIRACLE_TEST_MARKER"\nexit 1\n',
        { mode: 0o755 },
      );
    const rejected = spawnSync("/bin/sh", [script, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: tools,
        MIRACLE_TEST_MARKER: marker,
        MIRACLE_INSTALL_ROOT: f.installation,
        MIRACLE_BIN_DIR: f.bin,
      },
    });
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toMatch(/--beta/);
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(f.installation)).toBe(false);
  },
);

it("requires consent even when the bundled installer is invoked directly", () => {
  const f = fixture();
  const rejected = f.install("0.12.0-beta.1");
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toMatch(/--beta/);
  expect(existsSync(f.installation)).toBe(false);
});

it("installs over an earlier stable release, compares numbered betas and ranks stable highest at the same base", () => {
  const f = fixture();
  const activate = (version: string, ...args: string[]) => {
    const result = f.install(version, ...args);
    expect(result.status, result.stderr).toBe(0);
    const launched = f.launch();
    expect(launched.status, launched.stderr).toBe(0);
    expect(launched.stdout.trim()).toBe(version);
  };
  activate("0.11.0");
  activate("0.12.0-beta.1", "--beta");
  activate("0.12.0-beta.10", "--beta");
  for (const [version, args, current] of [
    ["0.12.0-beta.2", ["--beta"], "0.12.0-beta.10"],
    ["0.11.9", [], "0.12.0-beta.10"],
  ] as const) {
    const rejected = f.install(version, ...args);
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toMatch(/downgrade/i);
    expect(readFileSync(f.pointer, "utf8").trim()).toBe(current);
  }
  activate("0.12.0-beta.9007199254740991", "--beta");
  activate("0.12.0");
  const rejected = f.install("0.12.0-beta.99", "--beta");
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toMatch(/downgrade/i);
  expect(readFileSync(f.pointer, "utf8").trim()).toBe("0.12.0");
});

it("allows only the superseded 0.26.1 preview to move back to stable 0.26.0", () => {
  const f = fixture();
  expect(f.install("0.26.1-beta.1", "--beta").status).toBe(0);
  expect(f.install("0.26.0").status).toBe(0);
  expect(f.launch().stdout.trim()).toBe("0.26.0");
  expect(f.install("0.26.1-beta.2", "--beta").status).toBe(0);
  expect(f.install("0.26.0").stderr).toMatch(/downgrade/i);
  expect(f.install("0.26.1").status).toBe(0);
  expect(f.install("0.26.0").stderr).toMatch(/downgrade/i);
  expect(f.launch().stdout.trim()).toBe("0.26.1");
});

it("rejects rollback from an unrelated installer or after the active version changes", () => {
  const f = fixture();
  const beta = "0.26.0-beta.1";
  expect(f.install("0.25.3").status).toBe(0);
  expect(f.install(beta, "--beta").status).toBe(0);
  for (const from of [beta, "0.26.0-beta.2"]) {
    expect(f.install("0.25.3", "--rollback", from).status).not.toBe(0);
    expect(f.launch().stdout.trim()).toBe(beta);
  }
  expect(f.install("0.25.2", "--rollback", beta).status).not.toBe(0);
  expect(f.launch().stdout.trim()).toBe(beta);
});

it.each([
  "0.12.0-beta.0",
  "0.12.0-beta.01",
  "0.12.0-beta.9007199254740992",
  "9007199254740992.12.0-beta.1",
  "0.12.0-rc.1",
  "0.12.0-beta.1\n",
  "0.12.0-beta.1/../escape",
])("rejects malformed or unsafe beta payload version %s", (version) => {
  const f = fixture();
  const rejected = f.install(version, "--beta");
  expect(rejected.status).not.toBe(0);
  expect(rejected.stderr).toMatch(/invalid installation version/i);
  expect(existsSync(f.installation)).toBe(false);
});

it("rejects malformed or unsafe active pointers before launcher execution", () => {
  const f = fixture();
  const installed = f.install("0.11.0");
  expect(installed.status, installed.stderr).toBe(0);
  for (const version of [
    "0.12.0-beta.01",
    "0.12.0-beta.9007199254740992",
    "9007199254740992.0.0",
    "..",
    "0.11.0\n0.12.0-beta.1",
    "0.11.0\0invalid",
  ]) {
    writeFileSync(f.pointer, version + "\n");
    const rejected = f.launch();
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toMatch(/invalid miracle version pointer/i);
  }
});
