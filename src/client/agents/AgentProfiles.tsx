import { useEffect, useId, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  ChatCircle,
  Check,
  CheckCircle,
  PencilSimple,
  Plus,
  ShieldCheck,
  Trash,
  X,
} from "@phosphor-icons/react";
import type {
  AgentMcpSettings,
  AgentProfile,
  AgentProvider,
} from "../../shared/agents";
import AgentMcpSettingsEditor from "./AgentMcpSettings";
import { AgentLaunchFields, AgentLaunchPreview } from "./AgentLaunchFields";
import { ClaudeProjectAccess, useClaudeProject } from "./ClaudeProjectAccess";
import {
  splitProfileCommand,
  joinProfileCommand,
  commandDraftError,
  profileLaunchPreview,
} from "./agent-profile-command";
import AgentExecutablePicker from "./AgentExecutablePicker";
import { api, json, type ApiRequestError } from "../api";
import { ErrorBox } from "../components/UI";
import { useAgentPortalContainer } from "./useAgentPortalContainer";

type Props = {
  profiles: AgentProfile[];
  currentProfileId: string;
  openMcp?: boolean;
  hasChat: boolean;
  onChanged: () => Promise<void>;
  onBusyChange?: (busy: boolean) => void;
};

const providers = { codex: "Codex CLI", claude: "Claude CLI" };
const emptyMcp: AgentMcpSettings = { servers: [], disabled: [] };

function ProfileHeading({
  title,
  busy,
  onBack,
}: {
  title: string;
  busy?: boolean;
  onBack?: () => void;
}) {
  return (
    <div className="agent-dialog-heading agent-profile-heading">
      {onBack && (
        <button
          type="button"
          className="agent-icon-button"
          aria-label="К списку профилей"
          title="К списку профилей"
          onClick={onBack}
          disabled={busy}
        >
          <ArrowLeft size={18} />
        </button>
      )}
      <Dialog.Title title={title}>{title}</Dialog.Title>
      <Dialog.Close
        className="agent-icon-button"
        aria-label="Закрыть настройки"
        disabled={busy}
      >
        <X size={18} />
      </Dialog.Close>
    </div>
  );
}

export default function AgentProfiles({
  profiles,
  currentProfileId,
  openMcp,
  hasChat,
  onChanged,
  onBusyChange,
}: Props) {
  const current = profiles.find((p) => p.id === currentProfileId);
  const [view, setView] = useState<
    | { page: "list"; focus?: string }
    | { page: "editor"; profile?: AgentProfile; mcp?: boolean }
  >(
    openMcp
      ? { page: "editor", profile: current ?? profiles[0], mcp: true }
      : profiles.length
        ? { page: "list" }
        : { page: "editor" },
  );
  const marker = hasChat ? "В этом чате" : "Для нового чата";
  if (view.page === "editor") {
    return (
      <ProfileEditor
        initial={view.profile}
        openMcp={view.mcp}
        profiles={profiles}
        current={current}
        marker={marker}
        onChanged={onChanged}
        onBusyChange={onBusyChange}
        onBack={() =>
          setView({ page: "list", focus: view.profile?.id ?? "new" })
        }
      />
    );
  }
  const ordered = current
    ? [current, ...profiles.filter((p) => p.id !== current.id)]
    : profiles;
  return (
    <>
      <ProfileHeading title="Профили агентов" />
      <div className="agent-settings agent-profiles">
        {ordered.length > 0 && (
          <ul className="agent-profile-list">
            {ordered.map((profile) => (
              <li
                key={profile.id}
                aria-current={profile === current ? "true" : undefined}
              >
                <div>
                  <strong>{profile.name}</strong>
                  <code className="agent-profile-command">
                    {profileLaunchPreview(profile.provider, profile.command)
                      ?.profile ?? "Проверьте команду запуска"}
                  </code>
                  <div className="agent-profile-meta">
                    <span>{providers[profile.provider]}</span>
                    {profile === current && (
                      <span className="agent-profile-current">
                        <Check size={13} weight="bold" aria-hidden="true" />
                        {marker}
                      </span>
                    )}
                    {!profile.trusted && (
                      <span>
                        {profile.provider === "claude"
                          ? "Нужно подтверждение"
                          : "Нужна настройка"}
                      </span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  className="button small"
                  autoFocus={view.focus === profile.id}
                  aria-label={`Изменить профиль · ${profile.name}`}
                  onClick={() => setView({ page: "editor", profile })}
                >
                  <PencilSimple size={14} aria-hidden="true" />
                  Изменить
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="button agent-profile-add"
          autoFocus={view.focus === "new" || !ordered.length}
          onClick={() => setView({ page: "editor" })}
        >
          <Plus size={16} aria-hidden="true" />
          Новый профиль
        </button>
        <p className="agent-hint">
          {ordered.length
            ? "Выбрать профиль можно под полем сообщения."
            : "Профилей пока нет."}
          {hasChat &&
            !!ordered.length &&
            " При смене профиля откроется новый чат."}
        </p>
      </div>
    </>
  );
}

function ProfileEditor({
  initial,
  openMcp,
  profiles,
  current,
  marker,
  onChanged,
  onBusyChange,
  onBack,
}: Pick<Props, "profiles" | "onChanged" | "onBusyChange" | "openMcp"> & {
  initial?: AgentProfile;
  current?: AgentProfile;
  marker: string;
  onBack: () => void;
}) {
  const portalContainer = useAgentPortalContainer();
  const [saved, setSaved] = useState(initial);
  const [name, setName] = useState(initial?.name ?? "");
  const [provider, setProvider] = useState<AgentProvider>(
    initial?.provider ?? "codex",
  );
  const project = useClaudeProject(provider === "claude");
  const [commands, setCommands] = useState(() => ({
    codex: splitProfileCommand(
      initial?.provider === "codex" ? initial.command : "codex",
    ),
    claude: splitProfileCommand(
      initial?.provider === "claude" ? initial.command : "claude",
    ),
  }));
  const draft = commands[provider];
  const command = joinProfileCommand(draft);
  const invalidCommand = !draft.launcher.trim() || !!commandDraftError(draft);
  const hooksHintId = useId();
  const [allowClaudeHooks, setAllowClaudeHooks] = useState(
    initial?.allowClaudeHooks ?? true,
  );
  const [mcpByProvider, setMcpByProvider] = useState<
    Record<AgentProvider, AgentMcpSettings>
  >({
    codex:
      initial?.provider === "codex"
        ? (initial.mcpSettings ?? emptyMcp)
        : emptyMcp,
    claude:
      initial?.provider === "claude"
        ? (initial.mcpSettings ?? emptyMcp)
        : emptyMcp,
  });
  const mcp = mcpByProvider[provider];
  const [editingMcp, setEditingMcp] = useState(false);
  const setCommand = (value: string) =>
    setCommands((prev) => ({
      ...prev,
      [provider]: splitProfileCommand(value),
    }));
  const [checkedVersion, setCheckedVersion] = useState("");
  const [error, setError] = useState("");
  const [executablePaths, setExecutablePaths] = useState<string[]>();
  const [pending, setPending] = useState<"save" | "check" | "delete" | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const busy = pending !== null;
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const commandInput = useRef<HTMLTextAreaElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!busy && (checkedVersion || error || executablePaths))
      feedback.current?.scrollIntoView?.({ block: "nearest" });
  }, [busy, checkedVersion, error, executablePaths]);
  const id = saved?.id;
  const savedProfile = profiles.find((p) => p.id === id) ?? saved;
  const hooksChanged =
    provider === "claude" &&
    allowClaudeHooks !== (savedProfile?.allowClaudeHooks ?? true);
  const mcpChanged =
    JSON.stringify(savedProfile?.mcpSettings ?? emptyMcp) !==
    JSON.stringify(mcp);
  const unchanged =
    savedProfile &&
    savedProfile.name === name &&
    !hooksChanged &&
    !mcpChanged &&
    savedProfile.command === command;
  const needsTrust =
    (savedProfile && !savedProfile.trusted) ||
    (provider === "claude" && project.review?.trusted === false);
  const trustOnly = needsTrust && unchanged;
  const canFinish = unchanged && !needsTrust && pending !== "save";
  const title = saved ? `Изменить «${saved.name}»` : "Новый профиль";
  const run = async (
    kind: NonNullable<typeof pending>,
    action: () => Promise<void>,
  ) => {
    if (busy || (kind !== "delete" && project.blocked)) return;
    onBusyChange?.(true);
    setPending(kind);
    setError("");
    setExecutablePaths(undefined);
    if (kind !== "delete") setCheckedVersion("");
    try {
      await action();
    } catch (e) {
      if (
        provider === "claude" &&
        (e as ApiRequestError).code === "AGENT_CLAUDE_PROJECT_CHANGED"
      ) {
        void project.refresh(true);
      } else setError((e as Error).message);
    } finally {
      setPending(null);
      onBusyChange?.(false);
    }
  };
  const validate = async (profileId: string, justSaved: boolean) => {
    try {
      const validation = await api<{
        version: string;
      }>(`/api/agent-profiles/${profileId}/validate`, { method: "POST" });
      setCheckedVersion(validation.version);
    } catch (e) {
      const failure = e as ApiRequestError;
      if (failure.code === "AGENT_CLAUDE_PROJECT_CHANGED") throw failure;
      if (
        failure.code === "AGENT_EXECUTABLE_NOT_FOUND" &&
        failure.executablePaths
      ) {
        setExecutablePaths(failure.executablePaths);
        return;
      }
      setError(
        `${justSaved ? "Профиль сохранён. " : ""}Проверка не прошла. ${failure.message}`,
      );
    }
  };
  const save = () =>
    run("save", async () => {
      const projectTrust =
        provider === "claude"
          ? { claudeProjectRevision: project.review!.revision }
          : undefined;
      const profile = trustOnly
        ? await api<AgentProfile>(`/api/agent-profiles/${id}/trust`, {
            method: "POST",
            ...(projectTrust && { body: json(projectTrust) }),
          })
        : await api<AgentProfile>(
            id ? `/api/agent-profiles/${id}` : "/api/agent-profiles",
            {
              method: id ? "PATCH" : "POST",
              body: json({
                name,
                provider,
                command,
                ...(provider === "claude" && { allowClaudeHooks }),
                ...projectTrust,
                ...(mcpChanged && { mcpSettings: mcp }),
              }),
            },
          );
      // A failed check must not turn a saved profile back into a new draft.
      setSaved(profile);
      setName(profile.name);
      setCommand(profile.command);
      setAllowClaudeHooks(profile.allowClaudeHooks ?? true);
      setMcpByProvider((prev) => ({
        ...prev,
        [provider]: profile.mcpSettings ?? emptyMcp,
      }));
      const canValidate = !projectTrust || (await project.confirm());
      await onChanged();
      if (canValidate) await validate(profile.id, true);
    });
  return (
    <>
      <ProfileHeading
        title={title}
        busy={busy}
        onBack={profiles.length ? onBack : undefined}
      />
      <div className="agent-settings agent-profiles">
        {current && (
          <div className="agent-profile-context">
            <ChatCircle size={16} aria-hidden="true" />
            {current.id === id ? marker : `${marker} выбран «${current.name}»`}
          </div>
        )}
        <fieldset className="agent-profile-fields" disabled={busy}>
          <label>
            Название профиля
            <input
              ref={nameInput}
              autoFocus
              maxLength={120}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                setError("");
              }}
              placeholder="Например, Аналитика"
            />
          </label>
          {!saved && (
            <div
              className="agent-profile-provider"
              role="group"
              aria-label="CLI"
            >
              {(["codex", "claude"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={provider === value}
                  disabled={editingMcp}
                  onClick={() => {
                    if (value === provider) return;
                    setProvider(value);
                    setError("");
                  }}
                >
                  {providers[value]}
                </button>
              ))}
            </div>
          )}
          {provider === "claude" && <ClaudeProjectAccess {...project} />}
          {savedProfile && !savedProfile.trusted && project.review?.trusted && provider === "claude" && (
            <p className="agent-hint">
              Один раз подтвердите команду и настройки хуков на этом компьютере.
              До подтверждения Miracle не запускает Claude для этого профиля.
            </p>
          )}
          <AgentLaunchFields
            draft={draft}
            provider={provider}
            inputRef={commandInput}
            onChange={(next) => {
              setCommands((prev) => ({ ...prev, [provider]: next }));
              setExecutablePaths(undefined);
              setCheckedVersion("");
              setError("");
            }}
          />
          {executablePaths && !editingMcp && (
            <div ref={feedback}>
              <AgentExecutablePicker
                command={command}
                paths={executablePaths}
                onChange={(updated) => {
                  setCommand(updated);
                  setExecutablePaths(undefined);
                  commandInput.current?.focus();
                }}
              />
            </div>
          )}
          {provider === "claude" && (
            <div className="agent-profile-hooks">
              <label>
                <input
                  type="checkbox"
                  checked={allowClaudeHooks}
                  aria-describedby={hooksHintId}
                  onChange={(e) => {
                    setAllowClaudeHooks(e.target.checked);
                    setCheckedVersion("");
                    setError("");
                  }}
                />
                Разрешить хуки Claude Code
              </label>
              <p className="agent-hint" id={hooksHintId}>
                {allowClaudeHooks
                  ? "Хуки и плагины могут выполнять команды при загрузке моделей и во время работы агента и его помощников."
                  : "Miracle передаст disableAllHooks. Плагины проверки команд могут не запуститься."}
              </p>
            </div>
          )}
          {!invalidCommand && (
            <AgentLaunchPreview
              command={command}
              provider={provider}
              allowClaudeHooks={allowClaudeHooks}
              mcp={mcp}
            />
          )}
          <AgentMcpSettingsEditor
            key={provider}
            profileId={
              savedProfile?.trusted &&
              !needsTrust &&
              !project.blocked &&
              savedProfile.command === command
                ? id
                : undefined
            }
            provider={provider}
            value={mcp}
            disabled={busy}
            review={!!needsTrust}
            defaultOpen={
              openMcp || Boolean(needsTrust && savedProfile?.mcpSettings)
            }
            onEditingChange={setEditingMcp}
            onChange={(next) => {
              setMcpByProvider((prev) => ({ ...prev, [provider]: next }));
              setCheckedVersion("");
              setError("");
            }}
          />
          <p className="agent-hint">
            {needsTrust
              ? "Проверьте команду, параметры запуска и подключения MCP перед тем, как разрешить их запуск на этом компьютере."
              : "При проверке Miracle запускает локальный CLI с вашей учётной записью."}
            {saved &&
              !unchanged &&
              " Изменения затронут все чаты с этим профилем."}
          </p>
        </fieldset>
        {error && !deleting && (
          <div ref={feedback}>
            <ErrorBox>{error}</ErrorBox>
          </div>
        )}
        {checkedVersion &&
          !busy &&
          savedProfile?.trusted &&
          !needsTrust &&
          !project.blocked &&
          !hooksChanged &&
          savedProfile.command === command && (
            <div className="agent-profile-result" ref={feedback}>
              <p className="agent-profile-trusted" role="status">
                <CheckCircle size={16} aria-hidden="true" />
                Команда проверена
              </p>
              <pre className="agent-command-preview" aria-label="Версия CLI">
                {checkedVersion}
              </pre>
            </div>
          )}
      </div>
      <div className="agent-profile-actions" hidden={editingMcp}>
        {id && (
          <button
            ref={deleteTrigger}
            type="button"
            className="agent-icon-button agent-profile-delete"
            title="Удалить профиль"
            aria-label="Удалить профиль"
            disabled={busy}
            onClick={() => {
              setError("");
              setExecutablePaths(undefined);
              setDeleting(true);
            }}
          >
            <Trash size={18} aria-hidden="true" />
          </button>
        )}
        {canFinish ? (
          <>
            <button
              type="button"
              className="button"
              disabled={busy || editingMcp || project.blocked}
              onClick={() =>
                run("check", () => validate(savedProfile.id, false))
              }
            >
              {pending === "check" ? "Проверяем…" : "Проверить"}
            </button>
            <Dialog.Close
              className="button primary"
              disabled={busy || editingMcp}
            >
              Готово
            </Dialog.Close>
          </>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={
              busy ||
              editingMcp ||
              !name.trim() ||
              invalidCommand ||
              project.blocked
            }
            onClick={save}
          >
            {needsTrust && <ShieldCheck size={16} aria-hidden="true" />}
            {pending === "save"
              ? "Проверяем…"
              : trustOnly
                ? "Доверять и проверить"
                : needsTrust && provider === "claude"
                  ? id
                    ? "Сохранить и доверять"
                    : "Создать и доверять"
                  : id
                    ? "Сохранить и проверить"
                    : "Создать и проверить"}
          </button>
        )}
      </div>
      <Dialog.Root
        open={deleting}
        onOpenChange={(open) => {
          if (!busy) setDeleting(open);
        }}
      >
        <Dialog.Portal container={portalContainer}>
          <Dialog.Overlay className="agent-dialog-overlay" />
          <Dialog.Content
            className="agent-dialog agent-profile-delete-dialog"
            onEscapeKeyDown={(event) => {
              event.stopPropagation();
              if (busy) event.preventDefault();
            }}
            onPointerDownOutside={(event) => {
              if (busy) event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              cancelDelete.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              (deleteTrigger.current || nameInput.current)?.focus();
            }}
          >
            <Dialog.Title>Удалить профиль?</Dialog.Title>
            <Dialog.Description>
              «{savedProfile?.name || name}» исчезнет из списка агентов.
            </Dialog.Description>
            {error && <ErrorBox>{error}</ErrorBox>}
            <div className="agent-actions">
              <Dialog.Close asChild>
                <button
                  ref={cancelDelete}
                  type="button"
                  className="button"
                  disabled={busy}
                >
                  Отмена
                </button>
              </Dialog.Close>
              <button
                type="button"
                className="button danger"
                disabled={busy}
                onClick={() =>
                  void run("delete", async () => {
                    await api(`/api/agent-profiles/${id}`, {
                      method: "DELETE",
                    });
                    await onChanged();
                    onBack();
                    setDeleting(false);
                  })
                }
              >
                {pending === "delete" ? "Удаляем…" : "Удалить"}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
