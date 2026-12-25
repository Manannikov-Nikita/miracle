import { useLayoutEffect, useRef, useState } from "react";
import { useCodeFont } from "../font-preferences";
import { firstVisibleMatch } from "../components/document-find-matches";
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
  deleteLine,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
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
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import {
  commandKey,
  isSplitCell,
  runCellMode,
  type RunCellMode,
} from "./notebook-shortcuts";
import type { JupyterCompletion } from "../../shared/jupyter";
import { pythonSignatureHelp, type InspectPython } from "./python-signature-help";
import { pythonCompletions } from "./python-completion";
import { notebookSql, notebookSqlSource, selectedSqlFragment, type NotebookSqlSource } from "./notebook-sql";
import { formatPythonSql } from "../python-sql-format";
import type { SqlFormatPreferences } from "../sql-format-preferences";
import {
  pythonCompletionAppearance,
  pythonCompletionPortal,
} from "./completion-appearance";

export interface PythonCellProps {
  value: string;
  findOffsets?: number[];
  activeOffset?: number;
  sqlSource?: NotebookSqlSource;
  sqlFormat?: SqlFormatPreferences;
  onSqlCommandChange?: (command: { run(): void } | null) => void;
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
type CellMatches = { offsets: number[]; active?: number } | undefined;
const setMatches = StateEffect.define<CellMatches>();
const found = Decoration.mark({ class: "document-find-match" });
const current = Decoration.mark({ class: "document-find-match document-find-current" });
const cellMatches = StateField.define<CellMatches>({
  create: () => undefined,
  update(value, transaction) {
    for (const effect of transaction.effects) if (effect.is(setMatches)) return effect.value;
    return transaction.docChanged ? undefined : value;
  },
  provide: (field) => EditorView.decorations.of((view) => {
    const matches = view.state.field(field);
    if (!matches) return Decoration.none;
    const { offsets, active } = matches;
    const marks = [];
    for (const { from, to } of view.visibleRanges) {
      const start = firstVisibleMatch(offsets, from) * 2;
      for (let i = start; i < offsets.length && offsets[i] < to; i += 2) {
        marks.push((i === active ? current : found).range(offsets[i], offsets[i + 1]));
      }
    }
    return Decoration.set(marks);
  }),
});

function cellOptions({ readOnly, label, sqlSource }: PythonCellProps) {
  return [
    notebookSqlSource.of(sqlSource),
    EditorState.readOnly.of(readOnly),
    EditorView.contentAttributes.of({
      role: "textbox",
      "aria-label": label,
      "aria-multiline": "true",
      "aria-readonly": String(readOnly),
      "aria-keyshortcuts":
        "Control+F Meta+F Control+Space Shift+Tab Control+Alt+L Meta+Alt+L Control+Enter Meta+Enter Shift+Enter Alt+Enter Escape",
      spellcheck: "false",
      autocapitalize: "off",
      autocorrect: "off",
    }),
  ];
}

export function PythonCellEditor(props: PythonCellProps) {
  const fontFamily = useCodeFont();
  const [formatError, setFormatError] = useState("");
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
    const formatCommand = {
      run() {
        const { state } = view;
        const fragment = selectedSqlFragment(state);
        const { sqlFormat, sqlSource } = latest.current;
        if (!fragment || sqlFormat?.disabled) return;
        closeCompletion(view);
        signatures.close(view);
        view.focus();
        const selection = state.selection.main;
        try {
          const edit = formatPythonSql(
            state.doc.toString(), selection, sqlSource?.connection.engine ?? "clickhouse",
            sqlFormat ?? {}, fragment,
          );
          if (!edit) return;
          const { from, to, insert, anchor, head } = edit;
          view.dispatch({
            changes: { from, to, insert },
            selection: selection.anchor > selection.head ? { anchor: head, head: anchor } : { anchor, head },
            annotations: isolateHistory.of("full"),
            userEvent: "input.format",
            scrollIntoView: true,
          });
        } catch {
          setFormatError("Не удалось отформатировать SQL. Проверьте синтаксис запроса и выбранный диалект.");
        }
      },
    };
    let canFormat = false;
    const view = new EditorView({
      parent: host.current,
      doc: latest.current.value,
      extensions: [
        Prec.highest(cellMatches),
        python(),
        syntaxHighlighting(classHighlighter),
        // CodeMirror's syntax highlighter already uses Prec.high. SQL marks
        // must be inside the Python string spans so their color takes effect.
        Prec.highest(notebookSql),
        indentUnit.of("    "),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        history(),
        EditorView.lineWrapping,
        access.of(cellOptions(latest.current)),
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
              if (
                event.ctrlKey !== event.metaKey && event.altKey &&
                !event.shiftKey && commandKey(event) === "l" &&
                !(event.ctrlKey && event.getModifierState("AltGraph")) &&
                selectedSqlFragment(editor.state)
              ) {
                if (!event.repeat) formatCommand.run();
                return true;
              }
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
          { mac: "Mod-Backspace", run: deleteLine, preventDefault: true },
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
          if (update.docChanged || update.selectionSet) setFormatError("");
          const available = !!selectedSqlFragment(update.state);
          if (available !== canFormat) {
            canFormat = available;
            latest.current.onSqlCommandChange?.(available ? formatCommand : null);
          }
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
      if (canFormat) latest.current.onSqlCommandChange?.(null);
      completion.cancel();
      helpRef.current = null;
      viewRef.current = null;
      view.destroy();
    };
  }, []);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.requestMeasure();
    void document.fonts?.ready.then(() => {
      if (viewRef.current === view) view.requestMeasure();
    });
  }, [fontFamily]);

  // A completion list can survive a React render. Drop matches from the
  // previous process even when its replacement uses the same kernel name.
  useLayoutEffect(() => {
    if (viewRef.current) {
      closeCompletion(viewRef.current);
      helpRef.current?.close(viewRef.current);
    }
  }, [props.kernelGeneration, props.sqlSource]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const { value, readOnly, label, sqlSource } = latest.current;
    const changed = value !== view.state.doc.toString();
    const reconfigure =
      readOnly !== view.state.readOnly ||
      sqlSource !== view.state.facet(notebookSqlSource) ||
      label !== view.contentDOM.getAttribute("aria-label");
    if (changed || reconfigure) {
      view.dispatch({
        changes: changed
          ? { from: 0, to: view.state.doc.length, insert: value }
          : undefined,
        effects: reconfigure
          ? access.reconfigure(cellOptions(latest.current))
          : undefined,
        annotations: [external.of(true), Transaction.addToHistory.of(false)],
      });
      if (readOnly) closeCompletion(view);
    }
  }, [props.value, props.readOnly, props.label, props.sqlSource]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || (!props.findOffsets && !view.state.field(cellMatches))) return;
    view.dispatch({
      effects: setMatches.of(props.findOffsets && { offsets: props.findOffsets, active: props.activeOffset }),
    });
  }, [props.findOffsets, props.activeOffset]);

  return (
    <>
      <div ref={host} className="jupyter-python-editor" />
      {formatError && <p className="jupyter-error" role="alert">{formatError}</p>}
    </>
  );
}
