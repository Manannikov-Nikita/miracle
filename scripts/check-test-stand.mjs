import assert from "node:assert/strict";
import { execFile, fork } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const stand = fileURLToPath(new URL("./test-stand.mjs", import.meta.url));
const exec = promisify(execFile);
const controller = new AbortController();
const signal = AbortSignal.any([
  controller.signal,
  AbortSignal.timeout(600_000),
]);
const children = [];
for (const name of ["SIGINT", "SIGTERM"]) {
  process.on(name, () => controller.abort(new Error(`Interrupted by ${name}`)));
}

// Run the same foreground CLI as npm run stand. The supervisor owns its IPC
// worker, so disconnecting this child also works when somebody else owns the stand.
async function start() {
  signal.throwIfAborted();
  const child = fork(stand, [], {
    execArgv: ["--import", "tsx"],
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  let assigned = false;
  const done = new Promise((resolve) => {
    child.once("error", (error) => {
      controller.abort(error);
      if (child.pid === undefined) resolve(1); // Failed to spawn; there is no exit event.
    });
    // On Node 24 a fork with inherited stdio can omit "close" after IPC disconnect.
    // The supervisor exits only after its worker has cleaned up the stand.
    child.once("exit", (code, exitSignal) => {
      if (code !== 0 || !assigned)
        controller.abort(new Error(`Stand exited with ${exitSignal ?? code}`));
      resolve(code);
    });
  });
  children.push({ child, done });
  const [assignment] = await once(child, "message", { signal });
  assigned = true;
  assert.equal(assignment.type, "miracle-stand");
  assert.match(assignment.id, /^[0-9a-f]{32}$/);
  return { child, assignment };
}

async function status() {
  const { stdout } = await exec(process.execPath, [stand, "status", "--json"], {
    signal,
  });
  return JSON.parse(stdout);
}

async function verifyLaunch() {
  const first = await start();
  let current = await status();
  while (current.phase !== "ready") {
    signal.throwIfAborted();
    if (first.child.exitCode !== null)
      throw new Error(`Start exited while the stand was ${current.phase}`);
    await delay(400, undefined, { signal });
    current = await status();
  }
  assert.equal(
    current.id,
    first.assignment.id,
    "The original stand was replaced during startup",
  );
  assert.equal(
    current.connectors,
    true,
    "The active stand must include ClickHouse and Trino",
  );
  assert.equal(
    current.jupyter,
    "docker",
    "The full stand must run Jupyter inside Docker",
  );
  assert.equal(
    current.byDistrict,
    false,
    "The default stand must open the standard project",
  );
  assert.match(current.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const second = await start();
  assert.equal(
    second.assignment.role,
    "borrower",
    "Second invocation created a new stand",
  );
  assert.equal(
    second.assignment.id,
    current.id,
    "Second invocation attached to a different stand",
  );
  const reuseTimeout = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  while (second.child.exitCode === null)
    await delay(100, undefined, { signal: reuseTimeout });
  assert.equal(
    second.child.exitCode,
    0,
    "Second invocation must reuse the ready instance",
  );
  const after = await status();
  assert.equal(
    after.id,
    current.id,
    "Stand was replaced during the second start",
  );
  assert.equal(after.phase, "ready");
  return current;
}

async function apiSession(origin) {
  const session = await fetch(origin + "/api/session", {
    signal,
    redirect: "error",
  });
  assert.equal(session.status, 200, "Open Miracle session");
  const headers = {
    origin,
    cookie: session.headers.get("set-cookie").split(";")[0],
    "x-csrf-token": (await session.json()).csrfToken,
  };
  return async (method, path, body, requestSignal = signal) => {
    const response = await fetch(origin + path, {
      method,
      headers:
        body === undefined
          ? headers
          : { ...headers, "Content-Type": "application/json" },
      signal: requestSignal,
      redirect: "error",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    assert(
      response.ok,
      `${method} ${path} failed with HTTP ${response.status}`,
    );
    return response.json();
  };
}

async function countRows(request, connections, engine, name, table, expected) {
  const connection = connections.find(
    (item) => item.engine === engine && item.name === name,
  );
  assert(connection, `Missing test connection ${name}`);
  // Keep the run ID on interruption so a borrowed stand can cancel only our query.
  let run = await request(
    "POST",
    "/api/query-runs",
    {
      connectionId: connection.id,
      sql: `SELECT count(*) FROM ${table}`,
    },
    AbortSignal.timeout(30_000),
  );
  try {
    while (["running", "cancelling"].includes(run.status)) {
      await delay(150, undefined, { signal });
      run = await request("GET", `/api/query-runs/${run.id}`);
    }
  } catch (error) {
    await request(
      "POST",
      `/api/query-runs/${run.id}/cancel`,
      {},
      AbortSignal.timeout(10_000),
    ).catch(() => {}); // The instance may have already stopped.
    throw error;
  }
  assert.equal(run.status, "completed", `${engine} count query ${run.status}`);
  const result = await request(
    "GET",
    `/api/result-sets/${run.resultSetId}/rows?limit=1`,
  );
  const count = Number(result.rows[0]?.[0]);
  assert.equal(count, expected, `Unexpected count in ${table}`);
  return `${table} = ${count}`;
}

async function checkJupyter(request) {
  const profiles = await request("GET", "/api/jupyter/profiles");
  const profile = profiles.find(
    (item) => item.sshHost === "miracle-stand-local",
  );
  assert(profile, "Missing stand Jupyter profile");
  // Wait for the ID even if interrupted during connect, so we can release our own tunnel.
  const connection = await request(
    "POST",
    `/api/jupyter/profiles/${profile.id}/connect`,
    {},
    AbortSignal.timeout(30_000),
  );
  const base = `/api/jupyter/connections/${connection.id}`;
  try {
    assert(
      connection.kernels.some((kernel) => kernel.name === "python3"),
      "Jupyter is missing its Python 3 kernel",
    );
    const notebook = await request(
      "GET",
      base + "/contents?path=notebooks%2Fapartments.ipynb&content=0",
    );
    assert.equal(notebook.type, "notebook");
    // A kernel path supplies its working directory. This unique root-level name
    // reserves only our scratch execution and creates no notebook on disk.
    const kernel = await request(
      "POST",
      base + "/kernels",
      { name: "python3", path: `stand-check-${connection.id}.ipynb` },
      AbortSignal.timeout(30_000),
    );
    const kernelUrl = `${base}/kernels/${kernel.id}`;
    try {
      const code = [
        "import sqlite3",
        "from contextlib import closing",
        "with closing(sqlite3.connect('file:data/apartments.sqlite?mode=ro', uri=True)) as db:",
        "    print(db.execute('SELECT count(*) FROM apartments').fetchone()[0])",
      ].join("\n");
      const result = await request("POST", kernelUrl + "/execute", { code });
      assert.equal(
        result.status,
        "ok",
        "Jupyter could not read the fixture SQLite database",
      );
      const stdout = result.outputs
        .filter(
          (output) =>
            output.output_type === "stream" && output.name === "stdout",
        )
        .map((output) => output.text)
        .join("")
        .trim();
      assert.equal(
        stdout,
        "4800",
        "Unexpected apartment count from the Python kernel",
      );
      return stdout;
    } finally {
      await request(
        "DELETE",
        kernelUrl,
        undefined,
        AbortSignal.timeout(15_000),
      );
    }
  } finally {
    await request("DELETE", base, undefined, AbortSignal.timeout(10_000));
  }
}

let report;
try {
  const instance = await verifyLaunch();
  const request = await apiSession(instance.origin);
  const connections = await request("GET", "/api/connections");
  const clickhouse = await countRows(
    request,
    connections,
    "clickhouse",
    "ClickHouse · demo",
    "demo.sales",
    120,
  );
  const trino = await countRows(
    request,
    connections,
    "trino",
    "Trino · TPC-H",
    "tpch.tiny.orders",
    15000,
  );
  const apartments = await checkJupyter(request);
  assert.equal(
    (await status()).id,
    instance.id,
    "Stand changed during the API check",
  );
  report = `Checked one stand: ${clickhouse}, ${trino}, Jupyter python3 SQLite apartments = ${apartments}, apartments.ipynb`;
} catch (error) {
  console.error(signal.aborted ? signal.reason.message : error.message);
  process.exitCode = 1;
} finally {
  for (const { child } of children) {
    if (child.connected) child.disconnect();
  }
  const codes = await Promise.all(children.map(({ done }) => done));
  if (codes.some((code) => code !== 0)) process.exitCode = 1;
}
if (!process.exitCode) console.log(report);
