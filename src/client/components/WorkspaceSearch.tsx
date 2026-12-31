import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { formatShortcut } from "../shortcuts";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowElbowDownLeft,
  Code,
  TerminalWindow,
  Robot,
  FileMd,
  FileText,
  Notebook,
  MagnifyingGlass,
  ProjectorScreen,
  SquaresFour,
  X,
} from "@phosphor-icons/react";
import {
  MAX_SQL_FILE_CHARACTERS,
  projectDocumentFileKind,
  type ProjectDocumentRef,
  type ProjectTextFile,
} from "../../shared/project-files";
import type { QueryDocument } from "../../shared/types";
import {
  SEARCH_GROUPS,
  type SearchGroupKey,
  type NotebookSearchNavigation,
  type SearchResponse,
  type SearchResult,
  type SearchTarget,
} from "../../shared/workspace-search";
import {
  useNotebookSearch,
  type NotebookSearchContext,
} from "../jupyter/notebook-search";
import { api } from "../api";
import { createNamedFile, matchesFileName, newFileChoices, type NewFileChoice } from "./launcher-documents";
import { closedDocumentPreview, type ClosedDocument } from "../closed-documents";
import { useCanvasWorkspace } from "../canvas-workspace";
import { documentChoices, type NewDocumentKind } from "./WorkspaceColumn";
import { IconButton, Spinner } from "./UI";
import "./workspace-search.css";

export type SearchNavigation = {
  requestId: string;
  target: Extract<SearchTarget, { kind: "file" | "query" }>;
};
type Launcher = {
  trigger?: HTMLButtonElement;
  returnFocus?: HTMLElement;
  recent: ClosedDocument[];
  reopen: (document: ClosedDocument, signal: AbortSignal) => Promise<boolean>;
  create: (kind: NewDocumentKind | "terminal" | "chat") => void;
};
type LauncherItem = Omit<SearchResult, "target"> & { document: ClosedDocument };
const launcherActions = [
  { kind: "terminal", label: "Терминал", action: "Открыть терминал", Icon: TerminalWindow },
  { kind: "chat", label: "Агент", action: "Новый чат с агентом", Icon: Robot },
  ...documentChoices,
] as const;
const actionNames: Record<(typeof launcherActions)[number]["kind"], string[]> = {
  terminal: ["консоль", "shell"],
  chat: ["чат", "agent"],
  sql: ["запрос"],
  board: [],
  presentation: ["слайды", "slides"],
};

function findLauncherAction(query: string) {
  const prefix = query.toLowerCase();
  return launcherActions.findIndex(({ kind, label }) =>
    [kind, label, ...actionNames[kind]].some(name => name.toLowerCase().startsWith(prefix)),
  );
}
const labels: Record<SearchGroupKey, string> = {
  boards: "Доски",
  presentations: "Презентации",
  sql: "SQL",
  markdown: "Markdown",
  notebooks: "Ноутбуки",
  files: "Другие файлы",
};
const icons = {
  boards: SquaresFour,
  presentations: ProjectorScreen,
  sql: Code,
  markdown: FileMd,
  notebooks: Notebook,
  files: FileText,
};

// Measure the natural height inside the animated viewport. Observing the
// viewport itself would restart the transition on every animation frame.
function SearchViewport({ children, keepHeight = false }: { children: ReactNode; keepHeight?: boolean }) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const viewport = node.parentElement!;
    let height = 0;
    const observer = new ResizeObserver(([entry]) => {
      // Retain the space for results while the user clears and retypes a query.
      height = keepHeight ? Math.max(height, entry.contentRect.height) : entry.contentRect.height;
      viewport.style.height = `${height}px`;
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [keepHeight]);
  return (
    <div className="workspace-search-viewport">
      <div className="workspace-search-content" ref={content}>
        {children}
      </div>
    </div>
  );
}

export default function WorkspaceSearch({
  workspaceId,
  inlineHost,
  open,
  onOpenChange,
  onFileCreated,
  onOpenFile,
  onOpenQuery,
  notebookContext,
  launcher,
  onOpenNotebook,
  onNavigate,
}: {
  workspaceId: string;
  inlineHost?: HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onFileCreated?: () => void;
  onOpenFile: (
    file: ProjectTextFile,
    navigation: SearchNavigation,
    append?: boolean,
  ) => void;
  onOpenQuery: (
    query: QueryDocument,
    navigation: SearchNavigation,
    append?: boolean,
  ) => void;
  notebookContext?: NotebookSearchContext;
  launcher?: Launcher;
  onOpenNotebook?: (
    navigation: NotebookSearchNavigation,
    append?: boolean,
  ) => void;
  onNavigate?: (append?: boolean) => void;
}) {
  const canvas = useCanvasWorkspace();
  const id = useId();
  const anchor = launcher?.trigger;
  const inline = Boolean(inlineHost);
  const visible = inline || open;
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number }>();
  useLayoutEffect(() => {
    if (!open || !anchor) return;
    function update() {
      const rect = anchor!.getBoundingClientRect();
      const width = Math.min(440, window.innerWidth - 16);
      const top = Math.max(8, Math.min(rect.bottom + 5, window.innerHeight - 190));
      setPosition({ left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top,
        maxHeight: window.innerHeight - top - 8 });
    }
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [open, anchor]);
  const field = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const searchRequest = useRef<AbortController | null>(null);
  const navigation = useRef<AbortController | null>(null);
  const pendingOpen = useRef<(() => void) | null>(null);
  const successfulClose = useRef(false);
  const [query, setQuery] = useState("");
  const [inlineExpanded, setInlineExpanded] = useState(false);
  const [response, setResponse] = useState<SearchResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [creationError, setCreationError] = useState("");
  const [opening, setOpening] = useState("");
  const [activeKey, setActiveKey] = useState<string>();
  const [activeType, setActiveType] = useState<SearchGroupKey | "all">("all");
  const [retry, setRetry] = useState(0);
  const trimmed = query.trim();
  const [submittedQuery, setSubmittedQuery] = useState("");
  const notebooks = useNotebookSearch(
    notebookContext,
    visible && submittedQuery === trimmed ? trimmed : "",
    retry,
  );
  const notebookItems = notebooks.items;
  const matches = SEARCH_GROUPS.flatMap((type) => {
    const saved =
      response?.query === trimmed
        ? response.groups.find((group) => group.type === type)
        : undefined;
    if (type === "notebooks" && notebookItems.length) {
      return [
        {
          type,
          total: (saved?.total ?? 0) + notebookItems.length,
          items: [...(saved?.items ?? []), ...notebookItems],
        },
      ];
    }
    return saved?.items.length ? [saved] : [];
  });
  const hasQuery = Boolean(trimmed);
  const searching =
    visible && hasQuery && (submittedQuery !== trimmed || pending || notebooks.pending);
  const incomplete = response?.incomplete || notebooks.incomplete;
  const noMatches =
    !searching && !error && !incomplete && response?.query === trimmed && !matches.length;
  const awaitingMatches = searching && !matches.length && !error && !incomplete;
  const connectionId = notebookContext?.connectionId;
  // Keep the last list in place while typing, but never let it handle input.
  const [previous, setPrevious] = useState<{
    groups: typeof matches;
    choices: NewFileChoice[];
    createFirst: boolean;
    type: typeof activeType;
    key: typeof activeKey;
    connectionId: typeof connectionId;
  }>();
  const preview =
    awaitingMatches && previous?.connectionId === connectionId
      ? previous
      : undefined;
  const groups = preview?.groups ?? matches;
  const displayedType = preview?.type ?? activeType;
  const recent = launcher && !trimmed ? launcher.recent : undefined;
  const suggested = launcher && trimmed ? findLauncherAction(trimmed) : -1;
  const waiting = awaitingMatches && !preview;
  const offerCreation = !!onFileCreated && suggested < 0 && !searching && !error &&
    !!trimmed && response?.query === trimmed &&
    !matches.some(group => group.items.some(item => matchesFileName(trimmed, item)));
  // Keep normal search results first for partial names. An explicit path
  // takes precedence over unrelated hits on individual words.
  const createFirst = preview?.createFirst ?? (offerCreation && (!matches.length || trimmed.includes("/")));
  const choices = preview?.choices ??
    (offerCreation && (createFirst || activeType === "all") ? newFileChoices(trimmed) : []);
  const showResults = inline && !launcher ? inlineExpanded
    : recent ? recent.length > 0
    : !(suggested >= 0 && noMatches) && !(launcher && waiting);
  const currentItems = recent ? recent.length > 0 : !preview && (matches.length > 0 || choices.length > 0);
  const displayItems = currentItems || Boolean(preview);
  const tabs = [
    {
      type: "all" as const,
      label: "Все",
      total: groups.reduce((sum, group) => sum + group.total, 0),
    },
    ...groups.map((group) => ({
      type: group.type,
      label: labels[group.type],
      total: group.total,
    })),
  ];
  const showTabs = showResults && !recent && !createFirst && tabs.length > 1;
  const visibleGroups = groups.filter(
    (group) => displayedType === "all" || group.type === displayedType,
  );
  const resultsByRelevance = visibleGroups
    .flatMap((group) => group.items)
    .sort((a, b) => (b.relevance ?? 0) - (a.relevance ?? 0));
  const items: (SearchResult | LauncherItem | NewFileChoice)[] = recent
    ? recent.map(closedDocumentPreview)
    : createFirst ? [...choices, ...resultsByRelevance] : [...resultsByRelevance, ...choices];

  // Keep the first recent file selected by default. A typed action remains
  // selected when the asynchronous document results arrive.
  let actionIndex = -1;
  if (launcher && !opening) {
    if (activeKey !== undefined)
      actionIndex = launcherActions.findIndex(item => activeKey === `action:${item.kind}`);
    else if (hasQuery) actionIndex = suggested;
    else if (!recent?.length) actionIndex = 0;
  }
  const action = launcherActions[actionIndex];
  const active = action ? -1 : Math.max(
    0,
    items.findIndex((item) => item.key === (preview?.key ?? activeKey)),
  );
  const creating = items[active] && "newFile" in items[active];
  const setActive = (index: number) => setActiveKey(items[index]?.key);
  const chooseAction = (index: number) => setActiveKey(`action:${launcherActions[index].kind}`);

  const changeType = (type: SearchGroupKey | "all", focusTab = false) => {
    if (opening || preview) return;
    setActiveType(type);
    setActiveKey(undefined);
    if (results.current) results.current.scrollTop = 0;
    if (focusTab) document.getElementById(`${id}-tab-${type}`)?.focus();
  };
  const stepType = (direction: number, focusTab = false) => {
    const index = tabs.findIndex((tab) => tab.type === activeType);
    changeType(
      tabs[(index + direction + tabs.length) % tabs.length].type,
      focusTab,
    );
  };

  useEffect(() => {
    document
      .getElementById(`${id}-tab-${activeType}`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeType, id]);

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.target instanceof Element && event.target.closest(".project-terminal")) return;
      const searchKey = event.code
        ? event.code === "KeyK"
        : event.key.toLowerCase() === "k";
      if (
        !(event.metaKey || event.ctrlKey) ||
        !searchKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat ||
        event.isComposing ||
        !workspaceId
      )
        return;
      const otherDialog = [
        ...document.querySelectorAll<HTMLElement>(
          '[role="dialog"][aria-modal="true"]',
        ),
      ].some((element) => element !== dialog.current);
      if (otherDialog) return;
      event.preventDefault();
      event.stopPropagation();
      if (visible) field.current?.focus();
      else onOpenChange(true);
    };
    window.addEventListener("keydown", shortcut, true);
    return () => window.removeEventListener("keydown", shortcut, true);
  }, [visible, onOpenChange, workspaceId]);

  useEffect(() => {
    navigation.current?.abort();
    pendingOpen.current = null;
    return () => {
      searchRequest.current?.abort();
      navigation.current?.abort();
    };
  }, [workspaceId]);

  useEffect(() => {
    searchRequest.current?.abort();
    setResponse(null);
    setSubmittedQuery("");
    setError("");
    setActiveKey(undefined);
    setActiveType("all");
    if (!visible || !trimmed) {
      setPending(false);
      return;
    }
    const controller = new AbortController();
    searchRequest.current = controller;
    setPending(true);
    const timer = setTimeout(() => {
      setSubmittedQuery(trimmed);
      void api<SearchResponse>(`/api/search?q=${encodeURIComponent(trimmed)}`, {
        signal: controller.signal,
      })
        .then((value) => {
          if (!controller.signal.aborted) setResponse(value);
        })
        .catch((reason) => {
          if (!controller.signal.aborted)
            setError(
              reason instanceof Error
                ? reason.message
                : "Не удалось выполнить поиск",
            );
        })
        .finally(() => {
          if (!controller.signal.aborted) setPending(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [visible, trimmed, workspaceId, retry]);

  useEffect(() => {
    if (!searching) setPrevious(undefined);
  }, [searching]);

  useEffect(() => {
    if (currentItems && active >= 0)
      document
        .getElementById(`${id}-result-${active}`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [active, activeType, currentItems, id, response]);

  const changeOpen = (value: boolean) => {
    if (!value && !successfulClose.current) {
      navigation.current?.abort();
      pendingOpen.current = null;
    }
    if (value) {
      navigation.current?.abort();
      successfulClose.current = false;
      setQuery("");
      setOpening("");
      setError("");
    }
    onOpenChange(value);
  };

  // The rail and agent can request search while the field is already on screen.
  useLayoutEffect(() => {
    if (inline && open) {
      field.current?.focus();
      onOpenChange(false);
    }
  }, [inline, open, onOpenChange]);

  useEffect(() => {
    if (inline) return;
    if (open) {
      navigation.current?.abort();
      successfulClose.current = false;
    }
    // A selected canvas may still be mounting after the empty view disappears.
    setQuery("");
    setInlineExpanded(false);
    setOpening("");
    setCreationError("");
  }, [inline, open]);

  const editQuery = useCallback((value: string) => {
    navigation.current?.abort();
    pendingOpen.current = null;
    setOpening("");
    setCreationError("");
    setQuery(value);
  }, []);

  const dismissInline = useCallback(() => {
    setInlineExpanded(false);
    editQuery("");
  }, [editQuery]);

  useEffect(() => {
    if (!inline || !inlineHost || !inlineExpanded) return;
    const dismissOutside = (event: Event) => {
      if (inlineHost.isConnected && !inlineHost.contains(event.target as Node))
        dismissInline();
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
    };
  }, [inline, inlineHost, inlineExpanded, dismissInline]);

  function clearInline() {
    editQuery("");
    field.current?.focus();
  }

  function runLauncherAction(action: () => void) {
    if (inline) {
      dismissInline();
      action();
      return;
    }
    successfulClose.current = true;
    changeOpen(false);
    action();
  }

  async function select(result: SearchResult | LauncherItem | NewFileChoice, altKey: boolean) {
    if (!currentItems || opening) return;
    // Both entry points create in a new tab. Alt appends existing search results.
    const append = "newFile" in result || Boolean(launcher) || altKey;
    navigation.current?.abort();
    const controller = new AbortController();
    navigation.current = controller;
    setOpening(result.key);
    setError("");
    setCreationError("");
    try {
      if ("newFile" in result) {
        const file = await createNamedFile(result, controller.signal);
        controller.signal.throwIfAborted();
        onFileCreated?.();
        const target = { kind: "file", path: file.path, revision: file.revision } as const;
        if (projectDocumentFileKind(file.path)) await openMatch(target, append, controller);
        else pendingOpen.current = () => {
          if (!controller.signal.aborted) onOpenFile(file, { requestId: crypto.randomUUID(), target }, append);
        };
      } else if ("document" in result) {
        const opened = await launcher?.reopen(result.document, controller.signal);
        if (!opened) throw new Error("Не удалось открыть документ.");
      } else {
        await openMatch(result.target, append, controller);
      }
      if (controller.signal.aborted) return;
      onNavigate?.(append);
      if (inline) {
        // There is no dialog close/focus event to commit file navigation here.
        const commit = pendingOpen.current;
        pendingOpen.current = null;
        setInlineExpanded(false);
        setQuery("");
        commit?.();
        return;
      }
      successfulClose.current = true;
      changeOpen(false);
    } catch (reason) {
      if (!controller.signal.aborted && "newFile" in result)
        setCreationError(reason instanceof Error ? reason.message : "Не удалось создать файл");
      else if (!controller.signal.aborted)
        setError(
          reason instanceof Error
            ? reason.message
            : "Не удалось открыть документ",
        );
    } finally {
      if (!controller.signal.aborted) setOpening("");
    }
  }

  async function openMatch(
    target: SearchTarget,
    append: boolean,
    controller: AbortController,
  ) {
    const requestId = crypto.randomUUID();
    if (target.kind === "notebook") {
      if (
        !onOpenNotebook ||
        notebookContext?.connectionId !== target.connectionId
      )
        throw new Error("Подключение Jupyter изменилось. Повторите поиск.");
      pendingOpen.current = () => {
        if (!controller.signal.aborted)
          onOpenNotebook({ requestId, target }, append);
      };
    } else if (target.kind === "file" && projectDocumentFileKind(target.path)) {
      const { document } = await api<{ document: ProjectDocumentRef | null }>(
        "/api/project/document/open",
        {
          method: "POST",
          body: JSON.stringify({ path: target.path }),
          signal: controller.signal,
        },
      );
      if (!canvas || !document || document.kind === "query")
        throw new Error("Не удалось открыть документ в рабочей области.");
      await canvas.open(document.kind, document.id, controller.signal, append);
    } else if (target.kind === "file") {
      const file = await api<ProjectTextFile>(
        `/api/project/file?path=${encodeURIComponent(target.path)}`,
        { signal: controller.signal },
      );
      if (
        /\.sql$/i.test(file.path) &&
        file.content.length > MAX_SQL_FILE_CHARACTERS
      ) {
        throw new Error(
          "SQL-файл превышает лимит редактора: 1 000 000 символов.",
        );
      }
      pendingOpen.current = () => {
        if (!controller.signal.aborted)
          onOpenFile(file, { requestId, target }, append);
      };
    } else if (target.kind === "query") {
      const document = await api<QueryDocument>(
        `/api/queries/${encodeURIComponent(target.id)}`,
        { signal: controller.signal },
      );
      pendingOpen.current = () => {
        if (!controller.signal.aborted)
          onOpenQuery(document, { requestId, target }, append);
      };
    } else {
      if (!canvas) throw new Error("Дождитесь загрузки рабочего пространства");
      await canvas.openSearchResult(target, {
        signal: controller.signal,
        append,
      });
    }
  }

  const content = (
    <>
      <div className="workspace-search-input-row search-field">
        <MagnifyingGlass size={24} aria-hidden="true" data-tooltip="Поиск по проекту" data-shortcut="Mod+K" />
        <input
          ref={field}
          type="text"
          role="combobox"
          aria-label="Поиск по проекту"
          data-shortcut="Mod+K"
          aria-autocomplete="list"
          aria-expanded={showResults}
          aria-controls={showResults ? `${id}-results` : undefined}
          aria-activedescendant={
            showResults && currentItems && items[active]
              ? `${id}-result-${active}`
              : undefined
          }
          placeholder={launcher ? "Найти или создать файл" : "Поиск по проекту"}
          readOnly={!!opening}
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            const value = event.target.value;
            const next = value.trim();
            if (inline && value) setInlineExpanded(true);
            if ((matches.length || noMatches) && next && next !== trimmed) {
              setPrevious({
                groups: matches,
                choices,
                createFirst,
                type: activeType,
                key: activeKey,
                connectionId,
              });
            }
            editQuery(value);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || opening) return;
            if (launcher && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
              const horizontal = event.key === "ArrowRight" || event.key === "ArrowLeft";
              const vertical = event.key === "ArrowDown" || event.key === "ArrowUp";
              const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
              // Keep the caret in the field. Once there's text, left/right edit it.
              if (!query && (horizontal || (vertical && !currentItems))) {
                event.preventDefault();
                const count = launcherActions.length;
                const from = action ? actionIndex : forward ? -1 : 0;
                chooseAction((from + (forward ? 1 : -1) + count) % count);
                return;
              }
              if (vertical && currentItems && (!hasQuery || suggested >= 0)) {
                event.preventDefault();
                const next = active + (forward ? 1 : -1);
                if (action) setActive(forward ? 0 : items.length - 1);
                else if (next < 0 || next === items.length) chooseAction(hasQuery ? suggested : 0);
                else setActive(next);
                return;
              }
              if (action && event.key === "Enter") {
                event.preventDefault();
                if (!event.repeat) runLauncherAction(() => launcher.create(action.kind));
                return;
              }
            }
            if (action || !currentItems || !items.length) return;
            if (
              !launcher && (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.shiftKey &&
              showTabs
            ) {
              event.preventDefault();
              stepType(event.key === "ArrowRight" ? 1 : -1);
            } else if (
              event.key === "ArrowDown" ||
              event.key === "ArrowUp"
            ) {
              event.preventDefault();
              setActive(
                (active +
                  (event.key === "ArrowDown" ? 1 : -1) +
                  items.length) %
                  items.length,
              );
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!event.repeat) void select(items[active], event.altKey);
            }
          }}
        />
        {searching && submittedQuery === trimmed && (
          <span className="workspace-search-progress" role="status">
            <Spinner />
          </span>
        )}
        {inline ? (
          query ? (
            <IconButton label="Очистить поиск" onClick={clearInline}>
              <X size={18} />
            </IconButton>
          ) : inlineExpanded ? (
            <kbd aria-hidden="true">Esc</kbd>
          ) : (
            <kbd aria-hidden="true">{formatShortcut("Mod+K")}</kbd>
          )
        ) : (
          <Dialog.Close asChild>
            <IconButton label="Закрыть поиск" data-shortcut="Escape">
              <X size={20} />
            </IconButton>
          </Dialog.Close>
        )}
      </div>
      {launcher && !createFirst && (
        <div className="workspace-launcher-actions" role="group" aria-label="Создать документ">
          <span className="workspace-search-sr-only" role="status">{action?.action}</span>
          {launcherActions.map(({ kind, action: title, label, Icon }, index) => (
            <IconButton key={kind} label={title} className={index === actionIndex ? "is-active" : ""}
              data-shortcut={index === actionIndex ? "Enter" : undefined}
              disabled={!!opening}
              onClick={() => runLauncherAction(() => launcher.create(kind))}>
              <Icon size={20} />
              <span>{kind === "presentation" ? "Слайды" : label}</span>
            </IconButton>
          ))}
        </div>
      )}
      <div
        hidden={!showTabs}
        inert={Boolean(preview)}
        className="workspace-search-tabs"
        role="tablist"
        aria-label="Типы документов"
      >
        {tabs.map((tab) => (
          <button
            key={tab.type}
            type="button"
            role="tab"
            id={`${id}-tab-${tab.type}`}
            aria-selected={displayedType === tab.type}
            aria-controls={`${id}-panel`}
            aria-disabled={Boolean(opening)}
            tabIndex={activeType === tab.type ? 0 : -1}
            onClick={() => changeType(tab.type)}
            onKeyDown={(event) => {
              if (
                event.nativeEvent.isComposing ||
                opening ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey
              )
                return;
              if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                event.preventDefault();
                stepType(event.key === "ArrowRight" ? 1 : -1, true);
              } else if (event.key === "Home" || event.key === "End") {
                event.preventDefault();
                changeType(
                  tabs[event.key === "Home" ? 0 : tabs.length - 1].type,
                  true,
                );
              } else if (
                event.key === "ArrowDown" ||
                event.key === "ArrowUp"
              ) {
                event.preventDefault();
                setActive(
                  event.key === "ArrowDown"
                    ? 0
                    : Math.max(0, items.length - 1),
                );
                field.current?.focus();
              }
            }}
          >
            <span>{tab.label}</span>
            {displayItems && (
              <span className="workspace-search-tab-count">
                {tab.total}
              </span>
            )}
          </button>
        ))}
      </div>
      <div
        hidden={!showResults}
        inert={Boolean(preview)}
        className="workspace-search-panel"
        role={showTabs ? "tabpanel" : undefined}
        id={`${id}-panel`}
        aria-labelledby={showTabs ? `${id}-tab-${displayedType}` : undefined}
      >
        {recent && showResults && (
          <div className="workspace-launcher-recent">Недавно закрытые</div>
        )}
        <div
          ref={results}
          className="workspace-search-results"
          id={`${id}-results`}
          role="listbox"
          aria-label={recent ? "Недавно закрытые" : "Результаты поиска"}
          aria-busy={searching || Boolean(opening)}
        >
          {error && (
            <div
              className="workspace-search-message workspace-search-error"
              role="alert"
            >
              <strong>{error}</strong>
              <button
                className="button small"
                onClick={() => setRetry((value) => value + 1)}
              >
                Повторить поиск
              </button>
            </div>
          )}
          {(!trimmed || waiting) && !launcher && showResults && (
            <div className="workspace-search-message" aria-hidden={inline && waiting}>
              <p>Введите название, путь или фрагмент текста.</p>
              <span>Доски, презентации, SQL, ноутбуки и файлы проекта</span>
            </div>
          )}
          {notebooks.limited && (
            <p className="workspace-search-warning" role="status">
              Показаны первые 40 совпадений Jupyter. Уточните запрос.
            </p>
          )}
          {notebooks.incomplete && (
            <p className="workspace-search-warning" role="status">
              Удалённые ноутбуки проверены частично. Если нужного совпадения
              нет, откройте файл и повторите поиск.
            </p>
          )}
          {response?.incomplete && (
            <p className="workspace-search-warning" role="status">
              Не все документы удалось проверить. Результаты могут быть
              неполными.
            </p>
          )}
          {creationError && <p className="workspace-search-warning" role="alert">{creationError}</p>}
          {createFirst && !choices.length ? (
            <div className="workspace-create-caption" role="status">
              Укажите имя файла, например отчёты/продажи
            </div>
          ) : !choices.length && (noMatches || preview?.groups.length === 0) && (
            <div className="workspace-search-message" role="status">
              <strong>Ничего не найдено</strong>
              <p>Попробуйте другое название или фрагмент текста.</p>
            </div>
          )}
          {displayItems &&
            items.map((result, index) => {
              const Icon = icons[result.group];
              return (
                <Fragment key={result.key}>
                  {result === choices[0] && (
                    <div className="workspace-create-caption" role="status">
                      Создать файл {launcher && <span>↑ ↓ выбор · Enter создать</span>}
                    </div>
                  )}
                  <div
                    id={`${id}-result-${index}`}
                    role="option"
                    aria-selected={active === index}
                    aria-disabled={Boolean(opening)}
                    className={`workspace-search-result${active === index ? " is-active" : ""}`}
                    data-create={"newFile" in result || undefined}
                    onMouseMove={() => {
                      if (!opening) setActive(index);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => void select(result, event.altKey)}
                  >
                    <Icon size={21} aria-hidden="true" />
                    <div className="workspace-search-result-copy">
                      <strong>{result.title}</strong>
                      <span className="workspace-search-result-path">
                        {result.subtitle}
                      </span>
                      {"snippet" in result && result.snippet && (
                        <p>
                          {result.snippet.text.slice(0, result.snippet.start)}
                          <mark>
                            {result.snippet.text.slice(
                              result.snippet.start,
                              result.snippet.end,
                            )}
                          </mark>
                          {result.snippet.text.slice(result.snippet.end)}
                        </p>
                      )}
                    </div>
                    {opening === result.key ? (
                      <Spinner />
                    ) : (
                      active === index && (
                        <ArrowElbowDownLeft
                          size={16}
                          className="workspace-search-enter"
                          aria-hidden="true"
                        />
                      )
                    )}
                  </div>
                </Fragment>
              );
            })}
          {!recent && displayItems &&
            visibleGroups
              .filter((group) => group.total > group.items.length)
              .map((group) => (
                <p key={group.type} className="workspace-search-limit">
                  {labels[group.type]}: показано {group.items.length} из{" "}
                  {group.total}. Уточните запрос.
                </p>
              ))}
        </div>
      </div>
      <div className="workspace-search-footer" hidden={!!launcher || !showResults}>
        <span>
          {notebookContext
            ? "Документы проекта и ноутбуки подключённого Jupyter"
            : "Поиск по сохранённым документам"}
        </span>
        <span>
          {showTabs && <><kbd>← →</kbd> тип{" "}</>}
          <kbd>↑ ↓</kbd> выбор <kbd>Enter</kbd> {creating ? "создать" : "открыть"}{" "}
          <kbd>Esc</kbd> закрыть
        </span>
      </div>
    </>
  );

  if (inline && inlineHost) {
    return createPortal(
      <div
        className={`workspace-search-dialog workspace-search-inline${launcher ? " workspace-launcher" : ""}`}
        tabIndex={-1}
        data-expanded={inlineExpanded}
        onBlur={(event) => {
          if (inlineExpanded && inlineHost.isConnected && !inlineHost.contains(event.relatedTarget))
            dismissInline();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            dismissInline();
            if (event.target instanceof HTMLElement) event.target.blur();
          }
        }}
      >
        <SearchViewport keepHeight={inlineExpanded && !launcher}>{content}</SearchViewport>
      </div>,
      inlineHost,
    );
  }

  return (
    <Dialog.Root open={open} onOpenChange={changeOpen}>
      <Dialog.Portal>
        <Dialog.Overlay className={launcher ? "workspace-launcher-backdrop" : "modal-backdrop workspace-search-backdrop"} />
        <Dialog.Content
          ref={dialog}
          className={launcher ? "workspace-search-dialog workspace-launcher" : "workspace-search-dialog"}
          style={anchor ? position : undefined}
          data-centered={launcher && !anchor || undefined}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            previousFocus.current = launcher?.returnFocus ?? anchor ?? document.activeElement as HTMLElement;
            field.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const commit = pendingOpen.current;
            pendingOpen.current = null;
            if (successfulClose.current) {
              if (commit) requestAnimationFrame(commit);
            } else if (previousFocus.current?.isConnected)
              previousFocus.current.focus();
          }}
        >
          <Dialog.Title className="workspace-search-sr-only">
            Поиск по проекту
          </Dialog.Title>
          <SearchViewport>{content}</SearchViewport>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
