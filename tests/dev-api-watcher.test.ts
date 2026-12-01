import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";

it("keeps a single dev instance across source reloads and assigns each watcher its own id", async () => {
  const project = await mkdtemp(join(tmpdir(), "miracle-dev-watcher-"));
  const entry = join(project, "src/server/index.ts");
  const launcher = fileURLToPath(
    new URL("../scripts/dev-api.mjs", import.meta.url),
  );
  const save = (version: number) =>
    writeFile(
      entry,
      `console.log("ready", ${version}, process.env.MIRACLE_INSTANCE_ID)`,
    );
  const start = () => {
    const child = spawn(process.execPath, [launcher], {
      cwd: project,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const exited = once(child, "close");
    const runs = new Map<number, string>();
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => {
      const report = /^ready (\d+) ([a-f0-9-]+)$/.exec(line);
      if (report) runs.set(Number(report[1]), report[2]);
    });
    return {
      async id(version: number) {
        await vi.waitFor(() => expect(runs.has(version)).toBe(true), {
          timeout: 8000,
        });
        return runs.get(version)!;
      },
      async stop() {
        child.kill();
        await exited;
        lines.close();
      },
    };
  };
  try {
    await mkdir(join(project, "src/server"), { recursive: true });
    await save(1);
    const first = start();
    let id: string;
    try {
      id = await first.id(1);
      await save(2);
      expect(await first.id(2)).toBe(id);
    } finally {
      await first.stop();
    }
    const second = start();
    try {
      expect(await second.id(2)).not.toBe(id);
    } finally {
      await second.stop();
    }
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}, 30000);
