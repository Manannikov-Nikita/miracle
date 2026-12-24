import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "tar";
import { afterEach, beforeEach, expect, it } from "vitest";
import { extractDesktopRuntime } from "../scripts/desktop-runtime-archive.mjs";

const version = "1.2.3-beta.1";
const target = "darwin-arm64";
const name = `miracle-${version}-${target}`;
let root: string, work: string, archive: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "miracle desktop "));
  work = join(root, "work");
  archive = join(root, name + ".tar.gz");
  await mkdir(work);
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function fixture(embeddedVersion = version, includeRuntime = true) {
  const stage = join(root, name);
  await mkdir(join(stage, "dist"), { recursive: true });
  await writeFile(join(stage, "dist", "fixture"), "shared web assets");
  if (includeRuntime) {
    await mkdir(join(stage, "runtime", "bin"), { recursive: true });
    await writeFile(join(stage, "runtime", "bin", "node"), "bundled node");
  }
  await mkdir(join(stage, "node_modules"));
  await writeFile(join(stage, "node_modules", "fixture"), "dependency");
  await writeFile(join(stage, "LICENSE"), "license");
  await writeFile(join(stage, "THIRD_PARTY_NOTICES.md"), "notices");
  await writeFile(join(stage, "install.mjs"), "CLI only");
  await writeFile(
    join(stage, "package.json"),
    JSON.stringify({ name: "miracle", version: embeddedVersion }),
  );
  await create({ cwd: root, file: archive, gzip: true }, [name]);
  const digest = createHash("sha256")
    .update(await readFile(archive))
    .digest("hex");
  await writeFile(archive + ".sha256", `${digest}  ${name}.tar.gz\n`);
}

it("reuses the verified archive and extracts only desktop runtime files", async () => {
  await fixture();
  const stage = await extractDesktopRuntime(archive, work, version, target);
  expect(await readFile(join(stage, "dist", "fixture"), "utf8")).toBe(
    "shared web assets",
  );
  expect(await readFile(join(stage, "runtime", "bin", "node"), "utf8")).toBe("bundled node");
  expect(await readFile(join(stage, "node_modules", "fixture"), "utf8")).toBe("dependency");
  expect(await readFile(join(stage, "LICENSE"), "utf8")).toBe("license");
  expect(await readFile(join(stage, "THIRD_PARTY_NOTICES.md"), "utf8")).toBe("notices");
  expect(existsSync(join(stage, "install.mjs"))).toBe(false);
});

it("rejects an incomplete CLI archive even if its checksum matches", async () => {
  await fixture(version, false);
  await expect(extractDesktopRuntime(archive, work, version, target))
    .rejects.toThrow(/runtime: not found in archive/);
});

it("requires the right version, target and checksum before extracting", async () => {
  await fixture();
  await expect(
    extractDesktopRuntime(archive, work, "1.2.3", target),
  ).rejects.toThrow(/Expected/);
  await expect(
    extractDesktopRuntime(archive, work, version, "linux-x64"),
  ).rejects.toThrow(/Expected/);
  await writeFile(archive + ".sha256", `${"0".repeat(64)}  ${name}.tar.gz\n`);
  await expect(
    extractDesktopRuntime(archive, work, version, target),
  ).rejects.toThrow(/checksum mismatch/);
  expect(existsSync(join(work, name))).toBe(false);
});

it("rejects a matching archive name with a different embedded version", async () => {
  await fixture("1.2.2");
  await expect(
    extractDesktopRuntime(archive, work, version, target),
  ).rejects.toThrow(/manifest/);
});
