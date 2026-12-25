import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { injectChangelog } from "../scripts/landing-changelog.mjs";

export default defineConfig({
  // Keep the static build portable between /miracle/ on Pages and a domain root.
  base: "./",
  plugins: [
    react(),
    {
      name: "miracle-release-notes",
      transformIndexHtml(html) {
        return injectChangelog(html);
      },
      configureServer(server) {
        const notes = fileURLToPath(
          new URL("../.github/release-notes/", import.meta.url),
        );
        const manifest = fileURLToPath(
          new URL("../package.json", import.meta.url),
        );
        server.watcher.add([notes, manifest]);
        server.watcher.on("all", (_, path) => {
          if (
            path === manifest ||
            (path.startsWith(notes) && path.endsWith(".md"))
          ) {
            server.ws.send({ type: "full-reload" });
          }
        });
      },
    },
  ],
  publicDir: "../public",
  server: {
    fs: {
      allow: [
        ".",
        "../src/client",
        "../src/shared",
        "../public",
        "../docs/assets/screenshots",
        "../examples/boards",
        "../node_modules",
      ].map((path) => fileURLToPath(new URL(path, import.meta.url))),
    },
  },
});
