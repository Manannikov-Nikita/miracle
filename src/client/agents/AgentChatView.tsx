import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, ChatCircle } from "@phosphor-icons/react";
import type { AgentMessage } from "../../shared/agents";
import { Spinner } from "../components/UI";
import AgentMessages from "./AgentMessages";
import AgentComposer, { type ComposerProps } from "./AgentComposer";

const emptyMessages: readonly AgentMessage[] = [];
const isText = (message: AgentMessage) =>
  message.role === "user" || message.role === "assistant" || message.role === "system";
const isActivity = (message: AgentMessage) => message.role === "action";
const sameText = (a: AgentMessage, b: AgentMessage) => a.content === b.content;
const sameActivity = (a: AgentMessage, b: AgentMessage) =>
  a.details?.phase === b.details?.phase &&
  a.details?.status === b.details?.status &&
  a.details?.subagent?.status === b.details?.subagent?.status;

// Compare the projected sequence without copying message bodies or building an index.
function sequenceChanged(
  before: readonly AgentMessage[],
  after: readonly AgentMessage[],
  includes: (message: AgentMessage) => boolean,
  equals: (a: AgentMessage, b: AgentMessage) => boolean,
) {
  if (before === after) return false;
  // Streaming replaces a message in an otherwise shared, immutable array.
  let prior = 0;
  while (prior < before.length && before[prior] === after[prior]) prior++;
  let current = prior;
  for (;;) {
    while (prior < before.length && !includes(before[prior])) prior++;
    while (current < after.length && !includes(after[current])) current++;
    const a = before[prior++], b = after[current++];
    if (!a || !b) return a !== b;
    if (a !== b && (a.id !== b.id || !equals(a, b))) return true;
  }
}

export default function AgentChatView(props: ComposerProps) {
  const { state, onDraftChange, onSettings } = props;
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const messages = state.conversation?.messages ?? emptyMessages;
  const activeChat = state.active?.chatId;
  const previous = useRef<{
    selected: string;
    activeChat?: string;
    messages: readonly AgentMessage[];
  }>({ selected: state.selected, messages: emptyMessages });
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const element = log.current;
    if (!element) return;
    const before = previous.current;
    previous.current = { selected: state.selected, activeChat, messages };
    const changedChat = before.selected !== state.selected;
    if (changedChat) pinned.current = true;
    if (changedChat || sequenceChanged(before.messages, messages, isText, sameText)) {
      if (pinned.current) {
        element.scrollTop = element.scrollHeight;
        setBelow(false);
      } else setBelow(true);
    } else if (
      pinned.current &&
      activeChat === state.selected &&
      (activeChat !== before.activeChat ||
        sequenceChanged(before.messages, messages, isActivity, sameActivity)) &&
      element.querySelector('.agent-activity-trigger[aria-expanded="true"]')
    ) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, state.selected, activeChat]);
  useEffect(() => {
    const element = log.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const pending = Boolean(state.selected && !state.conversation);
  const empty = !pending && !state.conversation?.messages.length;
  const ready = state.profiles.some(profile => profile.id === props.selectedProfile && profile.trusted);
  return (
    <>
      <div className="agent-transcript">
        <div
          ref={log}
          className="agent-log"
          role="log"
          aria-label="Сообщения агента"
          aria-live="polite"
          aria-relevant="additions text"
          onScroll={() => {
            if (!log.current) return;
            pinned.current =
              log.current.scrollHeight -
                log.current.scrollTop -
                log.current.clientHeight <
              48;
            if (pinned.current) setBelow(false);
          }}
        >
          {pending && !state.connectionError && (
            <div className="agent-empty" role="status">
              <Spinner /> Загружаем сообщения…
            </div>
          )}
          {empty && (
            <div className="agent-empty">
              <ChatCircle size={32} weight="light" />
              <h2>{ready ? "С чего начнём?" : "Подключение агента"}</h2>
              <p>
                {ready
                  ? "Прикрепите файл через @ или выделите блок на доске, чтобы обсудить его с агентом."
                  : state.profiles.length
                    ? "Проверьте команду запуска выбранного профиля или выберите другой профиль под полем сообщения."
                    : "Подключите локальный Codex или Claude, чтобы начать работу с проектом."}
              </p>
              {ready ? (
                <div className="agent-suggestions">
                  {[
                    "Исследуй мои данные",
                    "Помоги написать SQL",
                    "Собери доску с выводами",
                  ].map((suggestion) => (
                    <button
                      key={suggestion}
                      onClick={() => {
                        onDraftChange(props.draft.trim() ? props.draft + "\n" + suggestion : suggestion);
                        document.getElementById(props.messageId ?? "agent-message")?.focus();
                      }}
                    >
                      {suggestion}
                      <ArrowUpRight size={14} />
                    </button>
                  ))}
                </div>
              ) : (
                <button className="agent-setup-button" onClick={onSettings}>
                  {state.profiles.length ? "Открыть настройки" : "Подключить агента"}
                  <ArrowUpRight size={16} />
                </button>
              )}
            </div>
          )}
          <AgentMessages state={state} />
        </div>
        {below && (
          <button
            className="agent-jump"
            aria-label="К последнему сообщению"
            onClick={() => {
              if (log.current) log.current.scrollTop = log.current.scrollHeight;
              pinned.current = true;
              setBelow(false);
            }}
          >
            <ArrowDown size={17} />
          </button>
        )}
      </div>
      <AgentComposer {...props} />
    </>
  );
}
