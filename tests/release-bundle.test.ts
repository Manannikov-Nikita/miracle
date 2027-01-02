import { it, expect } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  copyFileSync,
  statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { create as createTar, extract as extractTar } from "tar";
const releaseVersion = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8"),
).version;
it.each(["win-x64", "darwin-x64"])(
  "rejects unsupported release target %s before producing artifacts",
  (target) => {
    const root = mkdtempSync(join(tmpdir(), "miracle unsupported release "));
    const output = join(root, "output");
    try {
      const result = spawnSync(
        process.execPath,
        [
          "scripts/build-release.mjs",
          "Example/Miracle",
          releaseVersion,
          output,
          target,
        ],
        { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8" },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).toMatch(/Unsupported release target/);
      expect(existsSync(output)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
it("rejects macOS Intel installation before downloading or changing files", () => {
  const root = mkdtempSync(join(tmpdir(), "miracle unsupported install "));
  const tools = join(root, "tools");
  const download = join(root, "download");
  const install = join(root, "install");
  try {
    mkdirSync(tools);
    writeFileSync(
      join(tools, "uname"),
      '#!/bin/sh\ncase "$1" in -s) echo Darwin;; -m) echo x86_64;; esac\n',
      { mode: 0o755 },
    );
    writeFileSync(
      join(tools, "curl"),
      '#!/bin/sh\nprintf download > "$DOWNLOAD_MARKER"\nexit 1\n',
      { mode: 0o755 },
    );
    const result = spawnSync("/bin/sh", ["release/install.sh"], {
      cwd: resolve(import.meta.dirname, ".."),
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${tools}:/usr/bin:/bin`,
        MIRACLE_INSTALL_ROOT: install,
        DOWNLOAD_MARKER: download,
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/macOS.*Apple Silicon|macOS.*arm64/i);
    expect(existsSync(download)).toBe(false);
    expect(existsSync(install)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it.each([
  [
    "publishes executable LF bootstrap scripts even from a CRLF checkout",
    false,
    "linux-x64",
  ],
  [
    "preserves Unicode payload and executables when native tar creation fails",
    true,
    "linux-x64",
  ],
])(
  "%s",
  async (_name, nativeCreationFails, target) => {
    // Keep the copied builder beneath the checkout so it resolves build-only dependencies.
    const local = resolve(import.meta.dirname, "../.local");
    mkdirSync(local, { recursive: true });
    const fixture = mkdtempSync(join(local, "miracle release fixture "));
    const extension = "tar.gz";
    const runtimeTop = `node-v24.22.2-${target}`;
    try {
      for (const path of [
        "scripts",
        "release",
        "docs",
        "dist/client",
        "dist/server",
        "dist/client/snow ☃",
        "node_modules/node-pty/lib",
        `node_modules/node-pty/prebuilds/${target}`,
        `upstream/${runtimeTop}/bin`,
      ])
        mkdirSync(join(fixture, path), { recursive: true });
      copyFileSync(
        resolve(import.meta.dirname, "../scripts/build-release.mjs"),
        join(fixture, "scripts/build-release.mjs"),
      );
      writeFileSync(
        join(fixture, "package.json"),
        JSON.stringify({ name: "release-fixture", version: "0.8.0" }),
      );
      writeFileSync(
        join(fixture, "package-lock.json"),
        JSON.stringify({
          name: "release-fixture",
          version: "0.8.0",
          lockfileVersion: 3,
          packages: { "": { name: "release-fixture", version: "0.8.0" } },
        }),
      );
      for (const path of [
        "LICENSE",
        "THIRD_PARTY_NOTICES.md",
        "docs/local-installation.md",
        "dist/client/index.html",
        "node_modules/node-pty/lib/index.js",
        "node_modules/node-pty/package.json",
        "node_modules/node-pty/LICENSE",
        `node_modules/node-pty/prebuilds/${target}/pty.node`,
        "dist/server/index.js",
        "release/install.mjs",
        "release/setup-path.mjs",
        `upstream/${runtimeTop}/LICENSE`,
        `upstream/${runtimeTop}/bin/node`,
      ])
        writeFileSync(join(fixture, path), "fixture\n");
      writeFileSync(
        join(fixture, "dist/client/snow ☃/данные.txt"),
        "Unicode payload\n",
      );
      writeFileSync(
        join(fixture, "dist/server/executable.sh"),
        "#!/bin/sh\nexit 0\n",
        { mode: 0o755 },
      );
      const bootstrap =
        "#!/bin/sh\r\nprintf '%s\\n' '__REPOSITORY__ __VERSION__'\r\n";
      writeFileSync(join(fixture, "release/install.sh"), bootstrap);
      const runtime = join(fixture, `runtime.${extension}`);
      await createTar(
        { file: runtime, cwd: join(fixture, "upstream"), gzip: true },
        [runtimeTop],
      );
      writeFileSync(
        join(fixture, "release/node-checksums.json"),
        JSON.stringify({
          version: "24.22.2",
          [String(target)]: createHash("sha256")
            .update(readFileSync(runtime))
            .digest("hex"),
        }),
      );
      const output = join(fixture, "output");
      const fault = join(fixture, "native-tar-fault.mjs");
      writeFileSync(
        fault,
        `
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { basename } from 'node:path';
const cp = createRequire(import.meta.url)('node:child_process');
const original = cp.execFileSync;
cp.execFileSync = function (file, args, options) {
  if (basename(file) === 'tar') throw new Error('No system archive tool is available to the builder');
  return original(file, args, options);
};
syncBuiltinESMExports();
`,
      );
      const built = spawnSync(
        process.execPath,
        [
          ...(nativeCreationFails
            ? ["--import", pathToFileURL(fault).href]
            : []),
          "scripts/build-release.mjs",
          "Example/Miracle",
          "0.8.0",
          output,
          String(target),
          runtime,
        ],
        { cwd: fixture, encoding: "utf8" },
      );
      expect(built.status, built.stderr).toBe(0);
      const extracted = join(fixture, "extracted");
      mkdirSync(extracted);
      const archive = join(output, `miracle-0.8.0-${target}.${extension}`);
      expect(existsSync(archive), "platform-specific release archive").toBe(
        true,
      );
      await extractTar({ file: archive, cwd: extracted, chmod: true });
      const payload = join(extracted, `miracle-0.8.0-${target}`);
      expect(
        readFileSync(join(payload, "dist/client/snow ☃/данные.txt"), "utf8"),
      ).toBe("Unicode payload\n");
      expect(
        readFileSync(join(payload, "dist/server/executable.sh"), "utf8"),
      ).toBe("#!/bin/sh\nexit 0\n");
      expect(
        statSync(join(payload, "dist/server/executable.sh")).mode & 0o777,
      ).toBe(0o755);
      expect(readFileSync(join(payload, `node_modules/node-pty/prebuilds/${target}/pty.node`), "utf8")).toBe("fixture\n");
      expect(readFileSync(join(output, "install.sh"), "utf8")).toBe(
        "#!/bin/sh\nprintf '%s\\n' 'Example/Miracle 0.8.0'\n",
      );
      const installed = spawnSync("sh", [join(output, "install.sh")], {
        encoding: "utf8",
      });
      expect(installed.status, installed.stderr).toBe(0);
      expect(installed.stdout).toBe("Example/Miracle 0.8.0\n");
    } finally {
      rmSync(fixture, { recursive: true, force: true });
    }
  },
  20_000,
);
it("refuses an unverified runtime before producing or replacing a release archive", () => {
  const output = mkdtempSync(join(tmpdir(), "miracle runtime integrity "));
  try {
    const runtime = join(output, "node.tar.gz");
    writeFileSync(runtime, "not the pinned Node runtime");
    const archive = join(
      output,
      `miracle-${releaseVersion}-darwin-arm64.tar.gz`,
    );
    writeFileSync(archive, "prior verified artifact");
    const result = spawnSync(
      process.execPath,
      [
        "scripts/build-release.mjs",
        "Example/Miracle",
        releaseVersion,
        output,
        "darwin-arm64",
        runtime,
      ],
      { cwd: resolve(import.meta.dirname, ".."), encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/checksum mismatch/i);
    expect(readFileSync(archive, "utf8")).toBe("prior verified artifact");
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});
// A release test must never operate on a running stand in the developer checkout.
function desktopArchives(folder: string, version: string) {
  for (const target of ["macos-arm64", "windows-x64"]) {
    const zip = `Miracle-${version}-${target}.zip`;
    const digest = createHash("sha256").update(target).digest("hex");
    writeFileSync(join(folder, zip), target);
    writeFileSync(join(folder, zip + ".sha256"), `${digest}  ${zip}\n`);
  }
}

function copyPublisher(folder: string) {
  const scripts = join(folder, "scripts");
  mkdirSync(scripts);
  mkdirSync(join(folder, "release"));
  for (const name of [
    "install-macos.sh.in",
    "miracle.rb.in",
    "miracle.json.in",
    "miracle-source.rb.in",
    "node-checksums.json",
  ]) {
    copyFileSync(
      resolve(import.meta.dirname, "../release", name),
      join(folder, "release", name),
    );
  }
  const script = join(scripts, "publish-release.mjs");
  copyFileSync(
    resolve(import.meta.dirname, "../scripts/homebrew-source.mjs"),
    join(scripts, "homebrew-source.mjs"),
  );
  // Model a tagged checkout, with other files in the working directory
  // that must never appear in the source tarball.
  writeFileSync(join(folder, "package.json"), '{"version":"0.8.0"}');
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: folder, stdio: "pipe" });
  git("init", "--quiet");
  git("add", "package.json", "release");
  git("-c", "user.name=Test", "-c", "user.email=test@example.org",
      "commit", "--no-gpg-sign", "-qm", "test source");
  copyFileSync(
    resolve(import.meta.dirname, "../scripts/publish-release.mjs"),
    script,
  );
  return script;
}

it("publishes the numbered beta with both desktop archives and never marks it latest", () => {
  const folder = mkdtempSync(join(tmpdir(), "miracle beta release "));
  try {
    const tag = "v0.26.0-beta.1";
    const script = copyPublisher(folder);
    writeFileSync(join(folder, "gh"),
      '#!/bin/sh\nif [ "$2" = view ]; then exit 1; fi\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
    const run = () => spawnSync(process.execPath, [script, tag, folder], {
      encoding: "utf8", env: { ...process.env, PATH: folder + ":" + process.env.PATH },
    });
    const assets = [
      ...["darwin-arm64", "linux-arm64", "linux-x64"].map(os => "miracle-0.26.0-beta.1-" + os + ".tar.gz"),
      ...["macos-arm64", "windows-x64"].map(os => "Miracle-0.26.0-beta.1-" + os + ".zip"),
    ];
    writeFileSync(join(folder, "install.sh"), "installer");
    const digest = createHash("sha256").update("archive").digest("hex");
    for (const asset of assets) {
      writeFileSync(join(folder, asset), "archive");
      writeFileSync(join(folder, asset + ".sha256"), `${digest}  ${asset}\n`);
    }
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const args = result.stdout.split("\n");
    expect(args).toEqual(expect.arrayContaining(["create", tag, "--prerelease", "--latest=false", "--verify-tag"]));
    for (const manifest of ["miracle.rb", "miracle.json", "miracle-source.rb", "miracle-0.26.0-beta.1-source.tar.gz"]) {
      expect(args).not.toContain(join(folder, manifest));
      expect(existsSync(join(folder, manifest))).toBe(false);
    }
    for (const asset of assets) expect(args).toContain(join(folder, asset));
    const installer = join(folder, "install-macos-beta.sh");
    expect(args).toContain(installer);
    expect(args).toContain(installer + ".sha256");
    const body = readFileSync(installer, "utf8");
    expect(body).toContain("version=" + tag.slice(1));
    expect(body).toContain("digest=" + digest);
    expect(readFileSync(installer + ".sha256", "utf8")).toBe(
      createHash("sha256").update(body).digest("hex") + "  install-macos-beta.sh\n",
    );
    for (const [platform, os] of [
      ["windows-x64", "Windows"],
      ["macos-arm64", "macOS"],
    ]) {
      const archive = join(folder, `Miracle-${tag.slice(1)}-${platform}.zip`);
      writeFileSync(archive, "changed");
      expect(run().stderr).toContain(`${os} ZIP checksum mismatch`);
      writeFileSync(archive, "archive");
    }
    rmSync(join(folder, assets[3] + ".sha256"));
    expect(run().status).not.toBe(0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

it("refuses to replace assets of an existing GitHub release", () => {
  const folder = mkdtempSync(join(tmpdir(), "miracle immutable release "));
  try {
    const tools = join(folder, "tools");
    mkdirSync(tools);
    const mutation = join(folder, "mutation");
    writeFileSync(
      join(tools, "gh"),
      '#!/bin/sh\nif [ "$1 $2" = "release view" ]; then exit 0; fi\nprintf changed > "$RELEASE_MUTATION"\n',
      { mode: 0o755 },
    );
    const result = spawnSync(
      process.execPath,
      [copyPublisher(folder), "v0.8.0", folder],
      {
        cwd: resolve(import.meta.dirname, ".."),
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: tools + ":" + process.env.PATH,
          RELEASE_MUTATION: mutation,
        },
      },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/already exists|immutable/i);
    expect(existsSync(mutation)).toBe(false);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

function expectDesktopPackages(folder: string, uploaded: string[]) {
  const cask = join(folder, "miracle.rb");
  const scoop = join(folder, "miracle.json");
  const source = join(folder, "miracle-0.8.0-source.tar.gz");
  const formula = join(folder, "miracle-source.rb");
  expect(uploaded).toEqual(expect.arrayContaining([cask, scoop, source, formula]));
  const ruby = readFileSync(cask, "utf8");
  const json = readFileSync(scoop, "utf8");
  const base =
    "https://github.com/Manannikov-Nikita/miracle/releases/download/v0.8.0";
  const mac = createHash("sha256").update("macos-arm64").digest("hex");
  const windows = createHash("sha256").update("windows-x64").digest("hex");
  const recipe = readFileSync(formula, "utf8").replaceAll("#{version}", "0.8.0");
  expect(recipe).toContain("class Miracle < Formula");
  expect(recipe).toContain('system "npm", "run", "desktop:build", "--", "--homebrew"');
  expect(recipe).toContain('export MIRACLE_HOMEBREW_FORMULA="#{full_name}"');
  expect(recipe).toContain('(bin/"miracle-desktop").write');
  expect(recipe).not.toMatch(/xattr|spctl|--no-quarantine|\.zip"/);
  expect(recipe).toContain(`url "${base}/miracle-0.8.0-source.tar.gz"`);
  expect(recipe).toContain(`sha256 "${createHash("sha256").update(readFileSync(source)).digest("hex")}"`);
  expect(recipe).not.toMatch(/__[A-Z0-9_]+__|\/latest\//);
  const node = JSON.parse(readFileSync(join(folder, "release/node-checksums.json"), "utf8"));
  expect(recipe).toContain(`node-v${node.version}-darwin-arm64.tar.gz`);
  expect(recipe).toContain(node["darwin-arm64"]);
  const entries = execFileSync("tar", ["-tzf", source], { encoding: "utf8" });
  expect(entries).toContain("miracle-0.8.0-source/package.json");
  expect(entries).not.toMatch(/install\.sh$|\.local\/|\.git\/|mutation\.json|\/tools\//m);
  expect(ruby + json).not.toMatch(/__[A-Z0-9]+__|\/latest\//);
  expect(ruby).toContain('cask "miracle" do');
  expect(ruby).toContain('version "0.8.0"');
  expect(ruby).toContain(`sha256 "${mac}"`);
  expect(ruby.replaceAll("#{version}", "0.8.0")).toContain(
    `url "${base}/Miracle-0.8.0-macos-arm64.zip"`,
  );
  expect(ruby).toContain("depends_on arch: :arm64");
  expect(ruby).toContain('app "Miracle.app"');
  expect(JSON.parse(json)).toMatchObject({
    version: "0.8.0",
    architecture: {
      "64bit": {
        url: `${base}/Miracle-0.8.0-windows-x64.zip`,
        hash: windows,
      },
    },
    bin: [["Miracle.exe", "miracle-desktop"]],
    shortcuts: [["Miracle.exe", "Miracle"]],
    notes: expect.arrayContaining([
      expect.stringContaining("miracle update --to 0.8.0"),
    ]),
  });
}

it.each([undefined, "darwin-arm64", "linux-arm64", "linux-x64"])(
  "publishes only when all three supported artifacts exist (missing: %s)",
  (missing) => {
    const folder = mkdtempSync(join(tmpdir(), "miracle release artifacts "));
    try {
      const tools = join(folder, "tools");
      const mutation = join(folder, "mutation.json");
      mkdirSync(tools);
      writeFileSync(
        join(tools, "gh"),
        '#!/bin/sh\nif [ "$1 $2" = "release view" ]; then exit 1; fi\nprintf "%s\\n" "$@" > "$RELEASE_MUTATION"\n',
        { mode: 0o755 },
      );
      for (const target of ["darwin-arm64", "linux-arm64", "linux-x64"]) {
        if (target === missing) continue;
        const name = `miracle-0.8.0-${target}.tar.gz`;
        writeFileSync(join(folder, name), "verified artifact");
        writeFileSync(join(folder, name + ".sha256"), "verified checksum");
      }
      desktopArchives(folder, "0.8.0");
      writeFileSync(join(folder, "install.sh"), "#!/bin/sh\n");
      const result = spawnSync(
        process.execPath,
        [copyPublisher(folder), "v0.8.0", folder],
        {
          cwd: resolve(import.meta.dirname, ".."),
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: `${tools}:${process.env.PATH}`,
            RELEASE_MUTATION: mutation,
          },
        },
      );
      if (missing) {
        expect(result.status).not.toBe(0);
        expect(existsSync(mutation)).toBe(false);
      } else {
        expect(result.status, result.stderr).toBe(0);
        const uploaded = readFileSync(mutation, "utf8").split("\n");
        expect(uploaded.filter((arg) => arg.endsWith(".tar.gz"))).toHaveLength(
          4,
        );
        expect(uploaded.filter((arg) => arg.endsWith(".sha256"))).toHaveLength(6);
        expect(uploaded.filter((arg) => arg.endsWith(".zip"))).toHaveLength(2);
        expect(uploaded).not.toContain("--prerelease");
        expect(uploaded).not.toContain("--latest=false");
        expect(uploaded).toContain(join(folder, "install-macos.sh"));
        const body = readFileSync(join(folder, "install-macos.sh"), "utf8");
        expect(body).toContain("name='Miracle.app'");
        expect(body).not.toMatch(/__[A-Z]+__|Miracle Beta/);
        expect(uploaded).toContain(join(folder, "install.sh"));
        expect(uploaded.join("\n")).not.toContain("darwin-x64");
        expectDesktopPackages(folder, uploaded);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

it.each([0, 7])(
  "closes only the original local release stand after gh exits %i",
  (ghExit) => {
    const folder = mkdtempSync(join(tmpdir(), "miracle release owner "));
    try {
      const publisher = copyPublisher(folder);
      const stand = join(folder, ".local/test-stand");
      mkdirSync(stand, { recursive: true });
      const original = "a".repeat(32);
      const replacement = "b".repeat(32);
      const liveId = join(stand, "live-id");
      writeFileSync(liveId, original);
      writeFileSync(
        join(folder, "scripts/test-stand.mjs"),
        `
      import { appendFileSync, readFileSync } from "node:fs";
      const args = process.argv.slice(2);
      appendFileSync(process.env.STAND_CALLS, JSON.stringify(args) + "\\n");
      if (args[0] === "status") {
        console.log(JSON.stringify({ phase: "ready", id: readFileSync(process.env.LIVE_ID, "utf8") }));
      }
    `,
      );
      const gh = join(folder, "gh");
      writeFileSync(
        gh,
        `#!/bin/sh
if [ "$2" = "view" ]; then exit 1; fi
printf '%s' "${replacement}" > "$LIVE_ID"
exit ${ghExit}
`,
        { mode: 0o755 },
      );
      for (const target of ["darwin-arm64", "linux-arm64", "linux-x64"]) {
        const archive = join(folder, `miracle-0.8.0-${target}.tar.gz`);
        writeFileSync(archive, "archive");
        writeFileSync(archive + ".sha256", "checksum");
      }
      desktopArchives(folder, "0.8.0");
      writeFileSync(join(folder, "install.sh"), "#!/bin/sh\n");
      const calls = join(folder, "stand-calls");
      const result = spawnSync(
        process.execPath,
        [publisher, "v0.8.0", folder],
        {
          cwd: folder,
          encoding: "utf8",
          env: {
            ...process.env,
            PATH: folder + ":" + process.env.PATH,
            LIVE_ID: liveId,
            STAND_CALLS: calls,
          },
        },
      );
      expect(result.status === 0, result.stderr).toBe(ghExit === 0);
      expect(
        readFileSync(calls, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
      ).toEqual([
        ["status", "--json"],
        ["stop", "--if-id", original],
      ]);
      expect(readFileSync(liveId, "utf8")).toBe(replacement);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
