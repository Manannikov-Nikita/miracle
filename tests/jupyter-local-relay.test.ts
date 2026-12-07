import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { localJupyterRelay } from "../src/server/jupyter-local-relay.js";

const hasPython =
  spawnSync("python3", ["-I", "-c", "import asyncio"]).status === 0;
const pythonTest = it.skipIf(!hasPython);

pythonTest(
  "forwards binary data to an address of the SSH host and removes its private socket on disconnect",
  async () => {
    const localAddress =
      Object.values(networkInterfaces())
        .flat()
        .find((nic) => nic && !nic.internal && nic.family === "IPv4")
        ?.address ?? "127.0.0.1";
    const origin = createServer((socket) => socket.pipe(socket));
    const root = await mkdtemp(join(tmpdir(), "jp-test-"));
    const directory = join(root, "jp");
    try {
      origin.listen(0, localAddress);
      await once(origin, "listening");
      const addr = origin.address();
      if (!addr || typeof addr === "string")
        throw Error("Expected TCP listener");
      const relay = spawn(
        "python3",
        [
          "-I",
          "-u",
          "-c",
          localJupyterRelay,
          localAddress,
          String(addr.port),
          directory,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      const done = once(relay, "close");
      const lines = createInterface({ input: relay.stdout });
      try {
        expect((await lines[Symbol.asyncIterator]().next()).value).toBe(
          "READY " + localAddress,
        );
        expect((await stat(directory)).mode & 0o777).toBe(0o700);
        const client = createConnection(join(directory, "relay"));
        try {
          await once(client, "connect");
          const received = once(client, "data");
          const output = Buffer.from([0, 0xff, 0x7f, 0, 0x80]);
          client.write(output);
          expect((await received)[0]).toEqual(output);
        } finally {
          client.destroy();
        }
      } finally {
        relay.stdin.end();
        await done;
      }
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      if (origin.listening)
        await new Promise<void>((resolve) => origin.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  },
);

pythonTest.each(["192.0.2.177", "::ffff:192.0.2.177", "0.0.0.0", "224.0.0.1"])(
  "rejects %s before creating a forwarding socket",
  async (host) => {
    const root = await mkdtemp(join(tmpdir(), "jp-test-"));
    const directory = join(root, "jp");
    try {
      const probe = spawnSync(
        "python3",
        ["-I", "-u", "-c", localJupyterRelay, host, "8888", directory],
        { encoding: "utf8", timeout: 5000 },
      );
      expect(probe.status).toBe(0);
      expect(probe.stdout.trim()).toBe("DENIED");
      await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
