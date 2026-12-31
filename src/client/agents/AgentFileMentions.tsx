import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChartLine,
  Code,
  FileText,
  Notebook,
  X,
} from "@phosphor-icons/react";
import { sameAgentNotebook, type AgentNotebookCell, type AgentNotebookReference, type AgentTargetContext } from "../../shared/agents";
import { api } from "../api";
import type { SearchResult } from "../../shared/workspace-search";
import type { OpenEditorTab } from "./ProjectSync";
import AgentSlashCommands, { type AgentCommand, type CommandMatch } from "./AgentSlashCommands";

type Mention = { start: number; end: number; query: string };
function mentionAt(value: string, start: number, end: number): Mention | null {
  if (start !== end) return null;
  const match = /(?:^|[\s(])@([^\n@]*)$/.exec(value.slice(0, end));
  if (!match || match[1].length > 200) return null;
  return { start: end - match[1].length - 1, end, query: match[1] };
}
function fitDraft(field: HTMLTextAreaElement) {
  field.style.height = "auto";
  field.style.height = `${field.scrollHeight}px`;
}

interface Props {
  messageId: string;
  commands?: CommandMatch;
  onCommand: (command: AgentCommand) => void;
  notebookConnectionId?: string;
  draft: string;
  draftKey: string;
  onDraftChange: (value: string) => void;
  filePaths: string[];
  onFilesChange?: (paths: string[]) => void;
  editorTabs?: OpenEditorTab[];
  notebooks?: AgentNotebookReference[];
  onNotebooksChange?: (notebooks: AgentNotebookReference[]) => void;
  editorTarget?: OpenEditorTab;
  onEditorTargetChange?: (tab: OpenEditorTab | undefined) => void;
  onSubmit: () => void;
}
export default function AgentFileMentions({
  messageId,
  commands,
  onCommand,
  notebookConnectionId,
  draft,
  draftKey,
  onDraftChange,
  filePaths,
  onFilesChange,
  editorTabs = [],
  notebooks = [],
  onNotebooksChange,
  editorTarget,
  onEditorTargetChange,
  onSubmit,
}: Props) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState({ start: 0, end: 0 });
  const [dismissed, setDismissed] = useState("");
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    files: string[];
    truncated: boolean;
    error?: string;
  } | null>(null);
  const restoreCaret = useRef<number | null>(null);
  const listId = `agent-file-options-${useId()}`;
  const mention =
    focused && (onFilesChange || onEditorTargetChange || onNotebooksChange)
      ? mentionAt(draft, caret.start, caret.end)
      : null;
  const key = mention
    ? `${draftKey}:${mention.start}:${mention.end}:${mention.query}`
    : "";
  const open = Boolean(mention && key !== dismissed);
  const commandKey = commands ? `command:${draftKey}:${draft}` : "";
  const commandMenu =
    focused && !mention && caret.start === caret.end &&
    caret.end === draft.length && dismissed !== commandKey
      ? commands
      : undefined;
  const full = filePaths.length >= 20;
  const current = result?.key === key ? result : null;
  const query = mention?.query.trim().toLocaleLowerCase() || "";
  const [remote, setRemote] = useState<{ key: string; tabs: OpenEditorTab[]; incomplete: boolean; error?: string }>();
  const remoteKey = open && notebookConnectionId && query && onNotebooksChange && notebooks.length < 20
    ? JSON.stringify([notebookConnectionId, query]) : "";
  useEffect(() => {
    if (!remoteKey || !notebookConnectionId) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: query, namesOnly: "1" });
        const { items, incomplete } = await api<{ items: SearchResult[]; incomplete: boolean }>(
          "/api/jupyter/connections/" + encodeURIComponent(notebookConnectionId) + "/search?" + params,
          { signal: controller.signal },
        );
        const tabs = items.flatMap(({ target, title }) => target.kind === "notebook" && target.connectionId === notebookConnectionId
          ? [{ id: JSON.stringify(["jupyter", notebookConnectionId, target.path]), name: title,
              notebook: { connectionId: notebookConnectionId, path: target.path } }] : []);
        if (!controller.signal.aborted) setRemote({ key: remoteKey, tabs, incomplete });
      } catch {
        if (!controller.signal.aborted)
          setRemote({ key: remoteKey, tabs: [], incomplete: false, error: "Не удалось найти ноутбуки в Jupyter." });
      }
    }, 250);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [remoteKey, retry]);
  const remoteMatches = remoteKey && remote?.key === remoteKey ? remote : undefined;
  const matchingTabs = editorTabs.filter(
    (tab) =>
      !tab.notebook &&
      (tab.path
        ? !!onFilesChange && !full && !filePaths.includes(tab.path)
        : !!onEditorTargetChange && tab.id !== editorTarget?.id) &&
      `${tab.name} ${tab.path || ""}`.toLocaleLowerCase().includes(query),
  );
  const localNotebooks = open && onNotebooksChange && notebooks.length < 20 ? editorTabs.filter((tab) =>
    tab.notebook && !notebooks.some((ref) => sameAgentNotebook(ref, tab.notebook!)) &&
    (tab.name + " " + tab.notebook.path).toLocaleLowerCase().includes(query)
  ).slice(0, 100) : [];
  const localIds = new Set(localNotebooks.map((tab) => tab.id));
  const matchingNotebooks = [...localNotebooks, ...(remoteMatches?.tabs || []).filter(
    (tab) => !localIds.has(tab.id) && tab.notebook && !notebooks.some((ref) => sameAgentNotebook(ref, tab.notebook!)),
  )];
  const tabPaths = new Set(matchingTabs.map((tab) => tab.path));
  const files =
    full || !onFilesChange
      ? []
      : current?.files.filter(
          (path) => !filePaths.includes(path) && !tabPaths.has(path),
        ) || [];
  const options: (
    { tab: OpenEditorTab; path?: string } | { path: string; tab?: undefined }
  )[] = [
    ...matchingTabs.map((tab) => ({ tab, path: tab.path })),
    ...matchingNotebooks.map((tab) => ({ tab })),
    ...files.map((path) => ({ path })),
  ];
  const optionCount = commandMenu?.options.length ?? (open ? options.length : 0);
  const active = Math.min(selected, Math.max(0, optionCount - 1));

  useLayoutEffect(() => {
    const field = textarea.current;
    const form = field?.form;
    if (!field || !form || typeof ResizeObserver === "undefined") return;
    let width = form.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = form.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      fitDraft(field);
    });
    observer.observe(form);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field) return;
    fitDraft(field);
    if (restoreCaret.current !== null) {
      const position = restoreCaret.current;
      restoreCaret.current = null;
      field.focus();
      field.setSelectionRange(position, position);
      setCaret({ start: position, end: position });
    } else if (draft === "/") {
      // /help restores the full list without a native input event.
      setSelected(0);
      setDismissed("");
      setCaret({ start: 1, end: 1 });
    }
  }, [draft]);
  useEffect(() => {
    if (!open || full || !mention || !onFilesChange) return;
    const controller = new AbortController();
    let cancelled = false;
    setSelected(0);
    setResult(null);
    const timer = setTimeout(() => {
      void api<{ files: string[]; truncated: boolean }>(
        `/api/project/files?q=${encodeURIComponent(mention.query)}`,
        { signal: controller.signal },
      )
        .then((value) => {
          if (!cancelled) setResult({ key, ...value });
        })
        .catch((error: unknown) => {
          if (!cancelled)
            setResult({
              key,
              files: [],
              truncated: false,
              error:
                error instanceof Error
                  ? error.message
                  : "Не удалось найти файлы",
            });
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, open, full, retry]);
  useEffect(() => {
    if (optionCount)
      document
        .getElementById(`${listId}-${active}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [active, optionCount, listId]);

  const readCaret = (field: HTMLTextAreaElement) =>
    setCaret({ start: field.selectionStart, end: field.selectionEnd });
  const choose = (option: (typeof options)[number]) => {
    if (!mention) return;
    if (option.tab?.notebook) {
      onNotebooksChange?.([...notebooks, option.tab.notebook]);
    } else if (option.path) {
      if (full || filePaths.includes(option.path)) return;
      onFilesChange?.([...filePaths, option.path]);
      if (option.tab) onEditorTargetChange?.(option.tab);
    } else if (option.tab) onEditorTargetChange?.(option.tab);
    restoreCaret.current = mention.start;
    setDismissed(key);
    onDraftChange(draft.slice(0, mention.start) + draft.slice(mention.end));
  };
  return (
    <>
      {commandMenu && (
        <AgentSlashCommands
          match={commandMenu}
          listId={listId}
          active={active}
          onHighlight={setSelected}
          onChoose={onCommand}
        />
      )}
      {open && (
        <div className="agent-file-picker">
          <div className="agent-file-picker-heading">
            <span>Добавить в контекст</span>
            <kbd>esc</kbd>
          </div>
          {options.length > 0 && (
            <div
              id={listId}
              role="listbox"
              aria-label="Вкладки и файлы проекта"
              className="agent-file-options"
            >
              {options.map((option, index) => (
                <div
                  key={
                    option.tab ? `tab:${option.tab.id}` : `file:${option.path}`
                  }
                  role="presentation"
                >
                  {(index === 0 || index === matchingTabs.length || index === matchingTabs.length + matchingNotebooks.length) && (
                    <div className="agent-mention-section" role="presentation">
                      {option.tab?.notebook ? "Ноутбуки Jupyter" : option.tab ? "Открытые вкладки" : "Файлы проекта"}
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    tabIndex={-1}
                    id={`${listId}-${index}`}
                    aria-selected={index === active}
                    title={option.tab?.notebook?.path || option.path || option.tab?.name}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseEnter={() => setSelected(index)}
                    onClick={() => choose(option)}
                  >
                    {option.tab?.notebook ? <Notebook size={16} /> : option.tab && !option.path ? (
                      <Code size={16} />
                    ) : (
                      <FileText size={16} />
                    )}
                    <span>{option.tab?.name || option.path}</span>
                    {option.tab && (
                      <small>
                        {option.tab.notebook?.path || option.path ||
                          `SQL · вкладка ${editorTabs.indexOf(option.tab) + 1}`}
                      </small>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}
          {full ? (
            <p role="status">Можно указать до 20 файлов</p>
          ) : !current ? (
            <p role="status">Ищем файлы…</p>
          ) : current.error ? (
            <div className="agent-file-picker-error" role="status">
              <span>{current.error}</span>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setRetry((n) => n + 1)}
              >
                Повторить
              </button>
            </div>
          ) : !options.length && (!remoteKey || remoteMatches) ? (
            <p role="status">Файлы не найдены</p>
          ) : null}
          {remoteKey && !remoteMatches && <p role="status">Ищем ноутбуки в Jupyter…</p>}
          {remoteMatches?.error && <div className="agent-file-picker-error" role="status">{remoteMatches.error}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setRetry((n) => n + 1)}>Повторить</button>
          </div>}
          {remoteMatches?.incomplete && <p className="agent-file-picker-hint">Поиск охватил часть каталога Jupyter.</p>}
          {current?.truncated && (
            <p className="agent-file-picker-hint">
              Уточните путь, чтобы найти другие файлы
            </p>
          )}
        </div>
      )}
      <label className="sr-only" htmlFor={messageId}>
        Сообщение агенту
      </label>
      <textarea
        ref={textarea}
        id={messageId}
        rows={2}
        value={draft}
        placeholder="Что нужно сделать? Введите / для команд"
        aria-autocomplete="list"
        aria-controls={optionCount ? listId : undefined}
        aria-activedescendant={
          optionCount ? `${listId}-${active}` : undefined
        }
        onFocus={(e) => {
          setFocused(true);
          readCaret(e.currentTarget);
        }}
        onBlur={() => setFocused(false)}
        onSelect={(e) => readCaret(e.currentTarget)}
        onChange={(e) => {
          setDismissed("");
          setSelected(0);
          readCaret(e.currentTarget);
          onDraftChange(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) {
            if (e.key === "Escape") e.stopPropagation();
            return;
          }
          if ((open || commandMenu) && e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDismissed(commandMenu ? commandKey : key);
            return;
          }
          if (optionCount && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              setSelected(
                (active + (e.key === "ArrowDown" ? 1 : -1) + optionCount) %
                  optionCount,
              );
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              if (e.key === "Tab" && commandMenu?.options[active].name === draft)
                return;
              e.preventDefault();
              if (!commandMenu) choose(options[active]);
              else if (e.key === "Tab") {
                const name = commandMenu.options[active].name;
                setSelected(0);
                // React can report the old selection during keydown. Restore it
                // after the controlled textarea has committed the longer value.
                restoreCaret.current = name.length;
                onDraftChange(name);
              } else onCommand(commandMenu.options[active]);
              return;
            }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            if (commands?.local) e.stopPropagation();
            onSubmit();
          }
        }}
      />
    </>
  );
}

function focusComposer(button: HTMLButtonElement) {
  button.form?.querySelector("textarea")?.focus();
}

export function AgentContextChips({
  notebookPath,
  notebookCell,
  onDismissCell,
  notebooks = [],
  onNotebooksChange,
  onDismissNotebook,
  filePaths,
  onFilesChange,
  editorTarget,
  onEditorTargetChange,
  boardNodes,
  onDismissBoardNode,
  boardEdges = [],
  onDismissBoardEdge,
}: {
  notebookPath?: string;
  notebookCell?: AgentNotebookCell;
  onDismissCell?: () => void;
  notebooks?: AgentNotebookReference[];
  onNotebooksChange?: (notebooks: AgentNotebookReference[]) => void;
  onDismissNotebook?: () => void;
  filePaths: string[];
  onFilesChange?: (paths: string[]) => void;
  editorTarget?: OpenEditorTab;
  onEditorTargetChange?: (tab: OpenEditorTab | undefined) => void;
  boardNodes: NonNullable<AgentTargetContext["boardNodes"]>;
  onDismissBoardNode?: (id: string) => void;
  boardEdges?: AgentTargetContext["boardEdges"];
  onDismissBoardEdge?: (id: string) => void;
}) {
  if (
    !filePaths.length &&
    !notebookPath &&
    !notebooks.length &&
    !boardNodes.length &&
    !boardEdges.length &&
    !editorTarget
  )
    return null;
  return (
    <div className="agent-context-chips" aria-label="Контекст сообщения">
      {notebookPath && (
        <span
          className="agent-context-chip"
          data-tooltip={"Ноутбук Jupyter · " + notebookPath}
        >
          <Notebook size={14} />
          <span>Jupyter · {notebookPath}</span>
          {onDismissNotebook && (
            <button
              type="button"
              aria-label={"Убрать ноутбук " + notebookPath}
              onClick={(event) => {
                onDismissNotebook();
                focusComposer(event.currentTarget);
              }}
            >
              <X size={12} />
            </button>
          )}
        </span>
      )}
      {notebookCell && (
        <span className="agent-context-chip" data-tooltip={notebookPath}>
          <Code size={14} />
          <span>Ячейка {notebookCell.index + 1}</span>
          {onDismissCell && (
            <button type="button" aria-label="Убрать выбранную ячейку" onClick={(event) => {
              onDismissCell();
              focusComposer(event.currentTarget);
            }}><X size={12} /></button>
          )}
        </span>
      )}
      {notebooks.map((notebook) => (
        <span key={JSON.stringify([notebook.connectionId, notebook.path])} className="agent-context-chip" data-tooltip={"Ноутбук Jupyter · " + notebook.path}>
          <Notebook size={14} />
          <span>Jupyter · {notebook.path}</span>
          {onNotebooksChange && (
            <button type="button" aria-label={"Убрать вложенный ноутбук " + notebook.path} onClick={(event) => {
              onNotebooksChange(notebooks.filter((other) => !sameAgentNotebook(notebook, other)));
              focusComposer(event.currentTarget);
            }}>
              <X size={12} />
            </button>
          )}
        </span>
      ))}
      {editorTarget && !editorTarget.path && (
        <span
          className="agent-context-chip"
          data-tooltip={`Запрос для редактирования: ${editorTarget.name}`}
        >
          <Code size={14} />
          <span>{editorTarget.name}</span>
          {onEditorTargetChange && (
            <button
              type="button"
              aria-label={`Убрать запрос ${editorTarget.name}`}
              onClick={(event) => {
                onEditorTargetChange(undefined);
                focusComposer(event.currentTarget);
              }}
            >
              <X size={12} />
            </button>
          )}
        </span>
      )}
      <BoardChips items={boardNodes} onDismiss={onDismissBoardNode} />
      <BoardChips
        edges
        items={boardEdges.map(({ id, label }) => ({ id, title: label }))}
        onDismiss={onDismissBoardEdge}
      />
      {filePaths.map((path) => (
        <span className="agent-context-chip" key={`file:${path}`} data-tooltip={path}>
          <FileText size={14} />
          <span>{path}</span>
          {onFilesChange && (
            <button
              type="button"
              aria-label={`Убрать файл ${path}`}
              onClick={(event) => {
                onFilesChange(filePaths.filter((value) => value !== path));
                focusComposer(event.currentTarget);
              }}
            >
              <X size={12} />
            </button>
          )}
        </span>
      ))}
    </div>
  );
}

function BoardChips({
  items,
  edges = false,
  onDismiss,
}: {
  items: { id: string; title: string }[];
  edges?: boolean;
  onDismiss?: (id: string) => void;
}) {
  const groups = new Map<string, string[]>();
  for (const { id, title } of items) {
    const group = groups.get(title);
    if (group) group.push(id);
    else groups.set(title, [id]);
  }
  return Array.from(groups, ([title, ids]) => (
    <BoardChipGroup key={title} {...{ title, ids, edges, onDismiss }} />
  ));
}

function BoardChipGroup({
  title,
  ids,
  edges,
  onDismiss,
}: {
  title: string;
  ids: string[];
  edges: boolean;
  onDismiss?: (id: string) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const Icon = edges ? ArrowUpRight : ChartLine;
  const multiple = ids.length > 1;
  const label = multiple ? `${title} × ${ids.length}` : title;
  const toggle = multiple && onDismiss;
  const dismiss = (targets: string[], name: string) =>
    onDismiss && (
      <button
        type="button"
        aria-label={edges ? `Убрать стрелку ${name} из контекста` : `Убрать из контекста ${name}`}
        onClick={(event) => {
          targets.forEach((id) => onDismiss(id));
          focusComposer(event.currentTarget);
        }}
      >
        <X size={12} />
      </button>
    );
  return (
    <>
      <span className="agent-context-chip" data-tooltip={label}>
        <Icon size={14} aria-hidden="true" />
        {toggle ? (
          <button
            type="button"
            className="agent-chip-count"
            data-tooltip={expanded ? "Свернуть список объектов" : "Развернуть список объектов"}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            <span>{title}</span>
            <b>× {ids.length}</b>
          </button>
        ) : (
          <><span>{title}</span>{multiple && <b>× {ids.length}</b>}</>
        )}
        {dismiss(ids, label)}
      </span>
      {toggle && expanded && ids.map((id, index) => {
        const name = `${title} №${index + 1}`;
        return (
          <span className="agent-context-chip" key={id} data-tooltip={name}>
            <span>{name}</span>
            {dismiss([id], name)}
          </span>
        );
      })}
    </>
  );
}
