import type { InlineWidget } from "../../shared/inline-widget";
import type { MarkdownResult } from "../../shared/markdown-result";
import { parseAgentObjectLink } from "../../shared/agent-object-link";
import {
  ChangeSet,
  EditorState,
  Text,
  type ChangeSpec,
} from "@codemirror/state";
import {
  parseMarkdownPreview,
  widgetAtMarkdownNode,
} from "../../shared/markdown-result-blocks";
export {
  markdownParser,
  parseMarkdownPreview,
} from "../../shared/markdown-result-blocks";
import type { SyntaxNode, Tree } from "@lezer/common";
import { defaultUrlTransform } from "react-markdown";
import { markdownMathRanges, type MarkdownMathRange } from "../markdown-math";
import type { MarkdownWikiLink } from "../markdown-wiki";
import { highlightMarkdownCode, markdownHighlightLimits } from "../markdown-code-highlight";
import {
  markdownFrontmatterEnd,
  markdownFrontmatterClosed,
} from "../../shared/markdown-frontmatter";

export const MAX_MARKDOWN_LENGTH = 200000;
export type PreviewPart = {
  kind:
    | "hide"
    | "mark"
    | "line"
    | "marker"
    | "link"
    | "result"
    | "table"
    | "rule"
    | "image"
    | "math";
  from: number;
  to: number;
  result?: MarkdownResult | InlineWidget;
  className?: string;
  text?: string;
  href?: string;
  objectLink?: string;
  wikiTarget?: string;
  display?: boolean;
  block?: boolean;
};

const mathCache = new WeakMap<Tree, MarkdownMathRange[]>();
const fenceCache = new WeakMap<Tree, Map<number, PreviewPart[]>>();

function fencedCodeMarks(source: string, node: SyntaxNode): PreviewPart[] {
  const info = node.getChild("CodeInfo");
  const segments = node.getChildren("CodeText");
  const code = segments
    .map((segment) => source.slice(segment.from, segment.to))
    .join("");
  const tokens = highlightMarkdownCode(
    info ? source.slice(info.from, info.to) : "",
    code,
  );
  const marks: PreviewPart[] = [];
  // A quoted or list-indented fence has gaps in the Markdown source. Highlight
  // its code as a whole, then map each token back around those prefixes.
  let start = 0;
  let index = 0;
  for (const segment of segments) {
    const end = start + segment.to - segment.from;
    while (index < tokens.length && tokens[index].from < end) {
      const token = tokens[index];
      marks.push({
        kind: "mark",
        from: segment.from + Math.max(0, token.from - start),
        to: segment.from + Math.min(end, token.to) - start,
        className: token.className,
      });
      if (token.to > end) break;
      index++;
    }
    start = end;
  }
  return marks;
}

/** A range ending exactly at the next line's start doesn't select that line. */
export function activeSourceLines(
  state: EditorState,
  focused: boolean,
): Set<number> {
  const lines = new Set<number>();
  if (focused && !state.readOnly) {
    for (const range of state.selection.ranges) {
      const first = state.doc.lineAt(range.from).number;
      const last = state.doc.lineAt(
        range.empty ? range.to : Math.max(range.from, range.to - 1),
      ).number;
      for (let line = first; line <= last; line++) lines.add(line);
    }
  }
  return lines;
}

/** All ranges refer to the original document, including its Markdown punctuation. */
export function planMarkdownPreview(
  source: string,
  active: Set<number>,
  tree: Tree = parseMarkdownPreview(source),
  allowResults = false,
  allowObjectLinks = false,
  wikiLinks: readonly MarkdownWikiLink[] = [],
  selections?: readonly { from: number; to: number }[],
): PreviewPart[] {
  const doc = Text.of(source.split("\n"));
  const parts: PreviewPart[] = [];
  let remainingCharacters: number = markdownHighlightLimits.documentCharacters;
  let remainingMarks: number = markdownHighlightLimits.documentTokens;
  let fences = fenceCache.get(tree);
  if (!fences) {
    fences = new Map<number, PreviewPart[]>();
    fenceCache.set(tree, fences);
  }
  const metadataEnd = markdownFrontmatterEnd(source);
  if (metadataEnd) {
    for (let n = 1; n <= doc.lineAt(metadataEnd - 1).number; n++)
      parts.push({
        kind: "line",
        from: doc.line(n).from,
        to: doc.line(n).from,
        className: "md-preview-frontmatter",
      });
  }
  let math = mathCache.get(tree);
  if (!math) {
    math = markdownMathRanges(source);
    mathCache.set(tree, math);
  }
  const references = new Map<string, string>();
  const referenceKey = (label: string) =>
    label
      .replace(/^\[|\]$/g, "")
      .replace(/\s+/g, " ")
      .toLowerCase();
  tree.iterate({
    enter(node) {
      if (node.name !== "LinkReference") return;
      const label = node.node.getChild("LinkLabel"),
        url = node.node.getChild("URL");
      if (label && url)
        references.set(
          referenceKey(source.slice(label.from, label.to)),
          source.slice(url.from, url.to),
        );
    },
  });
  const activeNode = (node: { from: number; to: number }) => {
    const first = doc.lineAt(node.from).number;
    const last = doc.lineAt(Math.max(node.from, node.to - 1)).number;
    for (let n = first; n <= last; n++) if (active.has(n)) return true;
    return false;
  };
  // Punctuation belongs to the whole inline span. Both ends have to be
  // reachable with the arrow keys, even when the preview hides the delimiters.
  const activeInline = (node: { from: number; to: number }) =>
    selections
      ? selections.some(({ from, to }) =>
          from === to
            ? from >= node.from && from <= node.to
            : from < node.to && to > node.from,
        )
      : activeNode(node);
  const line = (position: number, className: string) =>
    parts.push({
      kind: "line",
      from: doc.lineAt(position).from,
      to: doc.lineAt(position).from,
      className,
    });
  const hide = (from: number, to: number) => {
    if (to > from) parts.push({ kind: "hide", from, to });
  };
  const visit = (node: SyntaxNode) => {
    const name = node.name;
    if (name === "LinkReference" && !activeNode(node)) {
      hide(node.from, node.to);
      for (
        let n = doc.lineAt(node.from).number;
        n <= doc.lineAt(node.to).number;
        n++
      )
        line(doc.line(n).from, "md-preview-definition");
      return;
    }
    if (name === "FencedCode" || name === "CodeBlock" || name === "Table") {
      const length = node.to - node.from;
      if (
        name === "FencedCode" &&
        remainingMarks > 0 &&
        length <= markdownHighlightLimits.blockCharacters &&
        length <= remainingCharacters
      ) {
        remainingCharacters -= length;
        let marks = fences.get(node.from);
        if (!marks) {
          marks = fencedCodeMarks(source, node);
          fences.set(node.from, marks);
        }
        if (marks.length <= remainingMarks) {
          for (const mark of marks) parts.push(mark);
          remainingMarks -= marks.length;
        }
      }
      if (activeNode(node)) return;
      if (allowResults) {
        const result = widgetAtMarkdownNode(source, node);
        if (result) {
          parts.push({ kind: "result", from: node.from, to: node.to, result });
          return;
        }
      }
      if (name === "Table") {
        parts.push({ kind: "table", from: node.from, to: node.to });
      } else {
        const start = doc.lineAt(node.from).number;
        const end = doc.lineAt(node.to).number;
        for (let n = start; n <= end; n++)
          line(doc.line(n).from, "md-preview-code-line");
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.name === "CodeMark" || child.name === "CodeInfo")
            hide(child.from, child.to);
        }
        if (name === "FencedCode") {
          // Keep small, clickable fence rows so their source remains reachable.
          line(node.from, "md-preview-code-edge");
          const last = node.lastChild;
          if (last?.name === "CodeMark")
            line(last.from, "md-preview-code-edge");
        }
      }
      return;
    }
    const isActive = activeNode(node);
    if (/^(ATX|Setext)Heading[1-6]$/.test(name)) {
      line(node.from, `md-preview-h${name.at(-1)}`);
    } else if (!isActive && name === "HeaderMark") {
      const headingLine = doc.lineAt(node.from);
      let to = node.to;
      while (to < headingLine.to && /[ \t]/.test(source[to])) to++;
      hide(node.from, to);
      if (node.parent?.name.startsWith("Setext"))
        line(node.from, "md-preview-hidden-line");
    } else if (
      ["StrongEmphasis", "Emphasis", "InlineCode", "Strikethrough"].includes(
        name,
      ) && !activeInline(node)
    ) {
      const className = {
        StrongEmphasis: "md-preview-strong",
        Emphasis: "md-preview-em",
        InlineCode: "md-preview-inline-code",
        Strikethrough: "md-preview-strike",
      }[name];
      parts.push({ kind: "mark", from: node.from, to: node.to, className });
    } else if (
      ["EmphasisMark", "CodeMark", "StrikethroughMark"].includes(name) &&
      !activeInline(node.parent ?? node)
    ) {
      hide(node.from, node.to);
    } else if (!isActive && name === "ListMark") {
      if (/[-+*]/.test(source.slice(node.from, node.to)))
        parts.push({
          kind: "marker",
          from: node.from,
          to: node.to,
          text: "•",
          className: "md-preview-bullet",
        });
      line(node.from, "md-preview-list-line");
    } else if (!isActive && name === "TaskMarker") {
      parts.push({
        kind: "marker",
        from: node.from,
        to: node.to,
        text: /x/i.test(source.slice(node.from, node.to)) ? "☑" : "☐",
        className: "md-preview-task",
      });
    } else if (!isActive && name === "QuoteMark") {
      hide(node.from, node.to);
      line(node.from, "md-preview-quote-line");
    } else if (!isActive && name === "HorizontalRule") {
      parts.push({ kind: "rule", from: node.from, to: node.to });
      return;
    } else if (name === "URL" && !activeInline(node)) {
      const raw = source.slice(node.from, node.to);
      parts.push({
        kind: "link",
        from: node.from,
        to: node.to,
        href:
          defaultUrlTransform(
            raw.startsWith("www.") ? "https://" + raw : raw,
          ) || undefined,
      });
      return;
    } else if (
      name === "Link" || name === "Autolink" || name === "Image"
    ) {
      if (activeInline(node)) return;
      const url = node.getChild("URL");
      const label = node.getChild("LinkLabel");
      const rawURL = url
        ? source.slice(url.from, url.to)
        : references.get(
            referenceKey(
              label
                ? source.slice(label.from, label.to)
                : source.slice(node.from, node.to),
            ),
          );
      if (rawURL !== undefined) {
        if (name === "Image") {
          const end = source.indexOf("]", node.from + 2);
          parts.push({
            kind: "image",
            from: node.from,
            to: node.to,
            href: defaultUrlTransform(rawURL) || undefined,
            text: source.slice(node.from + 2, end),
          });
          return;
        }
        parts.push({
          kind: "link",
          from: node.from,
          to: node.to,
          ...(allowObjectLinks && parseAgentObjectLink(rawURL)
            ? { objectLink: rawURL }
            : { href: defaultUrlTransform(rawURL) || undefined }),
        });
        // Link punctuation and destinations are presentation only. The document stays intact.
        let labelEnd = node.from;
        for (let child = node.firstChild; child; child = child.nextSibling) {
          if (child.name === "LinkMark") {
            if (child.from === node.from) hide(child.from, child.to);
            else {
              labelEnd = child.from;
              break;
            }
          }
        }
        if (labelEnd) hide(labelEnd, node.to);
        for (
          let child = node.firstChild;
          child && child.from < labelEnd;
          child = child.nextSibling
        ) {
          // The MCP formatter escapes punctuation in CommonMark labels. Suppress
          // only the escape marker in the preview, preserving the original source.
          if (child.name === "Escape") hide(child.from, child.from + 1);
          else if (child.name !== "LinkMark") visit(child);
        }
        return;
      }
    }
    for (let child = node.firstChild; child; child = child.nextSibling)
      visit(child);
  };
  visit(tree.topNode);
  // Keep formula and file names literal, including underscores and backticks.
  // Both lists come from Markdown parsers in document order.
  function outside(part: PreviewPart, ranges: readonly { from: number; to: number }[]) {
    let low = 0,
      high = ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (ranges[middle].to <= part.from) low = middle + 1;
      else high = middle;
    }
    const range = ranges[low];
    if (
      range &&
      (part.kind === "mark" || part.kind === "link") &&
      part.from < range.from &&
      part.to >= range.to
    )
      return true;
    return (
      !range ||
      (part.to === part.from ? range.from > part.from : range.from >= part.to)
    );
  }
  // The table widget renders links itself. On the active line the table
  // exposes its Markdown source, where modifier-click still opens a file.
  const inlineLinks = wikiLinks.filter(link => !link.inTable || activeNode(link));
  const result = parts.filter(part => outside(part, math!) && outside(part, inlineLinks));
  for (const range of math) {
    if ((range.display ? activeNode(range) : activeInline(range)) ||
        !outside({ kind: "math", ...range }, inlineLinks)) continue;
    result.push({
      kind: "math",
      ...range,
      block:
        range.display &&
        doc.lineAt(range.from).from === range.from &&
        doc.lineAt(range.to).to === range.to,
    });
  }
  for (const { from, to, target, labelFrom, labelTo, inTable } of inlineLinks) {
    const active = inTable || activeInline({ from, to });
    if (!active) {
      result.push({ kind: "hide", from, to: labelFrom });
      result.push({ kind: "hide", from: labelTo, to });
    }
    result.push({
      kind: "link",
      from: active ? from : labelFrom,
      to: active ? to : labelTo,
      wikiTarget: target,
      className: active ? "md-wiki-source" : "md-wiki-link",
    });
  }
  return result.sort((a, b) => a.from - b.from || a.to - b.to);
}

/** External board undo maps existing editor selection/history through the smallest splice. */
export function externalDocumentChange(
  before: string,
  after: string,
): ChangeSpec {
  let from = 0;
  while (
    from < before.length &&
    from < after.length &&
    before[from] === after[from]
  )
    from++;
  let oldEnd = before.length,
    newEnd = after.length;
  while (
    oldEnd > from &&
    newEnd > from &&
    before[oldEnd - 1] === after[newEnd - 1]
  ) {
    oldEnd--;
    newEnd--;
  }
  return { from, to: oldEnd, insert: after.slice(from, newEnd) };
}

/** Map a remembered caret through concurrent draft edits or back to the last disk revision. */
export function mapMarkdownPosition(before: string, after: string, at: number) {
  const offset = Math.max(0, Math.min(before.length, at));
  return before === after
    ? offset
    : ChangeSet.of(externalDocumentChange(before, after), before.length).mapPos(
        offset,
        1,
      );
}

export function markdownResultPosition(source: string, caret = source.length) {
  const metadataEnd = markdownFrontmatterEnd(source);
  if (
    metadataEnd === source.length &&
    metadataEnd &&
    !markdownFrontmatterClosed(source)
  )
    throw new Error(
      "Закройте метаданные Markdown отдельной строкой --- или ... перед вставкой результата.",
    );
  const at = Math.max(metadataEnd, Math.min(source.length, Math.max(0, caret)));
  let node = parseMarkdownPreview(source).resolveInner(at, -1);
  while (node.parent && node.parent.name !== "Document") node = node.parent;
  if (node.name === "FencedCode") {
    const closed =
      node.lastChild?.name === "CodeMark" && node.lastChild.from > node.from;
    return closed ? node.to : node.from;
  }
  // These blocks contain Markdown with a different syntax. Keep their source intact.
  return [
    "Table",
    "CodeBlock",
    "Blockquote",
    "BulletList",
    "OrderedList",
    "HTMLBlock",
  ].includes(node.name)
    ? node.to
    : at;
}

export const limitMarkdownLength = EditorState.transactionFilter.of(
  (transaction) =>
    transaction.docChanged && transaction.newDoc.length > MAX_MARKDOWN_LENGTH
      ? []
      : transaction,
);
