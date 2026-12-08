import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify, stripVTControlCharacters } from "node:util";

const run = promisify(execFile);

// The caller holds the per-checkout stand lock during all ownership changes.
export function standDocker(repo, root, projectDir) {
  const marker = join(root, "docker.json");
  const project =
    "miracle-stand-" +
    createHash("sha256").update(repo).digest("hex").slice(0, 10);
  const localSocket = (endpoint) =>
    typeof endpoint === "string" && endpoint.startsWith("unix:///");
  async function pending() {
    try {
      const owner = JSON.parse(await readFile(marker, "utf8"));
      if (!localSocket(owner.endpoint) || !/^[0-9a-f]{32}$/.test(owner.id))
        throw new Error("Invalid Docker ownership record: " + marker);
      return owner;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  function daemon(endpoint, args, signal) {
    // Pin the verified socket for startup and shutdown even if the user's context changes.
    const env = {
      ...process.env,
      DOCKER_HOST: endpoint,
      MIRACLE_CLICKHOUSE_PORT: "0",
      MIRACLE_TRINO_PORT: "0",
      MIRACLE_STAND_PROJECT: projectDir,
    };
    delete env.DOCKER_CONTEXT;
    return run("docker", args, {
      env,
      cwd: repo,
      signal,
      maxBuffer: 8 * 1024 * 1024,
    });
  }
  function compose(endpoint, args, signal) {
    return daemon(
      endpoint,
      [
        "compose",
        "--file",
        join(repo, "compose.yaml"),
        "--project-name",
        project,
        "--profile",
        "test",
        "--profile",
        "stand",
        ...args,
      ],
      signal,
    );
  }
  async function down(expectedId) {
    const owner = await pending();
    if (!owner || (expectedId && owner.id !== expectedId)) return;
    await compose(owner.endpoint, [
      "down",
      "--remove-orphans",
      "--timeout",
      "15",
    ]);
    await rm(marker);
  }
  async function jupyterDiagnostic(endpoint, signal) {
    // Limit output to startup errors; request logs, notebook output and tokens
    // are not diagnostics for starting this managed service.
    const { stdout } = await compose(
      endpoint,
      ["logs", "--no-color", "--no-log-prefix", "--tail", "24", "jupyter"],
      AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    );
    const token = (
      await readFile(join(root, "jupyter", "token"), "utf8")
    ).trim();
    if (!token) return "";
    const lines = stripVTControlCharacters(stdout)
      .split("\n")
      .filter((line) =>
        /bad config|error:|permission denied|unable to|missing privilege|fatal:|cannot bind|running as root/i.test(
          line,
        ),
      )
      .slice(-3)
      .map((line) =>
        line
          .replaceAll(token, "[redacted]")
          .replace(/((?:token|password)\s*[:=]\s*)[^\s&]+/gi, "$1[redacted]")
          .trim()
          .slice(0, 360),
      );
    return lines.length ? "\nJupyter: " + lines.join("\n") : "";
  }
  async function start(id, signal) {
    let ownedEndpoint;
    try {
      let endpoint = process.env.DOCKER_HOST;
      if (process.env.DOCKER_CONTEXT || !endpoint) {
        const context = process.env.DOCKER_CONTEXT
          ? [process.env.DOCKER_CONTEXT]
          : [];
        const { stdout } = await run(
          "docker",
          [
            "context",
            "inspect",
            ...context,
            "--format",
            "{{.Endpoints.docker.Host}}",
          ],
          { signal },
        );
        endpoint = stdout.trim();
      }
      if (!localSocket(endpoint))
        throw new Error("A local Docker Unix socket is required.");
      await daemon(
        endpoint,
        ["info", "--format", "{{.ServerVersion}}"],
        signal,
      );
      // Persist ownership before up: it may create a network or only one container before failing.
      await writeFile(marker + ".tmp", JSON.stringify({ id, endpoint }), {
        mode: 0o600,
      });
      await rename(marker + ".tmp", marker);
      ownedEndpoint = endpoint;
      await compose(
        endpoint,
        [
          "up",
          "-d",
          "--build",
          "--wait",
          "--wait-timeout",
          "180",
          "clickhouse",
          "trino",
          "jupyter",
        ],
        signal,
      );
      const portFor = async (service, port) => {
        const { stdout } = await compose(
          endpoint,
          ["port", service, port],
          signal,
        );
        if (!/^127\.0\.0\.1:\d+$/.test(stdout.trim()))
          throw new Error("Unexpected address for " + service);
        return Number(stdout.trim().split(":")[1]);
      };
      const loopback = async (service, port) =>
        "http://127.0.0.1:" + (await portFor(service, port));
      return {
        sshPort: await portFor("jupyter", "2222"),
        connections: [
          {
            name: "ClickHouse · demo",
            engine: "clickhouse",
            url: await loopback("clickhouse", "8123"),
            database: "demo",
            username: "miracle_reader",
            password: "miracle_reader_local",
          },
          {
            name: "Trino · TPC-H",
            engine: "trino",
            url: await loopback("trino", "8080"),
            username: "miracle_reader",
            catalog: "tpch",
            schema: "tiny",
          },
        ],
      };
    } catch (error) {
      signal.throwIfAborted();
      const reason = error.stderr?.trim().split("\n").at(-1) || error.message;
      const diagnostic = ownedEndpoint
        ? await jupyterDiagnostic(ownedEndpoint, signal).catch(() => "")
        : "";
      throw new Error(
        "ClickHouse/Trino/Jupyter: " +
          reason +
          diagnostic +
          ". Use --offline to explicitly run without Docker.",
      );
    }
  }
  return { start, down, pending };
}
