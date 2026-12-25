import { useEffect, useRef, useState } from "react";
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
                  <div className="agent-profile-meta">
                    <span>{providers[profile.provider]}</span>
                    {profile === current && (
                      <span className="agent-profile-current">
                        <Check size={13} weight="bold" aria-hidden="true" />
                        {marker}
                      </span>
                    )}
                    {!profile.trusted && <span>Нужна настройка</span>}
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
  const [commands, setCommands] = useState({
    codex: initial?.provider === "codex" ? initial.command : "codex",
    claude: initial?.provider === "claude" ? initial.command : "claude",
  });
  const command = commands[provider];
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
    setCommands((prev) => ({ ...prev, [provider]: value }));
  const [preview, setPreview] = useState("");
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
    if (!busy && (preview || error || executablePaths))
      feedback.current?.scrollIntoView?.({ block: "nearest" });
  }, [busy, preview, error, executablePaths]);
  const id = saved?.id;
  const savedProfile = profiles.find((p) => p.id === id) ?? saved;
  const mcpChanged =
    JSON.stringify(savedProfile?.mcpSettings ?? emptyMcp) !==
    JSON.stringify(mcp);
  const unchanged =
    savedProfile &&
    savedProfile.name === name &&
    !mcpChanged &&
    savedProfile.command === command;
  const needsTrust = savedProfile && !savedProfile.trusted;
  const trustOnly = needsTrust && unchanged;
  const canFinish = unchanged && savedProfile.trusted && pending !== "save";
  const title = saved ? `Изменить «${saved.name}»` : "Новый профиль";
  const run = async (
    kind: NonNullable<typeof pending>,
    action: () => Promise<void>,
  ) => {
    if (busy) return;
    onBusyChange?.(true);
    setPending(kind);
    setError("");
    setExecutablePaths(undefined);
    if (kind !== "delete") setPreview("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setPending(null);
      onBusyChange?.(false);
    }
  };
  const validate = async (profileId: string, justSaved: boolean) => {
    try {
      const validation = await api<{
        version: string;
        commandPreview: string;
      }>(`/api/agent-profiles/${profileId}/validate`, { method: "POST" });
      setPreview(`${validation.version}\n${validation.commandPreview}`);
    } catch (e) {
      const failure = e as ApiRequestError;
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
      const profile = trustOnly
        ? await api<AgentProfile>(`/api/agent-profiles/${id}/trust`, {
            method: "POST",
          })
        : await api<AgentProfile>(
            id ? `/api/agent-profiles/${id}` : "/api/agent-profiles",
            {
              method: id ? "PATCH" : "POST",
              body: json({
                name,
                provider,
                command,
                ...(mcpChanged && { mcpSettings: mcp }),
              }),
            },
          );
      // A failed check must not turn a saved profile back into a new draft.
      setSaved(profile);
      setName(profile.name);
      setCommand(profile.command);
      setMcpByProvider((prev) => ({
        ...prev,
        [provider]: profile.mcpSettings ?? emptyMcp,
      }));
      await onChanged();
      await validate(profile.id, true);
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
          <label>
            {saved
              ? `Команда запуска · ${providers[provider]}`
              : "Команда запуска"}
            <textarea
              ref={commandInput}
              value={command}
              maxLength={16384}
              onChange={(e) => {
                setCommand(e.target.value);
                setExecutablePaths(undefined);
                setPreview("");
                setError("");
              }}
              rows={2}
              spellCheck={false}
            />
          </label>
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
          <AgentMcpSettingsEditor
            key={provider}
            profileId={
              savedProfile?.trusted && savedProfile.command === command
                ? id
                : undefined
            }
            provider={provider}
            value={mcp}
            disabled={busy}
            review={!!needsTrust}
            defaultOpen={
              openMcp || Boolean(needsTrust && savedProfile.mcpSettings)
            }
            onEditingChange={setEditingMcp}
            onChange={(next) => {
              setMcpByProvider((prev) => ({ ...prev, [provider]: next }));
              setPreview("");
              setError("");
            }}
          />
          <p className="agent-hint">
            {needsTrust
              ? "Проверьте команду и подключения MCP. Подтверждение разрешит их запуск на этом компьютере."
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
        {preview &&
          !busy &&
          savedProfile?.trusted &&
          savedProfile.command === command && (
            <div className="agent-profile-result" ref={feedback}>
              <p className="agent-profile-trusted" role="status">
                <CheckCircle size={16} aria-hidden="true" />
                Команда проверена
              </p>
              <pre
                className="agent-command-preview"
                aria-label="Фактическая команда запуска"
              >
                {preview}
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
              disabled={busy || editingMcp}
              onClick={() => run("check", () => validate(savedProfile.id, false))}
            >
              {pending === "check" ? "Проверяем…" : "Проверить"}
            </button>
            <Dialog.Close className="button primary" disabled={busy || editingMcp}>
              Готово
            </Dialog.Close>
          </>
        ) : (
          <button
            type="button"
            className="button primary"
            disabled={busy || editingMcp || !name.trim() || !command.trim()}
            onClick={save}
          >
            {trustOnly && <ShieldCheck size={16} aria-hidden="true" />}
            {pending === "save"
              ? "Проверяем…"
              : trustOnly
                ? "Доверять и проверить"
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
