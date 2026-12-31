// Run from the repository root with Node 24. No project or database is required.
import { build, preview } from "vite";

const outDir = ".local/board-benchmark";
await build({
  build: { outDir, rollupOptions: { input: "scripts/benchmark-board/index.html" } },
  logLevel: "warn",
});
const server = await preview({
  configFile: false, build: { outDir },
  plugins: [{
    name: "benchmark-table-fixture",
    configurePreviewServer({ middlewares }) {
      // Return the generated rows as-is, isolating rendering from database latency.
      middlewares.use("/api/visual-table/evaluate", async (req, res) => {
        try {
          let body = "";
          for await (const chunk of req.setEncoding("utf8")) {
            body += chunk;
            if (body.length > 65536) throw new Error();
          }
          const { table: { columns, rows }, limit, offset } = JSON.parse(body);
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ columns, rows, summaries: {}, sourceRowCount: rows.length,
            totalRowCount: rows.length, offset, limit, sql: "", parameters: [], elapsedMs: 0 }));
        } catch {
          res.writeHead(400).end();
        }
      });
    },
  }],
  preview: { host: "127.0.0.1", port: Number(process.env.BOARD_BENCH_PORT || 5290), strictPort: true },
});
console.log(server.resolvedUrls.local[0] + "scripts/benchmark-board/?count=400");
