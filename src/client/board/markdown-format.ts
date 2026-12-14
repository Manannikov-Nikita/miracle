import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import {
  EditorSelection,
  type ChangeSpec,
  type EditorState,
  type SelectionRange,
} from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { markdownParser } from "../../shared/markdown-result-blocks";

const prefixes = {
  h1: "# ",
  h2: "## ",
  h3: "### ",
  paragraph: "",
  bullet: "- ",
  number: "1. ",
  task: "- [ ] ",
  quote: "> ",
};
const markers = { bold: "**", italic: "*", strike: "~~", code: "`" };
type Block = keyof typeof prefixes;
type Inline = keyof typeof markers | "link";
export type MarkdownFormat = Block | Inline;

function isBlock(format: string): format is Block {
  return Object.hasOwn(prefixes, format);
}

function linePrefix(state: EditorState, number: number) {
  const line = state.doc.line(number);
  const match =
    /^([ \t]*)(>|(?:#{1,6}|[-*+][ \t]+\[[ xX]\]|[-*+]|\d{1,9}[.)])(?=[ \t]|$))[ \t]*/.exec(line.text);
  if (!match) {
    const from = line.from + line.text.search(/\S|$/);
    return { from, to: from, format: "paragraph" };
  }
  const marker = match[2];
  const format = marker.startsWith("#") ? `h${marker.length}`
    : marker === ">" ? "quote"
    : marker.endsWith("]") ? "task"
    : /^\d/.test(marker) ? "number" : "bullet";
  return {
    from: line.from + match[1].length,
    to: line.from + match[0].length,
    format,
  };
}

function selectedLines(state: EditorState) {
  const lines = new Set<number>();
  for (const { from, to } of state.selection.ranges) {
    // A selection ending at the start of the next line excludes that line.
    const last = state.doc.lineAt(Math.max(from, to - 1)).number;
    for (let n = state.doc.lineAt(from).number; n <= last; n++) lines.add(n);
  }
  return [...lines].map((n) => linePrefix(state, n));
}

function blockEdit(state: EditorState, format: Block) {
  const selected = selectedLines(state);
  const remove = selected.every((line) => line.format === format);
  const edits: ChangeSpec[] = [];
  selected.forEach(({ from, to, format: current }, i) => {
    // Preserve completed tasks in a mixed selection.
    if (!remove && current === format && format !== "number") return;
    const insert = remove ? "" : format === "number" ? `${i + 1}. ` : prefixes[format];
    if (insert !== state.sliceDoc(from, to)) edits.push({ from, to, insert });
  });
  const changes = state.changes(edits);
  return { changes, selection: state.selection.map(changes, 1) };
}

const nodeFormats: Record<string, Inline> = {
  StrongEmphasis: "bold",
  Emphasis: "italic",
  Strikethrough: "strike",
  InlineCode: "code",
  Link: "link",
};
type Span = { from: number; start: number; end: number; to: number };

function inlineSpans(state: EditorState, range: SelectionRange) {
  const spans = new Map<Inline, Span>();
  const tree = syntaxTree(state);
  const parsed = tree.length < range.to
    ? markdownParser.parse(state.doc.toString())
    : tree;
  const startNode = parsed.resolveInner(range.from, 1);
  for (let node: SyntaxNode | null = startNode; node; node = node.parent) {
    const format = nodeFormats[node.name];
    if (!format || node.to < range.to || spans.has(format)) continue;
    if (range.empty && node.from === range.head) continue;
    const open = node.firstChild;
    const close = format === "link"
      ? node.getChildren("LinkMark")[1]
      : node.lastChild;
    if (!open || !close) continue;
    const span = { from: node.from, start: open.to, end: close.from, to: node.to };
    if (format === "code" && /^ (?:`.*|.*`) $/s.test(state.sliceDoc(span.start, span.end))) {
      span.start++;
      span.end--;
    }
    spans.set(format, span);
  }
  // Empty pairs around a fresh caret don't produce a Markdown syntax node.
  if (range.empty && !spans.size) {
    const pos = range.head;
    for (const [format, mark] of Object.entries(markers)) {
      const from = pos - mark.length, to = pos + mark.length;
      if (from >= 0 && state.sliceDoc(from, to) === mark + mark) {
        spans.set(format as Inline, { from, start: pos, end: pos, to });
        break;
      }
    }
  }
  return spans;
}

function inlineEdit(state: EditorState, format: Inline) {
  return state.changeByRange((range) => {
    const span = inlineSpans(state, range).get(format);
    if (span) {
      const { from, start, end, to } = span;
      const changes = state.changes([{ from, to: start }, { from: end, to }]);
      const selection = format === "link" && range.from > end
        ? EditorSelection.range(from, from + end - start)
        : range.map(changes);
      return { changes, range: selection };
    }
    const selected = state.sliceDoc(range.from, range.to);
    const text = selected.trim();
    const from = range.from + selected.length - selected.trimStart().length;
    const to = from + text.length;
    if (format === "link") {
      const label = text || "текст";
      const url = "https://";
      const start = from + label.length + 3;
      return {
        changes: { from, to, insert: `[${label}](${url})` },
        range: EditorSelection.range(start, start + url.length),
      };
    }
    let mark = markers[format];
    if (format === "code") {
      for (const run of text.matchAll(/`+/g))
        if (run[0].length >= mark.length) mark = run[0] + "`";
    }
    const pad = format === "code" && /^`|`$/.test(text) ? " " : "";
    const start = from + mark.length + pad.length, end = start + text.length;
    return {
      changes: { from, to, insert: mark + pad + text + pad + mark },
      range: range.anchor > range.head
        ? EditorSelection.range(end, start)
        : EditorSelection.range(start, end),
    };
  });
}

export function activeMarkdownFormats(state: EditorState): ReadonlySet<MarkdownFormat> {
  const range = state.selection.main;
  const active = new Set<MarkdownFormat>(inlineSpans(state, range).keys());
  const lines = selectedLines(state);
  const { format } = lines[0];
  if (isBlock(format) && lines.every((line) => line.format === format))
    active.add(format);
  return active;
}

export function applyMarkdownFormat(view: EditorView, format: MarkdownFormat): void {
  const { state } = view;
  if (state.readOnly) return;
  const edit = isBlock(format) ? blockEdit(state, format) : inlineEdit(state, format);
  if (!edit.changes.empty)
    view.dispatch({
      ...edit,
      annotations: isolateHistory.of("full"),
      userEvent: "input.format",
      scrollIntoView: true,
    });
  view.focus();
}
