import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { LOCAL_DUCKDB_ID } from "../../../src/shared/local-duckdb.ts";
import { BOARD_NODE_LIMIT } from "../../../src/shared/board-limits.ts";
import { makeSample, seedBoards } from "./fixture.mjs";
import { strata } from "./reference.mjs";

export async function query(api, sql) {
  let run = await api("query-runs", { connectionId: LOCAL_DUCKDB_ID, sql, mutationId: randomUUID() });
  const until = Date.now() + 60_000;
  while (run.status === "running" && Date.now() < until) {
    await delay(50);
    run = await api("query-runs/" + run.id);
  }
  if (run.status !== "completed" || !run.resultSetId)
    throw Error("DuckDB " + run.status + " " + (run.error ?? ""));
  return { ...(await api("result-sets/" + run.resultSetId + "/rows?offset=0&limit=100")), run };
}

// Exercise the same project-local DuckDB reader and result API as the agent.
// Do this only in offline calibration so no test solution appears in live history.
export async function validateSample(api) {
  const { rows } = await query(
    api,
    `WITH converted AS (
    SELECT a.user_id FROM main.assignments a JOIN main.events e USING(user_id)
    WHERE e.event_type = 'purchase' AND e.status = 'paid'
      AND e.event_at >= a.assigned_at AND e.event_at < a.assigned_at + INTERVAL '7 days'
    GROUP BY a.user_id
  )
  SELECT a.arm, a.platform, count(*) AS users, count(c.user_id) AS converted
  FROM main.assignments a LEFT JOIN converted c USING(user_id)
  WHERE a.experiment='E24' AND a.eligible
  GROUP BY a.arm, a.platform ORDER BY a.arm, a.platform DESC`,
  );
  assert.deepEqual(
    rows.map(([arm, platform, n, k]) => [arm, platform, +n, +k]),
    strata,
  );
  return rows.length;
}

// Check the real mutation route, including atomicity. A failed batch must
// neither change a node nor consume a revision on a full document.
export async function checkCapacity({ api, board, archive }) {
  const full = [...board.document.nodes, ...archive.document.nodes];
  assert.equal(full.length, BOARD_NODE_LIMIT);
  const path = "boards/" + board.id;
  const patch = (baseRevision, operations) =>
    api(
      path,
      {
        mutationId: randomUUID(),
        baseRevision,
        operations,
      },
      "PATCH",
    );
  await patch(
    board.revision,
    archive.document.nodes.map((node) => ({ type: "add_node", node })),
  );
  const before = await api(path);
  assert.equal(before.document.nodes.length, BOARD_NODE_LIMIT);
  const first = before.document.nodes[0];
  await assert.rejects(
    patch(before.revision, [
      { type: "update_node", id: first.id, patch: { data: { title: "Capacity test" } } },
      { type: "add_node", node: { ...first, id: "overflow" } },
    ]),
    (error) => error.message.includes("400") && error.message.includes(String(BOARD_NODE_LIMIT)),
  );
  const after = await api(path);
  assert.equal(after.revision, before.revision);
  assert.deepEqual(after.document, before.document);
  return { maxNodes: BOARD_NODE_LIMIT, atomicRejection: true };
}

// Use a different installation, project, cookie jar and server per trial.
// app.inject runs the real HTTP routes. No network listener in offline mode.
export async function withExperiment(setup, work, task = "full") {
  const home = await mkdtemp(join(tmpdir(), "miracle-e24-"));
  const projectRoot = join(home, "analysis");
  const prior = process.env.MIRACLE_INSTALL_ROOT;
  process.env.MIRACLE_INSTALL_ROOT = join(home, "install");
  let app,
    dispose,
    origin = "http://127.0.0.1:3001";
  try {
    await mkdir(projectRoot);
    const sample = await makeSample(projectRoot, task === "visual");
    const { buildApp } = await import("../../../src/server/app.ts");
    app = await buildApp({
      projectRoot,
      dataDir: join(projectRoot, ".miracle"),
      serveStatic: false,
      appOrigin: origin,
      runtimeOrigin: () => origin,
    });
    if (setup) {
      const session = await setup(app, home);
      origin = session.origin;
      dispose = session.close;
    }
    const headers = { origin, host: new URL(origin).host };
    const response = await app.inject({ url: "/api/session", headers });
    assert.equal(response.statusCode, 200);
    const info = response.json();
    Object.assign(headers, {
      cookie: String(response.headers["set-cookie"]).split(";")[0],
      "x-csrf-token": info.csrfToken,
      "x-miracle-workspace": info.workspaceId,
      "x-miracle-instance": info.instanceId,
    });
    async function api(path, payload, method = payload === undefined ? "GET" : "POST") {
      const res = await app.inject({ url: "/api/" + path, headers, method, payload });
      if (res.statusCode >= 300) throw Error(path + " " + res.statusCode + " " + res.body.slice(0, 250));
      return res.statusCode === 204 ? undefined : res.json();
    }
    const data = await seedBoards(api);
    return await work({ ...data, api, sample, origin, home });
  } finally {
    try {
      await dispose?.();
      await app?.close();
    } finally {
      if (prior === undefined) delete process.env.MIRACLE_INSTALL_ROOT;
      else process.env.MIRACLE_INSTALL_ROOT = prior;
      await rm(home, { recursive: true, force: true });
    }
  }
}
