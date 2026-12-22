// Loaded only for export. The same Vite URLs as the application's CSS form an
// allowlist, including hashed production names and small inlined WOFF2 files.
// A family name alone is not evidence that a font may be redistributed.
const files = import.meta.glob<string>(
  [
    "/node_modules/@fontsource-variable/{inter,roboto-condensed,caveat,onest}/files/*-wght-normal.woff2",
    "/node_modules/@fontsource-variable/{inter,roboto-condensed}/files/*-wght-italic.woff2",
    "/node_modules/@fontsource/{pt-sans,jetbrains-mono,roboto-mono}/files/*-{400-normal,400-italic,700-normal}.woff2",
    "/node_modules/@fontsource/pt-sans/files/*-700-italic.woff2",
    "/node_modules/@fontsource/fira-code/files/*-{400,700}-normal.woff2",
    "/node_modules/@fontsource/{marck-script,press-start-2p,rubik-pixels}/files/*-400-normal.woff2",
    "/node_modules/katex/dist/fonts/*.woff2",
  ],
  { eager: true, exhaustive: true, import: "default", query: "?url" },
);
const licenses = import.meta.glob<string>(
  [
    "/node_modules/@fontsource-variable/*/LICENSE",
    "/node_modules/@fontsource/*/LICENSE",
    "/node_modules/katex/LICENSE",
  ],
  { eager: true, exhaustive: true, import: "default", query: "?raw" },
);

export function presentationFontFiles(base: string) {
  const allowed = new Map<string, string>();
  for (const [path, url] of Object.entries(files)) {
    const root = path.split(/\/(?:files|dist)\//)[0];
    const license = licenses[root + "/LICENSE"];
    if (license) allowed.set(new URL(url, base).href, license);
  }
  return allowed;
}
