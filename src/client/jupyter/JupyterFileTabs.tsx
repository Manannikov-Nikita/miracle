import { monacoTheme, readAppearance, useAnimationsEnabled } from "../appearance";
import { useCodeFont } from "../font-preferences";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as Monaco from "monaco-editor/editor/editor.api.js";
import { MonacoHost } from "../components/DeferredEditor";
import type { SqlColumnId as Column } from "../components/sql-column-layout";
import { useDocumentFindShortcut } from "../components/DocumentFind";
import MonacoDocumentFind from "../components/MonacoDocumentFind";
import PythonSqlFormat, { type PythonSqlOptions } from "../components/PythonSqlFormat";
import { deferredDocument } from "../components/DeferredContent";
import { revealMonacoText, type EditorLinkNavigation } from "../components/text-editor-reveal";
import { DownloadSimple, File, FloppyDisk } from "@phosphor-icons/react";
import {
  MAX_JUPYTER_TEXT_FILE_BYTES,
  type JupyterConnection,
  type JupyterDirectoryRename,
  type JupyterFileDocument,
  type JupyterFileTarget,
} from "../../shared/jupyter";
import { useFileAutosave } from "../use-file-autosave";
import { notebookFileLocks } from "../agents/useAgentWork";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import type { AgentEntityWork } from "../../shared/agent-work";
import { api } from "../api";
import type { MarkdownFileLinks } from "../wiki-files";
import { IconButton, Spinner } from "../components/UI";
import { ensureFileLanguage } from "../file-highlighting";
import { fileLanguage, projectPathContains } from "../project-file-drafts";
import { jupyterFileUrl } from "./jupyter-files";
import "../components/project-text-editor.css";
import "./jupyter-file.css";

const MarkdownEditor = deferredDocument(() => import("../board/MarkdownEditor").then(module => module.default));

type FileTab = {
  fileScope: string;
  id: string;
  workspaceId: string;
  target: JupyterFileTarget;
  column: Column;
  document?: JupyterFileDocument;
  draft?: string;
  error?: string;
  saving?: boolean;
  deleted?: boolean;
};

const isDirty = (tab: FileTab) =>
  tab.document?.kind === "text" && tab.draft !== tab.document.content;

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const editorPath = (id: string) =>
  "miracle-jupyter-file://editor/" + encodeURIComponent(id);

export function useJupyterFileTabs(
  workspaceId: string,
  connection: JupyterConnection | null,
) {
  const connectionId = connection?.id;
  const [files, setFiles] = useState<FileTab[]>([]);
  const latest = useRef<FileTab[]>([]);
  const loading = useRef(new Map<string, AbortController>());
  const opening = useRef(new Set<{ target: JupyterFileTarget; moved: boolean }>());
  const saves = useRef(new Map<string, Promise<void>>());
  const claims = useRef(new Map<string, AgentEntityWork>());
  const disconnectLock = useRef<string | undefined>(undefined);
  const [disconnecting, setDisconnecting] = useState<string>();
  const dirty = files.some(
    (tab) => tab.workspaceId === workspaceId && isDirty(tab),
  );

  useEffect(() => {
    const requests = loading.current;
    const scoped = latest.current.filter(
      (tab) => tab.workspaceId === workspaceId,
    );
    if (scoped.length !== latest.current.length) {
      latest.current = scoped;
      setFiles(scoped);
    }
    return () => {
      for (const controller of requests.values()) controller.abort();
      requests.clear();
    };
  }, [workspaceId]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function write(updated: FileTab[]) {
    latest.current = updated;
    setFiles(updated);
  }
  function patch(id: string, changes: Partial<FileTab>) {
    const previous = latest.current;
    if (!previous.some((tab) => tab.id === id)) return;
    write(
      previous.map((tab) => (tab.id === id ? { ...tab, ...changes } : tab)),
    );
  }
  function workFor(tab: FileTab) {
    const work = claims.current.get(tab.target.path);
    if (!tab.deleted && tab.target.connectionId === connectionId &&
        work?.target.kind === "notebook" && work.target.connectionId === connectionId)
      return work;
  }
  function onFileWork(id: string, locks: AgentEntityWork[]) {
    if (id !== connectionId) return;
    const previous = claims.current;
    const next = notebookFileLocks(locks, id);
    claims.current = next;
    if (!previous.size && !next.size) return;
    let changed = false;
    for (const tab of latest.current) {
      const { connectionId, path } = tab.target;
      if (connectionId !== id || tab.deleted || previous.get(path) === next.get(path)) continue;
      changed = true;
      if (!next.has(path) && !tab.saving && !isDirty(tab)) load(tab, true);
    }
    if (changed) write([...latest.current]);
  }
  function load(tab: FileTab, afterRelease = false) {
    loading.current.get(tab.id)?.abort();
    const controller = new AbortController();
    loading.current.set(tab.id, controller);
    patch(tab.id, { error: undefined });
    void api<JupyterFileDocument>(jupyterFileUrl(tab.target), {
      signal: controller.signal,
    })
      .then((document) => {
        if (controller.signal.aborted) return;
        if (afterRelease) {
          // A user may already be typing when the refreshed version arrives.
          const current = latest.current.find(item => item.id === tab.id);
          if (!current || current.deleted || current.document !== tab.document ||
              current.saving || isDirty(current) || workFor(current)) return;
        }
        patch(tab.id, {
          document,
          draft: document.kind === "text" ? document.content : undefined,
        });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          patch(tab.id, { error: errorMessage(error) });
      })
      .finally(() => {
        if (loading.current.get(tab.id) === controller)
          loading.current.delete(tab.id);
      });
  }
  function fileScope(target: JupyterFileTarget) {
    return connection?.id === target.connectionId
      ? connection.fileScope ?? target.connectionId
      : target.connectionId;
  }
  // The tab, Monaco model and selected column keep their identity on a move.
  function findFile(target: JupyterFileTarget) {
    const scope = fileScope(target);
    return latest.current.find(tab => tab.workspaceId === workspaceId &&
      tab.fileScope === scope && tab.target.path === target.path);
  }
  function applyDirectoryRename(id: string, change: JupyterDirectoryRename) {
    if (id !== connectionId || change.path === change.previousPath) return;
    const affected = (target: JupyterFileTarget) =>
      target.connectionId === id && target.path.startsWith(change.previousPath + "/");
    for (const request of opening.current)
      if (affected(request.target)) request.moved = true;
    const reload: FileTab[] = [];
    let changed = false;
    const tabs = latest.current.map((tab) => {
      if (tab.workspaceId !== workspaceId || tab.deleted || !affected(tab.target)) return tab;
      changed = true;
      loading.current.get(tab.id)?.abort();
      const path = change.path + tab.target.path.slice(change.previousPath.length);
      const target = { connectionId: id, path };
      // Another window may have reused the path of a still-open deleted draft.
      if (findFile(target)) return { ...tab, deleted: true };
      const document = tab.document && { ...tab.document, path };
      const moved = { ...tab, target, document };
      if (!document) reload.push(moved);
      return moved;
    });
    if (changed) write(tabs);
    for (const tab of reload) load(tab);
  }
  function open(
    target: JupyterFileTarget,
    column: Column,
    initial?: JupyterFileDocument,
  ) {
    const existing = findFile(target);
    const id = existing?.id ?? crypto.randomUUID();
    const loaded = {
      document: initial,
      draft: initial?.kind === "text" ? initial.content : undefined,
    };
    if (existing) {
      const reconnect = existing.target.connectionId !== target.connectionId;
      if (
        (reconnect || existing.deleted || (initial && !existing.document)) &&
        !isDirty(existing)
      ) {
        if (initial) loading.current.get(id)?.abort();
        const tab = {
          ...existing,
          deleted: false,
          error: undefined,
          target,
          column,
          ...loaded,
        };
        patch(id, tab);
        if (!initial) load(tab);
      } else {
        // Keep a disconnected draft and the timestamp against which it was written.
        patch(id, { target, column });
      }
    } else {
      const tab = { fileScope: fileScope(target), id, workspaceId, target, column, ...loaded };
      write([
        ...latest.current.filter((entry) => entry.workspaceId === workspaceId),
        tab,
      ]);
      if (!initial) load(tab);
    }
    return id;
  }
  async function openFromExplorer(
    target: JupyterFileTarget,
    column: Column,
    signal: AbortSignal,
  ) {
    if (connectionId !== target.connectionId) return;
    const existing = findFile(target);
    if (existing?.deleted && isDirty(existing))
      throw new Error("Файл удалён на сервере Jupyter. Несохранённый текст доступен в исходной вкладке.");
    const reuse =
      existing &&
      (isDirty(existing) ||
        (existing.document &&
          !existing.deleted &&
          existing.target.connectionId === connectionId));
    if (reuse) {
      signal.throwIfAborted();
      return open(target, column);
    }
    const request = { target, moved: false };
    opening.current.add(request);
    try {
      const document = await api<JupyterFileDocument>(jupyterFileUrl(target), { signal });
      signal.throwIfAborted();
      if (!request.moved) return open(target, column, document);
    } catch (error) {
      if (!request.moved) throw error;
    } finally {
      opening.current.delete(request);
    }
  }
  function save(id: string) {
    const tab = latest.current.find((entry) => entry.id === id);
    if (
      !tab ||
      tab.deleted ||
      workFor(tab) ||
      saves.current.has(id) ||
      disconnectLock.current === tab.target.connectionId ||
      tab.target.connectionId !== connectionId
    )
      return;
    const { document, draft } = tab;
    if (
      document?.kind !== "text" ||
      !document.writable ||
      draft === undefined ||
      !isDirty(tab)
    )
      return;
    patch(id, { saving: true, error: undefined });
    const pending = api<{ lastModified: string }>(jupyterFileUrl(tab.target), {
      method: "PUT",
      body: JSON.stringify({
        path: tab.target.path,
        content: draft,
        expectedLastModified: document.lastModified,
      }),
    })
      .then(({ lastModified }) => {
        const current = latest.current.find(tab => tab.id === id);
        if (current) patch(id, {
          document: { ...document, path: current.target.path, lastModified, content: draft },
        });
      })
      .catch((error) => patch(id, { error: errorMessage(error) }))
      .finally(() => {
        saves.current.delete(id);
        patch(id, { saving: false });
      });
    saves.current.set(id, pending);
  }
  useFileAutosave(dirty, () => {
    for (const tab of latest.current) {
      if (tab.workspaceId === workspaceId && !tab.error && isDirty(tab)) save(tab.id);
    }
  });
  async function close(id: string) {
    await saves.current.get(id);
    const tab = latest.current.find((entry) => entry.id === id);
    if (!tab) return true;
    if (
      isDirty(tab) &&
      !window.confirm(`Закрыть «${tab.target.path}» без сохранения?`)
    )
      return false;
    loading.current.get(id)?.abort();
    write(latest.current.filter((entry) => entry.id !== id));
    return true;
  }
  async function disconnect(
    action: (dirtyPaths: readonly string[]) => Promise<boolean>,
  ) {
    if (!connectionId || disconnectLock.current) return false;
    disconnectLock.current = connectionId;
    setDisconnecting(connectionId);
    const connectedFiles = () =>
      latest.current.filter(
        (tab) =>
          tab.workspaceId === workspaceId &&
          tab.target.connectionId === connectionId,
      );
    try {
      await Promise.all(
        connectedFiles().map((tab) => saves.current.get(tab.id)),
      );
      return await action(
        connectedFiles()
          .filter(isDirty)
          .map((tab) => tab.target.path),
      );
    } finally {
      disconnectLock.current = undefined;
      setDisconnecting(undefined);
    }
  }
  const currentFiles = files.filter((tab) => tab.workspaceId === workspaceId);
  return {
    tabs: currentFiles.map((tab) => ({
      id: tab.id,
      windowKey: tab.id,
      connectionId: tab.target.connectionId,
      path: tab.target.path,
      column: tab.column,
      dirty: isDirty(tab),
      deleted: tab.deleted,
      work: workFor(tab),
    })),
    onFileWork,
    applyDirectoryRename,
    open,
    openFromExplorer,
    move: (id: string, column: Column) => patch(id, { column }),
    close,
    markDeleted(id: string, path: string) {
      let changed = false;
      const updated = latest.current.map((tab) => {
        if (tab.deleted || tab.workspaceId !== workspaceId || tab.target.connectionId !== id ||
            !projectPathContains(path, tab.target.path)) return tab;
        changed = true;
        loading.current.get(tab.id)?.abort();
        return { ...tab, deleted: true };
      });
      if (changed) write(updated);
    },
    disconnect,
    render(
      id: string,
      active = true,
      linkNavigation?: EditorLinkNavigation,
      sqlFormatting?: PythonSqlOptions,
      wikiLinks?: MarkdownFileLinks,
    ) {
      const tab = currentFiles.find((entry) => entry.id === id);
      return (
        tab && (
          <JupyterFilePane
            key={id}
            tab={tab}
            work={workFor(tab)}
            active={active}
            linkNavigation={linkNavigation}
            sqlFormatting={sqlFormatting}
            wikiLinks={wikiLinks}
            connected={tab.target.connectionId === connectionId}
            disconnecting={tab.target.connectionId === disconnecting}
            onRetry={() => load(tab)}
            onChange={(draft) => {
              if (!workFor(tab)) patch(id, { draft });
            }}
            onSave={() => save(id)}
          />
        )
      );
    },
  };
}

function JupyterFilePane({
  tab,
  work,
  active,
  linkNavigation,
  sqlFormatting,
  wikiLinks,
  connected,
  disconnecting,
  onChange,
  onRetry,
  onSave,
}: {
  tab: FileTab;
  work?: AgentEntityWork;
  active: boolean;
  linkNavigation?: EditorLinkNavigation;
  sqlFormatting?: PythonSqlOptions;
  wikiLinks?: MarkdownFileLinks;
  connected: boolean;
  disconnecting: boolean;
  onChange: (content: string) => void;
  onRetry: () => void;
  onSave: () => void;
}) {
  const { document, target } = tab;
  const viewer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!linkNavigation || linkNavigation.signal.aborted || !document || document.kind === "text") return;
    viewer.current?.focus({ preventScroll: true });
    linkNavigation.complete(linkNavigation.requestId, linkNavigation.line === undefined);
  }, [linkNavigation, document]);
  const editable =
    connected && !tab.deleted && document?.kind === "text" && document.writable;
  const language = fileLanguage(target.path);
  const isMarkdown = language === "markdown";
  const [editor, setEditor] =
    useState<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const [finding, setFinding] = useState(false);
  const findField = useRef<HTMLInputElement>(null);
  useDocumentFindShortcut(viewer, active && !!editor, () => {
    setFinding(true);
    findField.current?.focus();
    findField.current?.select();
  });
  useEffect(() => {
    if (!active || !editor) setFinding(false);
  }, [active, editor]);
  const readOnly = !editable || disconnecting || !!work;
  return (
    <div className={`jupyter-remote-file${work ? " agent-work-active" : ""}`}
      style={workStyle(work)} ref={viewer} tabIndex={-1}>
      <div className="sql-toolbar">
        <div className="sql-toolbar-context">
          <span className="project-file-path" title={target.path}>
            {target.path}
          </span>
        </div>
        <AgentWorkIndicator work={work} />
        {editable && language === "python" && sqlFormatting && (
          <PythonSqlFormat
            editor={editor}
            modelPath={editorPath(tab.id)}
            options={sqlFormatting}
            readOnly={readOnly}
          />
        )}
        {editable && (
          <IconButton
            label="Сохранить файл (⌘S / Ctrl+S)"
            disabled={readOnly || tab.saving || !isDirty(tab)}
            onClick={onSave}
          >
            {tab.saving ? <Spinner /> : <FloppyDisk size={16} />}
          </IconButton>
        )}
        {connected && !tab.deleted && (
          <a
            className="icon-button"
            href={jupyterFileUrl(target, "/download")}
            title="Скачать файл Jupyter"
            aria-label="Скачать файл Jupyter"
            download
          >
            <DownloadSimple size={16} />
          </a>
        )}
      </div>
      {tab.deleted && (
        <p className="jupyter-error" role="status">
          Файл удалён на сервере. Вы можете скопировать текст из открытой
          вкладки.
        </p>
      )}
      {!connected && (
        <p className="jupyter-error" role="status">
          Подключение к этому серверу Jupyter закрыто.
        </p>
      )}
      {tab.error && (
        <p className="jupyter-error" role="alert">
          {tab.error}
        </p>
      )}
      {!document && connected && !tab.deleted && (
        <div className="jupyter-file-state">
          {tab.error ? (
            <button type="button" className="button ghost" onClick={onRetry}>
              Повторить
            </button>
          ) : (
            <>
              <Spinner /> Открываем файл…
            </>
          )}
        </div>
      )}
      {finding && editor && (
        <MonacoDocumentFind
          scope="файле"
          editor={editor}
          field={findField}
          onClose={() => {
            setFinding(false);
            editor.focus();
          }}
        />
      )}
      {document?.kind === "text" && (isMarkdown ? (
        <div className="project-markdown-file">
          <MarkdownEditor
            value={tab.draft ?? document.content}
            wikiLinks={wikiLinks}
            readOnly={readOnly}
            ariaLabel={`Редактор файла ${target.path}`}
            focusOnActivate={active && !linkNavigation}
            maxLength={MAX_JUPYTER_TEXT_FILE_BYTES}
            revealRequest={linkNavigation}
            onRevealComplete={linkNavigation?.complete}
            onChange={onChange}
            onSave={readOnly ? undefined : onSave}
          />
        </div>
      ) : (
        <MonacoHost>
          {(monaco) => (
            <JupyterTextEditor
              monaco={monaco}
              onEditor={setEditor}
              id={tab.id}
              path={target.path}
              value={tab.draft ?? document.content}
              readOnly={readOnly}
              active={active}
              linkNavigation={linkNavigation}
              onChange={onChange}
              onSave={onSave}
            />
          )}
        </MonacoHost>
      ))}
      {document && document.kind !== "text" && (
        <div className="jupyter-file-state">
          {document.kind === "binary" && document.imagePreview ? (
            <img
              className="jupyter-file-preview"
              src={document.imagePreview}
              alt={document.name}
            />
          ) : (
            <File size={36} aria-hidden="true" />
          )}
          <span>
            {document.kind === "large"
              ? "Файл доступен для скачивания"
              : "Двоичный файл"}
          </span>
          {document.size !== null && (
            <small>
              {new Intl.NumberFormat("ru-RU").format(document.size)} байт
            </small>
          )}
          {connected && !tab.deleted && (
            <a
              className="button ghost"
              href={jupyterFileUrl(target, "/download")}
              download
            >
              <DownloadSimple size={16} /> Скачать
            </a>
          )}
        </div>
      )}
      {document?.kind === "text" && (
        <div className="editor-status">
          <span>UTF-8</span>
          <span>
            {!editable
              ? "Только чтение"
              : isDirty(tab)
                ? "Есть изменения"
                : "Сохранён"}
          </span>
        </div>
      )}
    </div>
  );
}

function JupyterTextEditor(props: {
  monaco: typeof Monaco;
  onEditor: (editor: Monaco.editor.IStandaloneCodeEditor | null) => void;
  id: string;
  path: string;
  value: string;
  readOnly: boolean;
  active: boolean;
  linkNavigation?: EditorLinkNavigation;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const fontFamily = useCodeFont();
  const cursorBlinking = useAnimationsEnabled() ? "blink" : "solid";
  const latest = useRef(props);
  latest.current = props;
  const modelValue = useRef(props.value);

  useLayoutEffect(() => {
    const { id, path, value, readOnly, monaco, onEditor } = latest.current;
    const model = monaco.editor.createModel(
      value,
      "plaintext",
      monaco.Uri.parse(editorPath(id)),
    );
    const instance = monaco.editor.create(host.current!, {
      model,
      readOnly,
      theme: monacoTheme(readAppearance()),
      ariaLabel: `Редактор файла ${path}`,
      automaticLayout: true,
      cursorBlinking,
      fontSize: 13,
      fontFamily,
      lineHeight: 23,
      minimap: { enabled: false },
      padding: { top: 16, bottom: 12 },
      scrollBeyondLastLine: false,
      stickyScroll: { enabled: false },
    });
    editor.current = instance;
    onEditor(instance);
    modelValue.current = value;
    const changes = model.onDidChangeContent((event) => {
      if (event.isFlush) return; // A fresh server snapshot set below.
      modelValue.current = model.getValue(undefined, true);
      latest.current.onChange(modelValue.current);
    });
    const saveAction = instance.addAction({
      id: "miracle.saveJupyterFile",
      label: "Сохранить файл Jupyter",
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      run: () => latest.current.onSave(),
    });
    void ensureFileLanguage()
      .then(() => {
        if (!model.isDisposed())
          monaco.editor.setModelLanguage(model, fileLanguage(path));
      })
      .catch(() => {});
    return () => {
      onEditor(null);
      saveAction.dispose();
      changes.dispose();
      instance.dispose();
      model.dispose();
      editor.current = null;
    };
  }, [props.id]);

  useLayoutEffect(() => {
    editor.current?.updateOptions({ readOnly: props.readOnly, fontFamily, cursorBlinking, ariaLabel: `Редактор файла ${props.path}` });
  }, [props.readOnly, fontFamily, cursorBlinking, props.path]);

  useLayoutEffect(() => {
    const model = editor.current?.getModel();
    if (model && modelValue.current !== props.value) {
      modelValue.current = props.value;
      model.setValue(props.value);
    }
  }, [props.value]);

  useLayoutEffect(() => {
    const request = props.linkNavigation;
    if (request && !request.signal.aborted && editor.current)
      request.complete(request.requestId, revealMonacoText(editor.current, request));
  }, [props.linkNavigation]);

  useLayoutEffect(() => {
    if (!props.active) return;
    let active = true;
    // The parent portal attaches and reveals its host in its own layout effect.
    queueMicrotask(() => {
      if (
        !active ||
        !host.current?.isConnected ||
        host.current.closest("[hidden], [inert]")
      )
        return;
      editor.current?.layout();
      editor.current?.render(true);
      editor.current?.focus();
    });
    return () => {
      active = false;
    };
  }, [props.active]);

  return <div ref={host} className="jupyter-file-editor" />;
}
