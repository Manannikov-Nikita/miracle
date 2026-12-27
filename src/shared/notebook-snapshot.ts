import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import {
  BOARD_IMAGE_MAX_BYTES,
  BOARD_IMAGE_MIME_TYPES,
  type BoardImage,
} from "./board-images.js";
import {
  plotlyFigureSchema,
  type StoredNotebookOutput,
} from "./notebook-output.js";
import { notebookVisualTable, pandasDataResource } from "./notebook-table.js";
import { BOARD_CARD_SUBTITLE_LIMIT } from "./board-card-heading.js";
import type { BoardNode } from "./types.js";

export type InlineImage = {
  type: "inline-image";
  mimeType: BoardImage["mimeType"];
  dataUrl: string;
};
export type NotebookHtmlNode = string | {
  tag: string;
  children: NotebookHtmlNode[];
  value?: number;
  max?: number;
  open?: boolean;
  href?: string;
};
type HtmlOutput = { type: "html"; nodes: NotebookHtmlNode[]; text: string };
export type DisplayOutput = StoredNotebookOutput | InlineImage | HtmlOutput;

// Board snapshots have a stable text/table schema. Keep notebook-only
// controls in the notebook and preserve their readable text on the board.
export function staticNotebookOutput(item: StoredNotebookOutput | HtmlOutput): StoredNotebookOutput {
  return item.type === "html" ? { type: "text", text: item.text } : item;
}

type TableOutput = Extract<DisplayOutput, { type: "table" }>;
function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function multiline(value: unknown) {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((part) => typeof part === "string"))
    return value.join("");
  return "";
}

type HtmlElement = DefaultTreeAdapterTypes.Element;
type HtmlParent = DefaultTreeAdapterTypes.ParentNode;

// parse5 builds an inert syntax tree on both the server and client. Only the
// text, known static elements and typed values survive conversion.
function* descendants(root: HtmlParent) {
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (
      "tagName" in node &&
      hiddenTags.has(node.tagName)
    )
      continue;
    yield node;
    if ("childNodes" in node) {
      for (let i = node.childNodes.length - 1; i >= 0; --i)
        stack.push(node.childNodes[i]);
    }
  }
}

function elements(root: HtmlParent): HtmlElement[] {
  return root.childNodes.filter(
    (node): node is HtmlElement => "tagName" in node,
  );
}

function textContent(root: HtmlElement) {
  const parts: string[] = [];
  for (const node of descendants(root)) {
    if ("value" in node) parts.push(node.value);
    else if ("tagName" in node && node.tagName === "br") parts.push("\n");
  }
  return parts.join("").trim();
}

function span(cell: HtmlElement, name: string, maximum: number) {
  const value = Number.parseInt(
    cell.attrs.find((attribute) => attribute.name === name)?.value ?? "",
    10,
  );
  return value > 1 ? Math.min(value, maximum) : undefined;
}

function htmlTable(table: HtmlElement, footer?: HtmlElement): TableOutput {
  const sections = elements(table);
  const rows = sections
    .flatMap((node) =>
      ["thead", "tbody", "tfoot"].includes(node.tagName)
        ? elements(node)
        : [node],
    )
    .filter((node) => node.tagName === "tr")
    .map((row) =>
      elements(row)
        .filter((cell) => cell.tagName === "th" || cell.tagName === "td")
        .map((cell) => ({
          text: textContent(cell),
          ...(cell.tagName === "th" && { heading: true as const }),
          colSpan: span(cell, "colspan", 1000),
          rowSpan: span(cell, "rowspan", 65534),
        })),
    );
  const caption = sections.find((node) => node.tagName === "caption");

  const label = caption
    ? textContent(caption)
    : footer?.tagName === "p"
      ? textContent(footer)
      : "";
  const header = sections.find((node) => node.tagName === "thead");
  return {
    type: "table",
    rows,
    ...(header && {
      headerRowCount: elements(header).filter((node) => node.tagName === "tr")
        .length,
    }),
    ...(label && { caption: label }),
  };
}

// Unknown wrappers are transparent. No kernel event handlers, CSS or
// resource loads enter the page. Spark UI links require an explicit click.
const hiddenTags = new Set([
  "script", "style", "template", "iframe", "object", "svg", "math", "noscript", "title",
]);
const staticTags = new Set([
  "div", "p", "span", "b", "strong", "em", "i", "s", "u", "mark", "small",
  "sub", "sup", "del", "kbd", "code", "pre", "blockquote", "br", "hr",
  "ul", "ol", "li", "dl", "dt", "dd", "h1", "h2", "h3", "h4", "h5", "h6",
  "details", "summary", "progress", "a",
]);

function sparkLink(node: HtmlElement) {
  const raw = node.attrs.find(attr => attr.name === "href")?.value;
  if (!raw || !/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return;
  const url = new URL(raw);
  if (!url.username && !url.password) return url.href;
}

function htmlOutputs(html: string): DisplayOutput[] {
  const outputs: DisplayOutput[] = [];
  let nodes: NotebookHtmlNode[] = [];
  let text = "";
  let hasProgress = false;
  function flush() {
    if (text.trim() || hasProgress)
      outputs.push({ type: "html", nodes, text: text.trim() });
    nodes = [];
    text = "";
    hasProgress = false;
  }
  function visit(parent: HtmlParent, target: NotebookHtmlNode[], depth: number) {
    for (let i = 0; i < parent.childNodes.length; i++) {
      const node = parent.childNodes[i];
      if ("value" in node) {
        target.push(node.value);
        text += node.value;
        continue;
      }
      if (!("tagName" in node) || hiddenTags.has(node.tagName)) continue;
      const tag = node.tagName;
      if (tag === "table") {
        flush();
        // Pandas puts its dimensions in the paragraph following the table.
        let j = i + 1;
        while (j < parent.childNodes.length) {
          const sibling = parent.childNodes[j];
          if (!("value" in sibling) || sibling.value.trim()) break;
          j++;
        }
        const next = parent.childNodes[j];
        const footer = next && "tagName" in next && next.tagName === "p" &&
          /^\d+ rows?\s*[×x]\s*\d+ columns?$/i.test(textContent(next))
          ? next : undefined;
        if (footer) i = j;
        outputs.push(htmlTable(node, footer));
        target = nodes;
        continue;
      }
      if (depth >= 64) {
        const value = textContent(node);
        target.push(value);
        text += value;
        continue;
      }
      const children: NotebookHtmlNode[] = [];
      const before = nodes;
      if (staticTags.has(tag)) {
        const part: Exclude<NotebookHtmlNode, string> = { tag, children };
        if (tag === "a") {
          part.href = sparkLink(node);
        } else if (tag === "progress") {
          hasProgress = true;
          for (const { name, value } of node.attrs) {
            if ((name === "value" || name === "max") && Number.isFinite(Number(value)))
              part[name] = Number(value);
          }
          if (part.value !== undefined) text += part.value + "/" + (part.max ?? 1);
        } else if (tag === "details") {
          part.open = node.attrs.some(attr => attr.name === "open");
        }
        target.push(part);
        visit(node, children, depth + 1);
        if (["div", "p", "br", "pre", "li", "summary", "progress"].includes(tag))
          text += "\n";
      } else visit(node, target, depth + 1);
      if (before !== nodes) target = nodes;
    }
  }
  visit(parseFragment(html), nodes, 0);
  flush();
  return outputs;
}

function displayBundle(data: Record<string, unknown>): DisplayOutput | DisplayOutput[] {
  const plotly = plotlyFigureSchema.safeParse(
    data["application/vnd.plotly.v1+json"],
  );
  if (plotly.success) return { type: "plotly", figure: plotly.data };
  for (const mimeType of BOARD_IMAGE_MIME_TYPES) {
    const encoded = multiline(data[mimeType]).replace(/\s/g, "");
    if (encoded && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
      return {
        type: "inline-image",
        mimeType,
        dataUrl: `data:${mimeType};base64,${encoded}`,
      };
  }
  const resource = pandasDataResource(
    data["application/vnd.dataresource+json"],
  );
  if (resource) return resource;
  const html = multiline(data["text/html"]);
  if (html) {
    const items = htmlOutputs(html);
    if (items.length) return items;
  }
  const markdown = multiline(data["text/markdown"]);
  if (markdown) return { type: "markdown", text: markdown };
  const text = multiline(data["text/plain"]);
  if (text) return { type: "text", text };
  if ("application/json" in data)
    return {
      type: "text",
      text: JSON.stringify(data["application/json"], null, 2),
    };
  return { type: "text", text: "Формат вывода не поддерживается." };
}

// IOPub splits writes at arbitrary points, even between CR and LF. Resolve
// carriage returns only after adjacent chunks from the same stream are joined.
function streamText(text: string) {
  // SGR color sequences can span multiple IOPub writes, just like CRLF.
  text = text.replace(/\u001b\[[0-9;:]*m/g, "");
  if (!text.includes("\r") && !text.includes("[Stage ")) return text;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const visible: string[] = [];
  let previousStage: string | undefined;
  for (const raw of lines) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const value = line.slice(line.lastIndexOf("\r") + 1);
    // Some kernels convert Spark's progress refreshes to separate lines.
    const stage = /^\s*\[Stage (\d+):[=> ]*\(\d+ \+ \d+\) \/ \d+\]\s*$/.exec(value)?.[1];
    if (stage && stage === previousStage) visible.pop();
    visible.push(value);
    previousStage = stage;
  }
  return visible.join("\n");
}

// tqdm uses stderr even for successful work. Match the bar, counters and
// elapsed time together so a warning containing a percentage stays a warning.
const tqdmBar = /\d{1,3}%\|[^|\n]*\| \d[\w.]*\/\d[\w.]* \[\d+:\d\d(?::\d\d)?[<,]/;

function appendStream(result: DisplayOutput[], text: string, stderr: boolean) {
  if (!text.trim()) return;
  if (!stderr || !text.includes("%|")) {
    result.push({ type: "text", text, ...(stderr && { error: true }) });
    return;
  }
  // A single bar may be buried in a long log. Emit contiguous blocks without
  // allocating an array of every line and joining them back together.
  let start = 0, error = true;
  for (let i = 0; i < text.length;) {
    const newline = text.indexOf("\n", i);
    const end = newline < 0 ? text.length : newline + 1;
    const nextError = !tqdmBar.test(text.slice(i, end));
    if (error !== nextError) {
      if (i > start) result.push({ type: "text", text: text.slice(start, i), ...(error && { error: true }) });
      start = i;
      error = nextError;
    }
    i = end;
  }
  result.push({ type: "text", text: text.slice(start), ...(error && { error: true }) });
}

export function normalizeOutputs(outputs: readonly unknown[]): DisplayOutput[] {
  const result: DisplayOutput[] = [];
  for (let index = 0; index < outputs.length; index++) {
    const out = outputs[index];
    if (!record(out)) continue;
    if (out.output_type === "stream") {
      const chunks = [multiline(out.text)];
      while (index + 1 < outputs.length) {
        const next = outputs[index + 1];
        if (!record(next) || next.output_type !== "stream" || next.name !== out.name) break;
        chunks.push(multiline(next.text));
        index++;
      }
      appendStream(result, streamText(chunks.join("")), out.name === "stderr");
      continue;
    }
    if (out.output_type === "error") {
      const traceback = Array.isArray(out.traceback)
        ? out.traceback.filter((s) => typeof s === "string").join("\n")
        : "";
      const text =
        traceback ||
        [out.ename, out.evalue].filter((s) => typeof s === "string").join(": ");
      result.push({ type: "text", text: text.replace(/\u001b\[[0-9;]*m/g, ""), error: true });
      continue;
    }
    if (
      (out.output_type === "execute_result" ||
        out.output_type === "display_data") &&
      record(out.data)
    ) {
      const bundle = displayBundle(out.data);
      result.push(...(Array.isArray(bundle) ? bundle : [bundle]));
    }
  }
  return result;
}

export function validateNotebookImages(items: readonly DisplayOutput[]) {
  for (const item of items) {
    if (item.type !== "inline-image") continue;
    const encodedLength = item.dataUrl.length - item.dataUrl.indexOf(",") - 1;
    const padding = item.dataUrl.endsWith("==")
      ? 2
      : Number(item.dataUrl.endsWith("="));
    if (Math.floor((encodedLength * 3) / 4) - padding > BOARD_IMAGE_MAX_BYTES)
      throw new Error(
        "На доску можно перенести изображение размером до 5 МиБ.",
      );
  }
}

export function notebookImageInput(image: InlineImage, index: number) {
  return {
    mimeType: image.mimeType,
    dataUrl: image.dataUrl,
    name: `Jupyter-${index + 1}.${image.mimeType.split("/")[1]}`,
  };
}

function richOutputNode(
  id: string,
  title: string,
  outputs: StoredNotebookOutput[],
  position: BoardNode["position"],
): BoardNode {
  return {
    id,
    type: "artifact",
    position,
    width: 520,
    height: outputs.some(
      (item) => item.type === "image" || item.type === "plotly",
    )
      ? 410
      : 260,
    data: { kind: "notebook-output", title: title.slice(0, 500), outputs },
  };
}

function tableNode(
  id: string,
  output: TableOutput,
  position: BoardNode["position"],
): BoardNode {
  const spec = notebookVisualTable(output);
  const dimensions = output.caption?.match(
    /^(\d+) rows?\s*[×x]\s*(\d+) columns?$/i,
  );
  const truncated =
    dimensions &&
    (Number(dimensions[1]) > (spec.rows?.length ?? 0) ||
      Number(dimensions[2]) > spec.columns.length ||
      output.rows.some((row) =>
        row.some((c) => c.heading && (c.text === "..." || c.text === "…")),
      ));
  const subtitle = truncated
    ? "Показан фрагмент · " + output.caption
    : output.caption;
  return {
    id,
    type: "artifact",
    position,
    width: 760,
    height: 420,
    data: {
      kind: "table",
      title: "",
      ...(subtitle && {
        subtitle: subtitle.slice(0, BOARD_CARD_SUBTITLE_LIMIT),
      }),
      visualTable: spec,
    },
  };
}

export function notebookSnapshotNodes(
  id: string,
  title: string,
  outputs: StoredNotebookOutput[],
  position: BoardNode["position"],
): BoardNode[] {
  const nodes: BoardNode[] = [];
  let pending: StoredNotebookOutput[] = [];
  let y = position.y;
  const nextId = () => (nodes.length ? crypto.randomUUID() : id);
  function append(node: BoardNode) {
    nodes.push(node);
    y += (node.height ?? 260) + 24;
  }
  function flush() {
    if (pending.length) {
      append(richOutputNode(nextId(), title, pending, { x: position.x, y }));
      pending = [];
    }
  }
  for (const item of outputs) {
    if (item.type === "table") {
      flush();
      append(tableNode(nextId(), item, { x: position.x, y }));
    } else pending.push(item);
  }
  flush();
  return nodes;
}

export function convertLegacyNotebookTable(node: BoardNode): BoardNode {
  if (
    node.data.kind !== "notebook-output" ||
    node.data.outputs.length !== 1 ||
    node.data.outputs[0].type !== "table"
  )
    throw new Error("Выберите вывод с одной таблицей.");
  const { outputs, ...heading } = node.data;
  const native = tableNode(node.id, outputs[0] as TableOutput, node.position);
  return {
    ...node,
    data: {
      ...native.data,
      ...heading,
      kind: "table",
      visualTable: native.data.visualTable,
    },
  };
}
