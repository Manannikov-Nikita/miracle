import { useLayoutEffect, useRef } from "react";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  closeCompletion,
  completionKeymap,
  completionStatus,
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
import { python } from "@codemirror/lang-python";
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
import { pythonSignatureHelp, type InspectPython } from "./python-signature-help";
import { pythonCompletions } from "./python-completion";
import {
  pythonCompletionAppearance,
  pythonCompletionPortal,
} from "./completion-appearance";

export interface PythonCellProps {
  value: string;
  label: string;
  readOnly: boolean;
  kernelGeneration?: number;
  onChange: (value: string) => void;
  onRun: (mode: RunCellMode) => void;
  onCommandMode?: () => void;
  onSplit?: (cursorPos: number) => void;
  onInspect?: InspectPython;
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
        "Control+Space Shift+Tab Control+Enter Meta+Enter Shift+Enter Alt+Enter Escape",
      spellcheck: "false",
      autocapitalize: "off",
      autocorrect: "off",
    }),
  ];
}

export function PythonCellEditor(props: PythonCellProps) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const helpRef = useRef<ReturnType<typeof pythonSignatureHelp> | null>(null);
  const latest = useRef(props);
  latest.current = props;

  useLayoutEffect(() => {
    if (!host.current) return;
    const completion = pythonCompletions((...args) =>
      latest.current.onComplete(...args),
    );
    const signatures = pythonSignatureHelp((...args) => latest.current.onInspect?.(...args) ?? Promise.resolve(null));
    helpRef.current = signatures;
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
        pythonCompletionPortal(host.current.ownerDocument),
        signatures.extension,
        autocompletion({
          ...pythonCompletionAppearance,
          override: completion.sources,
          activateOnTypingDelay: 120,
          updateSyncTime: 0,
          filterStrict: true,
          interactionDelay: 0,
          defaultKeymap: false,
        }),
        Prec.highest(
          EditorView.domEventHandlers({
            keydown(event, editor) {
              if (event.isComposing || event.keyCode === 229) return false;
              const mode = runCellMode(event);
              if (mode) {
                if (!event.repeat) {
                  closeCompletion(editor);
                  signatures.close(editor);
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
                const closedSignature = signatures.close(editor);
                if (!closeCompletion(editor) && !closedSignature) latest.current.onCommandMode();
                return true;
              }
              return false;
            },
          }),
        ),
        keymap.of([
          { key: "Shift-Tab", run: (editor) => signatures.close(editor) || signatures.open(editor) },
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
          if (!completionStatus(update.state)) completion.cancel();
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
      completion.cancel();
      helpRef.current = null;
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  // A completion list can survive a React render. Drop matches from the
  // previous process even when its replacement uses the same kernel name.
  useLayoutEffect(() => {
    if (viewRef.current) {
      closeCompletion(viewRef.current);
      helpRef.current?.close(viewRef.current);
    }
  }, [props.kernelGeneration]);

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
