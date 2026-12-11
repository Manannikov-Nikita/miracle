import { createRequire } from "node:module";
import { build } from "vite";
import { expect, it } from "vitest";

it("bundles the installed DOMPurify for Monaco's HTML sanitizer", async () => {
  const require = createRequire(import.meta.url);
  const modules = new Set<string>();
  await build({
    logLevel: "silent",
    plugins: [{
      name: "inspect-sanitizer-bundle",
      generateBundle() {
        for (const id of this.getModuleIds()) modules.add(id);
      },
    }],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: require.resolve("monaco-editor/base/browser/domSanitize.js"),
        formats: ["es"],
      },
    },
  });
  const paths = [...modules].map((id) => id.replaceAll("\\", "/"));
  expect(paths.some((id) => id.includes("/node_modules/dompurify/dist/"))).toBe(true);
  expect(paths.some((id) => id.includes("/monaco-editor/esm/vs/base/browser/dompurify/"))).toBe(false);
});
