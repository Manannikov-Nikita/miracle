import { useEffect, useMemo, useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowUp,
  Stop,
  CaretDown,
  Gear,
  Check,
  ImageSquare,
  Plus,
  ShieldCheck,
  X,
} from "@phosphor-icons/react";
import type { AgentChatState } from "./useAgentChat";
import { sameAgentNotebook, type AgentMessage, type AgentNotebookReference, type AgentTargetContext } from "../../shared/agents";
import { latestContextSnapshot } from "../../shared/agent-context";
import AgentHistory from "./AgentHistory";
import AgentFileMentions, { AgentContextChips } from "./AgentFileMentions";
import type { DraftAgentImage } from "./useAgentImageDrafts";
import { useAgentPortalContainer } from "./useAgentPortalContainer";
import type { OpenEditorTab } from "./ProjectSync";
import { waitingForAnswer } from "./AgentQuestion";
import AgentModelSettings from "./AgentModelSettings";
import AgentContextUsage from "./AgentContextUsage";
import AgentChatMenu, { type ActivitySection } from "./AgentChatMenu";
import { matchAgentCommands, type AgentCommand } from "./AgentSlashCommands";
import { AgentPendingInteractions } from "./AgentMessages";

function* contextHistory(messages: AgentMessage[]) {
  for (let i = messages.length - 1; i >= 0; --i) {
    if (messages[i].role === "user") yield messages[i].details?.contextUsage;
  }
}

export interface ComposerProps {
  notebookConnectionId?: string;
  onOpenRun?: (id: string) => Promise<void>;
  state: AgentChatState;
  selectedProfile: string;
  onProfileChange: (id: string) => void;
  draft: string;
  onDraftChange: (value: string) => void;
  onSend: () => Promise<void>;
  onSettings: () => void;
  onNewChat?: (profileId?: string) => void;
  onOpenHistory?: (chatId?: string) => void;
  messageId?: string;
  filePaths?: string[];
  onFilesChange?: (paths: string[]) => void;
  jupyterNotebook?: AgentTargetContext["jupyterNotebook"];
  jupyterNotebooks?: AgentNotebookReference[];
  onNotebooksChange?: (notebooks: AgentNotebookReference[]) => void;
  onDismissCell?: () => void;
  onDismissNotebook?: () => void;
  editorTabs?: OpenEditorTab[];
  editorTarget?: OpenEditorTab;
  onEditorTargetChange?: (tab: OpenEditorTab | undefined) => void;
  boardNodes?: AgentTargetContext["boardNodes"];
  onDismissBoardNode?: (id: string) => void;
  boardEdges?: AgentTargetContext["boardEdges"];
  onDismissBoardEdge?: (id: string) => void;
  images?: DraftAgentImage[];
  imagesLoading?: boolean;
  onImagesAdd?: (files: File[]) => Promise<void>;
  onImageRemove?: (id: string) => void;
}
export default function AgentComposer({
  notebookConnectionId,
  state,
  selectedProfile,
  onOpenRun,
  onProfileChange,
  draft,
  onDraftChange,
  onSend,
  onSettings,
  onNewChat,
  onOpenHistory,
  messageId = "agent-message",
  filePaths = [],
  onFilesChange,
  jupyterNotebook,
  jupyterNotebooks = [],
  onNotebooksChange,
  onDismissCell,
  onDismissNotebook,
  editorTabs = [],
  editorTarget,
  onEditorTargetChange,
  boardNodes = [],
  onDismissBoardNode,
  boardEdges,
  onDismissBoardEdge,
  images = [],
  imagesLoading = false,
  onImagesAdd,
  onImageRemove,
}: ComposerProps) {
  const portalContainer = useAgentPortalContainer();
  const [history, setHistory] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const changingChat = useRef(false);
  const openActivity = useRef<(section: ActivitySection) => void>(null);
  const openContext = useRef<() => void>(null);
  const openModels = useRef<() => void>(null);
  const form = useRef<HTMLFormElement>(null);
  const [dragging, setDragging] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const profileId =
    (state.conversation?.chat.id === state.selected
      ? state.conversation.chat.profileId
      : state.chats?.find((chat) => chat.id === state.selected)?.profileId) ||
    selectedProfile;
  const profile = state.profiles.find((p) => p.id === profileId);
  const steering = Boolean(
    state.active && state.active.chatId === state.selected,
  );
  const messages =
    state.conversation?.chat.id === state.selected
      ? state.conversation.messages
      : undefined;
  const contextUsage = useMemo(
    () => messages && latestContextSnapshot(contextHistory(messages)),
    [messages],
  );
  useEffect(() => {
    state.setModelProfile?.(profileId);
  }, [profileId, state.setModelProfile]);
  const hasContent = Boolean(draft.trim() || images.length);
  const stopping = steering && !hasContent;
  const modelDisabled =
    state.busy ||
    steering ||
    Boolean(state.selected && state.conversation?.chat.id !== state.selected);
  const newChat = () => {
    if (onNewChat) onNewChat(profileId);
    else state.setSelected("");
  };
  const openHistory = () => {
    if (onOpenHistory) onOpenHistory();
    else setHistory(true);
  };
  const waiting = state.busy ? "Дождитесь отправки" : undefined;
  const commands = matchAgentCommands(draft, [
    { name: "/new", label: "Новый чат", run: newChat, unavailable: onNewChat ? undefined : waiting },
    { name: "/history", label: "История чатов", run: openHistory, unavailable: onOpenHistory ? undefined : waiting },
    {
      name: "/model",
      label: "Модель и рассуждение",
      run: () => openModels.current?.(),
      unavailable: !profile?.trusted || !state.setModelSettings
        ? "Сначала настройте агента"
        : modelDisabled || state.modelSettingsBusy
          ? "Дождитесь завершения задачи"
          : undefined,
    },
    { name: "/profile", label: "Выбрать агента", run: () => setProfilesOpen(true), unavailable: waiting },
    { name: "/context", label: "Использование контекста", run: () => openContext.current?.() },
    { name: "/settings", label: "Настройки агента", run: onSettings },
    { name: "/sql", label: "SQL-запросы чата", run: () => openActivity.current?.("sql") },
    { name: "/agents", label: "Саб-агенты задачи", run: () => openActivity.current?.("agents") },
    {
      name: "/stop",
      label: "Остановить задачу",
      run: () => void state.stop().catch(() => {}),
      unavailable: !steering ? "Нет активной задачи" : state.interactionBusy ? "Дождитесь ответа" : undefined,
    },
    {
      name: "/help",
      label: "Все команды",
      run: () => {
        onDraftChange("/");
        form.current?.querySelector("textarea")?.focus();
      },
    },
  ]);
  const runCommand = (command: AgentCommand) => {
    if (command.unavailable) return;
    onDraftChange("");
    command.run();
  };
  const canSend =
    !state.busy &&
    !state.modelSettingsBusy &&
    (!state.active || steering) &&
    !imagesLoading &&
    hasContent &&
    Boolean(profile?.trusted);
  const canSubmit = commands?.local
    ? Boolean(commands.exact && !commands.exact.unavailable)
    : canSend;
  const submit = () => {
    if (!canSubmit) return;
    if (commands?.exact) runCommand(commands.exact);
    else void onSend();
  };
  const selectProfile = (id: string) => {
    if (id !== profileId && state.selected) {
      if (onNewChat) {
        changingChat.current = true;
        onNewChat(id);
        return;
      }
      state.setSelected("");
    }
    onProfileChange(id);
  };
  return (
    <div className="agent-composer-zone">
      <AgentPendingInteractions state={state} />
      <AgentContextUsage
        openRef={openContext}
        usage={contextUsage}
        chatKey={state.selected || `new:${profileId}`}
        updating={steering}
      />
      <form
        ref={form}
        className={`agent-composer${dragging ? " dragging" : ""}`}
        onPaste={(event) => {
          const files = Array.from(event.clipboardData.files);
          if (!files.length || !onImagesAdd) return;
          event.preventDefault();
          if (state.busy) return;
          void onImagesAdd(files);
        }}
        onDragOver={(event) => {
          if (!onImagesAdd || !event.dataTransfer.types.includes("Files"))
            return;
          event.preventDefault();
          if (state.busy) return;
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDragging(false);
        }}
        onDrop={(event) => {
          setDragging(false);
          if (!onImagesAdd || !event.dataTransfer.files.length) return;
          event.preventDefault();
          if (state.busy) return;
          void onImagesAdd(Array.from(event.dataTransfer.files));
        }}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {state.active && (
          <div className="agent-composer-status" role="status">
            <span className={`agent-status-dot ${state.active.status}`} />
            {state.active.chatId !== state.selected
              ? "Задача выполняется в другом чате"
              : state.active.status === "waiting"
                ? waitingForAnswer(
                    state.conversation?.messages || [],
                    state.active,
                  )
                  ? "Нужен ваш ответ"
                  : "Нужно ваше разрешение"
                : "Агент работает"}
            {state.active.chatId !== state.selected && (
              <button
                type="button"
                onClick={() => {
                  if (onOpenHistory) onOpenHistory(state.active!.chatId);
                  else state.setSelected(state.active!.chatId);
                }}
              >
                Открыть
              </button>
            )}
          </div>
        )}
        <AgentContextChips
          notebookPath={jupyterNotebook && !jupyterNotebooks.some((ref) => sameAgentNotebook(ref, jupyterNotebook)) ? jupyterNotebook.path : undefined}
          notebookCell={jupyterNotebook?.cell}
          notebooks={jupyterNotebooks}
          onNotebooksChange={onNotebooksChange}
          onDismissCell={onDismissCell}
          onDismissNotebook={onDismissNotebook}
          filePaths={filePaths}
          onFilesChange={onFilesChange}
          editorTarget={editorTarget}
          onEditorTargetChange={onEditorTargetChange}
          boardNodes={boardNodes}
          onDismissBoardNode={onDismissBoardNode}
          boardEdges={boardEdges}
          onDismissBoardEdge={onDismissBoardEdge}
        />
        {images.length > 0 && (
          <div
            className="agent-image-previews"
            aria-label="Изображения для агента"
          >
            {images.map((image) => (
              <div className="agent-image-preview" key={image.localId}>
                <img src={image.dataUrl} alt={image.name} />
                <button
                  type="button"
                  title="Убрать изображение"
                  aria-label={`Убрать изображение ${image.name}`}
                  disabled={state.busy && !steering}
                  onClick={() => onImageRemove?.(image.localId)}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </div>
        )}
        {imagesLoading && (
          <p className="agent-image-loading" role="status">
            Загружаем изображения…
          </p>
        )}
        <AgentFileMentions
          messageId={messageId}
          commands={commands}
          onCommand={runCommand}
          notebookConnectionId={notebookConnectionId}
          draft={draft}
          draftKey={state.selected || "new"}
          onDraftChange={onDraftChange}
          filePaths={filePaths}
          onFilesChange={onFilesChange}
          editorTabs={editorTabs}
          notebooks={jupyterNotebooks}
          onNotebooksChange={onNotebooksChange}
          editorTarget={editorTarget}
          onEditorTargetChange={onEditorTargetChange}
          onSubmit={submit}
        />
        <div className="agent-composer-toolbar">
          <input
            ref={imageInput}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            disabled={state.busy}
            hidden
            aria-label="Изображения для агента"
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.target.value = "";
              void onImagesAdd?.(files);
            }}
          />
          <div className="agent-composer-tools">
            <Menu.Root modal={false}>
              <Menu.Trigger asChild>
                <button
                  type="button"
                  className="agent-icon-button agent-composer-control"
                  aria-label="Добавить вложение"
                  title="Добавить вложение"
                  disabled={!onImagesAdd || state.busy}
                >
                  <Plus size={18} />
                </button>
              </Menu.Trigger>
              <Menu.Portal container={portalContainer}>
                <Menu.Content
                  collisionBoundary={portalContainer}
                  collisionPadding={4}
                  className="agent-menu"
                  side="top"
                  align="start"
                  sideOffset={12}
                >
                  <Menu.Item
                    disabled={!onImagesAdd || state.busy}
                    onSelect={() => imageInput.current?.click()}
                    title="До 4 изображений по 5 МБ · PNG, JPEG, GIF, WebP"
                  >
                    <ImageSquare size={18} />
                    Изображения
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
            <AgentChatMenu
              key={state.selected}
              openSectionRef={openActivity}
              state={state}
              onOpenRun={onOpenRun}
              onNewChat={onNewChat && newChat}
              onHistory={openHistory}
            />
            <button
              type="button"
              role="switch"
              aria-label="Автоапрув"
              aria-checked={Boolean(state.autoApprove)}
              className="agent-composer-control agent-auto-approve"
              disabled={
                state.busy ||
                state.approvalBusy ||
                Boolean(
                  state.selected &&
                  state.conversation?.chat.id !== state.selected,
                )
              }
              title={`Автоапрув: ${state.autoApprove ? "включён" : "выключен"}. Автоматически разрешать действия в этом чате, включая ожидающие`}
              onClick={() =>
                void state.setAutoApprove(!state.autoApprove).catch(() => {})
              }
            >
              <ShieldCheck
                size={18}
                weight={state.autoApprove ? "fill" : "regular"}
                aria-hidden="true"
              />
            </button>
          </div>
          <div className="agent-composer-model">
            {state.setModelSettings && (
              <AgentModelSettings
                key={`${state.selected || "new"}:${profileId}`}
                openRef={openModels}
                profileId={profileId}
                trusted={Boolean(profile?.trusted)}
                settings={state.modelSettings}
                saving={state.modelSettingsBusy}
                disabled={modelDisabled}
                onChange={(settings) =>
                  state.setModelSettings(settings, profileId)
                }
              />
            )}
            <Menu.Root modal={false} open={profilesOpen} onOpenChange={setProfilesOpen}>
              <Menu.Trigger asChild>
                <button
                  type="button"
                  className="agent-profile-button agent-composer-control"
                  aria-label="Выбрать профиль агента"
                  title={profile?.name || "Выбрать профиль"}
                  disabled={state.busy}
                >
                  <span>{profile?.name || "Выбрать агента"}</span>
                  <CaretDown size={12} />
                </button>
              </Menu.Trigger>
              <Menu.Portal container={portalContainer}>
                <Menu.Content
                  collisionBoundary={portalContainer}
                  collisionPadding={4}
                  className="agent-menu agent-profile-menu"
                  onCloseAutoFocus={(event) => {
                    if (changingChat.current) event.preventDefault();
                    changingChat.current = false;
                  }}
                  side="top"
                  align="start"
                  sideOffset={12}
                >
                  <Menu.Label className="agent-menu-label">
                    Локальные агенты
                  </Menu.Label>
                  <Menu.RadioGroup
                    value={profileId}
                    onValueChange={selectProfile}
                  >
                    {state.profiles.map((p) => (
                      <Menu.RadioItem key={p.id} value={p.id}>
                        <span className="agent-profile-option">
                          <strong>{p.name}</strong>
                          <small>
                            {p.provider === "codex"
                              ? "Codex CLI"
                              : "Claude CLI"}
                            {!p.trusted ? " · требуется настройка" : ""}
                          </small>
                        </span>
                        <Menu.ItemIndicator>
                          <Check size={16} />
                        </Menu.ItemIndicator>
                      </Menu.RadioItem>
                    ))}
                  </Menu.RadioGroup>
                  {state.selected && (
                    <p className="agent-menu-hint">
                      Другой профиль откроет новый чат.
                    </p>
                  )}
                  <Menu.Separator />
                  <Menu.Item onSelect={onSettings}>
                    <Gear size={17} />
                    Настроить агента
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
            <button
              type={stopping ? "button" : "submit"}
              className={`agent-send agent-composer-control${stopping ? " agent-stop" : ""}`}
              aria-label={
                commands?.local
                  ? "Выполнить команду"
                  : stopping
                    ? "Остановить"
                    : steering
                      ? "Направить агента"
                      : "Отправить сообщение"
              }
              title={
                commands?.local
                  ? commands.exact?.unavailable ?? "Выполнить команду"
                  : stopping
                    ? "Остановить задачу"
                    : steering
                      ? "Уточнить задачу без остановки · ⌘ / Ctrl + Enter"
                      : "Отправить · ⌘ / Ctrl + Enter"
              }
              disabled={stopping ? state.interactionBusy : !canSubmit}
              onClick={
                stopping ? () => void state.stop().catch(() => {}) : undefined
              }
            >
              {stopping ? (
                <Stop size={16} weight="fill" />
              ) : (
                <ArrowUp size={18} />
              )}
            </button>
          </div>
        </div>
      </form>
      {profile && !profile.trusted && (
        <p className="agent-composer-caption">
          Настройте команду агента перед запуском
        </p>
      )}
      <AgentHistory
        open={history}
        onOpenChange={setHistory}
        chats={state.chats}
        selected={state.selected}
        onSelect={state.setSelected}
      />
    </div>
  );
}
