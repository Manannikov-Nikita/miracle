import { colorScheme, useAppearance } from "../appearance";
import { startPaneTabDrag } from "../components/WorkspaceColumn";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { ArrowsOutSimple, ChatCircle, ClockCounterClockwise, Columns, NotePencil, X } from "@phosphor-icons/react";
import * as Dialog from "@radix-ui/react-dialog";
import AgentChatView from "./AgentChatView";
import { ErrorBox, Spinner } from "../components/UI";
import AgentProfiles from "./AgentProfiles";
import { turnEnded, useAgentChat } from "./useAgentChat";
import { sameAgentNotebook, type AgentNotebookReference } from "../../shared/agents";
import {
  useProjectSync,
  useProjectTargetContext,
  useOpenEditorTabs,
  type OpenEditorTab,
} from "./ProjectSync";
import { useAgentImageDrafts } from "./useAgentImageDrafts";
import { AgentPanelId } from "./useAgentPortalContainer";
import type { AgentCatalog, AgentHandle, AgentTab } from "./useAgentTabs";
import "./agents.css";
import "./agent-images.css";
import { waitingForAnswer } from "./AgentQuestion";
import { ThinkingOrb } from "thinking-orbs";
export default function AgentAssistant({
  notebookConnectionId,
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
  onCatalog,
  onNewChat,
  onOpenHistory,
}: {
  notebookConnectionId?: string;
  composerRef?: Ref<AgentHandle>;
  tab?: AgentTab;
  inactive?: boolean;
  launcher?: boolean;
  onIdentify?: (key: string, chatId: string) => void;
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
  const state = useAgentChat(tab?.chatId);
  const panelId = tab ? "agent-panel-" + tab.key : "agent-panel";
  const messageId = tab ? "agent-message-" + tab.key : "agent-message";
  useLayoutEffect(() => {
    if (tab && !state.loading) onIdentify?.(tab.key, state.selected);
  }, [tab?.key, state.loading, state.selected, onIdentify]);
  useLayoutEffect(() => {
    onCatalog?.({
      chats: state.chats,
      activeTurns: state.activeTurns,
      loading: state.loading,
      error: state.connectionError,
    });
  }, [onCatalog, state.chats, state.activeTurns, state.loading, state.connectionError]);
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
  const targetContext = useProjectTargetContext();
  const editorTabs = useOpenEditorTabs();
  const [settings, setSettings] = useState(false),
    [settingsBusy, setSettingsBusy] = useState(false),
    [profileId, setProfileId] = useState(tab?.profileId ?? "");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, string[]>>({});
  const [notebooks, setNotebooks] = useState<Record<string, AgentNotebookReference[]>>({});
  useEffect(() => project?.subscribe((event) => {
    if (event.type !== "jupyter.changed" || !event.entityId || !event.data || typeof event.data !== "object") return;
    const change = event.data as { previousPath?: string; path?: string };
    if (!change.previousPath || !change.path) return;
    const from = { connectionId: event.entityId, path: change.previousPath };
    const to = { connectionId: event.entityId, path: change.path };
    setNotebooks((drafts) => {
      const next = { ...drafts };
      for (const [key, refs] of Object.entries(drafts))
        if (refs.some((ref) => sameAgentNotebook(ref, from)))
          next[key] = refs.filter((ref) => !sameAgentNotebook(ref, to)).map((ref) => sameAgentNotebook(ref, from) ? to : ref);
      return next;
    });
  }), [project]);
  const [editorTargets, setEditorTargets] = useState<
    Record<string, OpenEditorTab | undefined>
  >({});
  const [dismissed, setDismissed] = useState({ key: "", ids: [] as string[] });
  const toggle = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const returnToLauncher = useRef(true);
  const requestIds = useRef(new Map<string, { content: string; id: string }>());
  const draftKey = state.selected || "new",
    draft = drafts[draftKey] || "";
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
      context.jupyterNotebook?.cell?.id,
      (context.boardNodes || []).map((node) => node.id),
      (context.boardEdges || []).map((edge) => edge.id),
    ]);
  const currentSelection = selectionKey(targetContext);
  const currentReferences = (context: typeof targetContext) => {
    const omitted =
      dismissed.key === selectionKey(context) ? dismissed.ids : [];
    return {
      jupyterNotebook: omitted.includes("jupyter")
        ? undefined
        : omitted.includes("jupyter-cell") && context.jupyterNotebook
          ? { ...context.jupyterNotebook, cell: undefined }
          : context.jupyterNotebook,
      boardNodes: (context.boardNodes || []).filter(
        (node) => !omitted.includes(`node:${node.id}`),
      ),
      boardEdges: context.boardEdges?.filter(
        (edge) => !omitted.includes(`edge:${edge.id}`),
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
  const active = state.active,
    status =
      active?.status === "waiting"
        ? waitingForAnswer(state.conversation?.messages || [], active)
          ? "Ожидает ответа"
          : "Ожидает разрешения"
        : active
          ? "Работает"
          : state.unread
            ? "Новое сообщение"
            : "Агент";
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
  useLayoutEffect(() => {
    panelMount.hidden = inactive;
    panelMount.inert = inactive;
  }, [inactive, panelMount]);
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
  useImperativeHandle(composerRef, () => ({
    collapse: state.close,
    hasDraft: () => Boolean(draft || files[draftKey]?.length || imageDraft.images.length || imageDraft.loading ||
      notebooks[draftKey]?.length || editorTargets[draftKey] || state.busy || settingsBusy),
    isOpen: () => state.open,
    refresh: () => void state.reconnect(),
    open(resetSelection = false) {
      if (resetSelection) setDismissed({ key: "", ids: [] });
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
    const content = command ?? draft.trim();
    const images = [...imageDraft.images];
    if (
      (!content && !images.length) ||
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
    const current = project?.context() || targetContext;
    const filePaths = [...(files[draftKey] || [])];
    const attachedNotebooks = notebooks[draftKey] || [];
    const editorTarget = editorTargets[draftKey];
    const references = {
      // Explicitly override editor focus captured by ProjectSync.prepare().
      editorDocumentId: editorTarget?.path ? undefined : editorTarget?.id,
      selection: undefined,
      filePaths,
      jupyterNotebooks: attachedNotebooks.length ? attachedNotebooks : undefined,
      boardId: current.boardId,
      slideId: current.slideId,
      ...currentReferences(current),
    };
    const signature = JSON.stringify({
      content,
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
    try {
      let createdId = "";
      await state.send(
        content,
        selectedProfile,
        requestId,
        (id) => {
          createdId = id;
          requestIds.current.set(id, { content: signature, id: requestId });
          setDrafts((items) => ({
            ...items,
            [id]: items[draftKey] || content,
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
      setDrafts((items) => ({
        ...items,
        [draftKey]:
          (items[draftKey] || "").trim() === content ? "" : items[draftKey],
        ...(createdId
          ? {
              [createdId]:
                (items[createdId] || "").trim() === content
                  ? ""
                  : items[createdId],
            }
          : {}),
      }));
      setFiles((items) => ({
        ...items,
        [draftKey]: (items[draftKey] || []).filter(
          (path) => !filePaths.includes(path),
        ),
        ...(createdId ? { [createdId]: [] } : {}),
      }));
      setDismissed({ key: "", ids: [] });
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
      imageDraft.clear([draftKey, ...(createdId ? [createdId] : [])], images);
      if (createdId) requestIds.current.delete(createdId);
      requestIds.current.delete(draftKey);
    } catch (error) {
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
          className={`agent-toggle ${active ? "busy" : ""} ${active?.status === "waiting" ? "waiting" : ""}`}
          aria-label={
            state.open ? "Закрыть чат агента" : `Чат агента: ${status}`
          }
          aria-expanded={state.open}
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
              size={32}
              theme={scheme}
              aria-hidden="true"
            />
          ) : (
            <ChatCircle size={25} />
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
                <header className="agent-placement-bar">
                  <span title={chatTitle}>{chatTitle}</span>
                  {onOpenHistory && (
                    <button
                      type="button"
                      className="agent-icon-button"
                      aria-label="История чатов"
                      title="История чатов"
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
                      title="Новый чат во вкладке"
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
                    title={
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
                  messageId={messageId}
                  onNewChat={onNewChat}
                  onOpenHistory={onOpenHistory}
                  onOpenRun={onOpenRun}
                  state={state}
                  selectedProfile={selectedProfile}
                  onProfileChange={setProfileId}
                  draft={draft}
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
                  onSettings={() => setSettings(true)}
                />
              )}
            </div>
            <Dialog.Root
              open={settings}
              onOpenChange={(open) => {
                if (!settingsBusy) setSettings(open);
              }}
            >
              <Dialog.Overlay className="agent-dialog-overlay" />
              <Dialog.Content
                className="agent-dialog agent-settings-dialog"
                aria-describedby={undefined}
                onEscapeKeyDown={(event) => {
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
