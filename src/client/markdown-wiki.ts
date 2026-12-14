import type { Root } from "mdast";
import type { State, Tokenizer } from "micromark-util-types";
import { unified, type Plugin } from "unified";
import remarkParse from "remark-parse";
import { visit, EXIT } from "unist-util-visit";
import { markdownRemarkPlugins } from "./markdown-math";
import { markdownBodySource } from "../shared/markdown-frontmatter";

declare module "micromark-util-types" {
  interface TokenTypeMap {
    miracleWiki: "miracleWiki";
  }
}

const open = "[".charCodeAt(0);
const close = "]".charCodeAt(0);

// Use Markdown's inline parser so escapes, code, math and link destinations
// keep their normal meaning. Inside a wiki link, file names are literal text.
const tokenize: Tokenizer = (effects, ok, nok) => {
  const body: State = (code) => {
    if (code === null || code < 0 || code === open) return nok(code);
    effects.consume(code);
    if (code !== close) return body;
    return (second) => {
      if (second !== close) return nok(second);
      effects.consume(second);
      effects.exit("miracleWiki");
      // Leave [[label]](url) to the ordinary Markdown link parser.
      return (next) => next === "(".charCodeAt(0) ? nok(next) : ok(next);
    };
  };
  return (first) => {
    effects.enter("miracleWiki");
    effects.consume(first);
    return (second) => {
      if (second !== open) return nok(second);
      effects.consume(second);
      return body;
    };
  };
};

export const remarkWikiLinks: Plugin<[], Root> = function () {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({ text: { [open]: { tokenize } } });
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      miracleWiki(token) {
        const raw = this.sliceSerialize(token);
        const [path, ...alias] = raw.slice(2, -2).split("|");
        const target = (alias.length ? path.replace(/\\$/, "") : path).trim();
        if (!target || this.stack.some((node) => node.type === "link" || node.type === "image")) {
          this.enter({ type: "text", value: raw }, token);
          return;
        }
        const name = target.replace(/^(project|jupyter):/i, "").split("/").at(-1);
        this.enter({
          type: "link",
          url: "",
          data: { hName: "button", hProperties: { title: target } },
          children: [{ type: "text", value: alias.join("|").trim() || name || target }],
        }, token);
      },
    },
    exit: {
      miracleWiki(token) {
        this.exit(token);
      },
    },
  });
};

const parser = unified().use(remarkParse).use(markdownRemarkPlugins).use(remarkWikiLinks);

export interface MarkdownWikiLink {
  from: number;
  to: number;
  target: string;
  labelFrom: number;
  labelTo: number;
  inTable: boolean;
}

/** Source offsets used by the live file editor. The original brackets, path
 * and label always stay in the document, even when only the label is visible. */
export function markdownWikiLinks(source: string): MarkdownWikiLink[] {
  if (!source.includes("[[") || !source.includes("]]")) return [];
  const links: MarkdownWikiLink[] = [];
  let tableEnd = 0;
  visit(parser.parse(markdownBodySource(source)), node => {
    if (node.type === "table") tableEnd = node.position?.end.offset ?? 0;
    if (node.type !== "link" || node.data?.hName !== "button") return;
    const target = node.data.hProperties?.title;
    const from = node.position?.start.offset, to = node.position?.end.offset;
    const [label] = node.children;
    if (typeof target !== "string" || from === undefined || to === undefined || label?.type !== "text") return;
    const labelFrom = source.lastIndexOf(label.value, to - 2);
    if (labelFrom < from + 2) return;
    links.push({ from, to, target, labelFrom, labelTo: labelFrom + label.value.length, inTable: from < tableEnd });
  });
  return links;
}

/** Complete only where the same markup will render a link. Parse a closed
 * placeholder so even unfinished links inside code or a formula stay inert. */
export function wikiCompletion(value: string, caret: number) {
  const start = value.lastIndexOf("[[", caret - 2);
  if (start < 0 || caret < start + 2 || caret - start > 4098) return;
  const query = value.slice(start + 2, caret);
  if (/[\[\]|\r\n]/.test(query)) return;
  // Keep the escaped separator used for labels inside GFM table cells.
  const suffix = /^[^\[\]\r\n|\\]*(\\?\|[^\[\]\r\n]*)?\]\]/.exec(value.slice(caret));
  const end = caret + (suffix?.[0].length ?? (value[caret] === "]" ? 1 : 0));
  const sample = value.slice(0, start) + "[[x]]" + value.slice(end);
  let allowed = false;
  visit(parser.parse(markdownBodySource(sample)), "link", node => {
    if (node.position?.start.offset === start && node.data?.hName === "button") {
      allowed = true;
      return EXIT;
    }
  });
  if (allowed) return { start, end, query, alias: suffix?.[1] ?? "" };
}
