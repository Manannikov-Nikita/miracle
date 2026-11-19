import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// The watcher owns the instance. Its restarted API children inherit the same
// identity, while starting another watcher always creates a separate instance.
process.env.MIRACLE_INSTANCE_ID = randomUUID();
const cli = fileURLToPath(import.meta.resolve("tsx/cli"));
process.argv.splice(1, 1, cli, "watch", "src/server/index.ts");
await import("tsx/cli");
