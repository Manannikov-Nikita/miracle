import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import type { PluginBuild } from "esbuild";
import { fileURLToPath } from "node:url";

// Monaco imports a vendored DOMPurify by relative path, including during dev prebundling.
const monacoSanitizerImport = /^\.\/dompurify\/dompurify\.js$/;
const sanitizerModule = fileURLToPath(import.meta.resolve("dompurify"));
// Preserve the browser's Host so the API can validate the configured app origin.
const apiProxy = { target: "http://127.0.0.1:3001", changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [{ find: monacoSanitizerImport, replacement: sanitizerModule }],
  },
  optimizeDeps: {
    esbuildOptions: {
      plugins: [{
        name: "monaco-dompurify",
        setup(build: PluginBuild) {
          build.onResolve({ filter: monacoSanitizerImport }, () => ({ path: sanitizerModule }));
        },
      }],
    },
  },
  build: { outDir: "dist/client" },
  server: {
    proxy: {
      "/api": { ...apiProxy, ws: true },
      "/agent": apiProxy,
    },
  },
  test: {
    // Let jsdom provide isolated storage. Node 25+ otherwise shadows it with
    // a process-wide localStorage that has no backing file in test workers.
    execArgv: ["--no-experimental-webstorage"],
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    testTimeout: 15000,
  },
} as any);
