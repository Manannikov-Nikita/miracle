declare module "*scripts/landing-changelog.mjs" {
  export function injectChangelog(html: string, root?: string): Promise<string>;
}
