import { draftAddress, useCommentDraft, useComments } from "../comments/Comments";
import { colorScheme, useAnimationsEnabled, useAppearance } from "../appearance";
import { useMemoryPressure } from "../memory-pressure";
import { startPaneTabDrag } from "../components/WorkspaceColumn";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { ArrowsOutSimple, ChatCircle, ClockCounterClockwise, Columns, NotePencil, X } from "@phosphor-icons/react";
import * as Dialog from "@radix-ui/react-dialog";
import AgentChatView from "./AgentChatView";
import { AgentEmblem } from "./AgentWorkIndicator";
import { AgentLockedFiles } from "./AgentLockedFiles";
import type { CanvasTab } from "../canvas-tabs";
import { ErrorBox, Spinner } from "../components/UI";
import { TabStatusIcon, useTabCompletion, type TabStatus } from "../components/TabStatus";
import AgentProfiles, { useProfileDeletion } from "./AgentProfiles";
import { useProfileChecks } from "./agent-profile-checks";
import { turnEnded, useAgentChat } from "./useAgentChat";
import { sameAgentNotebook, type AgentNotebookReference } from "../../shared/agents";
import { notebookCellLockId } from "../../shared/notebook-cells";
import {
  useProjectSync,
  useProjectTargetContext,
  useOpenEditorTabs,
  type OpenEditorTab,
} from "./ProjectSync";
import { useAgentImageDrafts } from "./useAgentImageDrafts";
import { withAgentQuote, type AgentQuote } from "./agent-quote";
import { AgentPanelId } from "./useAgentPortalContainer";
import type { AgentCatalog, AgentHandle, AgentTab } from "./useAgentTabs";
import "./agents.css";
import "./agent-images.css";
import "./agent-quote.css";
import { ThinkingOrb } from "thinking-orbs";
export default function AgentAssistant({
  notebookConnectionId,
  canvasTabs,
  onOpenRun,
  composerRef,
  docked = false,
  dockHost = null,
  onDockChange,
  onDockFocus,
  tab,
  inactive = false,
  launcher = true,
  onIdentify,
  onTabStatus,
  onCatalog,
  onNewChat,
  onOpenHistory,
}: {
  notebookConnectionId?: string;
  canvasTabs?: readonly CanvasTab[];
  composerRef?: Ref<AgentHandle>;
  tab?: AgentTab;
  inactive?: boolean;
  launcher?: boolean;
  onIdentify?: (key: string, chatId: string) => void;
  onTabStatus?: (key: string, status?: TabStatus) => void;
  onCatalog?: (catalog: AgentCatalog) => void;
  onNewChat?: (profileId?: string) => void;
  onOpenHistory?: (chatId?: string) => void;
  onOpenRun?: (id: string) => Promise<void>;
  docked?: boolean;
  dockHost?: HTMLElement | null;
  onDockChange?: (docked: boolean) => void;
  onDockFocus?: () => void;
} = {}) {
  const scheme = colorScheme(useAppearance());
  const animations = useAnimationsEnabled();
  const state = useAgentChat(tab?.chatId);
  const { tabStatus } = state;
  useTabCompletion(!inactive && state.open ? state.selected : undefined, tabStatus?.dismiss);
  useLayoutEffect(() => {
    if (tab && onTabStatus) onTabStatus(tab.key, tabStatus);
  }, [tab?.key, tabStatus, onTabStatus]);
  useLayoutEffect(() => {
    if (tab && onTabStatus) return () => onTabStatus(tab.key, undefined);
  }, [tab?.key, onTabStatus]);
  const panelId = tab ? "agent-panel-" + tab.key : "agent-panel";
  const messageId = tab ? "agent-message-" + tab.key : "agent-message";
  useLayoutEffect(() => {
    if (tab && !state.loading) onIdentify?.(tab.key, state.selected);
  }, [tab?.key, state.loading, state.selected, onIdentify]);
  useLayoutEffect(() => {
    onCatalog?.({
      profiles: state.profiles,
      refreshProfiles: state.refreshProfiles,
      chats: state.chats,
      activeTurns: state.activeTurns,
      loading: state.loading,
      error: state.connectionError,
    });
  }, [onCatalog, state.profiles, state.refreshProfiles, state.chats, state.activeTurns, state.loading, state.connectionError]);
  const overlayHost = useRef<HTMLDivElement>(null);
  const [panelMount] = useState(() => {
    const element = document.createElement("div");
    element.className = "agent-panel-mount";
    return element;
  });
  const previousDocked = useRef(false);
  const pendingFocus = useRef(false);
  const popOut = useRef(false);
  const placementButton = useRef<HTMLButtonElement>(null);
  const project = useProjectSync();
  const profileChecks = useProfileChecks();
  const profileDeletion = useProfileDeletion(state.profiles, state.refreshProfiles, profileChecks);
  const targetContext = useProjectTargetContext();
  const editorTabs = useOpenEditorTabs();
  const [settings, setSettings] = useState<"profiles" | "mcp" | null>(null),
    [settingsBusy, setSettingsBusy] = useState(false),
    [profileId, setProfileId] = useState(tab?.profileId ?? "");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [quotes, setQuotes] = useState<Record<string, AgentQuote | undefined>>({});
  const [files, setFiles] = useState<Record<string, string[]>>({});
  const [notebooks, setNotebooks] = useState<Record<string, AgentNotebookReference[]>>({});
  useEffect(() => project?.subscribe((event) => {
    if (event.type !== "jupyter.changed" || !event.entityId || !event.data || typeof event.data !== "object") return;
    const change = event.data as { previousPath?: string; path?: string; directory?: boolean };
    if (!change.previousPath || !change.path) return;
    const from = { connectionId: event.entityId, path: change.previousPath };
    const to = { connectionId: event.entityId, path: change.path };
    setNotebooks((drafts) => {
      const next = { ...drafts };
      for (const [key, refs] of Object.entries(drafts)) {
        const moved = refs.map(ref => {
          if (!change.directory) return sameAgentNotebook(ref, from) ? to : ref;
          if (ref.connectionId !== from.connectionId || !ref.path.startsWith(from.path + "/")) return ref;
          return { ...ref, path: to.path + ref.path.slice(from.path.length) };
        });
        next[key] = moved.filter((ref, index) => moved.findIndex(other => sameAgentNotebook(ref, other)) === index);
      }
      return next;
    });
  }), [project]);
  const [editorTargets, setEditorTargets] = useState<
    Record<string, OpenEditorTab | undefined>
  >({});
  const [dismissed, setDismissed] = useState<{
    key: string;
    ids: string[];
    sent?: boolean;
  }>({ key: "", ids: [] });
  const toggle = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const returnToLauncher = useRef(true);
  const requestIds = useRef(new Map<string, { content: string; id: string }>());
  const draftKey = state.selected || "new",
    draft = drafts[draftKey] || "";
  const quote = quotes[draftKey];
  const commentStore = useComments();
  const commentDraft = draftAddress(tab?.key || "default", state.selected || undefined);
  const comments = useCommentDraft(commentDraft);
  const changeQuote = useCallback((value?: AgentQuote) => {
    setQuotes(items => ({ ...items, [draftKey]: value }));
    document.getElementById(messageId)?.focus({ preventScroll: true });
  }, [draftKey, messageId]);
  const imageDraft = useAgentImageDrafts(draftKey, state.setError);
  const draftProfile = state.profiles.some(
    (profile) => profile.id === profileId,
  )
    ? profileId
    : state.profiles[0]?.id || "";
  const selectedProfile = !state.selected
    ? draftProfile
    : state.conversation?.chat.id === state.selected
      ? state.conversation.chat.profileId
      : state.chats.find((chat) => chat.id === state.selected)?.profileId ?? "";
  const chatTitle = state.conversation?.chat.title ||
    state.chats.find(chat => chat.id === state.selected)?.title ||
    (state.selected ? "Чат с агентом" : "Новый чат");
  const selectionKey = (context: typeof targetContext, key = draftKey) =>
    JSON.stringify([
      key,
      context.boardId,
      context.slideId,
      context.jupyterNotebook?.connectionId,
      context.jupyterNotebook?.path,
      // Saving a legacy notebook changes the revision, not the selected cell.
      context.jupyterNotebook?.cell && notebookCellLockId(context.jupyterNotebook.cell.id),
      (context.boardNodes || []).map((node) => node.id),
      (context.boardEdges || []).map((edge) => edge.id),
    ]);
  const currentSelection = selectionKey(targetContext);
  const currentReferences = (context: typeof targetContext) => {
    const sameSelection = dismissed.key === selectionKey(context);
    const omitted = (id: string) =>
      sameSelection && (dismissed.sent || dismissed.ids.includes(id));
    return {
      jupyterNotebook: omitted("jupyter")
        ? undefined
        : omitted("jupyter-cell") && context.jupyterNotebook
          ? { ...context.jupyterNotebook, cell: undefined }
          : context.jupyterNotebook,
      boardNodes: (context.boardNodes || []).filter(
        (node) => !omitted(`node:${node.id}`),
      ),
      boardEdges: context.boardEdges?.filter(
        (edge) => !omitted(`edge:${edge.id}`),
      ),
    };
  };
  const dismissReference = (id: string) =>
    setDismissed((current) => ({
      key: currentSelection,
      ids: [...(current.key === currentSelection ? current.ids : []), id],
    }));
  useEffect(() => {
    setDismissed((current) =>
      current.key === currentSelection
        ? current
        : { key: currentSelection, ids: [] },
    );
  }, [currentSelection]);
  const active = state.active;
  const status = tabStatus?.label ?? (state.unread ? "Новое сообщение" : "Агент");
  useLayoutEffect(() => {
    // Keep React's portal target constant: changing it would remount the log,
    // editor and live subscriptions when the panel changes columns.
    const parent = (docked && dockHost) || overlayHost.current;
    if (parent && panelMount.parentNode !== parent) {
      const focused = document.activeElement;
      parent.appendChild(panelMount);
      if (focused instanceof HTMLElement && panelMount.contains(focused))
        focused.focus({ preventScroll: true });
      else if (popOut.current)
        placementButton.current?.focus({ preventScroll: true });
    }
    if (docked !== previousDocked.current) {
      previousDocked.current = docked;
      if (docked) state.show();
      else if (!popOut.current && tab?.slot !== null) {
        returnToLauncher.current = false;
        state.close();
      }
      popOut.current = false;
    }
  }, [docked, dockHost, panelMount, state.show, state.close, tab?.slot]);
  useLayoutEffect(() => () => panelMount.remove(), [panelMount]);
  // Keep the live chat subscription, draft and pending questions in this
  // tab. Drop the transcript, widgets and editor after a short tab switch.
  const pressure = useMemoryPressure();
  const [idle, setIdle] = useState(false);
  const suspended = inactive && idle;
  const selection = useRef<{ key: string; start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    if (!inactive || !state.open) {
      setIdle(false);
      return;
    }
    if (pressure) {
      setIdle(true);
      return;
    }
    const timer = setTimeout(() => setIdle(true), 5000);
    return () => clearTimeout(timer);
  }, [inactive, state.open, pressure]);
  useLayoutEffect(() => {
    const input = panelMount.querySelector<HTMLTextAreaElement>(".agent-composer textarea");
    if (inactive && input && !panelMount.hidden)
      selection.current = { key: draftKey, start: input.selectionStart, end: input.selectionEnd };
    panelMount.hidden = inactive;
    panelMount.inert = inactive;
    if (!inactive && selection.current) {
      if (selection.current.key === draftKey)
        input?.setSelectionRange(selection.current.start, selection.current.end);
      selection.current = null;
    }
  }, [inactive, panelMount, draftKey]);
  useEffect(() => {
    if (state.open) {
      if (!inactive && !state.loading && (!previousDocked.current || pendingFocus.current)) {
        pendingFocus.current = false;
        document.getElementById(messageId)?.focus({ preventScroll: true });
      }
    } else {
      if (wasOpen.current && returnToLauncher.current) toggle.current?.focus();
      returnToLauncher.current = true;
    }
    wasOpen.current = state.open;
  }, [state.open, state.loading, messageId, inactive]);
  const draftToken = useMemo(() => ({}), [
    draftKey, draft, quote, comments, files[draftKey], notebooks[draftKey], editorTargets[draftKey],
    imageDraft.images.length ? imageDraft.images : undefined, imageDraft.loading, state.busy, settingsBusy,
  ]);
  useImperativeHandle(composerRef, () => ({
    draftToken,
    commentDraft,
    discardComments: () => commentStore?.actions.detach(commentDraft),
    collapse: state.close,
    hasDraft: () => Boolean(draft || quote || comments.length || files[draftKey]?.length || imageDraft.images.length || imageDraft.loading ||
      notebooks[draftKey]?.length || editorTargets[draftKey] || state.busy || settingsBusy),
    isOpen: () => state.open,
    refresh: () => void state.reconnect(),
    open(resetSelection = false) {
      if (resetSelection) setDismissed({ key: currentSelection, ids: [] });
      pendingFocus.current = !state.open || state.loading || inactive;
      if (!state.open) state.show();
      else if (!pendingFocus.current) document.getElementById(messageId)?.focus({ preventScroll: true });
    },
  }));
  const dismiss = () => {
    if (settingsBusy) return;
    if (docked) {
      returnToLauncher.current = false;
      onDockChange?.(false);
    }
    state.close();
  };
  const send = async (command?: "/compact") => {
    const text = command ?? draft.trim();
    const images = [...imageDraft.images];
    if (
      (!text && !images.length && !comments.length) ||
      imageDraft.loading ||
      state.busy ||
      (state.active && state.active.chatId !== state.selected)
    )
      return;
    if (command) {
      const previous = requestIds.current.get(draftKey);
      const id = previous?.content === command ? previous.id : crypto.randomUUID();
      requestIds.current.set(draftKey, { id, content: command });
      try {
        await state.send(command, selectedProfile, id);
        requestIds.current.delete(draftKey);
        setDrafts(items => items[draftKey] === draft ? { ...items, [draftKey]: "" } : items);
      } catch {
        // The chat displays the error and retains the unsent draft.
      }
      return;
    }
    const content = withAgentQuote(text, quote);
    const current = project?.context() || targetContext;
    const filePaths = [...(files[draftKey] || [])];
    const attachedNotebooks = notebooks[draftKey] || [];
    const editorTarget = editorTargets[draftKey];
    const references = {
      // Explicitly override editor focus captured by ProjectSync.prepare().
      editorDocumentId: editorTarget?.path ? undefined : editorTarget?.id,
      selection: undefined,
      comments: comments.length ? comments : undefined,
      filePaths,
      jupyterNotebooks: attachedNotebooks.length ? attachedNotebooks : undefined,
      boardId: current.boardId,
      slideId: current.slideId,
      ...currentReferences(current),
    };
    const signature = JSON.stringify({
      content,
      comments: references.comments,
      filePaths,
      boardId: references.boardId,
      slideId: references.slideId,
      jupyterNotebook: references.jupyterNotebook,
      jupyterNotebooks: references.jupyterNotebooks,
      editorTarget: editorTarget
        ? { id: editorTarget.id, path: editorTarget.path }
        : undefined,
      boardNodeIds: references.boardNodes.map((node) => node.id),
      boardEdgeIds: (references.boardEdges || []).map((edge) => edge.id),
      imageIds: images.map((image) => image.localId),
    });
    const previous = requestIds.current.get(draftKey);
    const requestId =
      previous?.content === signature ? previous.id : crypto.randomUUID();
    requestIds.current.set(draftKey, { content: signature, id: requestId });
    // A steer can spend time waiting for the provider. Free the composer
    // immediately and never clear text typed after this submission.
    const steering = !!state.active && state.active.chatId === state.selected;
    const clearSentQuote = () => {
      if (quote) setQuotes(items => items[draftKey] === quote ? { ...items, [draftKey]: undefined } : items);
    };
    if (steering) {
      setDrafts(items => ({ ...items, [draftKey]: "" }));
      clearSentQuote();
    }
    try {
      let createdId = "";
      await state.send(
        content,
        selectedProfile,
        requestId,
        (id) => {
          createdId = id;
          commentStore?.actions.move(commentDraft, draftAddress("", id));
          requestIds.current.set(id, { content: signature, id: requestId });
          setDrafts((items) => ({
            ...items,
            [id]: items[draftKey] || text,
          }));
          setFiles((items) => ({ ...items, [id]: filePaths }));
          setNotebooks((items) => ({ ...items, [id]: attachedNotebooks }));
          setEditorTargets((items) => ({ ...items, [id]: editorTarget }));
          imageDraft.move(id, images);
          // Creating a chat only moves this draft. Keep its omitted targets
          // so a failed message POST can be retried with the same identity.
          setDismissed((value) =>
            value.key === selectionKey(current)
              ? { ...value, key: selectionKey(current, id) }
              : value,
          );
        },
        references,
        images.map(({ localId, ...image }) => image),
      );
      if (!steering) {
        clearSentQuote();
        setDrafts((items) => {
          const next = { ...items };
          for (const key of [draftKey, ...(createdId ? [createdId] : [])])
            if ((items[key] || "").trim() === text) next[key] = "";
          return next;
        });
      }
      setFiles((items) => ({
        ...items,
        [draftKey]: (items[draftKey] || []).filter(
          (path) => !filePaths.includes(path),
        ),
        ...(createdId ? { [createdId]: [] } : {}),
      }));
      // Consume only this message's selection. A different target may already
      // be attached to the next draft while the request is in flight.
      const sentSelection = selectionKey(current, createdId || draftKey);
      setDismissed((value) =>
        value.key === sentSelection ? { ...value, sent: true } : value,
      );
      setNotebooks((items) => {
        const next = { ...items };
        for (const key of [draftKey, ...(createdId ? [createdId] : [])])
          next[key] = (items[key] || []).filter((item) => !attachedNotebooks.some((sent) => sameAgentNotebook(item, sent)));
        return next;
      });
      setEditorTargets((items) => {
        const next = { ...items };
        for (const key of [draftKey, ...(createdId ? [createdId] : [])])
          if (next[key]?.id === editorTarget?.id) delete next[key];
        return next;
      });
      commentStore?.actions.sent([commentDraft, ...(createdId ? [draftAddress("", createdId)] : [])], comments);
      imageDraft.clear([draftKey, ...(createdId ? [createdId] : [])], images);
      if (createdId) requestIds.current.delete(createdId);
      requestIds.current.delete(draftKey);
    } catch (error) {
      if (steering && quote)
        setQuotes(items => items[draftKey] ? items : { ...items, [draftKey]: quote });
      if (steering && draft) setDrafts(items => ({
        ...items,
        [draftKey]: items[draftKey] ? draft + "\n" + items[draftKey] : draft,
      }));
      if (turnEnded(error)) {
        requestIds.current.delete(draftKey);
        state.setError("Задача уже завершена. Уточнение осталось в поле ввода. Отправьте его ещё раз, чтобы начать новую задачу.");
      }
    }
  };
  return (
    <AgentPanelId.Provider value={panelId}>
      {!docked && launcher && (
        <button
          ref={toggle}
          draggable
          onDragStart={(event) => startPaneTabDrag(event.dataTransfer, "chat")}
          type="button"
          className="agent-toggle"
          data-tab-status={!state.open ? tabStatus?.state : undefined}
          aria-label={
            state.open ? "Закрыть чат агента" : `Чат агента: ${status}`
          }
          aria-expanded={state.open}
          data-shortcut={state.open ? "Escape" : undefined}
          aria-controls={panelId}
          onClick={state.toggle}
          disabled={settingsBusy}
          title={state.open ? "Закрыть чат" : status === "Агент" ? chatTitle : status + " · " + chatTitle}
        >
          {state.open ? (
            <X size={23} />
          ) : active?.status === "running" ? (
            <ThinkingOrb
              state="working"
              paused={!animations}
              size={32}
              theme={scheme}
              aria-hidden="true"
            />
          ) : tabStatus ? (
            <TabStatusIcon state={tabStatus.state} size={25} />
          ) : (
            <ChatCircle size={25} />
          )}
          {!!comments.length && !state.open && (
            <span className="comment-count" title="Комментарии в черновике">{comments.length}</span>
          )}
          {state.unread && (
            <span className="agent-unread" aria-label="Новое сообщение" />
          )}
        </button>
      )}
      <div className="agent-overlay-host" ref={overlayHost} hidden={docked} />
      {state.open &&
        createPortal(
          <aside
            id={panelId}
            data-agent-window={tab ? "chat:" + tab.key : "chat"}
            className={
              docked ? "agent-panel agent-panel-docked" : "agent-panel"
            }
            role="complementary"
            aria-label="Чат локального агента"
            onPointerDownCapture={docked ? onDockFocus : undefined}
            onFocusCapture={docked ? onDockFocus : undefined}
            onKeyDown={(e) => {
              if (e.key === "Escape" && !e.defaultPrevented) {
                e.stopPropagation();
                if (!docked || !tab) dismiss();
              }
            }}
          >
            <div className="agent-main-pane">
              {onDockChange && (!docked || !tab) && (
                <header className="agent-placement-bar" data-tab-status={tabStatus?.state}>
                  {state.selected && <AgentEmblem chatId={state.selected} />}
                  <span data-tooltip={tabStatus ? chatTitle + "\n" + tabStatus.label : chatTitle}>{chatTitle}</span>
                  {tabStatus && (
                    <i className="agent-window-status" role="status" aria-label={tabStatus.label} title={tabStatus.label}>
                      <TabStatusIcon state={tabStatus.state} />
                    </i>
                  )}
                  {onOpenHistory && (
                    <button
                      type="button"
                      className="agent-icon-button"
                      aria-label="История чатов"
                      onClick={() => onOpenHistory()}
                    >
                      <ClockCounterClockwise size={16} />
                    </button>
                  )}
                  {onNewChat && (
                    <button
                      type="button"
                      className="agent-icon-button"
                      aria-label="Новый чат во вкладке"
                      disabled={state.loading}
                      onClick={() => onNewChat(selectedProfile)}
                    >
                      <NotePencil size={16} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="agent-icon-button"
                    ref={placementButton}
                    aria-label={
                      docked ? "Вернуть в плавающее окно" : "Открыть в колонке"
                    }
                    disabled={settingsBusy}
                    onClick={() => {
                      popOut.current = docked;
                      onDockChange(!docked);
                    }}
                  >
                    {docked ? (
                      <ArrowsOutSimple size={16} />
                    ) : (
                      <Columns size={16} />
                    )}
                  </button>
                </header>
              )}
              {state.selected && <AgentLockedFiles key={state.selected} chatId={state.selected} canvasTabs={canvasTabs} />}
              {state.error && (
                <div className="agent-error">
                  <ErrorBox>{state.error}</ErrorBox>
                  {state.connectionError ? (
                    <button className="text-button" onClick={() => void state.reconnect()}>
                      Повторить подключение
                    </button>
                  ) : (
                    <button className="text-button" onClick={() => state.setError("")}>
                      Скрыть сообщение
                    </button>
                  )}
                </div>
              )}
              {state.loading ? (
                <div className="agent-empty" role="status">
                  <Spinner /> Загружаем разговоры…
                </div>
              ) : state.connectionError && !state.profiles.length ? null : (
                <AgentChatView
                  suspended={suspended}
                  messageId={messageId}
                  onNewChat={onNewChat}
                  onOpenHistory={onOpenHistory}
                  onOpenRun={onOpenRun}
                  state={state}
                  selectedProfile={selectedProfile}
                  onProfileChange={setProfileId}
                  draft={draft}
                  comments={comments}
                  commentDraft={commentDraft}
                  quote={quote}
                  onQuote={changeQuote}
                  onDraftChange={(value) =>
                    setDrafts((items) => ({ ...items, [draftKey]: value }))
                  }
                  onSend={send}
                  images={imageDraft.images}
                  imagesLoading={imageDraft.loading}
                  onImagesAdd={imageDraft.add}
                  onImageRemove={imageDraft.remove}
                  filePaths={files[draftKey] || []}
                  onFilesChange={(paths) => {
                    setFiles((items) => ({ ...items, [draftKey]: paths }));
                    setEditorTargets((items) =>
                      items[draftKey]?.path &&
                      !paths.includes(items[draftKey]!.path!)
                        ? { ...items, [draftKey]: undefined }
                        : items,
                    );
                  }}
                  editorTabs={editorTabs}
                  notebookConnectionId={notebookConnectionId}
                  editorTarget={editorTargets[draftKey]}
                  onEditorTargetChange={(tab) =>
                    setEditorTargets((items) => ({ ...items, [draftKey]: tab }))
                  }
                  {...currentReferences(targetContext)}
                  jupyterNotebooks={notebooks[draftKey]}
                  onNotebooksChange={(refs) => setNotebooks((items) => ({ ...items, [draftKey]: refs }))}
                  onDismissNotebook={() => dismissReference("jupyter")}
                  onDismissCell={() => dismissReference("jupyter-cell")}
                  onDismissBoardNode={(id) => dismissReference(`node:${id}`)}
                  onDismissBoardEdge={(id) => dismissReference(`edge:${id}`)}
                  onSettings={() => setSettings("profiles")}
                  onMcp={() => setSettings("mcp")}
                />
              )}
            </div>
            <Dialog.Root
              open={!!settings}
              onOpenChange={(open) => {
                if (!settingsBusy && !open) setSettings(null);
              }}
            >
              <Dialog.Overlay className="agent-dialog-overlay" />
              <Dialog.Content
                className="agent-dialog agent-settings-dialog"
                aria-describedby={undefined}
                onEscapeKeyDown={(event) => {
                  if (event.target instanceof Element && event.target.closest("[data-escape-scope]")) {
                    event.preventDefault();
                    return;
                  }
                  event.stopPropagation();
                  if (settingsBusy) event.preventDefault();
                }}
                onPointerDownOutside={(event) => {
                  if (settingsBusy) event.preventDefault();
                }}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  document.getElementById(messageId)?.focus();
                }}
              >
                <AgentProfiles
                  profiles={state.profiles}
                  checks={profileChecks}
                  deletion={profileDeletion}
                  openMcp={settings === "mcp"}
                  currentProfileId={selectedProfile}
                  hasChat={Boolean(state.selected)}
                  onChanged={state.refreshProfiles}
                  onBusyChange={setSettingsBusy}
                />
              </Dialog.Content>
            </Dialog.Root>
          </aside>,
          panelMount,
        )}
    </AgentPanelId.Provider>
  );
}
