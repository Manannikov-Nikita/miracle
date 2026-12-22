import { afterEach, expect, it, vi } from "vitest";
import { batchRemainingMs } from "../src/client/query-timing";
import type { QueryRun } from "../src/shared/types";

const previous: QueryRun = {
  id: "run",
  startedAt: "2026-01-01T10:00:00Z",
  status: "running",
  source: { connectionId: "db", sql: "select {{date}}" },
  batch: {
    total: 3,
    completed: 0,
    succeeded: 0,
    failed: 0,
    attempt: 1,
    currentDate: "2026-01-01",
    items: [{ date: "2026-01-01", status: "running", attempts: 1 }],
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("polls compact progress and reloads the full date list on pause", async () => {
  const { openLocalSession, readEditorRun } = await import("../src/client/api");
  const calls: string[] = [];
  let paused = false;
  const current = { date: "2026-01-02", status: "running", attempts: 1 };
  vi.stubGlobal("fetch", async (path: string) => {
    calls.push(path);
    if (path === "/api/session")
      return Response.json({
        workspaceId: "demo",
        csrfToken: "test",
        queryRunSummary: true,
      });
    if (path.endsWith("?summary=1"))
      return Response.json({
        id: previous.id,
        startedAt: previous.startedAt,
        status: paused ? "paused" : "running",
        batch: {
          total: 3,
          completed: 1,
          succeeded: 1,
          failed: 0,
          attempt: 1,
          currentDate: current.date,
          item: current,
          averageElapsedMs: 1_000,
        },
      });
    return Response.json({
      ...previous,
      status: paused ? "paused" : "running",
    });
  });
  await openLocalSession();
  const { signal } = new AbortController();
  const initial = await readEditorRun("run", undefined, signal);
  const progress = await readEditorRun("run", initial, signal);
  expect(progress.source).toBe(initial.source);
  expect(progress.batch?.items).toEqual([current]);
  expect(batchRemainingMs(progress, Date.now())).toBe(2_000);
  paused = true;
  expect((await readEditorRun("run", progress, signal)).batch).toEqual(
    previous.batch,
  );
  expect(calls).toEqual([
    "/api/session",
    "/api/query-runs/run",
    "/api/query-runs/run?summary=1",
    "/api/query-runs/run?summary=1",
    "/api/query-runs/run",
  ]);
});

it("keeps polling the full run when the server does not advertise summaries", async () => {
  const { readEditorRun } = await import("../src/client/api");
  const fetch = vi.fn(async () => Response.json(previous));
  vi.stubGlobal("fetch", fetch);
  await readEditorRun("run", previous, new AbortController().signal);
  expect(fetch).toHaveBeenCalledWith("/api/query-runs/run", expect.anything());
});
