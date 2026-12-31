import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowClockwise,
  CaretDown,
  CaretRight,
  Globe,
  LockSimple,
  PencilSimple,
  Plus,
  Terminal,
  Trash,
} from "@phosphor-icons/react";
import type {
  AgentMcpServer,
  AgentMcpSettings,
  AgentMcpSource,
  AgentProvider,
} from "../../shared/agents";
import { api } from "../api";
import "./agent-mcp.css";

type Props = {
  provider: AgentProvider;
  value: AgentMcpSettings;
  onChange: (value: AgentMcpSettings) => void;
  onEditingChange: (editing: boolean) => void;
  profileId?: string;
  disabled: boolean;
  defaultOpen?: boolean;
  review?: boolean;
};
type Action = { kind: "edit" | "remove"; index: number };

const reserved = /^(?:miracle|constructor|prototype|__proto__)$/i;
const validName = (s: string) =>
  /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(s) && !reserved.test(s);
const validEnv = (s: string) =>
  /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(s) &&
  !/^MIRACLE_/i.test(s) &&
  !reserved.test(s);

function validAddress(s: string) {
  if (!/^https?:\/\//i.test(s) || /[\s?#\\$@]/.test(s)) return false;
  try {
    const url = new URL(s);
    return !url.username && !url.password;
  } catch {
    return false;
  }
}

function McpSwitch({
  label,
  checked,
  onClick,
  disabled,
}: {
  label: string;
  checked: boolean;
  onClick: () => void;
  disabled: boolean;
}) {
  return (
    <button
      type="button"
      className="agent-mcp-switch"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={onClick}
      disabled={disabled}
    />
  );
}

function ServerEditor({
  initial,
  taken,
  onApply,
  onClose,
  disabled,
}: {
  initial?: AgentMcpServer;
  taken: string[];
  onApply: (server: AgentMcpServer) => void;
  onClose: () => void;
  disabled: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [type, setType] = useState(initial?.type ?? "http");
  const [url, setUrl] = useState(initial?.type === "http" ? initial.url : "");
  const [token, setToken] = useState(
    initial?.type === "http" ? (initial.tokenEnv ?? "") : "",
  );
  const [command, setCommand] = useState(
    initial?.type === "stdio" ? initial.command : "",
  );
  const [envText, setEnvText] = useState(
    initial?.type === "stdio" ? (initial.env?.join(", ") ?? "") : "",
  );
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const id = name.trim();
  const tokenEnv = token.trim();
  const env = envText
    .split(",")
    .map((key) => key.trim())
    .filter(Boolean);
  function validate() {
    if (id && !validName(id))
      return "Используйте латиницу, цифры, _ и дефис. Нельзя начинать с дефиса или использовать служебное имя.";
    if (id && taken.some((item) => item.toLowerCase() === id.toLowerCase()))
      return "Сервер с таким именем уже есть.";
    if (type === "http") {
      if (url.trim() && !validAddress(url.trim()))
        return "Укажите адрес HTTP или HTTPS без логина, пароля, параметров и фрагмента.";
      if (tokenEnv && !validEnv(tokenEnv))
        return "Укажите имя переменной без значения. Префикс MIRACLE_ зарезервирован.";
    } else {
      if (
        /^-|(?:^|\s)[a-z_]\w*=|\$\{|MIRACLE_|:\/\/[^/\s]*@|(?:^|\s)(?:--?)?(?:api[_-]?key|token|password|secret|access[_-]?token|authorization)(?:[=:\s]|$)/i.test(
          command.trim(),
        )
      )
        return "Уберите присваивания и секреты из команды. Укажите имена переменных отдельно.";
      if (
        env.length > 20 ||
        env.some((key) => !validEnv(key)) ||
        new Set(env).size !== env.length
      )
        return "Укажите до 20 разных имён переменных без значений. Префикс MIRACLE_ зарезервирован.";
    }
  }
  const error = validate();
  const ready =
    !disabled &&
    !error &&
    id &&
    (type === "http" ? url.trim() : command.trim());
  return (
    <form
      ref={form}
      className="agent-mcp-editor"
      autoComplete="off"
      data-escape-scope=""
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          !event.nativeEvent.isComposing &&
          !disabled
        ) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (!ready) return;
        const shared = { name: id, enabled: initial?.enabled ?? true };
        onApply(
          type === "http"
            ? {
                ...shared,
                type,
                url: url.trim(),
                ...(tokenEnv && { tokenEnv }),
              }
            : {
                ...shared,
                type,
                command: command.trim(),
                ...(env.length ? { env } : {}),
              },
        );
      }}
    >
      <label>
        Имя MCP-сервера
        <input
          autoFocus
          required
          maxLength={64}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="например, docs"
          spellCheck={false}
        />
      </label>
      <div
        className="agent-profile-provider"
        role="group"
        aria-label="Тип подключения"
      >
        <button
          type="button"
          aria-pressed={type === "http"}
          onClick={() => setType("http")}
        >
          <Globe size={14} />
          HTTP
        </button>
        <button
          type="button"
          aria-pressed={type === "stdio"}
          onClick={() => setType("stdio")}
        >
          <Terminal size={14} />
          stdio
        </button>
      </div>
      {type === "http" ? (
        <>
          <label>
            Адрес сервера
            <input
              required
              maxLength={2048}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://example.com/mcp"
              spellCheck={false}
            />
          </label>
          <label>
            Переменная с Bearer-токеном
            <input
              maxLength={128}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              placeholder="DOCS_TOKEN · необязательно"
              spellCheck={false}
            />
          </label>
        </>
      ) : (
        <>
          <label>
            Команда с аргументами
            <input
              required
              maxLength={2048}
              value={command}
              onChange={(event) => setCommand(event.target.value)}
              placeholder="node /path/to/server.js"
              spellCheck={false}
            />
          </label>
          <label>
            Переменные окружения через запятую
            <input
              value={envText}
              onChange={(event) => setEnvText(event.target.value)}
              placeholder="API_KEY, REGION · необязательно"
              spellCheck={false}
            />
          </label>
        </>
      )}
      <p className="agent-hint">
        {type === "stdio" && "Команда запустится с вашими правами. "}
        Указывайте только имена переменных. Не вставляйте пароли и токены.
      </p>
      {error && (
        <p className="error-text" role="alert">
          {error}
        </p>
      )}
      <div className="agent-mcp-actions">
        <button type="button" className="button small" onClick={onClose} data-tooltip="Отменить изменения" data-shortcut="Escape">
          Отмена
        </button>
        <button
          type="submit"
          className="button small primary"
          disabled={!ready}
        >
          {initial ? "Применить" : "Добавить"}
        </button>
      </div>
    </form>
  );
}

function Sources({
  profileId,
  provider,
  value,
  disabled,
  onChange,
  sources,
  onSources,
}: Pick<Props, "profileId" | "provider" | "value" | "disabled" | "onChange"> & {
  sources?: AgentMcpSource[];
  onSources: (sources: AgentMcpSource[]) => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => request.current?.abort(), []);
  async function load() {
    if (!profileId || disabled || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setPending(true);
    try {
      const result = await api<{ servers: AgentMcpSource[] }>(
        `/api/agent-profiles/${profileId}/mcp-sources`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted)
        onSources(
          result.servers.filter(
            (item) => item.name.toLowerCase() !== "miracle",
          ),
        );
    } catch (reason) {
      if (!controller.signal.aborted) setError((reason as Error).message);
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }
  const exclusive = provider === "claude" && !!value.exclusive;
  const toggle = (name: string, blocked: boolean) =>
    onChange({
      ...value,
      disabled: blocked
        ? value.disabled.filter((entry) => entry !== name)
        : [...value.disabled, name],
    });
  // An override survives if a server disappears or is disabled in the CLI.
  // Clearing such an override never turns on a server at the source.
  const hidden = value.disabled.filter(
    (name) => !sources?.some((item) => item.name === name && item.enabled),
  );
  return (
    <>
      {provider === "claude" && (
        <div className="agent-mcp-row">
          <span className="agent-mcp-name">Только серверы профиля</span>
          <McpSwitch
            label="Только серверы профиля"
            checked={exclusive}
            disabled={disabled}
            onClick={() => onChange({ ...value, exclusive: !exclusive })}
          />
        </div>
      )}
      {!exclusive && (
        <>
          {profileId && (
            <button
              type="button"
              className="agent-mcp-fetch"
              onClick={load}
              disabled={pending || disabled}
            >
              <ArrowClockwise size={14} className={pending ? "spin" : ""} />
              {pending
                ? "Загрузка…"
                : sources
                  ? "Обновить из CLI"
                  : "Показать из CLI"}
            </button>
          )}
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          {sources?.length === 0 && (
            <p className="agent-hint">В CLI нет дополнительных серверов.</p>
          )}
          {sources?.map((item) => {
            const blocked = value.disabled.includes(item.name);
            if (blocked && !item.enabled) return null;
            const managed = value.servers.some(
              (s) => s.name.toLowerCase() === item.name.toLowerCase(),
            );
            const duplicate = value.disabled.some(
              (s) =>
                s !== item.name && s.toLowerCase() === item.name.toLowerCase(),
            );
            const reason = managed
              ? "В профиле"
              : !item.enabled
                ? provider === "claude"
                  ? "Не подтверждён"
                  : "Выключен в CLI"
                : duplicate || !validName(item.name)
                  ? "Настроен в CLI"
                  : !blocked && value.disabled.length >= 128
                    ? "Лимит отключений"
                    : "";
            return (
              <div className="agent-mcp-row" key={item.name}>
                <McpSwitch
                  checked={item.enabled && !blocked}
                  label={`Сервер CLI · ${item.name}`}
                  disabled={disabled || pending || !!reason}
                  onClick={() => toggle(item.name, blocked)}
                />
                <span className="agent-mcp-name" title={item.name}>
                  {item.name}
                </span>
                <small>
                  {reason ||
                    (item.type === "other"
                      ? "CLI"
                      : item.type === "stdio"
                        ? "stdio"
                        : item.type.toUpperCase())}
                </small>
              </div>
            );
          })}
          {hidden.map((name) => (
            <div className="agent-mcp-row" key={name}>
              <span className="agent-mcp-name" title={name}>
                {name}
              </span>
              <small>Отключён в профиле</small>
              <button
                type="button"
                className="agent-mcp-fetch"
                disabled={disabled || pending}
                aria-label={`Снять запрет · ${name}`}
                onClick={() => toggle(name, true)}
              >
                Сбросить
              </button>
            </div>
          ))}
        </>
      )}
    </>
  );
}

function ServerPreview({ server }: { server: AgentMcpServer }) {
  const variables =
    server.type === "http" ? server.tokenEnv : server.env?.join(", ");
  return (
    <div className="agent-mcp-preview">
      <code dir="ltr">
        {server.type === "http" ? server.url : server.command}
      </code>
      {variables && (
        <span>
          {server.type === "http" ? "Bearer" : "Переменные"} ·{" "}
          <code dir="ltr">{variables}</code>
        </span>
      )}
    </div>
  );
}

export default function AgentMcpSettingsEditor({
  provider,
  value,
  onChange,
  onEditingChange,
  disabled,
  profileId,
  defaultOpen,
  review,
}: Props) {
  const bodyId = useId();
  const [open, setOpen] = useState(
    !!defaultOpen || (!!review && !!value.servers.length),
  );
  const [action, setAction] = useState<Action>();
  const [sources, setSources] = useState<AgentMcpSource[]>();
  const add = useRef<HTMLButtonElement>(null);
  useEffect(() => setSources(undefined), [profileId, provider]);
  const locked = disabled || !!action;
  function edit(next?: Action) {
    setOpen(true);
    setAction(next);
    onEditingChange(!!next);
  }
  function finish(servers?: AgentMcpServer[]) {
    if (servers) onChange({ ...value, servers });
    edit();
    requestAnimationFrame(() => add.current?.focus({ preventScroll: true }));
  }
  const inherited = value.exclusive ? [] : (sources ?? []);
  const enabled =
    1 +
    value.servers.filter((server) => server.enabled).length +
    inherited.filter(
      (server) => server.enabled && !value.disabled.includes(server.name),
    ).length;
  const total = 1 + value.servers.length + inherited.length;
  return (
    <div className="agent-mcp">
      <div className="agent-mcp-row">
        <button
          type="button"
          className="agent-mcp-summary"
          aria-label="MCP-подключения"
          aria-expanded={open}
          aria-controls={bodyId}
          disabled={locked}
          onClick={() => setOpen(!open)}
        >
          {open ? <CaretDown size={14} /> : <CaretRight size={14} />}
          MCP-подключения
          <small
            title={
              inherited.length
                ? "Включено с учётом серверов CLI"
                : "Включено в профиле, включая Miracle"
            }
          >
            {enabled} из {total}
          </small>
        </button>
        <button
          type="button"
          className="agent-icon-button"
          ref={add}
          aria-label="Добавить MCP-сервер"
          disabled={locked || value.servers.length >= 20}
          onClick={() => edit({ kind: "edit", index: value.servers.length })}
        >
          <Plus size={16} />
        </button>
      </div>
      {open && (
        <div id={bodyId} className="agent-mcp-list">
          <div className="agent-mcp-row">
            <span className="agent-mcp-name">Miracle</span>
            <small>Встроенный</small>
            <LockSimple size={14} aria-label="Всегда включён" data-tooltip="Встроенный сервер всегда включён" />
          </div>
          {review && value.servers.length > 0 && (
            <p className="agent-hint">
              Перед подтверждением проверьте адреса и команды. Программы stdio
              запускаются с вашими правами.
            </p>
          )}
          {value.servers.map((server, index) => (
            <div key={server.name}>
              <div className="agent-mcp-row">
                <McpSwitch
                  label={`Сервер профиля · ${server.name}`}
                  checked={server.enabled}
                  disabled={locked}
                  onClick={() =>
                    onChange({
                      ...value,
                      servers: value.servers.map((s) =>
                        s === server ? { ...s, enabled: !s.enabled } : s,
                      ),
                    })
                  }
                />
                <span className="agent-mcp-name" title={server.name}>
                  {server.name}
                </span>
                <small>{server.type === "http" ? "HTTP" : "stdio"}</small>
                <button
                  type="button"
                  className="agent-icon-button"
                  title="Изменить"
                  aria-label={`Изменить MCP-сервер · ${server.name}`}
                  disabled={locked}
                  onClick={() => edit({ kind: "edit", index })}
                >
                  <PencilSimple size={14} />
                </button>
                <button
                  type="button"
                  className="agent-icon-button agent-profile-delete"
                  title="Удалить"
                  aria-label={`Удалить MCP-сервер · ${server.name}`}
                  disabled={locked}
                  onClick={() => edit({ kind: "remove", index })}
                >
                  <Trash size={14} />
                </button>
              </div>
              {review && <ServerPreview server={server} />}
            </div>
          ))}
          {action?.kind === "edit" && (
            <ServerEditor
              initial={value.servers[action.index]}
              onClose={() => finish()}
              disabled={disabled}
              taken={[
                ...value.servers
                  .filter((_, index) => index !== action.index)
                  .map((s) => s.name),
                ...value.disabled,
                ...(provider === "claude" && value.exclusive
                  ? []
                  : (sources ?? [])
                ).map((s) => s.name),
              ]}
              onApply={(server) => {
                const servers = value.servers.slice();
                servers[action.index] = server;
                finish(servers);
              }}
            />
          )}
          {action?.kind === "remove" && (
            <div
              className="agent-mcp-editor"
              role="group"
              aria-label="Удаление сервера"
              data-escape-scope=""
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  e.stopPropagation();
                  finish();
                }
              }}
            >
              Удалить «{value.servers[action.index].name}» из профиля?
              <div className="agent-mcp-actions">
                <button
                  type="button"
                  autoFocus
                  className="button small"
                  data-tooltip="Отменить удаление"
                  data-shortcut="Escape"
                  onClick={() => finish()}
                >
                  Отмена
                </button>
                <button
                  type="button"
                  className="button small danger"
                  onClick={() =>
                    finish(value.servers.filter((_, i) => i !== action.index))
                  }
                >
                  Удалить
                </button>
              </div>
            </div>
          )}
          <Sources
            key={profileId ?? provider}
            profileId={profileId}
            provider={provider}
            value={value}
            onChange={onChange}
            disabled={locked}
            sources={sources}
            onSources={setSources}
          />
          <p className="agent-hint">
            Изменения действуют только в этом профиле со следующей задачи.
          </p>
        </div>
      )}
    </div>
  );
}
