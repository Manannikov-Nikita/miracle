import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  Asterisk,
  CheckCircle,
  Circle,
  OpenAiLogo,
  TerminalWindow,
} from "@phosphor-icons/react";
import type {
  AgentLauncher,
  AgentProfile,
  AgentProvider,
  AgentProviderInfo,
} from "../../shared/agents";
import { api } from "../api";
import AgentLauncherPicker from "./AgentLauncherPicker";

const names = { codex: "Codex", claude: "Claude" };
const descriptions = {
  "signed-in": "Установлен · Вход выполнен",
  "signed-out": "Установлен · Требуется вход",
  unknown: "Вход не проверен",
  missing: "CLI не найден",
};

export function suggestedProfileName(
  provider: AgentProvider,
  profiles: AgentProfile[],
) {
  const taken = new Set(profiles.map((p) => p.name.trim().toLowerCase()));
  const base = names[provider];
  let name = base;
  for (let i = 2; taken.has(name.toLowerCase()); i++) name = `${base} (${i})`;
  return name;
}

export function useAgentProviders(enabled: boolean) {
  const [revision, setRevision] = useState(0);
  const [items, setItems] = useState<AgentProviderInfo[]>();
  const [loading, setLoading] = useState(enabled);
  useEffect(() => {
    if (!enabled) return;
    const request = new AbortController();
    const { signal } = request;
    setLoading(true);
    void api<AgentProviderInfo[]>(
      "/api/agent-providers" + (revision ? "?refresh=1" : ""),
      { signal },
    ).then(
      (data) => {
        if (signal.aborted) return;
        setItems(Array.isArray(data) ? data : undefined);
        setLoading(false);
      },
      () => {
        if (signal.aborted) return;
        setItems(undefined);
        setLoading(false);
      },
    );
    return () => request.abort();
  }, [enabled, revision]);

  const preferred =
    items?.find((item) => item.status === "signed-in") ??
    items?.find((item) => item.status !== "missing");
  return {
    items,
    revision,
    loading,
    preferred: preferred?.provider ?? "codex",
    refresh: () => setRevision((n) => n + 1),
  };
}

export function AgentSignInHint({
  provider,
  command,
  action,
}: {
  provider: AgentProvider;
  command: string;
  action: string;
}) {
  return (
    <p className="agent-hint agent-login-hint">
      Выполните в терминале{" "}
      <code>
        {command} {provider === "claude" ? "auth login" : "login"}
      </code>
      , затем нажмите «{action}».
    </p>
  );
}

export default function AgentProviderPicker({
  discovery,
  selected,
  onSelect,
  onCustom,
  profiles,
  onProfile,
}: {
  discovery: ReturnType<typeof useAgentProviders>;
  selected: AgentProvider;
  onSelect: (provider: AgentProvider) => void;
  onCustom: (launcher?: AgentLauncher) => void;
  profiles: AgentProfile[];
  onProfile: (profile: AgentProfile) => void;
}) {
  const { items, loading, refresh } = discovery;
  const current = items?.find((item) => item.provider === selected);
  return (
    <div className="agent-provider-picker">
      <div className="agent-launch-row">
        <span className="agent-hint">Доступные агенты</span>
        <button
          type="button"
          className="agent-launch-action"
          disabled={loading}
          onClick={refresh}
        >
          <ArrowClockwise size={14} aria-hidden="true" /> Обновить
        </button>
      </div>
      <div role="group" aria-label="CLI" aria-busy={loading}>
        {(["codex", "claude"] as const).map((provider) => {
          const item = items?.find((entry) => entry.provider === provider);
          const Icon = provider === "codex" ? OpenAiLogo : Asterisk;
          const Mark = provider === selected ? CheckCircle : Circle;
          return (
            <button
              type="button"
              key={provider}
              className="agent-provider-option"
              aria-pressed={provider === selected}
              onClick={() => onSelect(provider)}
            >
              <Icon size={24} aria-hidden="true" />
              <span>
                <strong>{names[provider]} CLI</strong>
                <small>
                  {loading
                    ? "Проверяем…"
                    : item
                      ? item.status === "unknown" && item.version
                        ? "Установлен · Вход не проверен"
                        : descriptions[item.status]
                      : "Не удалось проверить"}
                </small>
              </span>
              <Mark
                size={18}
                weight={provider === selected ? "fill" : "regular"}
                aria-hidden="true"
              />
            </button>
          );
        })}
      </div>
      <div aria-live="polite">
        {!loading &&
          (!current ? (
            <p className="agent-hint">
              Повторите поиск или укажите команду вручную.
            </p>
          ) : current.status === "missing" ? (
            <p className="agent-hint">
              Установите {names[selected]} CLI и нажмите «Обновить». Если CLI
              уже установлен, укажите путь вручную.
            </p>
          ) : current.status === "signed-out" ? (
            <AgentSignInHint
              provider={selected}
              command={current.command}
              action="Обновить"
            />
          ) : (
            <p className="agent-hint agent-login-hint">
              При подключении Miracle запустит <code>{current.command}</code>{" "}
              для проверки.
            </p>
          ))}
      </div>
      <AgentLauncherPicker
        revision={discovery.revision}
        profiles={profiles}
        onChoose={onCustom}
        onProfile={onProfile}
      />
      <button
        type="button"
        className="agent-launch-action agent-provider-custom"
        onClick={() => onCustom()}
      >
        <TerminalWindow size={16} aria-hidden="true" /> Своя команда и настройки
      </button>
    </div>
  );
}
