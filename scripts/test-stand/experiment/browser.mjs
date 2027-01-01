import { createServer } from "vite";
import { createServer as temporarySocket } from "node:net";
import { once } from "node:events";
import { join } from "node:path";

// A one-page test stand. Only this Vite process uses a known window ID to
// pair CLI-initiated turns with a real Miracle page. Inspect, chart reports
// and all DOM measurements still go through the normal application code.
export async function serve(app, home, viewId) {
  const host = "127.0.0.1";
  const target = await app.listen({ host, port: 0 });
  if (!viewId) return { origin: target };
  const socket = temporarySocket().listen(0, host);
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  const proxy = { target, changeOrigin: false, ws: true };
  const cacheDir = join(home, "client-cache");
  const server = await createServer({
    root: process.cwd(),
    cacheDir,
    optimizeDeps: { entries: ["index.html"] },
    logLevel: "error",
    server: {
      host,
      port,
      strictPort: true,
      proxy: { "/api": proxy, "/agent": proxy },
      fs: {
        allow: [process.cwd(), cacheDir],
        deny: [
          ".env",
          ".env.*",
          "*.{crt,pem}",
          "**/.git/**",
          "**/.local/**",
          "**/.miracle/**",
          "**/.codegraph/**",
        ],
      },
      watch: { ignored: ["**/.local/**", "**/.codegraph/**"] },
    },
    plugins: [
      {
        name: "e24-pair-one-page",
        enforce: "pre",
        transform(code, id) {
          if (!id.endsWith("/src/client/agents/AgentWindowBridge.tsx")) return;
          const hook = "export const agentBrowserViewId = crypto.randomUUID();";
          if (!code.includes(hook)) throw Error("AgentWindowBridge changed");
          return code.replace(hook, "export const agentBrowserViewId = " + JSON.stringify(viewId) + ";");
        },
      },
    ],
  });
  await server.listen();
  return { origin: "http://" + host + ":" + port, close: () => server.close() };
}
