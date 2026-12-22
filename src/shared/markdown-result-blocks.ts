import { parseInlineWidget } from "./inline-widget.js";
import { parser, GFM } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";
import { markdownBodySource } from "./markdown-frontmatter.js";
import { parseMarkdownResult } from "./markdown-result.js";

export const markdownParser = parser.configure(GFM);
export const parseMarkdownPreview = (source: string) =>
  markdownParser.parse(markdownBodySource(source));

/** The live preview and disk retention must agree on exactly which fences are results. */
export function resultAtMarkdownNode(source: string, node: SyntaxNode) {
  if (
    node.name !== "FencedCode" ||
    node.parent?.name !== "Document" ||
    (node.from > 0 && source[node.from - 1] !== "\n") ||
    !source.startsWith("```miracle-result", node.from)
  )
    return;
  return parseMarkdownResult(source.slice(node.from, node.to));
}

export function widgetAtMarkdownNode(source: string, node: SyntaxNode) {
  if (node.name !== "FencedCode" || node.parent?.name !== "Document") return;
  if (source.startsWith("```miracle-widget", node.from))
    return parseInlineWidget(source.slice(node.from, node.to));
  return resultAtMarkdownNode(source, node);
}

export function* markdownWidgets(source: string) {
  for (
    let node = parseMarkdownPreview(source).topNode.firstChild;
    node;
    node = node.nextSibling
  ) {
    const widget = widgetAtMarkdownNode(source, node);
    if (widget) yield widget;
  }
}

export function markdownResultIds(source: string) {
  const ids = new Set<string>();
  if (!source.includes("```miracle-result")) return ids;
  for (
    let node = parseMarkdownPreview(source).topNode.firstChild;
    node;
    node = node.nextSibling
  ) {
    const block = resultAtMarkdownNode(source, node);
    if (block) ids.add(block.resultSetId);
  }
  return ids;
}
