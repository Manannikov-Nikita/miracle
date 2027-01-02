import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Archive only the release commit. In particular, never ship the build
// directory, a local project, or credentials from the publishing checkout.
export function homebrewSource(version, output) {
  const cwd = resolve(import.meta.dirname, "..");
  const tracked = (file) =>
    execFileSync("git", ["show", "HEAD:" + file], { cwd, encoding: "utf8" });
  if (
    !/^\d+\.\d+\.\d+$/.test(version) ||
    JSON.parse(tracked("package.json")).version !== version
  )
    throw Error("Homebrew source version must match the stable release commit");
  const node = JSON.parse(tracked("release/node-checksums.json"));
  const name = `miracle-${version}-source`;
  mkdirSync(output, { recursive: true });
  const archive = join(output, name + ".tar.gz");
  execFileSync(
    "git",
    [
      "archive",
      "--format=tar.gz",
      "--prefix=" + name + "/",
      "-o",
      archive,
      "HEAD",
    ],
    { cwd },
  );
  const sha256 = createHash("sha256")
    .update(readFileSync(archive))
    .digest("hex");
  const formula = tracked("release/miracle-source.rb.in")
    .replaceAll("__VERSION__", version)
    .replaceAll("__SHA256__", sha256)
    .replaceAll("__NODE_VERSION__", node.version)
    .replaceAll("__NODE_SHA256__", node["darwin-arm64"]);
  const file = join(output, "miracle-source.rb");
  writeFileSync(file, formula);
  return [archive, file];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [version, output] = process.argv.slice(2);
  if (!output)
    throw Error("Usage: node scripts/homebrew-source.mjs VERSION OUTPUT");
  homebrewSource(version, resolve(output));
}
