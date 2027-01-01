// node --import tsx scripts/benchmark-board-app.mjs
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import fastifyStatic from "@fastify/static";
import { build } from "vite";
import { benchmarkBoard, localBoard } from "./benchmark-board/fixtures.ts";
import { gestureViewport } from "./benchmark-board/gestures.ts";
import { diagramBoard } from "./benchmark-board/diagram.ts";
import { stressBoard, stressNames } from "./benchmark-board/stress-fixtures.ts";
import { analyticsWorkload } from "./benchmark-board/analytics-fixture.ts";

const host = "127.0.0.1";
const gestures = process.env.BOARD_BENCH_GESTURES === "1";
const stress = process.env.BOARD_BENCH_STRESS === "1";
const local = process.env.BOARD_BENCH_LOCAL === "1";
const port = Number(process.env.BOARD_BENCH_PORT ?? 5292);
const origin = `http://${host}:${port}`;
const dir = resolve(".local/board-app-benchmark");
await mkdir(dir, { recursive: true });
const home = await mkdtemp(join(dir, "run-"));
const outDir = join(home, "client");
const projectRoot = join(home, "project");
await mkdir(join(projectRoot, "boards"), { recursive: true });
process.env.MIRACLE_INSTALL_ROOT = join(home, "install");
process.env.GIT_CEILING_DIRECTORIES = home;

// No benchmark hooks are compiled into the shipping client.
await build({
  logLevel: "warn",
  build: { outDir },
  plugins: [{
    name: "measure-board-workspace",
    enforce: "pre",
    transform(source, id) {
      if (!id.endsWith("/src/client/board/BoardFlow.tsx")) return;
      const hook = "props.onInit?.(instance);";
      if (!source.includes(hook)) throw new Error("Missing BoardFlow onInit");
      const harness = stress ? "stress" : gestures ? "gestures" : local ? "local-drag" : "application";
      return `import { instrumentBoard } from "/scripts/benchmark-board/${harness}.ts";\n` +
        source.replace(hook, hook + "\nif (host.current) instrumentBoard(host.current, instance, gestureScope, props.nodes?.length, props.nodes);");
    },
  }],
});
const { buildApp } = await import("../src/server/app.ts");
const app = await buildApp({ projectRoot, dataDir: join(projectRoot, ".miracle"), appOrigin: origin, serveStatic: false });
await app.register(fastifyStatic, { root: outDir });
// Only the isolated stress server exposes this endpoint. Reports live next
// to the build, outside both the synthetic project and the static directory.
let workload;
if (stress) {
  let serial = 0;
  app.post("/api/board-benchmark", { bodyLimit: 65536 }, async (req, reply) => {
    const report = req.body;
    if (typeof report?.kind !== "string" || !Object.hasOwn(stressNames, report.kind) || !Array.isArray(report.results))
      return reply.code(400).send({ error: "Некорректный отчёт" });
    if (report.kind === "analytics") report.workload = workload;
    const file = join(home, report.kind + "-" + ++serial + ".json");
    await writeFile(file, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
    console.log("Report", file);
    return { file: relative(process.cwd(), file) };
  });
}
const boards = new Map();
// After sending a save or load, compare the whole document with the file.
// Never log the body or touch projects outside this run's private folder.
app.addHook("onSend", async (req, reply, payload) => {
  const match = /^\/api\/boards\/([\w-]+)$/.exec(req.url);
  const entry = match && boards.get(match[1]);
  if (entry && typeof payload === "string" && reply.statusCode === 200) {
    setImmediate(async () => {
      try {
        const { document, revision } = JSON.parse(payload);
        const file = JSON.parse(await readFile(entry.file, "utf8"));
        const valid = isDeepStrictEqual(document, file) &&
          document.nodes.length === entry.count && document.edges.length === entry.saved.edges.length &&
          (req.method === "PATCH" ? revision > entry.revision && !isDeepStrictEqual(entry.saved, document)
            : revision === entry.revision && isDeepStrictEqual(entry.saved, document));
        if (req.method === "PATCH" && valid) {
          entry.saved = document;
          entry.revision = revision;
        }
        console.log(req.method, entry.count, "revision", revision, valid ? "verified" : "MISMATCH");
      } catch (error) {
        console.error("Verification failed", error.message);
      }
    });
  }
  return payload;
});
const headers = { host: new URL(origin).host, origin };
const session = await app.inject({ url: "/api/session", headers });
headers.cookie = String(session.headers["set-cookie"]).split(";")[0];
headers["x-csrf-token"] = session.json().csrfToken;
const cases = stress ? Object.keys(stressNames) : gestures ? [1000, 26, 418, 481, 134] : [local ? 40 : 400, 1000];
for (const fixture of cases) {
  const count = stress ? 1000 : fixture;
  let name, document;
  if (stress) {
    name = stressNames[fixture];
    document = stressBoard(fixture);
  } else if (gestures) {
    name = ({ 418: "Панорама", 26: "Карта", 481: "Схема", 134: "Секции", 1000: "Масштаб" })[count];
    const viewport = gestureViewport(count);
    if (count === 1000) document = benchmarkBoard(count, viewport.zoom);
    else if (count === 481) document = diagramBoard();
    else {
      const path = process.env[`BOARD_BENCH_${count}`];
      if (!path) continue;
      document = JSON.parse(await readFile(path, "utf8"));
      if (document.nodes?.length !== count) throw Error(`BOARD_BENCH_${count} requires ${count} blocks`);
      document.viewport = viewport;
    }
  } else {
    name = (local ? "Область " : "Масштаб ") + count;
    document = local ? localBoard(count) : benchmarkBoard(count, 0.15);
  }
  const response = await app.inject({ url: "/api/boards", method: "POST", headers, payload: { name, document } });
  if (response.statusCode !== 201) throw Error(response.body.slice(0, 1000));
  const created = response.json();
  if (fixture === "analytics") workload = analyticsWorkload(created.document);
  const file = join(projectRoot, "boards", name + ".board.json");
  if (!isDeepStrictEqual(created.document, JSON.parse(await readFile(file, "utf8"))))
    throw new Error("Board file differs from create response");
  boards.set(created.id, { count, file, saved: created.document, revision: created.revision });
  console.log("Created", name, Buffer.byteLength(JSON.stringify(created.document)), "bytes");
}
await app.listen({ host, port });
console.log("Board benchmark", origin);
process.once("SIGINT", async () => { await app.close(); });
