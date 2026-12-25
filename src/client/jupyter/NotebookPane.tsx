import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { PencilSimple, Play, Plus, TextAlignLeft, X } from "@phosphor-icons/react";
import { EditorView } from "@codemirror/view";
import { useMemoryPressure } from "../memory-pressure";
import { hasHeavyOutputs } from "./notebook-output-memory";
import {
  resolveSearchMatch,
  type NotebookSearchNavigation,
} from "../../shared/workspace-search";
import { useTabCompletion } from "../components/TabStatus";
import { IconButton, Modal, Spinner } from "../components/UI";
import { isLongNotebookOutput, NotebookOutputs, useStreamPreview } from "./NotebookOutputs";
import { confirmKernelRestart, NotebookKernelToolbar, NotebookSaveStatus } from "./NotebookKernelToolbar";
import { NotebookScrollAnchor } from "./NotebookScrollAnchor";
import { AgentWorkIndicator, workStyle } from "../agents/AgentWorkIndicator";
import { NotebookMarkdown, type NotebookMarkdownLocation } from "./NotebookMarkdown";
import { NotebookTextarea } from "./NotebookTextarea";
import { NotebookSourceMatches, useNotebookFind } from "./NotebookFind";
import { PythonCellEditor } from "./PythonCellEditor";
import { useSqlFormatPreferences, type SqlFormatPreferences } from "../sql-format-preferences";
import type { NotebookSqlSource } from "./notebook-sql";
import { sourceText, type NotebookWorkspace } from "./useJupyterNotebook";
import type { JupyterCell } from "../../shared/jupyter";
import { clearCellOutput, notebookCellId } from "../../shared/notebook-cells";
import {
  cellCommand,
  commandKey,
  isNotebookSaveShortcut,
  saveNotebookFromKey,
  isSplitCell,
  notebookShortcuts,
  runCellMode,
  type RunCellMode,
} from "./notebook-shortcuts";
import "./notebook.css";

export function NotebookPane({
  workspace,
  sqlSource,
  active,
  visible = true,
  documentKey,
  onRename,
  focusOnOpen = true,
  onOpenNotebook,
  onOpenWiki,
  searchNavigation,
  onSearchHandled,
}: {
  workspace: NotebookWorkspace;
  sqlSource?: NotebookSqlSource;
  active: boolean;
  visible?: boolean;
  documentKey?: string;
  onRename?: (trigger: HTMLButtonElement) => void;
  focusOnOpen?: boolean;
  onOpenNotebook?: (path: string, append?: boolean) => void;
  onOpenWiki?: NotebookMarkdownLocation["onOpenWiki"];
  searchNavigation?: NotebookSearchNavigation;
  onSearchHandled?: (requestId: string, missing: boolean) => void;
}) {
  const [help, setHelp] = useState(false);
  const section = useRef<HTMLElement>(null);
  const helpTrigger = useRef<HTMLElement | null>(null);
  const openHelp = () => {
    helpTrigger.current = window.document.activeElement as HTMLElement | null;
    setHelp(true);
  };
  const { document, connection, busy, error } = workspace;
  const readOnly = document?.writable === false;
  useTabCompletion(
    active && visible ? documentKey ?? document?.path : undefined,
    workspace.runCompletion?.dismiss,
  );
  return (
    <div className="jupyter-editor-stack">
      {document && active && connection && (
        <section
          ref={section}
          className={`jupyter-notebook${workspace.agentWork ? " agent-work-active" : ""}`}
          style={workStyle(workspace.agentWork)}
          aria-label={document.path}
          onKeyDownCapture={(event) => {
            if (
              visible && event.currentTarget.contains(event.target as Node) &&
              isNotebookSaveShortcut(event.nativeEvent)
            )
              saveNotebookFromKey(event.nativeEvent, workspace.save);
          }}
        >
          <NotebookKernelToolbar
            key={
              "kernel:" + connection.id + ":" + (documentKey ?? document.path)
            }
            workspace={workspace}
            onHelp={openHelp}
            onRename={onRename}
          />
          {workspace.agentWork && (
            <p className="jupyter-notice">
              <AgentWorkIndicator work={workspace.agentWork} /> · Редактирование
              приостановлено.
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
            [
              "kernel",
              "execute",
              "runAll",
              "interrupt",
              "restart",
              "shutdown",
              "save",
              "close",
              "reload",
              "cells",
            ].includes(workspace.errorKind ?? "") && (
              <p className="jupyter-error" role="alert">
                {error}
              </p>
            )}
          <NotebookCells
            key={connection.id + ":" + (documentKey ?? document.path)}
            section={section}
            workspace={workspace}
            sqlSource={sqlSource}
            visible={visible}
            onHelp={openHelp}
            focusOnOpen={focusOnOpen}
            onOpenNotebook={onOpenNotebook}
            onOpenWiki={onOpenWiki}
            searchNavigation={searchNavigation}
            onSearchHandled={onSearchHandled}
          />
          <NotebookSaveStatus workspace={workspace} />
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
  section: RefObject<HTMLElement | null>;
  visible: boolean;
  workspace: NotebookWorkspace;
  sqlSource?: NotebookSqlSource;
  onHelp: () => void;
  focusOnOpen: boolean;
  onOpenNotebook?: (path: string, append?: boolean) => void;
  onOpenWiki?: NotebookMarkdownLocation["onOpenWiki"];
  searchNavigation?: NotebookSearchNavigation;
  onSearchHandled?: (requestId: string, missing: boolean) => void;
}

type ClipboardCommand = "copy" | "cut" | "pasteBefore" | "pasteAfter";

interface CellActions {
  workspace: NotebookWorkspace;
  setEditing: (edit: boolean) => void;
  focus: (index: number, edit?: boolean) => void;
  run: (index: number, mode: RunCellMode) => Promise<void>;
  split: (index: number, position: number) => void;
}

interface CellRowProps {
  findOffsets?: number[];
  activeOffset?: number;
  near: boolean;
  visible: boolean;
  cell: JupyterCell;
  sqlSource?: NotebookSqlSource;
  sqlFormat: SqlFormatPreferences;
  index: number;
  cellId?: string;
  isSelected: boolean;
  editing: boolean;
  showMarkdown: boolean;
  cellWork: ReturnType<NotebookWorkspace["cellWorkAt"]>;
  agentRun?: "preparing" | "running" | "queued";
  pending?: "preparing" | "queued";
  running: boolean;
  sourceWritable: boolean;
  writable: boolean;
  runDisabled: boolean;
  markdownDisabled: boolean;
  kernelGeneration: number;
  notebookName: string;
  markdownLocation: NotebookMarkdownLocation;
  saveFromOutput: () => void;
  toggleOutput: RefObject<(() => void) | null>;
  actions: RefObject<CellActions>;
}

const NotebookCellRow = memo(function NotebookCellRow({
  near, visible, findOffsets, activeOffset,
  cell, index, cellId, isSelected, editing, showMarkdown, cellWork, pending, running, agentRun,
  sourceWritable, writable, runDisabled, markdownDisabled, kernelGeneration,
  notebookName, markdownLocation, saveFromOutput, toggleOutput, actions, sqlSource, sqlFormat,
}: CellRowProps) {
  const [sqlCommand, setSqlCommand] = useState<{ run(): void } | null>(null);
  // An editor that has taken input owns undo and selection state. Only
  // recycle pristine, unfocused editors, never a draft or an IME session.
  const [preserveEditor, setPreserveEditor] = useState(false);
  const article = useRef<HTMLElement>(null);
  const height = useRef(0);
  const code = cell.cell_type === "code";
  const rich = visible && near;
  useLayoutEffect(() => {
    const element = article.current;
    if (!rich || !element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (element.offsetHeight) height.current = element.offsetHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [rich]);
  const markdown = cell.cell_type === "markdown";
  const source = sourceText(cell.source);
  const mode = !editing ? "command" : sourceWritable ? "edit" : "read";
  const modeLabel = mode === "command" ? "Режим команд" : mode === "edit" ? "Редактирование" : "Только чтение";
  return (
    <article
      ref={article}
      style={rich ? workStyle(cellWork) : { ...workStyle(cellWork), minHeight: height.current || 84 }}
      className={`jupyter-cell${cellWork || agentRun === "running" ? " agent-work-active" : ""}`}
      data-cell-index={index}
      data-cell-id={cellId}
      tabIndex={isSelected ? 0 : -1}
      aria-label={"Ячейка " + (index + 1)}
      aria-description={isSelected ? modeLabel : undefined}
      data-selected={isSelected}
      data-mode={mode}
      onFocusCapture={(event) => {
        actions.current.workspace.selectCellKey(actions.current.workspace.cellKeys[index]);
        actions.current.setEditing(
          event.target instanceof HTMLElement &&
            event.target.matches(".jupyter-python-editor .cm-content, .jupyter-cell > textarea"),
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
          event.target instanceof Element &&
          (event.target.closest(".jupyter-find-source") ||
            (showMarkdown && event.target.closest(".jupyter-markdown"))) &&
          !event.target.closest("a,button")
        )
          actions.current.focus(index, true);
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
        {mode === "read" && <span>{modeLabel}</span>}
        {cellWork && <AgentWorkIndicator work={cellWork} />}
        {code && (
          <>
            <code aria-label="Номер выполнения">
              [
              {running || agentRun === "running"
                ? "*"
                : (cell.execution_count ?? " ")}
              ]
            </code>
            {agentRun && <span role="status">{
              agentRun === "running" ? "Выполняет агент" :
              agentRun === "preparing" ? "Агент готовит запуск" : "Запуск агента в очереди"
            }</span>}
            {pending && <span role="status">{pending === "preparing" ? "Подготовка запуска" : "В очереди"}</span>}
            {isSelected && sourceWritable && !sqlFormat.disabled && sqlCommand && (
              <IconButton
                label="Форматировать SQL в тройных кавычках (⌥⌘L / Ctrl+Alt+L)"
                onMouseDown={(event) => event.preventDefault()}
                onClick={sqlCommand.run}
              >
                <TextAlignLeft size={15} />
              </IconButton>
            )}
            {pending ? (
              <IconButton label={"Отменить запуск ячейки " + (index + 1)}
                onClick={() => void actions.current.workspace.cancelQueuedCell(index)}>
                <X size={14} />
              </IconButton>
            ) : (
            <IconButton
              label={"Выполнить ячейку " + (index + 1)}
              disabled={runDisabled}
              onClick={() => {
                actions.current.focus(index);
                void actions.current.run(index, "stay");
              }}
            >
              {running || agentRun === "running" ? (
                <Spinner />
              ) : (
                <Play size={14} weight="fill" />
              )}
            </IconButton>
            )}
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
            disabled={markdownDisabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => actions.current.focus(index, showMarkdown)}
          >
            {showMarkdown ? (
              <PencilSimple size={14} />
            ) : (
              <Play size={14} weight="fill" />
            )}
          </IconButton>
        )}
      </div>
      {code && !rich && !preserveEditor ? null : code ? (
        <PythonCellEditor
          value={source}
          findOffsets={findOffsets}
          activeOffset={activeOffset}
          sqlSource={sqlSource}
          sqlFormat={sqlFormat}
          onSqlCommandChange={setSqlCommand}
          label={"Исходный текст ячейки " + (index + 1)}
          readOnly={!sourceWritable}
          onChange={(value) => {
            setPreserveEditor(true);
            actions.current.workspace.editCell(index, value);
          }}
          onRun={(mode) => void actions.current.run(index, mode)}
          onCommandMode={() => actions.current.focus(index)}
          onSplit={(position) => actions.current.split(index, position)}
          kernelGeneration={kernelGeneration}
          onComplete={(...args) => actions.current.workspace.complete(...args)}
          onInspect={(...args) => actions.current.workspace.inspect(...args)}
        />
      ) : findOffsets && rich ? (
        <NotebookSourceMatches text={source} offsets={findOffsets} active={activeOffset} />
      ) : showMarkdown && !rich ? null : showMarkdown ? (
        <NotebookMarkdown
          source={source}
          attachments={cell.attachments}
          {...markdownLocation}
        />
      ) : (
        <NotebookTextarea
          label={"Исходный текст ячейки " + (index + 1)}
          location={markdown && markdownLocation.onOpenWiki ? markdownLocation : undefined}
          readOnly={!sourceWritable}
          value={source}
          onEdit={value => actions.current.workspace.editCell(index, value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented)
              return;
            const mode = runCellMode(event.nativeEvent);
            if (mode) {
              event.preventDefault();
              if (!event.repeat) void actions.current.run(index, mode);
            } else if (event.key === "Escape" && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
              event.preventDefault();
              actions.current.focus(index);
            } else if (isSplitCell(event.nativeEvent)) {
              event.preventDefault();
              if (writable && !event.repeat)
                actions.current.split(index, event.currentTarget.selectionStart);
            }
          }}
        />
      )}
      {rich && code && !!cell.outputs?.length && (
        <NotebookOutputs
          toggleRef={isSelected ? toggleOutput : undefined}
          outputs={cell.outputs}
          title={notebookName + " · ячейка " + (index + 1)}
          location={markdownLocation}
          onSave={saveFromOutput}
        />
      )}
    </article>
  );
});

function visibleCellOutput(group: HTMLDivElement | null, index: number) {
  return group?.querySelector<HTMLElement>(
    `[data-cell-index="${index}"] .notebook-output-content:not([hidden])`,
  );
}

function NotebookCells({
  section,
  workspace,
  visible,
  sqlSource,
  onHelp,
  focusOnOpen,
  onOpenNotebook,
  onOpenWiki,
  searchNavigation,
  onSearchHandled,
}: NotebookCellsProps) {
  const notebook = workspace.document!;
  const { settings: sqlFormat } = useSqlFormatPreferences(sqlSource?.connection.engine ?? "clickhouse");
  const cells = notebook.content.cells;
  const cellIds = useMemo(() => {
    const seen = new Set<string>(), repeated = new Set<string>();
    const ids = cells.map((cell, index) => {
      const id = notebookCellId(cell, index, notebook.last_modified);
      if (seen.has(id)) repeated.add(id);
      seen.add(id);
      return id;
    });
    return repeated.size ? ids.map((id) => repeated.has(id) ? undefined : id) : ids;
  }, [cells, notebook.last_modified]);
  const keys = workspace.cellKeys;
  const [editing, setEditing] = useState(false);
  const selected = Math.max(0, keys.indexOf(workspace.selectedCellKey ?? keys[0]));
  const [focusRequest, requestFocus] = useState<{
    index: number;
    edit: boolean;
    range?: { start: number; end: number };
    preserveOutputFrom?: number;
  } | null>(visible && focusOnOpen ? { index: selected, edit: false } : null);
  const group = useRef<HTMLDivElement>(null);
  const find = useNotebookFind(section, visible, cells, selected, requestFocus);
  const toggleOutput = useRef<(() => void) | null>(null);
  const [runView, setRunView] = useState<{ key: string; outputs: JupyterCell["outputs"] } | null>(null);
  const advancingRunFocus = useRef(false);
  const runViewIndex = runView ? keys.indexOf(runView.key) : -1;
  const preserveRunView = runViewIndex >= 0 && cells[runViewIndex]?.outputs !== runView?.outputs;
  const runViewPending = workspace.runningCell === runViewIndex || workspace.preparingCell === runViewIndex ||
    workspace.queuedCells.includes(runViewIndex);
  const pendingClipboard = useRef<{
    key: string;
    command: ClipboardCommand;
  } | null>(null);
  const pendingCommand = useRef<{
    command: "delete" | "interrupt" | "restart";
    key: string;
    time: number;
  } | null>(null);
  const latest = useRef(workspace);
  latest.current = workspace;
  const saveFromOutput = useCallback(() => { void latest.current.save(); }, []);
  const openNotebookHandler = useRef(onOpenNotebook);
  openNotebookHandler.current = onOpenNotebook;
  const openLinkedNotebook = useCallback(
    (path: string, append?: boolean) => {
      if (openNotebookHandler.current) openNotebookHandler.current(path, append);
      else void latest.current.openNotebook(path);
    },
    [],
  );
  const connectionId = workspace.connection!.id;
  const wikiHandler = useRef(onOpenWiki);
  wikiHandler.current = onOpenWiki;
  const openWiki = useCallback((target: string, append?: boolean) => {
    wikiHandler.current?.(target, append);
  }, []);
  const wikiEnabled = !!onOpenWiki;
  const markdownLocation = useMemo(() => ({
    path: notebook.path,
    connectionId,
    onOpen: openLinkedNotebook,
    onOpenWiki: wikiEnabled ? openWiki : undefined,
  }), [notebook.path, connectionId, openLinkedNotebook, wikiEnabled, openWiki]);
  const executing = workspace.busy === "execute" || workspace.busy === "runAll";
  const writable = (!workspace.busy || executing) && !workspace.agentWork && notebook.writable !== false;

  const lastSearch = useRef("");
  useEffect(() => {
    if (!searchNavigation || lastSearch.current === searchNavigation.requestId)
      return;
    const { requestId, target } = searchNavigation;
    lastSearch.current = requestId;
    const index = target.cellKey
      ? keys.indexOf(target.cellKey)
      : target.cellId
        ? cellIds.indexOf(target.cellId)
        : (target.cellIndex ?? selected);
    const range =
      target.match && cells[index]
        ? resolveSearchMatch(sourceText(cells[index].source), target.match)
        : undefined;
    const missing =
      ((target.cellKey !== undefined || target.cellId !== undefined || target.cellIndex !== undefined) &&
        (index < 0 || index >= cells.length)) ||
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

  // Render siblings only when their cell or presentation changes. Event handlers
  // still dispatch against the current document, kernel and selection.
  const rowActions = { workspace, setEditing, focus, run, split };
  const actions = useRef(rowActions);
  useLayoutEffect(() => { actions.current = rowActions; });
  function focus(index: number, edit = false, preserveOutputFrom?: number) {
    requestFocus({ index: Math.max(0, index), edit, preserveOutputFrom });
  }
  useLayoutEffect(() => {
    if (!focusRequest) return;
    if (!visible) {
      requestFocus(null);
      return;
    }
    // NotebookController publishes its model from a sibling layout effect.
    // In the first commit the old editor can still occupy the inserted row.
    // Keep the request until this pane renders the controller's new cell order.
    if (!latest.current.isCellOrderCurrent(keys)) return;
    const index = Math.min(focusRequest.index, keys.length - 1);
    // Keep Markdown textareas and virtualized editors mounted when the
    // request clears. Selection also comes back through the tab controller.
    if (index >= 0 && selected !== index) {
      latest.current.selectCellKey(keys[index]);
      return;
    }
    const article = group.current?.querySelector<HTMLElement>(
      '[data-cell-index="' + index + '"]',
    );
    const target = focusRequest.edit
      ? article?.querySelector<HTMLElement>(".jupyter-python-editor .cm-content, :scope > textarea")
      : article;
    const from = focusRequest.preserveOutputFrom;
    advancingRunFocus.current = from !== undefined;
    (target ?? group.current)?.focus({ preventScroll: advancingRunFocus.current });
    advancingRunFocus.current = false;
    if (from !== undefined) {
      const output = visibleCellOutput(group.current, from);
      if (!output || !isLongNotebookOutput(output)) {
        const reveal = focusRequest.edit ? target : article?.querySelector(".jupyter-cell-heading");
        reveal?.scrollIntoView?.({ block: "nearest" });
      }
    }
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
  }, [focusRequest, keys, selected, visible]);

  useLayoutEffect(() => {
    const viewport = group.current;
    if (!viewport || !runView || (runViewPending && !preserveRunView)) return;
    const output = preserveRunView ? visibleCellOutput(viewport, runViewIndex) : null;
    if (output && isLongNotebookOutput(output)) {
      const bottom = viewport.getBoundingClientRect().bottom;
      const revealStart = output.getBoundingClientRect().top + 36 - bottom;
      if (revealStart > 0) viewport.scrollTop += revealStart;
    }
    // Keep anchoring disabled through the layout that displays this result.
    const frame = requestAnimationFrame(() =>
      setRunView((view) => view === runView ? null : view),
    );
    return () => cancelAnimationFrame(frame);
  }, [preserveRunView, runView, runViewIndex, runViewPending]);

  function cancelRunView() {
    if (runView) setRunView(null);
  }

  function insert(
    index: number,
    { preserveOutputFrom }: { preserveOutputFrom?: number } = {},
  ) {
    if (latest.current.insertCell(index)) focus(index, false, preserveOutputFrom);
  }
  async function run(index: number, mode: RunCellMode) {
    const current = latest.current;
    const cell = current.document?.content.cells[index];
    if (!cell || (current.busy && current.busy !== "execute" && current.busy !== "runAll")) return;
    const preserveOutputFrom = cell.cell_type === "code" ? index : undefined;
    if (mode === "next") {
      const hasNext = index + 1 < current.cellKeys.length;
      const canAppend = current.document?.writable !== false;
      const advance = () => {
        if (hasNext) focus(index + 1, false, preserveOutputFrom);
        else if (canAppend)
          insert(index + 1, { preserveOutputFrom });
        else if (cell.cell_type === "markdown") focus(index);
      };
      if (cell.cell_type === "code") {
        const pending = { key: current.cellKeys[index], outputs: cell.outputs };
        await current.runCell(index, () => {
          if (hasNext || canAppend) setRunView(pending);
          advance();
        });
      } else advance();
      return;
    }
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
    if (latest.current.document?.writable !== false)
      insert(index + 1, { preserveOutputFrom });
    else if (cell.cell_type === "markdown") focus(index);
  }
  function split(index: number, position: number) {
    if (workspace.splitCell(index, position)) focus(index + 1, true);
  }

  function clipboardIndex() {
    const root = group.current;
    if (!visible || !root) return null;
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
      !visible ||
      !(target instanceof HTMLElement) ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      event.nativeEvent.keyCode === 229 ||
      (target !== group.current && (target.parentElement !== group.current || !target.matches(".jupyter-cell")))
    )
      return;
    const index =
      target === group.current ? (cells.length ? selected : -1) : Number(target.dataset.cellIndex);
    const previousPress = pendingCommand.current;
    pendingCommand.current = null;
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
    if (command === "delete" || command === "interrupt" || command === "restart") {
      if (index < 0) return;
      const time = performance.now();
      if (previousPress?.command !== command || previousPress.key !== keys[index] || time - previousPress.time > 900) {
        pendingCommand.current = { command, key: keys[index], time };
      } else if (command === "delete") {
        if (writable && workspace.deleteCell(index)) focus(index);
      } else if (command === "interrupt") {
        if (executing && !workspace.interrupting) void workspace.interrupt();
      } else confirmKernelRestart(workspace);
      return;
    }
    switch (command) {
      case "help":
        onHelp();
        return;
      case "save":
        if (writable) void workspace.save();
        return;
      case "toggleOutput":
        toggleOutput.current?.();
        return;
      case "edit":
        if (index >= 0) focus(index, true);
        else if (writable) insert(0);
        return;
      case "first":
        focus(0);
        return;
      case "last":
        focus(cells.length - 1);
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

  const queuedCells = useMemo(() => new Set(workspace.queuedCells), [workspace.queuedCells]);
  const agentRuns = useMemo(() => {
    if (!workspace.agentRuns?.length) return [];
    const statuses = new Map<string, CellRowProps["agentRun"]>();
    for (const { cellId, status } of workspace.agentRuns) {
      if (cellId && statuses.get(cellId) !== "running") statuses.set(cellId, status);
    }
    return cellIds.map(id => id ? statuses.get(id) : undefined);
  }, [workspace.agentRuns, cellIds]);
  // Keep the saved notebook intact until the kernel replies. The scroll anchor
  // must see the same disappearing and reappearing outputs as the cell rows.
  const preview = useStreamPreview(visible ? workspace.runningOutputUrl : undefined);
  const pressure = useMemoryPressure();
  const windowed = typeof IntersectionObserver !== "undefined" &&
    (cells.length > 32 || cells.some(hasHeavyOutputs));
  const [near, setNear] = useState<Set<number> | null>(null);
  useLayoutEffect(() => {
    const root = group.current;
    if (!root || !windowed || !visible) return;
    const observer = new IntersectionObserver((entries) => {
      setNear(previous => {
        const next = new Set(previous);
        for (const entry of entries) {
          const index = Number((entry.target as HTMLElement).dataset.cellIndex);
          if (entry.isIntersecting) next.add(index);
          else next.delete(index);
        }
        return next;
      });
    }, { root, rootMargin: pressure ? "180px 0px" : "900px 0px" });
    for (const element of root.querySelectorAll("[data-cell-index]")) observer.observe(element);
    return () => observer.disconnect();
  }, [keys, visible, windowed, pressure]);
  const visibleCells = useMemo(() => {
    if (workspace.runningCell === null && !agentRuns.length) return cells;
    return cells.map((cell, index) => {
      const current = workspace.runningCell === index;
      if (current && preview) return { ...cell, outputs: [preview] };
      return cell.outputs?.length && (current || agentRuns[index] === "running")
        ? clearCellOutput(cell) : cell;
    });
  }, [cells, workspace.runningCell, agentRuns, preview]);
  const runDisabled = (!!workspace.busy && !executing) || !workspace.kernelName;
  const editingSource = focusRequest
    ? focusRequest.edit ? Math.min(focusRequest.index, keys.length - 1) : -1
    : editing ? selected : -1;
  const viewport = (
    <div
      ref={group}
      className="jupyter-cells"
      data-preserve-run-view={preserveRunView ? "" : undefined}
      tabIndex={cells.length ? -1 : 0}
      aria-label="Ячейки ноутбука"
      onPointerDownCapture={cancelRunView}
      onWheelCapture={cancelRunView}
      onKeyDownCapture={(event) => {
        if (!["Shift", "Control", "Alt", "Meta"].includes(event.key)) cancelRunView();
      }}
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
        if (!advancingRunFocus.current) cancelRunView();
        pendingClipboard.current = null;
        pendingCommand.current = null;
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
      {visibleCells.map((cell, index) => {
        const isSelected = index === selected;
        const running = workspace.runningCell === index;
        const agentRun = agentRuns[index];
        const cellWork = workspace.cellWorkAt(index);
        return (
          <NotebookCellRow
            key={keys[index]}
            visible={visible}
            near={!windowed || (near ? near.has(index) : index < (pressure ? 3 : 12)) || (isSelected && editing) ||
              index === find.cellIndex || index === focusRequest?.index || index === runViewIndex || running}
            findOffsets={cell.cell_type === "code" || index !== editingSource
              ? find.matches.get(index)?.offsets : undefined}
            activeOffset={index === find.cellIndex ? find.offset : undefined}
            cell={cell}
            sqlSource={sqlSource}
            sqlFormat={sqlFormat}
            index={index}
            cellId={cellIds[index]}
            isSelected={isSelected}
            editing={isSelected && editing}
            showMarkdown={cell.cell_type === "markdown" && index !== editingSource}
            cellWork={cellWork}
            agentRun={agentRun}
            pending={workspace.preparingCell === index ? "preparing" : queuedCells.has(index) ? "queued" : undefined}
            running={running}
            sourceWritable={writable && !cellWork}
            writable={writable}
            runDisabled={runDisabled || running || !!agentRun}
            markdownDisabled={!writable || !!cellWork}
            kernelGeneration={workspace.kernelGeneration}
            notebookName={notebook.name}
            markdownLocation={markdownLocation}
            saveFromOutput={saveFromOutput}
            toggleOutput={toggleOutput}
            actions={actions}
          />
        );
      })}
      {notebook.writable !== false && (
        <button
          type="button"
          className="button small jupyter-add-cell"
          disabled={!writable}
          onClick={() => insert(cells.length)}
        >
          <Plus size={14} /> Ячейка Python
        </button>
      )}
      <NotebookScrollAnchor
        viewport={group}
        cells={visibleCells}
        cellKeys={keys}
        revealingOutput={preserveRunView}
      />
    </div>
  );
  return <>{find.bar}{viewport}</>;
}
