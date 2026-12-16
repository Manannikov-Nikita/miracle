import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { isAbsolute, join } from "node:path";
import { installRoot } from "./config.js";

interface Instance {
  id?: string;
  projectRoot: string;
  dataDir: string;
  url: string;
  port: number;
}

// A stale port may belong to another application. Never send it the control
// token, project paths or a reusable proof. Bind the reply to this registration.
export function instanceProof(
  key: string,
  nonce: string,
  projectRoot: string,
  dataDir: string,
  origin: string,
) {
  return createHmac("sha256", key)
    .update(
      JSON.stringify(["miracle-list-v1", nonce, projectRoot, dataDir, origin]),
    )
    .digest("hex");
}

// Only the CLI owns lifecycle state under run/*.json. A development server
// belongs to its watcher and must not be stopped by an installer or update.
export function devInstanceRegistration() {
  const dir = join(installRoot(), "run", "dev");
  const file = join(dir, `${randomUUID()}.json`);
  const key = randomBytes(32).toString("hex");
  return {
    key,
    async publish(instance: Instance) {
      try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(file + ".tmp", JSON.stringify({ ...instance, key }), {
          flag: "wx",
          mode: 0o600,
        });
        await rename(file + ".tmp", file);
      } catch {
        console.warn(
          "Could not register the development server for miracle list.",
        );
      }
    },
    async close() {
      await rm(file, { force: true }).catch(() => {});
    },
  };
}

async function probe(path: string, dev: boolean, expectedId?: string) {
  try {
    const state = JSON.parse(await readFile(path, "utf8"));
    const { projectRoot, dataDir, port } = state;
    const id: string | undefined =
      !dev &&
      typeof state.instanceId === "string" &&
      /^[a-f0-9]{32}$/.test(state.instanceId)
        ? state.instanceId
        : undefined;
    if (expectedId && expectedId !== id) return;
    const key = dev ? state.key : state.token;
    if (
      typeof projectRoot !== "string" ||
      !isAbsolute(projectRoot) ||
      typeof dataDir !== "string" ||
      !isAbsolute(dataDir) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535 ||
      typeof key !== "string" ||
      !/^[a-f0-9]{64}$/.test(key)
    )
      return;
    const url = new URL(dev ? state.url : `http://127.0.0.1:${port}`);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
      (dev && url.origin !== state.url)
    )
      return;
    const nonce = randomBytes(16).toString("hex");
    const proof = instanceProof(key, nonce, projectRoot, dataDir, url.origin);
    // Vite forwards the browser's Host to the API. Probe the actual loopback
    // listener directly and keep the browser-facing address for display.
    const live = await new Promise<boolean>((done) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path: "/api/health",
          method: "HEAD",
          headers: { host: url.host, "x-miracle-probe": nonce },
          signal: AbortSignal.timeout(1000),
          agent: false,
        },
        (res) => {
          res.resume();
          done(
            res.statusCode === 200 && res.headers["x-miracle-proof"] === proof,
          );
        },
      );
      req.on("error", () => done(false));
      req.end();
    });
    if (live) {
      const instance: Instance = {
        ...(id && { id }),
        projectRoot,
        dataDir,
        url: url.origin,
        port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
      };
      return { instance, key: key as string };
    }
  } catch {
    // Ignore individual malformed, replaced or concurrently removed entries.
    // Discovery is read-only, even for an unresponsive or outdated server.
  }
}

export async function runningInstances(root: string) {
  // SQLite allows a single live owner of each storage directory.
  const instances = new Map<string, Instance>();
  for (const dev of [false, true]) {
    const dir = join(root, "run", dev ? "dev" : "");
    const entries = await readdir(dir, { withFileTypes: true }).catch(
      (error) => {
        if (error.code === "ENOENT") return [];
        throw new Error("Cannot read the Miracle runtime registry.");
      },
    );
    const files = entries.filter((f) => f.isFile() && f.name.endsWith(".json"));
    for (let i = 0; i < files.length; i += 8) {
      const results = await Promise.all(
        files.slice(i, i + 8).map((file) => probe(join(dir, file.name), dev)),
      );
      for (const result of results)
        if (result) instances.set(result.instance.dataDir, result.instance);
    }
  }
  return [...instances.values()].sort(
    (a, b) => a.projectRoot.localeCompare(b.projectRoot) || a.port - b.port,
  );
}

/** Authenticate the exact registration again before sending its private token. */
export async function verifiedStopTarget(path: string, id: string) {
  const live = await probe(path, false, id);
  if (!live)
    throw new Error("Instance is no longer running. Run miracle list.");
  return { ...live.instance, token: live.key };
}
