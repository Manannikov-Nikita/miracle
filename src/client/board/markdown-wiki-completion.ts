import {
  acceptCompletion,
  autocompletion,
  closeCompletion,
  completionKeymap,
  completionStatus,
  pickedCompletion,
  type Completion,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { isolateHistory } from "@codemirror/commands";
import { Prec, type EditorState, type Extension } from "@codemirror/state";
import { keymap, tooltips, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { wikiCompletion } from "../markdown-wiki";
import { searchWikiFiles, wikiName, wikiTarget, type WikiLocation } from "../wiki-files";
import "./markdown-wiki-completion.css";

function fileIcon(doc: Document, name: string) {
  const ns = "http://www.w3.org/2000/svg";
  const icon = doc.createElementNS(ns, "svg");
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(ns, "path");
  path.setAttribute("d",
    /\.ipynb$/i.test(name) ? "M3 2h10v12H3z M6 2v12 M8 5h3" :
    /\.(sql|pyw?)$/i.test(name) ? "M4 5 1 8l3 3 M12 5l3 3-3 3 M10 2 6 14" :
    /\.board\.json$/i.test(name) ? "M2 2h5v5H2z M9 2h5v5H9z M2 9h5v5H2z M9 9h5v5H9z" :
    /\.presentation\.json$/i.test(name) ? "M1 3h14v8H1z M8 1v2 M6 11l-2 3 M10 11l2 3" :
    "M3 1h6l4 4v10H3z M9 1v4h4 M6 8h4 M6 11h4",
  );
  icon.append(path);
  return icon;
}

export function markdownWikiCompletion(location: WikiLocation): Extension {
  // CodeMirror aborts on edits and cursor changes. Also cancel in-flight
  // requests on Escape, loss of focus, locking, and changing documents.
  const requests = ViewPlugin.fromClass(class {
    pending = new Set<AbortController>();
    abort() {
      for (const controller of this.pending) controller.abort();
      this.pending.clear();
    }
    update({ view, state, startState, focusChanged }: ViewUpdate): void {
      if (!completionStatus(state)) this.abort();
      if ((focusChanged && !view.hasFocus) || (state.readOnly && !startState.readOnly)) {
        this.abort();
        queueMicrotask(() => {
          if (view.plugin(requests) && (!view.hasFocus || view.state.readOnly))
            closeCompletion(view);
        });
      }
    }
    destroy() { this.abort(); }
  });

  // Let CodeMirror show the first response while the other source is still
  // loading. Both sources share the same Markdown parse for this caret.
  const links = new WeakMap<EditorState, ReturnType<typeof wikiCompletion>>();
  const source = (scope: "project" | "jupyter"): CompletionSource => async context => {
    const { state, pos, view } = context;
    const owner = view?.plugin(requests);
    if (!view?.hasFocus || !owner || state.readOnly ||
        state.selection.ranges.length !== 1 || !state.selection.main.empty) return null;
    // Avoid parsing the whole Markdown file on ordinary keystrokes.
    const lineStart = Math.max(state.doc.lineAt(pos).from, pos - 4098);
    if (!state.sliceDoc(lineStart, pos).includes("[[")) return null;
    if (!links.has(state)) links.set(state, wikiCompletion(state.doc.toString(), pos));
    const link = links.get(state);
    if (!link) return null;

    const controller = new AbortController();
    owner.pending.add(controller);
    context.addEventListener("abort", () => controller.abort(), { onDocChange: true });
    try {
      const { files } = await searchWikiFiles(location, link.query, controller.signal, { scope });
      if (controller.signal.aborted || !files.length) return null;
      return {
        from: link.start,
        to: link.end,
        filter: false,
        options: files.map((file): Completion => ({
          label: wikiName(file.path),
          detail: file.path.slice(0, Math.max(0, file.path.lastIndexOf("/"))),
          type: file.scope,
          apply(editor, option, from, to) {
            if (editor.state.readOnly || !editor.plugin(requests)) return;
            const insert = "[[" + wikiTarget(file, location) + link.alias + "]]";
            editor.dispatch({
              changes: { from, to, insert },
              selection: { anchor: from + insert.length },
              userEvent: "input.complete",
              annotations: [pickedCompletion.of(option), isolateHistory.of("full")],
              scrollIntoView: true,
            });
          },
        })),
      };
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      return null;
    } finally {
      owner.pending.delete(controller);
    }
  };

  return [
    requests,
    tooltips({ parent: document.body, position: "fixed" }),
    autocompletion({
      override: !location.connectionId ? [source("project")]
        : location.scope === "project" ? [source("project"), source("jupyter")]
        : [source("jupyter"), source("project")],
      updateSyncTime: 50,
      activateOnTypingDelay: 140,
      interactionDelay: 0,
      defaultKeymap: false,
      icons: false,
      tooltipClass: () => "markdown-wiki-menu",
      addToOptions: [
        { position: 20, render: (option, _, view) => fileIcon(view.dom.ownerDocument, option.label) },
        { position: 90, render(option, _, view) {
          const scope = view.dom.ownerDocument.createElement("small");
          scope.textContent = option.type === "project" ? "Проект" : "Jupyter";
          return scope;
        } },
      ],
    }),
    Prec.highest(keymap.of([
      { key: "Tab", run: acceptCompletion },
      // Keep macOS Option-based accent keys available in prose.
      ...completionKeymap.filter(binding => binding.key),
    ])),
  ];
}
