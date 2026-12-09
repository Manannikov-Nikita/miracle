import { createLowlight } from "lowlight";
import bash from "highlight.js/lib/languages/bash";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import python from "highlight.js/lib/languages/python";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import type { RootContent } from "hast";
import "./markdown-code-highlight.css";

const grammar = createLowlight({
  bash,
  javascript,
  json,
  python,
  sql,
  typescript,
});
grammar.registerAlias("sql", [
  "clickhouse",
  "duckdb",
  "postgres",
  "postgresql",
  "trino",
]);
grammar.registerAlias("bash", ["shell"]);
grammar.registerAlias("python", ["python3"]);
// Limit synchronous grammar work and the number of DOM nodes per Markdown view.
export const markdownHighlightLimits = {
  blockCharacters: 32768,
  blockTokens: 2048,
  documentCharacters: 131072,
  documentTokens: 8192,
} as const;

export type MarkdownCodeToken = { from: number; to: number; className: string };

// A bare fence can also contain prose or output. Only infer a language from
// syntax characteristic of that language; an explicit unknown label wins.
function inferLanguage(source: string) {
  const start = source.slice(0, 2048).trimStart();
  if (/^import\s+[\w.]+(?:\s+as\s+\w+)?\s*$|^print\s*\(/m.test(start))
    return "python";
  if (/^select\s+\d+(?:\.\d+)?\s*;?\s*$/im.test(start)) return "sql";
  if (
    /^(?:async\s+)?def\s+\w+\s*\([^)]*\)\s*(?:->[^:\n]+)?\s*:|^from\s+[\w.]+\s+import\s+\w+/m.test(
      start,
    )
  )
    return "python";
  if (
    /^select\s+(?:distinct\s+)?(?:\*|[\w.]+(?:\s*\([^;]*?\))?)(?:\s*,\s*[\w.]+)*\s+from\s+[\w"]|^with\s+\w+\s+as\s*\(/im.test(
      start,
    )
  )
    return "sql";
  if (
    /^(?:export\s+)?(?:interface\s+\w+\s*\{|type\s+\w+\s*=|(?:const|let)\s+\w+\s*:\s*\w+)/m.test(
      start,
    )
  )
    return "typescript";
  if (
    /^(?:export\s+)?(?:(?:const|let|var)\s+\w+\s*=|(?:async\s+)?function\s+\w+\s*\()/m.test(
      start,
    )
  )
    return "javascript";
  if (/^[{[]\s*(?:\{\s*)?"(?:[^"\\]|\\.)+"\s*:/.test(start)) return "json";
  if (
    /^#![^\n]*\b(?:bash|sh|zsh)\b|^(?:if|while)\s+\[.+?\]\s*;\s*(?:then|do)\b/m.test(
      start,
    )
  )
    return "bash";
  return "";
}

export function highlightMarkdownCode(
  info: string,
  source: string,
): MarkdownCodeToken[] {
  if (source.length > markdownHighlightLimits.blockCharacters) return [];
  const language =
    info.trim().split(/\s+/, 1)[0].toLowerCase() || inferLanguage(source);
  if (!language || !grammar.registered(language)) return [];
  const tree = grammar.highlight(language, source, { prefix: "md-code-" });
  const result: MarkdownCodeToken[] = [];
  let offset = 0;
  function collect(nodes: readonly RootContent[], inherited = "") {
    for (const node of nodes) {
      if (node.type === "element") {
        const classes = node.properties.className;
        const token =
          Array.isArray(classes) &&
          classes.find(
            (name) => typeof name === "string" && name.startsWith("md-code-"),
          );
        collect(node.children, typeof token === "string" ? token : inherited);
      } else if (node.type === "text") {
        const from = offset;
        offset += node.value.length;
        if (!inherited || from === offset) continue;
        const previous = result.at(-1);
        if (previous?.to === from && previous.className === inherited)
          previous.to = offset;
        else result.push({ from, to: offset, className: inherited });
      }
    }
  }
  collect(tree.children);
  return result.length <= markdownHighlightLimits.blockTokens ? result : [];
}
