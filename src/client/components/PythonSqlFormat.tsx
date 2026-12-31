import { useEffect } from "react";
import { TextAlignLeft } from "@phosphor-icons/react";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import type { Engine } from "../../shared/types";
import { useSqlFormatPreferences } from "../sql-format-preferences";
import { loadedMonaco } from "./DeferredEditor";
import { IconButton } from "./UI";

const actionId = "miracle.formatPythonSql";
const label = "Форматировать SQL в тройных кавычках";

export interface PythonSqlOptions {
  engine?: Engine;
  onNotify: (message: string, type: "error") => void;
}

/** Project and remote Jupyter files have independent Monaco editor lifecycles. */
export default function PythonSqlFormat({
  editor,
  modelPath,
  options,
  readOnly,
  locked,
}: {
  editor: Monaco.editor.IStandaloneCodeEditor | null;
  modelPath: string;
  options: PythonSqlOptions;
  readOnly: boolean;
  locked?: () => boolean;
}) {
  const { engine = "clickhouse", onNotify } = options;
  const { settings } = useSqlFormatPreferences(engine);
  const disabled = readOnly || settings.disabled;
  useEffect(() => {
    const monaco = loadedMonaco();
    if (!editor || !monaco || disabled) return;
    let disposed = false;
    const action = editor.addAction({
      id: actionId,
      label,
      keybindings: [
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Alt | monaco.KeyCode.KeyL,
      ],
      contextMenuGroupId: "1_modification",
      contextMenuOrder: 1,
      run: async () => {
        const model = editor.getModel();
        const selection = editor.getSelection();
        if (
          !model ||
          !selection ||
          locked?.() ||
          editor.getSelections()?.length !== 1 ||
          model.uri.toString() !== monaco.Uri.parse(modelPath).toString()
        )
          return;
        const version = model.getVersionId();
        try {
          // A different file or selection may own the editor by the time the
          // Python parser loads. Never apply the old request to a new target.
          const { formatPythonSql } = await import("../python-sql-format");
          if (
            disposed ||
            locked?.() ||
            editor.getModel() !== model ||
            model.getVersionId() !== version ||
            editor.getSelections()?.length !== 1 ||
            !editor.getSelection()?.equalsSelection(selection)
          )
            return;
          const edit = formatPythonSql(
            model.getValue(),
            {
              from: model.getOffsetAt(selection.getStartPosition()),
              to: model.getOffsetAt(selection.getEndPosition()),
            },
            engine,
            settings,
          );
          if (!edit) return;
          const range = monaco.Range.fromPositions(
            model.getPositionAt(edit.from),
            model.getPositionAt(edit.to),
          );
          const backwards =
            selection.getDirection() === monaco.SelectionDirection.RTL;
          const head = backwards ? edit.anchor : edit.head;
          editor.pushUndoStop();
          editor.executeEdits(actionId, [{ range, text: edit.insert }], () => [
            monaco.Selection.fromPositions(
              model.getPositionAt(backwards ? edit.head : edit.anchor),
              model.getPositionAt(head),
            ),
          ]);
          editor.pushUndoStop();
          editor.revealPositionInCenterIfOutsideViewport(
            model.getPositionAt(head),
          );
        } catch (error) {
          if (!disposed)
            onNotify(
              `Не удалось форматировать SQL: ${(error as Error).message}`,
              "error",
            );
        }
      },
    });
    return () => {
      disposed = true;
      action.dispose();
    };
  }, [editor, disabled, engine, settings, onNotify, modelPath, locked]);

  return (
    <IconButton
      label={label}
      data-shortcut="Mod+Alt+L"
      disabled={!editor || disabled}
      onClick={() => {
        editor?.focus();
        void editor?.getAction(actionId)?.run();
      }}
    >
      <TextAlignLeft size={16} />
    </IconButton>
  );
}
