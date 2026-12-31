import { useEffect, useRef, useState } from "react";
import {
  CaretRight,
  ClockCounterClockwise,
  TerminalWindow,
  UserCircle,
} from "@phosphor-icons/react";
import type { AgentLauncher, AgentProfile } from "../../shared/agents";
import { savedLauncherLabel } from "../../shared/agent-command";
import { api, json } from "../api";

type Props = {
  revision: number;
  profiles: AgentProfile[];
  onChoose: (item: AgentLauncher) => void;
  onProfile: (profile: AgentProfile) => void;
};

const names = { codex: "Codex", claude: "Claude" };

export default function AgentLauncherPicker({
  revision,
  profiles,
  onChoose,
  onProfile,
}: Props) {
  const [installed, setInstalled] = useState<AgentLauncher[] | null>();
  const [history, setHistory] = useState<AgentLauncher[] | null>();
  const [reading, setReading] = useState(false);
  const historyRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const request = new AbortController();
    const { signal } = request;
    setInstalled(undefined);
    setHistory(undefined);
    setReading(false);
    void api<AgentLauncher[]>("/api/agent-launchers", { signal }).then(
      (data) => {
        if (!signal.aborted) setInstalled(data);
      },
      () => {
        if (!signal.aborted) setInstalled(null);
      },
    );
    return () => {
      request.abort();
      historyRequest.current?.abort();
    };
  }, [revision]);

  // A click authorizes exactly one read. Refresh and remount never repeat it.
  async function searchHistory() {
    const request = new AbortController();
    historyRequest.current = request;
    setReading(true);
    const { signal } = request;
    try {
      const results = await api<AgentLauncher[]>(
        "/api/agent-launchers/history",
        {
          method: "POST",
          signal,
          body: json({ readHistory: true }),
        },
      );
      if (!signal.aborted) setHistory(results);
    } catch {
      if (!signal.aborted) setHistory(null);
    } finally {
      if (!signal.aborted) setReading(false);
    }
  }

  const existing = new Set((installed ?? []).map((item) => item.command));
  const recent = (history ?? []).filter((item) => !existing.has(item.command));
  const items = [...recent, ...(installed ?? [])];
  const count = items.length + profiles.length;
  return (
    <details className="agent-launchers">
      <summary>
        <CaretRight size={14} aria-hidden="true" />
        Другие команды
        <span>
          {installed === undefined ? "Поиск…" : count || "PATH и история"}
        </span>
      </summary>
      <div className="agent-launcher-body">
        {installed === null && (
          <p className="agent-hint">
            Не удалось проверить PATH и алиасы. Повторите поиск кнопкой
            «Обновить».
          </p>
        )}
        {installed && !installed.length && (
          <p className="agent-hint">
            В PATH и алиасах терминала дополнительных команд нет.
          </p>
        )}
        {!!items.length && (
          <p className="agent-hint">
            Выберите команду и проверьте параметры. Она запустится только при
            проверке профиля.
          </p>
        )}
        {!!count && (
          <div className="agent-launcher-list">
            {items.map((item) => (
              <button
                type="button"
                className="agent-launcher-item"
                key={item.command}
                aria-label={`Настроить команду · ${item.command}`}
                onClick={() => onChoose(item)}
              >
                <TerminalWindow size={18} aria-hidden="true" />
                <span>
                  <code>{item.command}</code>
                  <small>
                    {item.provider ? names[item.provider] : "Выберите CLI"} ·{" "}
                    {item.source === "history"
                      ? "История"
                      : item.source === "alias"
                        ? `Алиас ${item.alias}`
                        : "PATH"}
                  </small>
                </span>
                <CaretRight size={14} aria-hidden="true" />
              </button>
            ))}
            {profiles.map((profile) => (
              <button
                type="button"
                className="agent-launcher-item"
                key={`profile:${profile.id}`}
                aria-label={`Открыть профиль · ${profile.name}`}
                onClick={() => onProfile(profile)}
              >
                <UserCircle size={18} aria-hidden="true" />
                <span>
                  <code>
                    {savedLauncherLabel(profile.command) ??
                      names[profile.provider]}
                  </code>
                  <small>
                    {names[profile.provider]} · Профиль «{profile.name}»
                  </small>
                </span>
                <CaretRight size={14} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
        {history ? (
          <>
            {!recent.length && (
              <p className="agent-hint" role="status">
                В истории нет новых подходящих команд.
              </p>
            )}
            <button
              type="button"
              className="agent-launch-action"
              onClick={() => setHistory(undefined)}
            >
              Скрыть результаты поиска по истории
            </button>
          </>
        ) : (
          <>
            <p className="agent-hint">
              По вашему запросу Miracle один раз проверит недавние команды Bash
              и Zsh на этом компьютере. История не сохраняется в проекте.
            </p>
            <button
              type="button"
              className="agent-launch-action"
              disabled={reading}
              onClick={searchHistory}
            >
              <ClockCounterClockwise size={15} aria-hidden="true" />
              {reading ? "Ищем в истории…" : "Искать в истории терминала"}
            </button>
            {history === null && (
              <p className="agent-hint" role="status">
                Не удалось проверить историю терминала.
              </p>
            )}
          </>
        )}
      </div>
    </details>
  );
}
