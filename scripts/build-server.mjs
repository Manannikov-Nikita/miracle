import { cp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
await rm(resolve(root, "dist/server"), { recursive: true, force: true });
execFileSync(
  process.execPath,
  [
    resolve(root, "node_modules/typescript/bin/tsc"),
    "-p",
    "tsconfig.server.json",
    "--noEmitOnError",
  ],
  { cwd: root, stdio: "inherit" },
);
for (const name of [".zshenv", "bashrc"]) {
  await cp(
    resolve(root, "src/server/terminal-shell", name),
    resolve(root, "dist/server/server/terminal-shell", name),
  );
}
await cp(
  resolve(root, "src/server/jdbc/MiracleJdbc.java"),
  resolve(root, "dist/server/server/jdbc/MiracleJdbc.java"),
);
