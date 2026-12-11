import { chmod } from "node:fs/promises";

// node-pty 1.1.0 publishes its macOS spawn helper without the executable bit.
if (process.platform === "darwin") {
  const helper = new URL(`../node_modules/node-pty/prebuilds/darwin-${process.arch}/spawn-helper`, import.meta.url);
  await chmod(helper, 0o755).catch((error) => {
    // Building node-pty from source installs an executable under build/Release.
    if (error.code !== "ENOENT") throw error;
  });
}
