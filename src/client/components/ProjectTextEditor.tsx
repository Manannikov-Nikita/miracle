import { useCallback, useEffect, useRef, useState } from "react";
import { deferredDocument } from "./DeferredContent";
import { DeferredEditor as Editor, loadedMonaco } from "./DeferredEditor";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { FloppyDisk } from "@phosphor-icons/react";
import PythonSqlFormat, { type PythonSqlOptions } from "./PythonSqlFormat";
import { ensureFileLanguage } from "../file-highlighting";
import {
  editorModelPath,
  fileLanguage,
  type ProjectFileDraft,
} from "../project-file-drafts";
import { IconButton, Spinner } from "./UI";
import type { MarkdownEditorSnapshot } from "../board/MarkdownEditor";
import type { MarkdownFileLinks } from "../wiki-files";
import { MAX_PROJECT_FILE_BYTES } from "../../shared/project-files";
import "./project-text-editor.css";
import {
  currentAgentWork,
  findAgentWork,
  useAgentWork,
} from "../agents/useAgentWork";
import { useProjectSync } from "../agents/ProjectSync";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import type { TextSearchRevealRequest } from "../../shared/workspace-search";
import { revealMonacoText } from "./text-editor-reveal";

const MarkdownEditor = deferredDocument(() => import("../board/MarkdownEditor").then(module => module.default));

export default function ProjectTextEditor({
  workspaceId,
  file,
  modelPath = editorModelPath(workspaceId, file.id),
  saving,
  readOnly = false,
  sqlFormatting,
  onChange,
  onSave,
  revealRequest,
  onRevealComplete,
  markdownSnapshots,
  wikiLinks,
  onInsertionCaret,
  resultReveal,
  onResultRevealed,
}: {
  workspaceId: string;
  file: ProjectFileDraft;
  modelPath?: string;
  saving: boolean;
  readOnly?: boolean;
  sqlFormatting?: PythonSqlOptions;
  onChange: (value: string) => void;
  onSave: () => void;
  revealRequest?: TextSearchRevealRequest;
  onRevealComplete?: (requestId: string, found: boolean) => void;
  markdownSnapshots?: Map<string, MarkdownEditorSnapshot>;
  wikiLinks?: MarkdownFileLinks;
  onInsertionCaret?: (position: number) => void;
  resultReveal?: {position: number};
  onResultRevealed?: () => void;
}) {
  const project = useProjectSync();
  const work = useAgentWork(
    file.deleted ? null : { kind: "file", id: file.path },
  );
  const applyingDraft = useRef(false);
  const locked = useCallback(
    () =>
      readOnly ||
      Boolean(
        !file.deleted &&
        findAgentWork(currentAgentWork(project), { kind: "file", id: file.path }),
      ),
    [readOnly, file.deleted, file.path, project],
  );
  const change = (value: string) => {
    if (!applyingDraft.current && !locked()) onChange(value);
  };
  const saveFile = () => {
    if (!file.deleted && !locked()) onSave();
  };
  const save = useRef(onSave);
  save.current = saveFile;
  const language = fileLanguage(file.path);
  const isMarkdown = language === "markdown";
  const [ready, setReady] = useState(false);
  const modelLanguage = ready ? language : "plaintext";
  const [cursor, setCursor] = useState({ lineNumber: 1, column: 1 });
  const [editor, setEditor] =
    useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const syncModel = useRef<
    (editor: Monaco.editor.IStandaloneCodeEditor) => void
  >(() => {});
  syncModel.current = (editor) => {
    const model = editor.getModel();
    const monaco = loadedMonaco();
    if (!model || !monaco) return;
    monaco.editor.setModelLanguage(model, modelLanguage);
    if (model.getValue() === file.content) return;
    applyingDraft.current = true;
    try {
      model.pushStackElement();
      model.pushEditOperations(
        null,
        [{ range: model.getFullModelRange(), text: file.content }],
        () => null,
      );
      model.pushStackElement();
    } finally {
      applyingDraft.current = false;
    }
  };
  const revealedRequest = useRef<string | null>(null);
  useEffect(() => {
    const model = editor?.getModel();
    const monaco = loadedMonaco();
    if (
      !monaco ||
      isMarkdown ||
      !editor ||
      !model ||
      !revealRequest ||
      revealedRequest.current === revealRequest.requestId ||
      model.uri.toString() !== monaco.Uri.parse(modelPath).toString()
    )
      return;
    revealedRequest.current = revealRequest.requestId;
    const found = revealMonacoText(editor, revealRequest);
    onRevealComplete?.(revealRequest.requestId, found);
  }, [
    editor,
    isMarkdown,
    revealRequest,
    file.path,
    file.id,
    file.content,
    modelPath,
    onRevealComplete,
  ]);
  useEffect(() => {
    if (!editor) return;
    const updateCursor = () =>
      setCursor(editor.getPosition() ?? { lineNumber: 1, column: 1 });
    updateCursor();
    const listeners = [
      editor.onDidChangeCursorPosition(updateCursor),
      editor.onDidChangeModel(() => {
        syncModel.current(editor);
        updateCursor();
      }),
    ];
    return () => listeners.forEach((listener) => listener.dispose());
  }, [editor]);
  useEffect(() => {
    if (isMarkdown) {
      setEditor(null);
      return;
    }
    let mounted = true;
    void ensureFileLanguage().then(() => {
      if (mounted) setReady(true);
    }).catch(() => { /* Keep the editable plaintext model if tokenizers are unavailable. */ });
    return () => {
      mounted = false;
    };
  }, [isMarkdown]);
  return (
    <>
      <div className="sql-toolbar">
        <div className="sql-toolbar-context">
          <span
            className="project-file-path"
            data-tooltip={file.path}
            style={{
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              minWidth: 0,
            }}
          >
            {file.path}
          </span>
        </div>
        <AgentWorkIndicator work={work} />
        {language === "python" && sqlFormatting && (
          <PythonSqlFormat
            editor={editor}
            modelPath={modelPath}
            options={sqlFormatting}
            readOnly={readOnly || Boolean(work)}
            locked={locked}
          />
        )}
        <IconButton
          label="Сохранить файл"
          data-shortcut="Mod+S"
          disabled={readOnly || file.deleted || saving || Boolean(work)}
          onClick={saveFile}
        >
          {saving ? <Spinner /> : <FloppyDisk size={16} />}
        </IconButton>
      </div>
      <div
        className={`editor-area project-text-editor${work ? " agent-work-active" : ""}`}
        style={workStyle(work)}
      >
        {isMarkdown ? (
          <div className="project-markdown-file">
            <MarkdownEditor
              key={`${workspaceId}:${file.id}`}
              value={file.content}
              wikiLinks={wikiLinks}
              onChange={change}
              readOnly={readOnly || Boolean(work)}
              ariaLabel={`Редактор файла ${file.path}`}
              onSave={saveFile}
              onCursorChange={setCursor}
              onInsertionCaret={onInsertionCaret}
              resultReveal={resultReveal}
              onResultRevealed={onResultRevealed}
              allowResultEmbeds
              maxLength={MAX_PROJECT_FILE_BYTES}
              revealRequest={revealRequest}
              onRevealComplete={onRevealComplete}
              initialSnapshot={markdownSnapshots?.get(file.id)}
              onSnapshot={
                markdownSnapshots
                  ? (snapshot) => markdownSnapshots.set(file.id, snapshot)
                  : undefined
              }
            />
          </div>
        ) : (
          <Editor
            path={modelPath}
            value={file.content}
            language={modelLanguage}
            onChange={(value) => change(value ?? "")}
            saveViewState
            keepCurrentModel
            onMount={(editor, monaco) => {
              syncModel.current(editor);
              setEditor(editor);
              const saveAction = editor.addAction({
                id: "miracle.saveProjectText",
                label: "Сохранить файл",
                keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
                run: () => save.current(),
              });
              editor.onDidDispose(() => saveAction.dispose());
            }}
            loading={
              <div className="editor-loading">
                <Spinner /> Открываем файл…
              </div>
            }
            options={{
              readOnly: readOnly || Boolean(work),
              fontSize: 13,
              lineHeight: 23,
              minimap: { enabled: false },
              scrollBeyondLastLine: false,
              automaticLayout: true,
              padding: { top: 18, bottom: 14 },
              tabSize: 4,
              ariaLabel: `Редактор файла ${file.path}`,
              stickyScroll: { enabled: false },
            }}
          />
        )}
        <div className="editor-status">
          <span>
            {isMarkdown
              ? "Markdown"
              : language === "plaintext"
                ? "Текст"
                : language}
          </span>
          <span>
            {file.deleted
              ? "Черновик · "
              : file.content !== file.savedContent
                ? "Есть изменения · "
                : "Сохранён · "}
            Стр {cursor.lineNumber}, стлб {cursor.column}
            <span className="footer-divider" />
            UTF-8
          </span>
        </div>
      </div>
    </>
  );
}
