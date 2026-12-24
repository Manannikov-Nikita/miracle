import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { extract } from "tar";

// Accept a trusted CLI build from this checkout or the same CI run. The
// checksum detects mix-ups and corruption, not the provenance of the build.
export async function extractDesktopRuntime(archive, work, version, target) {
  const name = `miracle-${version}-${target}`;
  const filename = name + ".tar.gz";
  if (basename(archive) !== filename)
    throw new Error(`Expected the desktop runtime archive ${filename}.`);
  const expected = await readFile(archive + ".sha256", "utf8");
  const file = join(work, filename);
  // Hash and unpack the same private snapshot, using a clone on APFS.
  if (archive !== file) await copyFile(archive, file, constants.COPYFILE_FICLONE);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (expected.replace(/\r?\n$/, "") !== `${hash.digest("hex")}  ${filename}`)
    throw new Error("Desktop runtime archive checksum mismatch.");

  // Keep the CLI installer and all other non-runtime files out of the app.
  await extract(
    { file, cwd: work, strict: true },
    [
      "dist",
      "runtime",
      "node_modules",
      "package.json",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
    ].map((entry) => name + "/" + entry),
  );
  const stage = join(work, name);
  const manifest = JSON.parse(
    await readFile(join(stage, "package.json"), "utf8"),
  );
  if (manifest.name !== "miracle" || manifest.version !== version)
    throw new Error("Unexpected desktop runtime manifest.");
  return stage;
}
