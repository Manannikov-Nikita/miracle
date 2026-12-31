import type { InlineWidget } from "../../shared/inline-widget";
import InlineWidgetCard from "../components/InlineWidget";
import {
  formatMarkdownResult,
  type MarkdownResult,
} from "../../shared/markdown-result";
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { createRoot, type Root } from "react-dom/client";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { parseAgentObjectLink } from "../../shared/agent-object-link";
import { markdownWikiLinks, remarkWikiLinks, type MarkdownWikiLink } from "../markdown-wiki";
import type { MarkdownFileLinks } from "../wiki-files";
import { markdownWikiCompletion } from "./markdown-wiki-completion";
import {
  markdownRemarkPlugins,
  markdownRehypePlugins,
  renderMath,
} from "../markdown-math";
import "katex/dist/katex.min.css";
import {
  Annotation,
  Compartment,
  EditorState,
  Facet,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  Decoration,
  EditorView,
  keymap,
  WidgetType,
  type DecorationSet,
} from "@codemirror/view";
import {
  defaultKeymap,
  deleteLine,
  history,
  historyField,
  historyKeymap,
  isolateHistory,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import type { Tree } from "@lezer/common";
import {
  activeSourceLines,
  externalDocumentChange,
  MAX_MARKDOWN_LENGTH,
  parseMarkdownPreview,
  planMarkdownPreview,
  type PreviewPart,
} from "./markdown-live-preview";
import "./markdown-editor.css";
import {
  resolveSearchMatch,
  type TextSearchRevealRequest,
} from "../../shared/workspace-search";

const focusPreview = StateEffect.define<boolean>();
const externalUpdate = Annotation.define<boolean>();
const snapshotFields = { history: historyField };
const markdownLanguage = markdown({ extensions: GFM });
const fileLinks = Facet.define<boolean, boolean>({ combine: values => values.includes(true) });
const wikiPlugins = [...markdownRemarkPlugins, remarkWikiLinks];
// The syntax tree is reused across selection and focus changes.
const wikiCache = new WeakMap<Tree, MarkdownWikiLink[]>();
function wikiRanges(tree: Tree, source: string) {
  let ranges = wikiCache.get(tree);
  if (!ranges) {
    ranges = markdownWikiLinks(source);
    wikiCache.set(tree, ranges);
  }
  return ranges;
}

/** Widgets only replace syntax; their source ranges always remain in the CM document. */
class MarkerWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly className: string,
    readonly from: number,
  ) {
    super();
  }
  eq(other: MarkerWidget) {
    return (
      this.text === other.text &&
      this.className === other.className &&
      this.from === other.from
    );
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("span");
    dom.className = this.className;
    dom.textContent = this.text;
    dom.addEventListener("mousedown", (event) => {
      if (view.state.readOnly) return;
      event.preventDefault();
      view.dispatch({
        selection: { anchor: this.from },
        effects: focusPreview.of(true),
      });
      view.focus();
    });
    return dom;
  }
  ignoreEvent() {
    return false;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly source: string | undefined,
    readonly alt: string,
    readonly from: number,
  ) {
    super();
  }
  eq(other: ImageWidget) {
    return (
      this.source === other.source &&
      this.alt === other.alt &&
      this.from === other.from
    );
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("span");
    dom.className = "md-preview-image";
    if (this.source) {
      const image = document.createElement("img");
      image.alt = this.alt;
      image.src = this.source;
      image.addEventListener("load", () => {
        if (view.dom.isConnected) view.requestMeasure();
      });
      dom.append(image);
    } else dom.textContent = this.alt;
    dom.addEventListener("mousedown", (event) => {
      if (view.state.readOnly) return;
      event.preventDefault();
      view.dispatch({
        selection: { anchor: this.from },
        effects: focusPreview.of(true),
      });
      view.focus();
    });
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

const tableRoots = new WeakMap<HTMLElement, Root>();
class MathWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly display: boolean,
    readonly from: number,
  ) {
    super();
  }
  eq(other: MathWidget) {
    return (
      this.source === other.source &&
      this.display === other.display &&
      this.from === other.from
    );
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("span");
    dom.className = `md-preview-math${this.display ? " md-preview-math-display" : ""}`;
    dom.innerHTML = renderMath(this.source, this.display);
    dom.addEventListener("mousedown", (event) => {
      if (view.state.readOnly || event.button !== 0) return;
      event.preventDefault();
      view.dispatch({
        selection: { anchor: this.from },
        effects: focusPreview.of(true),
        scrollIntoView: true,
      });
      view.focus();
    });
    return dom;
  }
  ignoreEvent() {
    return true;
  }
}

class TableWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly from: number,
    readonly wiki: boolean,
  ) {
    super();
  }
  eq(other: TableWidget) {
    return this.source === other.source && this.from === other.from && this.wiki === other.wiki;
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("div");
    dom.className = "md-preview-table";
    dom.addEventListener("mousedown", (event) => {
      if (view.state.readOnly || event.button !== 0) return;
      event.preventDefault();
      const cell = (event.target as HTMLElement).closest<HTMLElement>(
        "[data-md-from]",
      );
      const position = cell ? Number(cell.dataset.mdFrom) : this.from;
      view.dispatch({
        selection: { anchor: position },
        effects: focusPreview.of(true),
        scrollIntoView: true,
      });
      view.focus();
    });
    const root = createRoot(dom);
    tableRoots.set(dom, root);
    const cellStart = (offset = 0) => {
      // GFM includes a leading pipe in the cell's source range.
      if (this.source[offset] === "|") offset++;
      while (this.source[offset] === " " || this.source[offset] === "\t") offset++;
      return this.from + offset;
    };
    root.render(
      <ReactMarkdown
        remarkPlugins={this.wiki ? wikiPlugins : markdownRemarkPlugins}
        rehypePlugins={markdownRehypePlugins}
        urlTransform={(url, key, node) =>
          node.tagName === "a" &&
          key === "href" &&
          view.state.facet(objectLinks) &&
          parseAgentObjectLink(url)
            ? url
            : defaultUrlTransform(url)
        }
        components={{
          button: ({ title, children }) => this.wiki && title ? (
            <span className="md-preview-link md-wiki-link" data-md-wiki={title}
              title={title} role="link" tabIndex={0}>{children}</span>
          ) : <span>{children}</span>,
          th: ({ node, ...props }) => (
            <th
              {...props}
              data-md-from={cellStart(node?.position?.start.offset)}
            />
          ),
          td: ({ node, ...props }) => (
            <td
              {...props}
              data-md-from={cellStart(node?.position?.start.offset)}
            />
          ),
          a: ({ node: _node, ...props }) =>
            props.href && parseAgentObjectLink(props.href) ? (
              <span
                className="md-preview-link"
                role="link"
                tabIndex={0}
                data-miracle-object={props.href}
              >
                {props.children}
              </span>
            ) : view.state.facet(objectLinks) === "only" ? (
              <span className="md-preview-link">{props.children}</span>
            ) : (
              <a {...props} target="_blank" rel="noopener noreferrer" />
            ),
        }}
      >
        {this.source}
      </ReactMarkdown>,
    );
    // React mounts asynchronously; let CM measure the completed table height.
    requestAnimationFrame(() => {
      if (view.dom.isConnected) view.requestMeasure();
    });
    return dom;
  }
  destroy(dom: HTMLElement) {
    const root = tableRoots.get(dom);
    tableRoots.delete(dom);
    // Widget destruction can occur during a parent React commit.
    if (root) queueMicrotask(() => root.unmount());
  }
  ignoreEvent() {
    return true;
  }
}

const MarkdownResultBlock = lazy(() => import("./MarkdownResultBlock"));
const resultEmbeds = Facet.define<boolean, boolean>({
  combine: (values) => values.includes(true),
});
// During a slideshow only validated Miracle destinations are interactive.
type ObjectLinkMode = boolean | "only";
const objectLinks = Facet.define<ObjectLinkMode, ObjectLinkMode>({
  combine: (values) => values[0] ?? false,
});
const resultWidgets = new WeakMap<
  HTMLElement,
  { root: Root; observer: ResizeObserver }
>();
class ResultWidget extends WidgetType {
  constructor(
    readonly block: MarkdownResult | InlineWidget,
    readonly from: number,
    readonly source: string,
    readonly readOnly: boolean,
  ) {
    super();
  }
  eq(other: ResultWidget) {
    return (
      this.from === other.from &&
      this.source === other.source &&
      this.readOnly === other.readOnly
    );
  }
  toDOM(view: EditorView) {
    const dom = document.createElement("div");
    const observer = new ResizeObserver(() => {
      if (view.dom.isConnected) view.requestMeasure();
    });
    observer.observe(dom);
    resultWidgets.set(dom, { root: createRoot(dom), observer });
    this.updateDOM(dom, view);
    return dom;
  }
  updateDOM(dom: HTMLElement, view: EditorView) {
    const widget = resultWidgets.get(dom);
    if (!widget) return false;
    const valid = () =>
      !view.state.readOnly &&
      dom.isConnected &&
      view.state.doc.sliceString(this.from, this.from + this.source.length) ===
        this.source;
    const showSource = () => {
      if (!valid()) return;
      view.dispatch({
        selection: { anchor: this.from + this.source.indexOf("\n") + 1 },
        effects: focusPreview.of(true),
      });
      view.focus();
    };
    widget.root.render(
      <Suspense fallback={<span role="status">Загрузка снимка…</span>}>
        {"series" in this.block ? (
          <InlineWidgetCard
            block={this.block}
            onSource={this.readOnly ? undefined : showSource}
          />
        ) : (
          <MarkdownResultBlock
            key={this.block.resultSetId}
            block={this.block}
            readOnly={this.readOnly}
            onChange={(next) => {
              if (valid())
                view.dispatch({
                  changes: {
                    from: this.from,
                    to: this.from + this.source.length,
                    insert: formatMarkdownResult(next),
                  },
                  userEvent: "input",
                });
            }}
            onSource={showSource}
          />
        )}
      </Suspense>,
    );
    return true;
  }
  destroy(dom: HTMLElement) {
    const widget = resultWidgets.get(dom);
    resultWidgets.delete(dom);
    widget?.observer.disconnect();
    if (widget) queueMicrotask(() => widget.root.unmount());
  }
  ignoreEvent() {
    return true;
  }
}

function decorationsFor(
  state: EditorState,
  focused: boolean,
  tree: Tree,
): DecorationSet {
  const source = state.doc.toString();
  const links = state.facet(objectLinks);
  const wiki = state.facet(fileLinks);
  const ranges = planMarkdownPreview(
    source,
    activeSourceLines(state, focused),
    tree,
    state.facet(resultEmbeds),
    Boolean(links),
    wiki ? wikiRanges(tree, source) : [],
    focused && !state.readOnly ? state.selection.ranges : [],
  ).map((part: PreviewPart) => {
    if (part.kind === "line")
      return Decoration.line({ class: part.className }).range(part.from);
    if (part.kind === "hide")
      return Decoration.replace({}).range(part.from, part.to);
    if (part.kind === "math")
      return Decoration.replace({
        block: part.block,
        widget: new MathWidget(part.text ?? "", !!part.display, part.from),
      }).range(part.from, part.to);
    if (part.kind === "image")
      return Decoration.replace({
        widget: new ImageWidget(part.href, part.text ?? "", part.from),
      }).range(part.from, part.to);
    if (part.kind === "result" && part.result)
      return Decoration.replace({
        block: true,
        widget: new ResultWidget(
          part.result,
          part.from,
          source.slice(part.from, part.to),
          state.readOnly,
        ),
      }).range(part.from, part.to);
    if (part.kind === "table")
      return Decoration.replace({
        block: true,
        widget: new TableWidget(source.slice(part.from, part.to), part.from, wiki),
      }).range(part.from, part.to);
    if (part.kind === "marker" || part.kind === "rule")
      return Decoration.replace({
        widget: new MarkerWidget(
          part.text ?? "",
          part.className ?? "md-preview-rule",
          part.from,
        ),
      }).range(part.from, part.to);
    if (part.kind === "link") {
      if (part.wikiTarget) {
        const preview = part.className === "md-wiki-link";
        const attributes: Record<string, string> = {
          "data-md-wiki": part.wikiTarget,
          "data-tooltip": preview ? part.wikiTarget : "Перейти к файлу",
        };
        if (!preview) attributes["data-shortcut"] = "Mod+клик";
        if (preview) {
          attributes.role = "link";
          attributes.tabindex = "0";
        }
        return Decoration.mark({
          class: "md-preview-link " + part.className, attributes,
        }).range(part.from, part.to);
      }
      const href = links === "only" ? undefined : part.href;
      return Decoration.mark({
        tagName: href ? "a" : "span",
        class: "md-preview-link",
        attributes: part.objectLink
          ? {
              role: "link",
              tabindex: "0",
              "data-miracle-object": part.objectLink,
            }
          : href
            ? { href, target: "_blank", rel: "noopener noreferrer" }
            : {},
      }).range(part.from, part.to);
    }
    return Decoration.mark({ class: part.className }).range(part.from, part.to);
  });
  return Decoration.set(ranges, true);
}

function insertTableBreak(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return false;
  const { tree } = state.field(previewField);
  for (const { from, to } of state.selection.ranges) {
    let node = tree.resolveInner(from, 1);
    if (node.name === "Table" || node.name === "Document")
      node = tree.resolveInner(from, -1);
    while (node.parent && node.name !== "TableRow" && node.name !== "TableHeader")
      node = node.parent;
    if (node.name !== "TableRow" && node.name !== "TableHeader") return false;
    if (to > node.to || node.getChildren("TableDelimiter").some(
      delimiter => delimiter.from < to && delimiter.to > from,
    )) return false;
  }
  view.dispatch(state.replaceSelection("<br>"), { scrollIntoView: true, userEvent: "input" });
  return true;
}

const previewField = StateField.define<{
  tree: Tree;
  focused: boolean;
  decorations: DecorationSet;
}>({
  create(state) {
    const tree = parseMarkdownPreview(state.doc.toString());
    return {
      tree,
      focused: false,
      decorations: decorationsFor(state, false, tree),
    };
  },
  update(previous, transaction) {
    let focused = previous.focused;
    for (const effect of transaction.effects)
      if (effect.is(focusPreview)) focused = effect.value;
    if (
      !transaction.docChanged &&
      !transaction.selection &&
      focused === previous.focused &&
      !transaction.reconfigured
    )
      return previous;
    const tree = transaction.docChanged
      ? parseMarkdownPreview(transaction.newDoc.toString())
      : previous.tree;
    return {
      tree,
      focused,
      decorations: decorationsFor(transaction.state, focused, tree),
    };
  },
  provide: (field) =>
    EditorView.decorations.from(field, (value) => value.decorations),
});

export interface MarkdownEditorSnapshot {
  doc: string;
  selection: unknown;
  history: unknown;
}

export type MarkdownEditorProps = {
  value: string;
  /** Editor-specific commands installed once, when the view is created. */
  extensions?: Extension;
  deferEditor?: boolean;
  focusOnActivate?: boolean;
  onChange: (value: string) => void;
  readOnly: boolean;
  ariaLabel?: string;
  onSave?: () => void;
  onCursorChange?: (position: { lineNumber: number; column: number }) => void;
  maxLength?: number;
  allowResultEmbeds?: boolean;
  allowObjectLinks?: ObjectLinkMode;
  wikiLinks?: MarkdownFileLinks;
  onInsertionCaret?: (position: number) => void;
  resultReveal?: { position: number };
  onResultRevealed?: () => void;
  revealRequest?: TextSearchRevealRequest & { signal?: AbortSignal };
  onRevealComplete?: (requestId: string, found: boolean) => void;
  initialSnapshot?: MarkdownEditorSnapshot;
  onSnapshot?: (snapshot: MarkdownEditorSnapshot) => void;
};

export default function MarkdownEditor({
  value,
  extensions,
  deferEditor = false,
  focusOnActivate = false,
  onChange,
  readOnly,
  ariaLabel = "Текст Markdown",
  onSave,
  onCursorChange,
  maxLength = MAX_MARKDOWN_LENGTH,
  allowResultEmbeds = false,
  allowObjectLinks = false,
  wikiLinks,
  onInsertionCaret,
  resultReveal,
  onResultRevealed,
  revealRequest,
  onRevealComplete,
  initialSnapshot,
  onSnapshot,
}: MarkdownEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [requestedFocus, setRequestedFocus] = useState(false);
  const activate = !deferEditor || requestedFocus;
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const revealedRequest = useRef<string | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorChangeRef = useRef(onCursorChange);
  const insertionCaretRef = useRef(onInsertionCaret);
  insertionCaretRef.current = onInsertionCaret;
  const maxLengthRef = useRef(maxLength);
  const readOnlyCompartment = useRef(new Compartment());
  const labelCompartment = useRef(new Compartment());
  const wikiCompartment = useRef(new Compartment());
  const { path, scope, connectionId } = wikiLinks?.location ?? {};
  const wikiExtension = useMemo(() => path
    ? [fileLinks.of(true), markdownWikiCompletion({ path, scope, connectionId })]
    : [], [path, scope, connectionId]);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorChangeRef.current = onCursorChange;
  maxLengthRef.current = maxLength;
  const reportCursor = (state: EditorState) => {
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    onCursorChangeRef.current?.({
      lineNumber: line.number,
      column: head - line.from + 1,
    });
  };
  useLayoutEffect(() => {
    if (!host.current || !activate) return;
    const config = {
      doc: value,
      extensions: [
        EditorState.lineSeparator.of("\n"),
        readOnlyCompartment.current.of([
          EditorState.readOnly.of(readOnly),
          EditorView.editable.of(!readOnly),
        ]),
        EditorState.allowMultipleSelections.of(true),
        markdownLanguage,
        history(),
        extensions ?? [],
        wikiCompartment.current.of(wikiExtension),
        keymap.of([
          { key: "Shift-Enter", run: insertTableBreak },
          { mac: "Mod-Backspace", run: deleteLine, preventDefault: true },
          {
            key: "Mod-s",
            run: () => {
              if (!onSaveRef.current) return false;
              onSaveRef.current();
              return true;
            },
          },
          ...historyKeymap,
          ...defaultKeymap,
        ]),
        EditorState.transactionFilter.of((transaction) =>
          transaction.docChanged &&
          transaction.newDoc.length > maxLengthRef.current
            ? []
            : transaction,
        ),
        resultEmbeds.of(allowResultEmbeds),
        objectLinks.of(allowObjectLinks),
        previewField,
        EditorView.lineWrapping,
        labelCompartment.current.of(
          EditorView.contentAttributes.of({
            "aria-label": ariaLabel,
            role: "textbox",
            "aria-multiline": "true",
            spellcheck: "true",
          }),
        ),
        EditorView.domEventHandlers({
          focus: (_event, editor) => {
            // CM computes the clicked selection during mousedown. Revealing the old
            // cursor line synchronously would change layout before that computation.
            queueMicrotask(() => {
              if (editor.hasFocus && editor.dom.isConnected)
                editor.dispatch({ effects: focusPreview.of(true) });
            });
          },
          blur: (_event, editor) => {
            editor.dispatch({ effects: focusPreview.of(false) });
          },
          click: (event, editor) => {
            if (
              !editor.state.readOnly &&
              (event.target as HTMLElement).closest("a")
            )
              event.preventDefault();
          },
        }),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.every((transaction) =>
              transaction.annotation(externalUpdate),
            )
          )
            onChangeRef.current(update.state.doc.toString());
          if (update.docChanged || update.selectionSet) {
            reportCursor(update.state);
            if (update.view.hasFocus)
              insertionCaretRef.current?.(update.state.selection.main.to);
          }
        }),
      ],
    };
    let state = initialSnapshot
      ? EditorState.fromJSON(initialSnapshot, config, snapshotFields)
      : EditorState.create(config);
    if (initialSnapshot && initialSnapshot.doc !== value) {
      // Import edits made in the other editor as a separate undo step.
      state = state.update({
        changes: externalDocumentChange(initialSnapshot.doc, value),
        annotations: isolateHistory.of("full"),
        filter: false,
      }).state;
    }
    const view = new EditorView({
      parent: host.current,
      state,
    });
    viewRef.current = view;
    if (requestedFocus) {
      const position = pointer.current && view.posAtCoords(pointer.current);
      if (position != null) view.dispatch({ selection: { anchor: position } });
      view.focus();
    }
    reportCursor(view.state);
    return () => {
      viewRef.current = null;
      if (onSnapshot) onSnapshot(view.state.toJSON(snapshotFields));
      view.destroy();
    };
    // A mounted card owns one editor. Current callbacks and external values are synced separately.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activate]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (view && wikiCompartment.current.get(view.state) !== wikiExtension)
      view.dispatch({ effects: wikiCompartment.current.reconfigure(wikiExtension) });
  }, [wikiExtension]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const changes =
      view.state.doc.toString() !== value
        ? externalDocumentChange(view.state.doc.toString(), value)
        : undefined;
    const effects =
      view.state.readOnly !== readOnly
        ? [
            readOnlyCompartment.current.reconfigure([
              EditorState.readOnly.of(readOnly),
              EditorView.editable.of(!readOnly),
            ]),
          ]
        : [];
    if (changes || effects.length)
      view.dispatch({
        changes,
        effects,
        annotations: [
          externalUpdate.of(true),
          Transaction.addToHistory.of(false),
        ],
      });
  }, [value, readOnly]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (
      !view ||
      !revealRequest ||
      revealRequest.signal?.aborted ||
      revealedRequest.current === revealRequest.requestId
    )
      return;
    revealedRequest.current = revealRequest.requestId;
    const { line, match } = revealRequest;
    let range;
    if (line !== undefined && line >= 1 && line <= view.state.doc.lines) {
      const { from, to } = view.state.doc.line(line);
      range = { start: from, end: to };
    } else if (match) range = resolveSearchMatch(view.state.doc.toString(), match);
    if (range) {
      view.dispatch({
        selection: { anchor: range.start, head: range.end },
        effects: EditorView.scrollIntoView(range.start, { y: "center" }),
      });
    }
    view.focus();
    onRevealComplete?.(revealRequest.requestId, Boolean(range) || (!revealRequest.match && revealRequest.line === undefined));
  }, [revealRequest, value, onRevealComplete]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !focusOnActivate) return;
    let active = true;
    // The parent portal attaches and reveals its host in its own layout effect.
    queueMicrotask(() => {
      if (active && view.dom.isConnected && !view.dom.closest("[hidden], [inert]"))
        view.focus();
    });
    return () => { active = false; };
  }, [activate, focusOnActivate]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !resultReveal) return;
    const at = Math.min(resultReveal.position, view.state.doc.length);
    // Keep the new block rendered while bringing it and its following caret into view.
    view.dispatch({
      selection: { anchor: at },
      effects: EditorView.scrollIntoView(at, { y: "center" }),
    });
    insertionCaretRef.current?.(at);
    onResultRevealed?.();
  }, [resultReveal, onResultRevealed]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || view.contentDOM.getAttribute("aria-label") === ariaLabel) return;
    view.dispatch({
      effects: labelCompartment.current.reconfigure(
        EditorView.contentAttributes.of({
          "aria-label": ariaLabel,
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "true",
        }),
      ),
    });
  }, [ariaLabel]);

  // Capture before CodeMirror reveals the source line and removes the clicked mark.
  function followWiki(event: MouseEvent<HTMLDivElement>) {
    if (!wikiLinks || event.button !== 0) return;
    const link = (event.target as Element).closest<HTMLElement>("[data-md-wiki]");
    if (!link?.dataset.mdWiki ||
        (!link.classList.contains("md-wiki-link") && !event.metaKey && !event.ctrlKey)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click" && event.detail < 2) wikiLinks.open(link.dataset.mdWiki);
  }
  return (
    <div
      ref={host}
      onMouseDownCapture={followWiki}
      onClickCapture={followWiki}
      onKeyDownCapture={event => {
        if (!wikiLinks || (event.key !== "Enter" && event.key !== " ")) return;
        const link = (event.target as Element).closest<HTMLElement>('[role="link"][data-md-wiki]');
        if (!link?.dataset.mdWiki) return;
        event.preventDefault();
        event.stopPropagation();
        wikiLinks.open(link.dataset.mdWiki);
      }}
      className={`board-markdown-editor nodrag nopan nowheel nokey${readOnly ? " is-readonly" : ""}`}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
      onKeyPress={(event) => event.stopPropagation()}
    >
      {!activate && (
        <div
          className="board-markdown-source"
          role="textbox"
          aria-multiline="true"
          aria-readonly={readOnly}
          aria-label={ariaLabel}
          tabIndex={0}
          onPointerDown={(event) => {
            pointer.current = { x: event.clientX, y: event.clientY };
          }}
          onFocus={() => setRequestedFocus(true)}
        >{value}</div>
      )}
    </div>
  );
}
