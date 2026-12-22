// Publishes verified native artifacts from a release checkout or the tag workflow.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
const [tag, directory] = process.argv.slice(2);
if (!/^v\d+\.\d+\.\d+(?:-beta\.[1-9]\d*)?$/.test(tag || "") || !directory)
  throw Error(
    "Usage: node scripts/publish-release.mjs v1.2.3 verified-artifact-directory",
  );
const checkout = resolve(import.meta.dirname, "..");
const stand = join(checkout, "scripts/test-stand.mjs");

function currentStandId() {
  // Hosted publish jobs have no stand and do not install project dependencies.
  if (!existsSync(join(checkout, ".local/test-stand"))) return;
  const status = JSON.parse(
    execFileSync(process.execPath, [stand, "status", "--json"], {
      encoding: "utf8",
    }),
  );
  if (status.phase === "stopped") return;
  if (!/^[0-9a-f]{32}$/.test(status.id))
    throw Error("Cannot identify the test stand in this release checkout.");
  return status.id;
}

function publish() {
  const existing = spawnSync("gh", ["release", "view", tag], {
    cwd: checkout,
    stdio: "ignore",
  });
  if (existing.error) throw existing.error;
  if (existing.status === 0)
    throw Error(
      "Release already exists. Published version assets are immutable; use a new version instead of replacing them.",
    );
  const version = tag.slice(1),
    output = resolve(directory);
  const files = ["darwin-arm64", "linux-arm64", "linux-x64"].flatMap(
    (target) => {
      const name = `miracle-${version}-${target}.tar.gz`;
      return [join(output, name), join(output, name + ".sha256")];
    },
  );
  files.push(join(output, "install.sh"));
  const beta = version.includes("-beta.");
  if (beta) {
    for (const target of ["macos-arm64", "windows-x64"]) {
      const archive = join(output, `Miracle-${version}-${target}.zip`);
      files.push(archive, archive + ".sha256");
    }
  }
  for (const file of files)
    if (!statSync(file).isFile())
      throw Error("Missing verified release artifact: " + file);
  const notes = join(checkout, ".github/release-notes", version + ".md");
  let hasNotes = false;
  try {
    hasNotes = statSync(notes).isFile();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  execFileSync(
    "gh",
    [
      "release",
      "create",
      tag,
      "--verify-tag",
      ...(beta ? ["--prerelease", "--latest=false"] : []),
      "--title",
      `Miracle ${version}`,
      ...(hasNotes ? ["--notes-file", notes] : ["--generate-notes"]),
      ...files,
    ],
    { cwd: checkout, stdio: "inherit" },
  );
}

const standId = currentStandId();
try {
  publish();
} finally {
  if (standId) {
    const stopped = spawnSync(
      process.execPath,
      [stand, "stop", "--if-id", standId],
      { stdio: "inherit" },
    );
    if (stopped.status !== 0) {
      console.error(
        "Could not finish release stand cleanup. Retry: node scripts/test-stand.mjs stop --if-id " +
          standId,
      );
      process.exitCode = 1;
    }
  }
}
