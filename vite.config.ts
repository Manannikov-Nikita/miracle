import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
// Preserve the browser's Host so the API can validate the configured app origin.
const apiProxy = { target: "http://127.0.0.1:3001", changeOrigin: false };

export default defineConfig({
  plugins: [react()],
  build: { outDir: "dist/client" },
  server: {
    proxy: {
      "/api": apiProxy,
      "/agent": apiProxy,
    },
  },
  test: {
    include: ["tests/**/*.test.ts", "src/**/*.test.ts"],
    testTimeout: 15000,
  },
} as any);
