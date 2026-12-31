import { memo, useEffect, useId, useRef, useState } from "react";
import Markdown from "react-markdown";
import MessageContent from "./AgentMessageContent";
import { markdownRemarkPlugins } from "../markdown-math";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft, CaretRight, CheckCircle, CircleNotch, Clock, PauseCircle,
  Sparkle, Stop, StopCircle, UsersThree, WarningCircle,
} from "@phosphor-icons/react";
import type { AgentMessage, AgentTurn } from "../../shared/agents";
import { api, json } from "../api";
import { activityItems } from "./agent-transcript";
import { activeSubagentStatuses, agentSubagents, type ActivitySubagent } from "./agent-subagents";
import { useAgentPortalContainer } from "./useAgentPortalContainer";
import "./agent-helpers.css";

const states = {
  pending: ["В очереди", Clock],
  running: ["Работает", CircleNotch],
  waiting: ["Ожидает", PauseCircle],
  failed: ["Ошибка", WarningCircle],
  completed: ["Завершён", CheckCircle],
  cancelled: ["Отменён", StopCircle],
  closed: ["Закрыт", StopCircle],
  unknown: ["Статус неизвестен", Clock],
} as const;

type Props = { messages: AgentMessage[]; turn: AgentTurn };
const ongoing = (turn: AgentTurn) => turn.status === "running" || turn.status === "waiting";
const number = new Intl.NumberFormat("ru-RU");

// Keep previews inline inside their button. Never nest links or load remote images there.
const HelperPreview = memo(function HelperPreview({ text }: { text: string }) {
  return <span className="agent-helper-preview">
    <Markdown remarkPlugins={markdownRemarkPlugins} allowedElements={["strong", "em", "del", "code", "p", "li", "br", "img"]}
      unwrapDisallowed components={{
        p: ({ children }) => <>{children} </>,
        li: ({ children }) => <>{children} </>,
        br: () => <> </>,
        img: ({ alt }) => <>{alt}</>,
      }}>{text}</Markdown>
  </span>;
});

function detailsByChild({ messages, turn }: Props) {
  const steps = new Map<string, AgentMessage[]>();
  const times = new Map<string, { first: number; last: number }>();
  for (const m of messages) {
    if (m.turnId !== turn.id || m.chatId !== turn.chatId || m.role !== "action") continue;
    const d = m.details;
    if (!d) continue;
    const id = d.subagent?.id ?? (d.type === "subAgentActivity" ? d.agentThreadId : undefined);
    if (typeof id === "string") {
      const ms = Date.parse(m.createdAt);
      if (Number.isFinite(ms)) times.set(id, { first: times.get(id)?.first ?? ms, last: ms });
      continue;
    }
    const owner = d.worker && typeof d.worker === "object" && "id" in d.worker ? d.worker.id : d.nativeReaderId;
    if (typeof owner !== "string") continue;
    const events = steps.get(owner) ?? [];
    events.push(m);
    steps.set(owner, events);
  }
  return (child: ActivitySubagent) => ({
    events: activityItems(steps.get(child.id) ?? [], turn),
    times: times.get(child.id),
    usage: turn.usage?.rows.filter(row => row.subagentId === child.id) ?? [],
  });
}

function Elapsed({ times, live }: { times?: { first: number; last: number }; live: boolean }) {
  const [now, update] = useState(Date.now);
  useEffect(() => {
    if (!live || !times) return;
    const timer = setInterval(() => update(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [live, times?.first]);
  if (!times || (!live && times.first === times.last)) return null;
  const seconds = Math.max(0, Math.round(((live ? now : times.last) - times.first) / 1000));
  return <span className="agent-helper-time">{seconds >= 60
    ? Math.floor(seconds / 60) + " мин " + seconds % 60 : seconds || "<1"} с</span>;
}

function HelperRow({ child, index, turn, info, onInspect }: {
  child: ActivitySubagent; index: number; turn: AgentTurn;
  info: ReturnType<ReturnType<typeof detailsByChild>>;
  onInspect?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const portal = useAgentPortalContainer(open);
  const [stop, setStop] = useState<{ id: string; error?: string }>();
  const active = ongoing(turn) && activeSubagentStatuses.has(child.status);
  const stopId = active ? child.stopId : undefined;
  const pending = stop && stop.id === stopId && !stop.error;
  const error = stop?.id === stopId ? stop?.error : undefined;
  const { usage, events, times } = info;
  const [label, Icon] = states[child.status];
  const name = child.name || "Помощник " + (index + 1);
  const models = [...new Set([child.model, ...usage.map(item => item.model)].filter(Boolean))].join(", ");
  const last = events.at(-1);
  const preview = (active && last?.state === "running" && last.label) ||
    child.message || (last && [last.label, last.description].filter(Boolean).join(" · ")) || child.task;
  const status = (
    <span className="agent-helper-status" data-status={child.status}>
      <Icon size={14} className={active && child.status === "running" ? "agent-helper-spinner" : ""} />
      {pending ? "Останавливается" : label}
    </span>
  );
  async function cancel() {
    if (!stopId || pending) return;
    setStop({ id: stopId });
    try {
      await api(`/api/chats/${turn.chatId}/turns/${turn.id}/workers/${encodeURIComponent(child.id)}/cancel`, {
        method: "POST", body: json({ stopId }),
      });
    } catch (reason) {
      setStop({ id: stopId, error: reason instanceof Error ? reason.message : "Не удалось остановить помощника" });
    }
  }
  const cancelButton = stopId && (
    <button className="agent-icon-button agent-helper-stop" type="button" onClick={cancel}
      disabled={pending} aria-label={"Остановить помощника «" + name + "»"}>
      <Stop size={14} weight="fill" />
    </button>
  );
  return (
    <article className="agent-helper-row agent-rail-item">
      <button type="button" className="agent-helper-open" ref={trigger}
        onClick={() => { onInspect?.(); setOpen(true); }} aria-label={"Открыть работу помощника «" + name + "»"}>
        <span className="agent-rail-child-name">
          <Sparkle size={14} weight="fill" color={child.color || "var(--accent)"} />
          <bdi>{name}</bdi>
        </span>
        {status}
        <Elapsed times={times} live={active} />
        <CaretRight size={12} />
        {preview && <HelperPreview text={preview} />}
      </button>
      {cancelButton}
      {!open && error && <p role="alert">{error}</p>}
      <Dialog.Root modal={false} open={open} onOpenChange={setOpen}>
        {portal && <Dialog.Portal container={portal}>
          <Dialog.Content className="agent-rail-details agent-helper-sheet" aria-describedby={undefined}
            onEscapeKeyDown={event => event.stopPropagation()}
            onCloseAutoFocus={event => {
              event.preventDefault();
              // Radix restores focus asynchronously. A different helper may already be open.
              if (document.activeElement === document.body)
                trigger.current?.focus({ preventScroll: true });
            }}>
            <div className="agent-rail-details-heading">
              <Dialog.Close className="agent-icon-button" aria-label="Назад к списку помощников" data-shortcut="Escape">
                <ArrowLeft size={17} />
              </Dialog.Close>
              <Dialog.Title>{name}</Dialog.Title>
              {cancelButton}
            </div>
            <div className="agent-rail-details-body">
              <div className="agent-helper-facts">
                {status}<Elapsed times={times} live={active} />
                {models && <span>{models}</span>}
                {child.effort && <span>Рассуждение · {child.effort}</span>}
              </div>
              {active && !stopId && <p className="agent-rail-hint">Отдельная остановка пока недоступна.</p>}
              {error && <p role="alert">{error}</p>}
              {child.task && <><h3>Задание</h3><MessageContent content={child.task} /></>}
              {!!events.length && <>
                <h3>Действия</h3>
                <ol className="agent-helper-actions">
                  {events.map(item => {
                    const [title, Glyph] = states[item.state];
                    return <li key={item.id}>
                      <Glyph size={14} aria-label={title} />
                      <div>{item.label}{item.description && <small>{item.description}</small>}</div>
                      {item.durationMs !== undefined && <small>{number.format(item.durationMs)} мс</small>}
                    </li>;
                  })}
                </ol>
              </>}
              {child.message && child.message !== child.task && <>
                <h3>{active ? "Сейчас" : "Результат"}</h3>
                <MessageContent content={child.message} />
              </>}
              {usage.length > 0 && <>
                <h3>Токены</h3>
                {usage.map((row, i) => <p key={i}>{[
                  usage.length > 1 && row.model,
                  row.inputTokens !== undefined && "Вход " + number.format(row.inputTokens),
                  row.cachedInputTokens !== undefined && "из кеша " + number.format(row.cachedInputTokens),
                  row.outputTokens !== undefined && "выход " + number.format(row.outputTokens),
                  row.partial && "неполные данные",
                ].filter(Boolean).join(" · ")}</p>)}
              </>}
            </div>
          </Dialog.Content>
        </Dialog.Portal>}
      </Dialog.Root>
    </article>
  );
}

export function HelperList({ messages, turn, helpers, onInspect }: Props & { helpers: ActivitySubagent[]; onInspect?: () => void }) {
  const details = detailsByChild({ messages, turn });
  return (
    <div className="agent-helper-list">
      {helpers.map((child, index) => (
        <HelperRow key={child.id} index={index} turn={turn} child={child} info={details(child)} onInspect={onInspect} />
      ))}
    </div>
  );
}

export default function AgentHelpers({ messages, turn }: Props) {
  const id = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const [history, setHistory] = useState<AgentMessage[]>();
  const [error, setError] = useState("");
  const archived = turn.activitySummary?.subagentCount;
  const source = history ?? messages;
  const helpers = agentSubagents(source, turn.id);
  const count = archived || helpers.length;
  const active = helpers.filter(child => activeSubagentStatuses.has(child.status)).length;
  const live = ongoing(turn) && active > 0;
  const open = expanded ?? live;
  useEffect(() => {
    if (!archived || !open || history || error) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<AgentMessage[]>(`/api/chats/${turn.chatId}/turns/${turn.id}/actions`, { signal }).then(
      items => { if (!signal.aborted) setHistory(items); },
      reason => { if (!signal.aborted) setError(reason.message || "Не удалось загрузить действия"); },
    );
    return () => controller.abort();
  }, [archived, open, turn.chatId, turn.id, history, error]);
  if (!count) return null;
  return (
    <section className="agent-helpers">
      <button type="button" aria-expanded={open} aria-controls={id} className="agent-helpers-summary"
        onClick={() => setExpanded(!open)}>
        <UsersThree size={16} />
        <span>Помощники · {count}</span>
        {live && <span className="agent-helper-count">Активны · {active}</span>}
        <CaretRight size={12} />
      </button>
      <div id={id} hidden={!open}>
        {open && (archived && !history
          ? error ? <button className="text-button" type="button" onClick={() => setError("")}>{error} · Повторить</button>
            : <span className="agent-rail-hint">Загружаем действия…</span>
          : <HelperList messages={source} turn={turn} helpers={helpers} onInspect={() => setExpanded(true)} />)}
      </div>
    </section>
  );
}
