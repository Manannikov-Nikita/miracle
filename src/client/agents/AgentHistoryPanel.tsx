import { Fragment, useState } from "react";
import {
  ArrowSquareOut,
  Columns,
  MagnifyingGlass,
  Plus,
  X,
} from "@phosphor-icons/react";
import { IconButton, Spinner } from "../components/UI";
import { AgentEmblem } from "./AgentWorkIndicator";
import type { AgentCatalog } from "./useAgentTabs";
import "./agent-history-panel.css";

const formatDate = new Intl.DateTimeFormat("ru", {
  day: "numeric",
  month: "short",
});

export default function AgentHistoryPanel({
  catalog,
  recentlyClosed = [],
  selected,
  onOpen,
  onNew,
  onNewWindow,
  onClose,
  onRetry,
}: {
  catalog: AgentCatalog;
  recentlyClosed?: string[];
  selected?: string;
  onOpen: (chatId: string, beside: boolean) => void;
  onNew: (beside: boolean) => void;
  onNewWindow: () => void;
  onClose?: () => void;
  onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const filter = query.trim().toLocaleLowerCase();
  const recent = filter
    ? []
    : recentlyClosed.flatMap((id) => {
        const chat = catalog.chats.find((item) => item.id === id);
        return chat ? [chat] : [];
      });
  const history = catalog.chats.filter(
    (chat) =>
      !recent.includes(chat) &&
      (chat.title + " " + chat.provider).toLocaleLowerCase().includes(filter),
  );
  const matches = [...recent, ...history];
  const running = new Map(
    catalog.activeTurns.map((turn) => [turn.chatId, turn.status]),
  );
  return (
    <aside className="explorer chat-history-panel" aria-label="История чатов">
      <div className="explorer-toolbar">
        <div className="explorer-search search-field">
          <MagnifyingGlass size={15} data-tooltip="Найти чат" aria-hidden />
          <input
            aria-label="Найти чат"
            placeholder="Найти чат…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query) {
                event.stopPropagation();
                setQuery("");
              }
              if (
                event.key === "Enter" &&
                matches.length &&
                !event.nativeEvent.isComposing
              )
                onOpen(matches[0].id, false);
            }}
          />
          {query && (
            <IconButton label="Очистить поиск" data-shortcut="Escape" onClick={() => setQuery("")}>
              <X size={13} />
            </IconButton>
          )}
        </div>
        {onClose && (
          <IconButton label="Закрыть историю" onClick={onClose}>
            <X size={15} />
          </IconButton>
        )}
      </div>
      <div className="chat-history-row chat-history-new">
        <button type="button" data-tooltip="Начать новый чат" onClick={() => onNew(false)}>
          <Plus size={16} />
          Новый чат
        </button>
        <IconButton label="Новый чат рядом" onClick={() => onNew(true)}>
          <Columns size={16} />
        </IconButton>
        <IconButton label="Новый чат в отдельном окне" onClick={onNewWindow}>
          <ArrowSquareOut size={16} />
        </IconButton>
      </div>
      <div className="explorer-body">
        {catalog.loading ? (
          <div className="explorer-loading">
            <Spinner />
          </div>
        ) : !catalog.chats.length && catalog.error ? (
          <div className="explorer-error">
            Не удалось загрузить историю.
            <button onClick={onRetry}>Повторить</button>
          </div>
        ) : !matches.length ? (
          <p className="explorer-empty-search">
            {filter
              ? "Ничего не найдено"
              : "Здесь появятся чаты после первого сообщения."}
          </p>
        ) : (
          matches.map((chat, index) => {
            const closed = index < recent.length;
            const status = running.get(chat.id);
            const date = Date.parse(chat.updatedAt);
            const detail =
              status === "running"
                ? "Работает"
                : status === "waiting"
                  ? "Ждёт ответа"
                  : Number.isFinite(date)
                    ? formatDate.format(date)
                    : "";
            return (
              <Fragment key={chat.id}>
                {(index === 0 || index === recent.length) && (
                  <div className="explorer-section-label">
                    {closed
                      ? "Недавно закрытые"
                      : filter
                        ? "Результаты поиска"
                        : "История чатов"}
                    <span>{closed ? recent.length : history.length}</span>
                  </div>
                )}
                <div className="chat-history-row">
                  <button
                    type="button"
                    title={chat.title}
                    aria-current={selected === chat.id || undefined}
                    onClick={() => onOpen(chat.id, false)}
                  >
                    <AgentEmblem chatId={chat.id} size={16} />
                    <span>
                      <strong>{chat.title || "Новый чат"}</strong>
                      <small>
                        {chat.provider === "codex" ? "Codex" : "Claude"}
                        {detail && (
                          <span
                            className={
                              status ? "chat-history-status" : undefined
                            }
                          >
                            {" "}
                            · {detail}
                          </span>
                        )}
                      </small>
                    </span>
                  </button>
                  <IconButton
                    label={`Открыть рядом: ${chat.title}`}
                    onClick={() => onOpen(chat.id, true)}
                  >
                    <Columns size={15} />
                  </IconButton>
                </div>
              </Fragment>
            );
          })
        )}
      </div>
    </aside>
  );
}
