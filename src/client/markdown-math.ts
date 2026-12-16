import katex, { type KatexOptions } from "katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified, type PluggableList, type Plugin } from "unified";
import { visit, SKIP } from "unist-util-visit";
import { fromHtmlIsomorphic } from "hast-util-from-html-isomorphic";
import type { Root as MarkdownRoot } from "mdast";
import type { ElementContent, Root as HtmlRoot } from "hast";
import { highlightMarkdownCode, markdownHighlightLimits } from "./markdown-code-highlight";
import { markdownBodySource } from "../shared/markdown-frontmatter";

const mathOptions: KatexOptions = {
  trust: false,
  throwOnError: false,
  strict: "ignore",
  maxExpand: 1000,
  maxSize: 20,
  output: "htmlAndMathml",
};

/** Only KaTeX's generated, untrusted-input-safe HTML may enter a math widget. */
export function renderMath(source: string, display: boolean): string {
  try {
    return katex.renderToString(source, {
      ...mathOptions,
      displayMode: display,
    });
  } catch {
    const escaped = source.replace(
      /[&<>"']/g,
      (char) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[char]!,
    );
    return `<span class="katex-error">${escaped}</span>`;
  }
}

// Treat paired double dollars as display math even when written on one line.
const remarkDisplayMath: Plugin<[], MarkdownRoot> = () => (tree, file) => {
  const source = String(file);
  visit(tree, "inlineMath", (node) => {
    const from = node.position?.start.offset;
    if (from !== undefined && source.slice(from, from + 2) === "$$") {
      node.data = {
        ...node.data,
        hProperties: { className: ["math-display"] },
      };
    }
  });
};

/** Render only remark-math nodes; fenced `math` code remains ordinary code. */
const rehypeMath: Plugin<[], HtmlRoot> = () => (tree) => {
  visit(tree, "element", (node, index, parent) => {
    const classes = node.properties.className;
    if (!Array.isArray(classes) || !parent || index === undefined) return;
    const display = classes.includes("math-display");
    if (!display && !classes.includes("math-inline")) return;
    const source = node.children
      .map((child) => (child.type === "text" ? child.value : ""))
      .join("");
    const rendered = fromHtmlIsomorphic(renderMath(source, display), {
      fragment: true,
    });
    // remark-math's block is <pre><code>; remove the code wrapper, too.
    node.tagName = "span";
    node.properties = {};
    node.children = rendered.children.filter(
      (child) => child.type !== "doctype",
    );
    if (parent.type === "element" && parent.tagName === "pre")
      parent.tagName = "div";
    return SKIP;
  });
};

// GFM rows are single source lines. Recognize only a bare break tag in a
// cell, leaving arbitrary HTML, escaped text and inline code untouched.
const remarkTableBreaks: Plugin<[], MarkdownRoot> = () => (tree) => {
  visit(tree, "tableCell", (cell) => {
    visit(cell, "html", (node, index, parent) => {
      if (parent && index !== undefined && /^<br\s*\/?>$/i.test(node.value))
        parent.children[index] = { type: "break", position: node.position };
    });
  });
};

export const markdownRemarkPlugins: PluggableList = [
  remarkGfm,
  remarkTableBreaks,
  remarkMath,
  remarkDisplayMath,
];
const rehypeFencedCode: Plugin<[], HtmlRoot> = () => (tree, file) => {
  const source = String(file);
  let remainingCharacters: number = markdownHighlightLimits.documentCharacters;
  let remainingTokens: number = markdownHighlightLimits.documentTokens;
  visit(tree, "element", (node, _index, parent) => {
    if (
      node.tagName !== "code" ||
      parent?.type !== "element" ||
      parent.tagName !== "pre"
    )
      return;
    const start = node.position?.start.offset;
    if (
      start === undefined ||
      !/^ {0,3}(?:`{3}|~{3})/.test(source.slice(start, start + 6))
    )
      return;
    const [text] = node.children;
    if (node.children.length !== 1 || text.type !== "text") return;
    if (
      text.value.length > markdownHighlightLimits.blockCharacters ||
      text.value.length > remainingCharacters ||
      !remainingTokens
    )
      return;
    remainingCharacters -= text.value.length;
    const classes = node.properties.className;
    const language =
      Array.isArray(classes) &&
      classes.find(
        (name) => typeof name === "string" && name.startsWith("language-"),
      );
    const tokens = highlightMarkdownCode(
      typeof language === "string" ? language.slice("language-".length) : "",
      text.value,
    );
    if (!tokens.length || tokens.length > remainingTokens) return;
    remainingTokens -= tokens.length;
    const children: ElementContent[] = [];
    let offset = 0;
    for (const { from, to, className } of tokens) {
      if (from > offset)
        children.push({ type: "text", value: text.value.slice(offset, from) });
      children.push({
        type: "element",
        tagName: "span",
        properties: { className: [className] },
        children: [{ type: "text", value: text.value.slice(from, to) }],
      });
      offset = to;
    }
    if (offset < text.value.length)
      children.push({ type: "text", value: text.value.slice(offset) });
    node.children = children;
    return SKIP;
  });
};
export const markdownRehypePlugins: PluggableList = [
  rehypeMath,
  rehypeFencedCode,
];

const mathParser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
export type MarkdownMathRange = {
  from: number;
  to: number;
  text: string;
  display: boolean;
};

/** Use the same Markdown grammar as rendered views, preserving exact offsets. */
export function markdownMathRanges(source: string): MarkdownMathRange[] {
  if (!source.includes("$")) return [];
  const ranges: MarkdownMathRange[] = [];
  visit(mathParser.parse(markdownBodySource(source)), (node) => {
    // Tables are a single live-preview widget and render their own formulas.
    if (node.type === "table") return SKIP;
    if (node.type !== "math" && node.type !== "inlineMath") return;
    const from = node.position?.start.offset,
      to = node.position?.end.offset;
    if (from === undefined || to === undefined) return;
    ranges.push({
      from,
      to,
      text: node.value,
      display: source.slice(from, from + 2) === "$$",
    });
  });
  return ranges;
}
