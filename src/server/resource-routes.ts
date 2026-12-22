import type { FastifyInstance, FastifyRequest } from "fastify";
import { performance } from "node:perf_hooks";
import type { ResourceUsage } from "../shared/resource-usage.js";
import type { ProjectStore } from "./project-store.js";
import { tableLoad } from "./table-scheduler.js";
import { projectMemory } from "./memory-budget.js";

export function registerResourceRoutes(
  app: FastifyInstance,
  store: ProjectStore,
  need: (req: FastifyRequest) => void,
  activeRuns: () => number,
) {
  // All sampling is demand-driven. Keep the cumulative counters independent
  // of the number of open windows observing this process.
  app.get(
    "/api/settings/resources",
    async (req, reply): Promise<ResourceUsage> => {
      need(req);
      reply.header("Cache-Control", "no-store");
      const { rss, heapUsed, external } = process.memoryUsage();
      const { user, system } = process.cpuUsage();
      const { count, bytes } = store.db.query(
        "SELECT count(*) AS count, COALESCE(sum(byte_count),0) AS bytes FROM result_sets",
      ).rows[0];
      const { activeTurns } = store.db.query(
        "SELECT count(*) AS activeTurns FROM agent_turns WHERE status IN ('running','waiting')",
      ).rows[0];
      return {
        uptimeMs: performance.now(),
        cpuMicros: user + system,
        busyMs: performance.eventLoopUtilization().active,
        rss,
        heapUsed,
        external,
        activeRuns: activeRuns(),
        activeTurns,
        tables: tableLoad(),
        memory: projectMemory.snapshot(),
        results: { count, bytes },
      };
    },
  );
}
