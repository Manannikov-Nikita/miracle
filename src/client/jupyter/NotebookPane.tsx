import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  Code,
  FloppyDisk,
  Keyboard,
  Notebook,
  PencilSimple,
  Play,
  Plus,
  Stop,
  X,
} from "@phosphor-icons/react";
import { EditorView } from "@codemirror/view";
import {
  resolveSearchMatch,
  type NotebookSearchNavigation,
} from "../../shared/workspace-search";
import { IconButton, Modal, Spinner } from "../components/UI";
import { NotebookOutputs } from "./NotebookOutputs";
import { NotebookMarkdown } from "./NotebookMarkdown";
import { PythonCellEditor } from "./PythonCellEditor";
import { sourceText, type NotebookWorkspace } from "./useJupyterNotebook";
import {
  cellCommand,
  commandKey,
  isSplitCell,
  notebookShortcuts,
  runCellMode,
  type RunCellMode,
} from "./notebook-shortcuts";
import "./notebook.css";

export function NotebookPane({
  workspace,
  active,
  onSelect,
  children,
  searchNavigation,
  onSearchHandled,
}: {
  workspace: NotebookWorkspace;
  active: boolean;
  onSelect: (notebook: boolean) => void;
  children: ReactNode;
  searchNavigation?: NotebookSearchNavigation;
  onSearchHandled?: (requestId: string, missing: boolean) => void;
}) {
  const [help, setHelp] = useState(false);
  const helpTrigger = useRef<HTMLElement | null>(null);
  const openHelp = () => {
    helpTrigger.current = window.document.activeElement as HTMLElement | null;
    setHelp(true);
  };
  const { document, connection, dirty, busy, kernelName, error } = workspace;
  const readOnly = document?.writable === false;
  return (
    <div className="jupyter-editor-stack">
      {document && (
        <div
          className="jupyter-document-tabs"
          role="group"
          aria-label="Редакторы"
        >
          <button
            type="button"
            aria-pressed={!active}
            onClick={() => onSelect(false)}
          >
            <Code size={14} /> Файлы и SQL
          </button>
          <button
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(true)}
            title={document.path}
          >
            <Notebook size={14} />
            <span>{document.name}</span>
            {dirty && <i aria-label="Есть несохранённые изменения">●</i>}
          </button>
          <IconButton
            label="Закрыть ноутбук"
            disabled={!!busy}
            onClick={() => void workspace.closeNotebook()}
          >
            <X size={14} />
          </IconButton>
        </div>
      )}
      <div className="jupyter-sql-host" hidden={active}>
        {children}
      </div>
      {document && active && connection && (
        <section
          className="jupyter-notebook"
          aria-label={document.path}
          onKeyDown={(event) => {
            if (
              event.currentTarget.contains(event.target as Node) &&
              !event.defaultPrevented &&
              !event.nativeEvent.isComposing &&
              !event.altKey &&
              !event.shiftKey &&
              (event.metaKey || event.ctrlKey) &&
              commandKey(event.nativeEvent) === "s"
            ) {
              event.preventDefault();
              void workspace.save();
            }
          }}
        >
          <header className="jupyter-kernel-bar">
            <div className="jupyter-kernel-select">
              <label htmlFor="jupyter-kernel">
                Ядро Python · {connection.host}
              </label>
              <select
                id="jupyter-kernel"
                value={kernelName}
                disabled={!!busy || !connection.kernels.length}
                onChange={(event) =>
                  void workspace.chooseKernel(event.target.value)
                }
              >
                {!connection.kernels.length && (
                  <option value="">Нет ядер Python</option>
                )}
                {connection.kernels.map((spec) => (
                  <option key={spec.name} value={spec.name}>
                    {spec.displayName}
                  </option>
                ))}
              </select>
            </div>
            <IconButton label="Сочетания клавиш ноутбука" onClick={openHelp}>
              <Keyboard size={17} />
            </IconButton>
            {busy === "execute" && (
              <IconButton
                label="Прервать выполнение"
                onClick={() => void workspace.interrupt()}
              >
                <Stop size={16} />
              </IconButton>
            )}
            <IconButton
              label="Сохранить ноутбук"
              disabled={!!busy || !dirty || readOnly}
              onClick={() => void workspace.save()}
            >
              {busy === "save" ? <Spinner /> : <FloppyDisk size={17} />}
            </IconButton>
          </header>
          {!connection.kernels.length && (
            <p className="jupyter-notice">
              Зарегистрируйте ipykernel из нужного Conda-окружения на удалённом
              сервере.
            </p>
          )}
          {readOnly && (
            <p className="jupyter-notice">Ноутбук открыт только для чтения.</p>
          )}
          {workspace.remoteNotice && (
            <div className="jupyter-notice" role="status">
              {workspace.remoteNotice}{" "}
              <button
                type="button"
                className="button small"
                disabled={!!busy}
                onClick={() => void workspace.reloadRemote()}
              >
                Загрузить версию с сервера
              </button>
            </div>
          )}
          {error &&
            ["kernel", "execute", "save", "close", "reload", "cells"].includes(
              workspace.errorKind ?? "",
            ) && (
              <p className="jupyter-error" role="alert">
                {error}
              </p>
            )}
          <NotebookCells
            key={connection.id + ":" + document.path}
            workspace={workspace}
            onHelp={openHelp}
            searchNavigation={searchNavigation}
            onSearchHandled={onSearchHandled}
          />
          <Modal
            open={help}
            onOpenChange={setHelp}
            title="Сочетания клавиш ноутбука"
            description="Нажмите Esc, чтобы управлять выбранной ячейкой, или Enter, чтобы редактировать текст."
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              helpTrigger.current?.focus();
            }}
          >
            <div className="shortcut-list">
              {notebookShortcuts.map(([label, keys]) => (
                <div key={label}>
                  <span>{label}</span>
                  <kbd>{keys}</kbd>
                </div>
              ))}
            </div>
          </Modal>
        </section>
      )}
    </div>
  );
}

interface NotebookCellsProps {
  workspace: NotebookWorkspace;
  onHelp: () => void;
  searchNavigation?: NotebookSearchNavigation;
  onSearchHandled?: (requestId: string, missing: boolean) => void;
}

type ClipboardCommand = "copy" | "cut" | "pasteBefore" | "pasteAfter";

function NotebookCells({
  workspace,
  onHelp,
  searchNavigation,
  onSearchHandled,
}: NotebookCellsProps) {
  const notebook = workspace.document!;
  const cells = notebook.content.cells;
  const keys = workspace.cellKeys;
  const [selectedKey, setSelectedKey] = useState(keys[0]);
  const [editing, setEditing] = useState(false);
  const selected = Math.max(0, keys.indexOf(selectedKey));
  const [focusRequest, requestFocus] = useState<{
    index: number;
    edit: boolean;
    range?: { start: number; end: number };
  } | null>({ index: 0, edit: false });
  const group = useRef<HTMLDivElement>(null);
  const pendingClipboard = useRef<{
    key: string;
    command: ClipboardCommand;
  } | null>(null);
  const pendingDelete = useRef<{ key: string; time: number } | null>(null);
  const latest = useRef(workspace);
  latest.current = workspace;
  const openLinkedNotebook = useCallback((path: string) => {
    void latest.current.openNotebook(path);
  }, []);
  const markdownLocation = {
    path: notebook.path,
    connectionId: workspace.connection!.id,
    onOpen: openLinkedNotebook,
  };
  const writable = !workspace.busy && notebook.writable !== false;

  const lastSearch = useRef("");
  useEffect(() => {
    if (!searchNavigation || lastSearch.current === searchNavigation.requestId)
      return;
    const { requestId, target } = searchNavigation;
    lastSearch.current = requestId;
    const index = target.cellKey
      ? keys.indexOf(target.cellKey)
      : target.cellId
        ? cells.findIndex((cell) => cell.id === target.cellId)
        : (target.cellIndex ?? selected);
    const range =
      target.match && cells[index]
        ? resolveSearchMatch(sourceText(cells[index].source), target.match)
        : undefined;
    const missing =
      target.path !== notebook.path ||
      target.connectionId !== workspace.connection?.id ||
      (target.match !== undefined && !range) ||
      (!target.cellKey &&
        !target.cellId &&
        target.cellIndex !== undefined &&
        target.lastModified !== notebook.last_modified);
    if (!missing) requestFocus({ index, edit: Boolean(range), range });
    onSearchHandled?.(requestId, missing);
  }, [
    searchNavigation,
    keys,
    selected,
    cells,
    notebook.path,
    notebook.last_modified,
    workspace.connection?.id,
    onSearchHandled,
  ]);

  function focus(index: number, edit = false) {
    requestFocus({ index: Math.max(0, index), edit });
  }
  useLayoutEffect(() => {
    if (!focusRequest) return;
    const index = Math.min(focusRequest.index, keys.length - 1);
    const article = group.current?.querySelector<HTMLElement>(
      '[data-cell-index="' + index + '"]',
    );
    const target = focusRequest.edit
      ? article?.querySelector<HTMLElement>(".cm-content, textarea")
      : article;
    (target ?? group.current)?.focus();
    if (target && focusRequest.range) {
      const { start, end } = focusRequest.range;
      if (target instanceof HTMLTextAreaElement) {
        target.setSelectionRange(start, end);
      } else {
        EditorView.findFromDOM(target)?.dispatch({
          selection: { anchor: start, head: end },
          scrollIntoView: true,
        });
      }
      article?.scrollIntoView?.({ block: "nearest" });
    }
    requestFocus(null);
  }, [focusRequest, keys]);

  function insert(index: number, edit = false) {
    if (latest.current.insertCell(index)) focus(index, edit);
  }
  async function run(index: number, mode: RunCellMode) {
    const current = latest.current;
    const cell = current.document?.content.cells[index];
    if (!cell || current.busy) return;
    const origin = group.current?.querySelector<HTMLElement>(
      '[data-cell-index="' + index + '"]',
    );
    const originKey = current.cellKeys[index];
    if (cell.cell_type === "code" && !(await current.runCell(index))) return;
    if (mode === "stay") {
      if (cell.cell_type === "markdown") focus(index);
      return;
    }
    // A long-running cell must not pull focus back from the board or a different cell.
    if (
      !origin?.isConnected ||
      !origin.contains(origin.ownerDocument.activeElement) ||
      latest.current.cellKeys[index] !== originKey
    )
      return;
    const length = latest.current.document?.content.cells.length ?? 0;
    if (mode === "next" && index + 1 < length) focus(index + 1);
    else if (latest.current.document?.writable !== false)
      insert(index + 1, true);
    else if (cell.cell_type === "markdown") focus(index);
  }
  function split(index: number, position: number) {
    if (workspace.splitCell(index, position)) focus(index + 1, true);
  }

  function clipboardIndex() {
    const root = group.current;
    if (!root) return null;
    const doc = root.ownerDocument;
    const active = doc.activeElement;
    if (doc.getSelection()?.isCollapsed === false) return null;
    if (active === root) return cells.length ? selected : -1;
    return active instanceof HTMLElement &&
      active.parentElement === root &&
      active.matches(".jupyter-cell")
      ? Number(active.dataset.cellIndex)
      : null;
  }

  function applyClipboard(
    command: ClipboardCommand,
    index: number,
    data?: DataTransfer | null,
  ) {
    if (command === "copy" || command === "cut") {
      const cell = cells[index];
      if (!cell) return false;
      const copied =
        command === "copy"
          ? workspace.copyCell(index)
          : writable && workspace.cutCell(index);
      if (!copied) return false;
      data?.setData("text/plain", sourceText(cell.source));
      if (command === "cut") focus(index);
      return true;
    }
    if (data?.types.length && !data.types.includes("text/plain")) return false;
    const text = data?.types.includes("text/plain")
      ? data.getData("text/plain")
      : undefined;
    const position = Math.max(0, command === "pasteBefore" ? index : index + 1);
    if (!writable || !workspace.pasteCell(position, text)) return false;
    focus(position);
    return true;
  }

  const nativeClipboard = useEffectEvent((event: ClipboardEvent) => {
    const root = group.current;
    if (!root || event.defaultPrevented) return;
    const doc = root.ownerDocument;
    // Browser menus can dispatch to the document body while a non-editable article has focus.
    if (
      event.target !== doc.activeElement &&
      event.target !== doc.body &&
      event.target !== doc
    )
      return;
    const index = clipboardIndex();
    if (index === null) return;
    const pending = pendingClipboard.current;
    pendingClipboard.current = null;
    const command =
      event.type === "paste"
        ? pending?.command === "pasteBefore"
          ? "pasteBefore"
          : "pasteAfter"
        : (event.type as "copy" | "cut");
    if (applyClipboard(command, index, event.clipboardData)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  useEffect(() => {
    const doc = group.current!.ownerDocument;
    const events = ["copy", "cut", "paste"] as const;
    for (const type of events)
      doc.addEventListener(type, nativeClipboard, true);
    return () => {
      for (const type of events)
        doc.removeEventListener(type, nativeClipboard, true);
    };
  }, []);

  function commands(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (!event.repeat) pendingClipboard.current = null;
    const target = event.target;
    if (
      !(target instanceof HTMLElement) ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      (target !== group.current && !target.matches(".jupyter-cell"))
    )
      return;
    const index =
      target === group.current ? -1 : Number(target.dataset.cellIndex);
    const previousPress = pendingDelete.current;
    pendingDelete.current = null;
    const runMode = runCellMode(event.nativeEvent);
    const command = cellCommand(event.nativeEvent);
    if (!command && !runMode) return;
    if (
      command === "copy" ||
      command === "cut" ||
      command === "pasteBefore" ||
      command === "pasteAfter"
    ) {
      const index = clipboardIndex();
      if (index === null) return;
      event.stopPropagation();
      if (event.repeat) {
        event.preventDefault();
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        // Native events carry the OS clipboard. Some keyboard layouts only send key events.
        pendingClipboard.current = {
          key: commandKey(event.nativeEvent),
          command,
        };
        return;
      }
      event.preventDefault();
      applyClipboard(command, index);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat && command !== "previous" && command !== "next") return;

    if (runMode) {
      void run(index, runMode);
      return;
    }
    switch (command) {
      case "help":
        onHelp();
        return;
      case "edit":
        focus(index, true);
        return;
      case "previous":
        focus(Math.max(0, index - 1));
        return;
      case "next":
        focus(Math.min(cells.length - 1, index + 1));
        return;
    }
    if (!writable) return;
    switch (command) {
      case "insertBefore":
        insert(Math.max(0, index));
        break;
      case "insertAfter":
        insert(index + 1);
        break;
      case "delete": {
        if (index < 0) break;
        const time = performance.now();
        if (
          previousPress?.key === keys[index] &&
          time - previousPress.time <= 900
        ) {
          if (workspace.deleteCell(index)) focus(index);
        } else pendingDelete.current = { key: keys[index], time };
        break;
      }
      case "restore": {
        const restored = workspace.undoDeleteCell();
        if (restored !== null) focus(restored);
        break;
      }
      case "markdown":
      case "python":
        if (
          workspace.changeCellType(
            index,
            command === "markdown" ? "markdown" : "code",
          )
        )
          focus(index);
        break;
      case "merge":
        if (workspace.mergeCellBelow(index)) focus(index);
        break;
      case "moveUp":
      case "moveDown": {
        const direction = command === "moveUp" ? -1 : 1;
        if (workspace.moveCell(index, direction)) focus(index + direction);
        break;
      }
    }
  }

  return (
    <div
      ref={group}
      className="jupyter-cells"
      tabIndex={cells.length ? -1 : 0}
      aria-label="Ячейки ноутбука"
      onKeyDown={commands}
      onKeyUp={(event) => {
        const pending = pendingClipboard.current;
        if (!pending || pending.key !== commandKey(event.nativeEvent)) return;
        pendingClipboard.current = null;
        const index = clipboardIndex();
        if (index !== null && !event.defaultPrevented)
          applyClipboard(pending.command, index);
      }}
      onBlurCapture={(event) => {
        pendingClipboard.current = null;
        pendingDelete.current = null;
        if (
          !event.currentTarget.contains(event.relatedTarget as Node | null) &&
          !(
            event.relatedTarget instanceof Element &&
            event.relatedTarget.closest(".workspace-search-dialog")
          )
        )
          setEditing(false);
      }}
    >
      {cells.map((cell, index) => {
        const code = cell.cell_type === "code";
        const title = notebook.name + " · ячейка " + (index + 1);
        const source = sourceText(cell.source);
        const isSelected = index === selected;
        const markdown = cell.cell_type === "markdown";
        const showMarkdown =
          markdown &&
          !(focusRequest
            ? focusRequest.edit &&
              index === Math.min(focusRequest.index, keys.length - 1)
            : isSelected && editing);
        return (
          <article
            className="jupyter-cell"
            key={keys[index]}
            data-cell-index={index}
            tabIndex={isSelected ? 0 : -1}
            aria-label={"Ячейка " + (index + 1)}
            data-selected={isSelected}
            data-mode={isSelected && editing ? "edit" : "command"}
            onFocusCapture={(event) => {
              setSelectedKey(keys[index]);
              setEditing(
                event.target instanceof HTMLElement &&
                  event.target.matches(".cm-content, textarea"),
              );
            }}
            onClick={(event) => {
              if (
                event.target instanceof Element &&
                !event.target.closest(
                  ".jupyter-python-editor, textarea, button, input, select, a, .notebook-output-cell",
                )
              )
                event.currentTarget.focus();
            }}
            onDoubleClick={(event) => {
              if (
                showMarkdown &&
                event.target instanceof Element &&
                event.target.closest(".jupyter-markdown") &&
                !event.target.closest("a,button")
              )
                focus(index, true);
            }}
          >
            <div className="jupyter-cell-heading">
              <span>
                {code
                  ? "Python"
                  : cell.cell_type === "markdown"
                    ? "Markdown"
                    : cell.cell_type}
              </span>
              {code && (
                <>
                  <code aria-label="Номер выполнения">
                    [
                    {workspace.runningCell === index
                      ? "*"
                      : (cell.execution_count ?? " ")}
                    ]
                  </code>
                  <IconButton
                    label={"Выполнить ячейку " + (index + 1)}
                    disabled={!!workspace.busy || !workspace.kernelName}
                    onClick={() => void run(index, "stay")}
                  >
                    {workspace.runningCell === index ? (
                      <Spinner />
                    ) : (
                      <Play size={14} weight="fill" />
                    )}
                  </IconButton>
                </>
              )}
              {markdown && (
                <IconButton
                  label={
                    (showMarkdown
                      ? "Редактировать Markdown "
                      : "Показать Markdown ") +
                    (index + 1)
                  }
                  disabled={!!workspace.busy}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => focus(index, showMarkdown)}
                >
                  {showMarkdown ? (
                    <PencilSimple size={14} />
                  ) : (
                    <Play size={14} weight="fill" />
                  )}
                </IconButton>
              )}
            </div>
            {code ? (
              <PythonCellEditor
                value={source}
                label={"Исходный текст ячейки " + (index + 1)}
                readOnly={!writable}
                onChange={(value) => workspace.editCell(index, value)}
                onRun={(mode) => void run(index, mode)}
                onCommandMode={() => focus(index)}
                onSplit={(position) => split(index, position)}
                onComplete={workspace.complete}
              />
            ) : showMarkdown ? (
              <NotebookMarkdown
                source={source}
                attachments={cell.attachments}
                {...markdownLocation}
              />
            ) : (
              <textarea
                aria-label={"Исходный текст ячейки " + (index + 1)}
                spellCheck={false}
                readOnly={!writable}
                rows={Math.min(18, Math.max(2, source.split("\n").length))}
                value={source}
                onChange={(event) =>
                  workspace.editCell(index, event.target.value)
                }
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.defaultPrevented)
                    return;
                  const mode = runCellMode(event.nativeEvent);
                  if (mode) {
                    event.preventDefault();
                    if (!event.repeat) void run(index, mode);
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    focus(index);
                  } else if (isSplitCell(event.nativeEvent)) {
                    event.preventDefault();
                    if (writable && !event.repeat)
                      split(index, event.currentTarget.selectionStart);
                  }
                }}
              />
            )}
            {code && !!cell.outputs?.length && (
              <NotebookOutputs
                outputs={cell.outputs}
                title={title}
                location={markdownLocation}
              />
            )}
          </article>
        );
      })}
      {notebook.writable !== false && (
        <button
          type="button"
          className="button small jupyter-add-cell"
          disabled={!!workspace.busy}
          onClick={() => insert(cells.length, true)}
        >
          <Plus size={14} /> Ячейка Python
        </button>
      )}
    </div>
  );
}
