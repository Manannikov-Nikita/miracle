import { resolve } from "node:path";
import { buildApp } from "./app.js";
import { resolveDataDir, resolvePort } from "./config.js";
import { devInstanceRegistration } from "./runtime-instances.js";

const projectRoot = resolve(process.env.MIRACLE_PROJECT_ROOT || process.cwd());
const dataDir = resolveDataDir(process.env, projectRoot);
const controlToken = process.env.MIRACLE_CONTROL_TOKEN;
const dev = controlToken ? undefined : devInstanceRegistration();
const devOrigin = !controlToken && process.env.APP_ORIGIN;
let runtimeOrigin = `http://127.0.0.1:${process.env.MIRACLE_RUNTIME_PORT || resolvePort()}`;
const app = await buildApp({
  runtimeOrigin: devOrigin ? undefined : () => runtimeOrigin,
  projectRoot,
  dataDir,
  instanceId: process.env.MIRACLE_INSTANCE_ID,
  logger: true,
  instanceProbeKey: controlToken || dev?.key,
  controlToken,
  onShutdown: () => {
    process.exitCode = 0;
  },
});
if (dev) app.addHook("onClose", dev.close);
try {
  runtimeOrigin = await app.listen({
    port: process.env.MIRACLE_RUNTIME_PORT === "0" ? 0 : resolvePort(),
    host: "127.0.0.1",
  });
  const port = Number(new URL(runtimeOrigin).port || 80);
  await dev?.publish({
    projectRoot,
    dataDir,
    port,
    url: new URL(devOrigin || runtimeOrigin).origin,
  });
  process.send?.({
    type: "miracle-ready",
    port,
    instanceId: process.env.MIRACLE_INSTANCE_ID,
  });
} catch (error) {
  await app.close();
  throw error;
}
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void app.close().catch(() => {
      process.exitCode = 1;
    });
  });
