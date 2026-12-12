import { join, resolve } from "node:path";
import { homedir } from "node:os";

export function installRoot() {
  if (process.env.MIRACLE_INSTALL_ROOT)
    return resolve(process.env.MIRACLE_INSTALL_ROOT);
  if (process.platform === "darwin")
    return join(homedir(), "Library", "Application Support", "Miracle");
  return join(
    process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"),
    "miracle",
  );
}

export function resolveDataDir(
  env: NodeJS.ProcessEnv = process.env,
  projectRoot = process.cwd(),
): string {
  return resolve(env.MIRACLE_DATA_DIR || join(projectRoot, ".miracle"));
}
export function resolvePort(env: NodeJS.ProcessEnv = process.env): number {
  const value = env.PORT || "3001";
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535)
    throw new Error("Invalid PORT: expected an integer from 1 to 65535");
  return Number(value);
}
