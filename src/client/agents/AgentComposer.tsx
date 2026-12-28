import { useEffect, useMemo, useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowUp,
  CircleNotch,
  Stop,
  CaretDown,
  Gear,
  PlugsConnected,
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
  onSend: (command?: "/compact") => Promise<void>;
  onSettings: () => void;
  onMcp?: () => void;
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
export default function AgentComposer({ suspended, ...props }: ComposerProps & { suspended?: boolean }) {
  return (
    <div className="agent-composer-zone">
      <AgentPendingInteractions state={props.state} />
      {!suspended && <ComposerControls {...props} />}
    </div>
  );
}

function ComposerControls({
  notebookConnectionId,
  state,
  selectedProfile: profileId,
  onOpenRun,
  onProfileChange,
  draft,
  onDraftChange,
  onSend,
  onSettings,
  onMcp,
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
  const profile = state.profiles.find((p) => p.id === profileId);
  const { active } = state;
  const steering = Boolean(active && active.chatId === state.selected);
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
  const [stoppingChat, setStoppingChat] = useState<string>();
  const stopping = !!stoppingChat && stoppingChat === state.selected;
  const stop = () => {
    if (!steering || stopping || state.interactionBusy) return;
    setStoppingChat(state.selected);
    // The chat reports any cancellation error. Keep the draft available.
    void state
      .stop()
      .catch(() => {})
      .finally(() =>
        setStoppingChat((id) => (id === state.selected ? undefined : id)),
      );
  };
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
    { name: "/resume", label: "Продолжить чат из истории", run: openHistory, unavailable: onOpenHistory ? undefined : waiting },
    { name: "/clear", label: "Новый чат с пустым контекстом", run: newChat, unavailable: onNewChat ? undefined : waiting },
    {
      name: "/compact",
      label: "Сжать контекст текущего чата",
      unavailable: !state.selected || !profile?.trusted
        ? "Сначала начните чат с агентом"
        : active || state.busy || state.modelSettingsBusy
          ? "Дождитесь завершения задачи"
          : images.length || imagesLoading
            ? "Сначала уберите изображения"
            : undefined,
      run: () => void onSend("/compact"),
    },
    { name: "/context", label: "Использование контекста", run: () => openContext.current?.() },
    { name: "/settings", label: "Настройки агента", run: onSettings },
    { name: "/mcp", label: "MCP-подключения профиля", run: onMcp ?? onSettings },
    { name: "/sql", label: "SQL-запросы чата", run: () => openActivity.current?.("sql") },
    { name: "/agents", label: "Саб-агенты задачи", run: () => openActivity.current?.("agents") },
    {
      name: "/stop",
      label: "Остановить задачу",
      run: stop,
      unavailable: !steering
        ? "Нет активной задачи"
        : stopping || state.interactionBusy
          ? "Дождитесь ответа"
          : undefined,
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
    if (command.name !== "/compact") onDraftChange("");
    command.run();
  };
  const canSend =
    !stopping &&
    !state.busy &&
    !state.modelSettingsBusy &&
    (!active || steering) &&
    !imagesLoading &&
    hasContent &&
    Boolean(profile?.trusted);
  const canSubmit = commands?.local
    ? Boolean(commands.exact && !commands.exact.unavailable)
    : canSend;
  // An in-flight steer still owns its draft until the server acknowledges it.
  const showStop =
    stopping ||
    (steering && !commands?.local && (state.busy || (!hasContent && !imagesLoading)));
  const action = showStop
    ? {
        label: stopping ? "Останавливаем задачу" : "Остановить",
        title: stopping ? "Останавливаем задачу…" : "Остановить задачу",
      }
    : commands?.local
      ? {
          label: "Выполнить команду",
          title: commands.exact?.unavailable ?? "Выполнить команду",
        }
      : steering
        ? {
            label: "Направить агента",
            title: "Уточнить задачу без остановки · ⌘ / Ctrl + Enter",
          }
        : { label: "Отправить сообщение", title: "Отправить · ⌘ / Ctrl + Enter" };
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
    <>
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
        {active && (!steering || active.status === "waiting") && (
          <div className="agent-composer-status" role="status">
            <span className={`agent-status-dot ${active.status}`} />
            {!steering ? (
              <>
                Задача выполняется в другом чате
                <button
                  type="button"
                  onClick={() =>
                    (onOpenHistory ?? state.setSelected)(active.chatId)
                  }
                >
                  Открыть
                </button>
              </>
            ) : waitingForAnswer(state.conversation?.messages || [], active) ? (
              "Нужен ваш ответ"
            ) : (
              "Нужно ваше разрешение"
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
              aria-label="Автоматически разрешать действия"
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
              title={state.autoApprove
                ? "Действия в этом чате разрешаются автоматически. Нажмите, чтобы снова запрашивать разрешение."
                : "Включить автоматическое разрешение действий в этом чате, включая уже ожидающие"}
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
                          <strong title={p.name}>{p.name}</strong>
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
                  <Menu.Item onSelect={onMcp ?? onSettings}>
                    <PlugsConnected size={17} />
                    MCP-подключения
                  </Menu.Item>
                  <Menu.Item onSelect={onSettings}>
                    <Gear size={17} />
                    Настроить агента
                  </Menu.Item>
                </Menu.Content>
              </Menu.Portal>
            </Menu.Root>
            <div className="agent-composer-submit">
              <button
                type={showStop ? "button" : "submit"}
                className={`agent-composer-control ${showStop ? "agent-stop" : "agent-send"}`}
                aria-label={action.label}
                title={action.title}
                aria-busy={stopping || undefined}
                disabled={showStop ? stopping || state.interactionBusy : !canSubmit}
                onClick={showStop ? stop : undefined}
              >
                {stopping ? (
                  <CircleNotch className="spin" size={16} />
                ) : showStop ? (
                  <Stop size={16} weight="fill" />
                ) : (
                  <ArrowUp size={18} />
                )}
              </button>
            </div>
          </div>
        </div>
      </form>
      {profile && !profile.trusted && Boolean(messages?.length) && (
        <p className="agent-composer-caption">
          {profile.provider === "claude" ? "Подтвердите команду и настройки проекта в " : "Проверьте команду запуска в "}
          <button type="button" className="text-button" onClick={onSettings}>настройках агента</button>
        </p>
      )}
      <AgentHistory
        open={history}
        onOpenChange={setHistory}
        chats={state.chats}
        selected={state.selected}
        onSelect={state.setSelected}
      />
    </>
  );
}
