import { useLayoutEffect, useRef } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  type CompletionSource,
} from "@codemirror/autocomplete";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  toggleLineComment,
  undo,
} from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from "@codemirror/language";
import { python, pythonLanguage } from "@codemirror/lang-python";
import {
  Annotation,
  Compartment,
  EditorState,
  Prec,
  Transaction,
} from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import {
  isSplitCell,
  runCellMode,
  type RunCellMode,
} from "./notebook-shortcuts";
import type { JupyterCompletion } from "../../shared/jupyter";

export interface PythonCellProps {
  value: string;
  label: string;
  readOnly: boolean;
  onChange: (value: string) => void;
  onRun: (mode: RunCellMode) => void;
  onCommandMode?: () => void;
  onSplit?: (cursorPos: number) => void;
  onComplete: (
    code: string,
    cursorPos: number,
    explicit: boolean,
    signal: AbortSignal,
  ) => Promise<JupyterCompletion | null>;
}

const external = Annotation.define<boolean>();
const access = new Compartment();

function accessMode(readOnly: boolean, label: string) {
  return [
    EditorState.readOnly.of(readOnly),
    EditorView.contentAttributes.of({
      role: "textbox",
      "aria-label": label,
      "aria-multiline": "true",
      "aria-readonly": String(readOnly),
      "aria-keyshortcuts":
        "Control+Space Control+Enter Meta+Enter Shift+Enter Alt+Enter Escape",
      spellcheck: "false",
      autocapitalize: "off",
      autocorrect: "off",
    }),
  ];
}

function remoteCompletion(
  request: PythonCellProps["onComplete"],
): CompletionSource {
  return async (context) => {
    if (
      context.state.readOnly ||
      (!context.explicit && !context.matchBefore(/[.\p{ID_Continue}]+$/u))
    )
      return null;
    const controller = new AbortController();
    context.addEventListener("abort", () => controller.abort(), {
      onDocChange: true,
    });
    const code = context.state.doc.toString();
    try {
      const result = await request(
        code,
        context.pos,
        context.explicit,
        controller.signal,
      );
      if (
        context.aborted ||
        !result ||
        !result.matches.length ||
        result.cursorStart < 0 ||
        result.cursorStart > context.pos ||
        result.cursorEnd < context.pos ||
        result.cursorEnd > code.length
      )
        return null;
      return {
        from: result.cursorStart,
        to: result.cursorEnd,
        options: result.matches.map((label) => ({
          label,
          detail: "ядро",
          boost: 30,
        })),
      };
    } catch {
      // The Python language extension still provides builtins, keywords and local names.
      return null;
    }
  };
}

export function PythonCellEditor(props: PythonCellProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef(props);
  latest.current = props;

  useLayoutEffect(() => {
    if (!host.current) return;
    const view = new EditorView({
      parent: host.current,
      doc: latest.current.value,
      extensions: [
        python(),
        syntaxHighlighting(classHighlighter),
        indentUnit.of("    "),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        history(),
        EditorView.lineWrapping,
        access.of(accessMode(latest.current.readOnly, latest.current.label)),
        pythonLanguage.data.of({
          autocomplete: remoteCompletion((...args) =>
            latest.current.onComplete(...args),
          ),
        }),
        autocompletion({ activateOnTypingDelay: 230, defaultKeymap: false }),
        Prec.highest(
          EditorView.domEventHandlers({
            keydown(event, editor) {
              if (event.isComposing || event.keyCode === 229) return false;
              const mode = runCellMode(event);
              if (mode) {
                if (!event.repeat) {
                  closeCompletion(editor);
                  latest.current.onRun(mode);
                }
                return true;
              }
              if (isSplitCell(event) && latest.current.onSplit) {
                if (!editor.state.readOnly && !event.repeat)
                  latest.current.onSplit(editor.state.selection.main.head);
                return true;
              }
              if (
                event.key === "Escape" &&
                latest.current.onCommandMode &&
                !event.shiftKey &&
                !event.altKey &&
                !event.ctrlKey &&
                !event.metaKey
              ) {
                if (!closeCompletion(editor)) latest.current.onCommandMode();
                return true;
              }
              return false;
            },
          }),
        ),
        keymap.of([
          { key: "Tab", run: acceptCompletion },
          ...completionKeymap,
          ...closeBracketsKeymap,
          indentWithTab,
          ...historyKeymap,
          ...defaultKeymap,
          {
            // Some layouts report a translated key and no legacy keyCode.
            any(editor, event) {
              if (
                event.isComposing ||
                event.altKey ||
                !(event.ctrlKey || event.metaKey)
              )
                return false;
              if (event.code === "Slash" && !event.shiftKey)
                return toggleLineComment(editor);
              const letter = /^[a-z]$/i.test(event.key)
                ? event.key.toLowerCase()
                : "";
              if (event.code === "KeyZ" && (!letter || letter === "z"))
                return event.shiftKey ? redo(editor) : undo(editor);
              if (
                event.code === "KeyY" &&
                (!letter || letter === "y") &&
                !event.shiftKey
              )
                return redo(editor);
              return false;
            },
          },
        ]),
        EditorView.updateListener.of((update) => {
          if (
            update.docChanged &&
            !update.transactions.some((tr) => tr.annotation(external))
          ) {
            latest.current.onChange(update.state.doc.toString());
          }
        }),
      ],
    });
    viewRef.current = view;
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const { value, readOnly, label } = latest.current;
    const changed = value !== view.state.doc.toString();
    const reconfigure =
      readOnly !== view.state.readOnly ||
      label !== view.contentDOM.getAttribute("aria-label");
    if (changed || reconfigure) {
      view.dispatch({
        changes: changed
          ? { from: 0, to: view.state.doc.length, insert: value }
          : undefined,
        effects: reconfigure
          ? access.reconfigure(accessMode(readOnly, label))
          : undefined,
        annotations: [external.of(true), Transaction.addToHistory.of(false)],
      });
      if (readOnly) closeCompletion(view);
    }
  }, [props.value, props.readOnly, props.label]);

  return <div ref={host} className="jupyter-python-editor" />;
}
