import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Use real Git and the fixture's own config. Host filters (e.g. Git LFS on CI)
// deliberately trigger manual review. Agent PRs also strip inherited GIT_*.
export function fixtureGit(directory: string) {
  const apple = "/Library/Developer/CommandLineTools/usr/bin/git";
  const binary = process.platform === "darwin" && existsSync(apple) ? apple : "git";
  const path = join(directory, "fixture-git");
  writeFileSync(
    path,
    `#!/bin/sh
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
exec ${binary} "$@"
`,
    { mode: 0o700 },
  );
  return path;
}
