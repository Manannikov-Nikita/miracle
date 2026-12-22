/** Counters only: a sample contains no SQL, paths, prompts or row contents. */
export interface ResourceUsage {
  uptimeMs: number;
  cpuMicros: number;
  busyMs: number;
  rss: number;
  heapUsed: number;
  external: number;
  activeRuns: number;
  activeTurns: number;
  tables: { active: number; queued: number };
  memory?: { pressure: boolean; budget: number; reserved: number; queued: number };
  results: { count: number; bytes: number };
}
