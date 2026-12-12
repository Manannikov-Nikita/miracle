import { useImperativeHandle, useRef, useState, type Ref } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { useAgentPortalContainer } from "./useAgentPortalContainer";
import {
  Check,
  ChatCircle,
  DotsThree,
  ClockCounterClockwise,
  Database,
  Pause,
  Sparkle,
  UsersThree,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import type { AgentSubagent } from "../../shared/agent-interactions";
import type { AgentSqlRunActivity } from "../../shared/agent-sql-activity";
import type { AgentChatState } from "./useAgentChat";
import { activeSubagentStatuses, agentSubagents } from "./agent-subagents";
import { useAgentSqlActivity } from "./useAgentSqlActivity";
import "./agent-activity-details.css";
import AgentSqlPreview from "./AgentSqlPreview";

const runLabels: Record<AgentSqlRunActivity["status"], string> = {
  running: "Выполняется",
  cancelling: "Отменяется",
  paused: "На паузе",
  completed: "Завершён",
  failed: "Ошибка",
  cancelled: "Отменён",
  interrupted: "Прерван",
};
const childLabels: Record<AgentSubagent["status"], string> = {
  pending: "Запускается",
  running: "Работает",
  waiting: "Ожидает",
  completed: "Завершён",
  failed: "Ошибка",
  cancelled: "Отменён",
  closed: "Закрыт",
  unknown: "Статус неизвестен",
};

function RunRing({ run }: { run: AgentSqlRunActivity }) {
  const batch = run.dateBatch;
  const paused = run.status === "paused";
  const active = run.status === "running" || run.status === "cancelling";
  const progress =
    batch && batch.total > 0
      ? Math.min(1, Math.max(0, batch.completed / batch.total))
      : 0;
  const label = batch
    ? `${batch.completed} из ${batch.total} дат · ${runLabels[run.status]}`
    : runLabels[run.status];
  return (
    <span
      className={`agent-run-ring${!batch && active ? " is-indeterminate" : ""}${paused ? " is-paused" : ""}`}
      role="progressbar"
      aria-label={label}
      aria-valuemin={batch ? 0 : undefined}
      aria-valuemax={batch?.total}
      aria-valuenow={batch?.completed}
      aria-valuetext={label}
    >
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <circle className="agent-ring-track" cx="20" cy="20" r="16" />
        <circle
          className="agent-ring-value"
          cx="20"
          cy="20"
          r="16"
          pathLength="100"
          strokeDasharray={`${batch ? progress * 100 : active ? 25 : run.status === "completed" ? 100 : 0} 100`}
        />
      </svg>
      <span aria-hidden="true">
        {paused ? (
          <Pause size={14} weight="fill" />
        ) : batch ? (
          batch.total > 99 ? (
            `${Math.round(progress * 100)}%`
          ) : (
            `${batch.completed}/${batch.total}`
          )
        ) : active ? (
          <span className="agent-ring-dot" />
        ) : run.status === "failed" || run.status === "interrupted" ? (
          <WarningCircle size={14} />
        ) : run.status === "cancelled" ? (
          <X size={14} />
        ) : (
          <Check size={14} />
        )}
      </span>
    </span>
  );
}

function SqlDetails({
  runs,
  onOpenRun,
  onOpened,
}: {
  runs: AgentSqlRunActivity[];
  onOpenRun?: (id: string) => Promise<void>;
  onOpened: () => void;
}) {
  if (!runs.length)
    return (
      <p className="agent-rail-empty">Агент ещё не запускал SQL в этом чате.</p>
    );
  return (
    <div className="agent-rail-items">
      {runs.map((run) => (
        <article className="agent-rail-item" key={run.id}>
          <div className="agent-rail-item-heading">
            <RunRing run={run} />
            <div>
              <strong>
                {run.dateBatch ? "Запуск по датам" : "SQL-запрос"}
              </strong>
              <span>{runLabels[run.status]}</span>
            </div>
          </div>
          {run.dateBatch && (
            <div className="agent-rail-run-progress">
              <p>
                {run.dateBatch.completed} из {run.dateBatch.total} дат · Успешно{" "}
                {run.dateBatch.succeeded} · Ошибок {run.dateBatch.failed}
              </p>
              {run.dateBatch.currentDate && (
                <p>Текущая дата: {run.dateBatch.currentDate}</p>
              )}
              {run.dateBatch.attempt > 0 && (
                <p>
                  Попытка {run.dateBatch.attempt} из {run.dateBatch.maxAttempts}
                </p>
              )}
            </div>
          )}
          <AgentSqlPreview
            sql={run.sql}
            onOpen={onOpenRun ? () => onOpenRun(run.id) : undefined}
            onOpened={onOpened}
          />
          {run.error && <p className="agent-rail-error">{run.error}</p>}
        </article>
      ))}
    </div>
  );
}

function SubagentDetails({
  children,
  live,
}: {
  children: ReturnType<typeof agentSubagents>;
  live: boolean;
}) {
  if (!children.length)
    return (
      <p className="agent-rail-empty">
        В этой задаче нет сведений о саб-агентах.
      </p>
    );
  return (
    <>
      <p className="agent-rail-hint">
        {live
          ? "Статусы исполнителей."
          : "Последние известные статусы исполнителей."}
      </p>
      <div className="agent-rail-items">
        {children.map((child) => (
          <article className="agent-rail-item" key={child.id}>
            <div className="agent-rail-child-heading">
              <strong className="agent-rail-child-name">
                {child.color && (
                  <Sparkle
                    size={14}
                    weight="fill"
                    color={child.color}
                    aria-hidden="true"
                  />
                )}
                {child.name || child.id}
              </strong>
              <span>{childLabels[child.status]}</span>
            </div>
            {child.name && (
              <small className="agent-rail-child-id">{child.id}</small>
            )}
            {child.task && <p>{child.task}</p>}
            {child.message && child.message !== child.task && (
              <p className="agent-rail-hint">{child.message}</p>
            )}
          </article>
        ))}
      </div>
    </>
  );
}

export type ActivitySection = "sql" | "agents";

export default function AgentChatMenu({
  state,
  onOpenRun,
  onHistory,
  onNewChat,
  openSectionRef,
}: {
  state: AgentChatState;
  onOpenRun?: (id: string) => Promise<void>;
  onHistory: () => void;
  onNewChat?: () => void;
  openSectionRef?: Ref<(section: ActivitySection) => void>;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [section, setSection] = useState<ActivitySection | null>(null);
  const portalContainer = useAgentPortalContainer();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const openingSheet = useRef(false);
  const restoreFocus = useRef(true);
  const show = (next: ActivitySection) => {
    openingSheet.current = menuOpen;
    restoreFocus.current = true;
    setSection(next);
  };
  useImperativeHandle(openSectionRef, () => show);
  const active = state.active?.chatId === state.selected ? state.active : null;
  const conversation =
    state.conversation?.chat.id === state.selected ? state.conversation : null;
  const turnId = active?.id || conversation?.turns.at(-1)?.id || null;
  const sql = useAgentSqlActivity({
    chatId: state.selected,
    open: state.open && section === "sql",
    turnId: active?.id || null,
    turnActive: Boolean(active),
  });
  const children =
    section === "agents"
      ? agentSubagents(conversation?.messages || [], turnId)
      : [];
  const childCount = children.filter((child) =>
    activeSubagentStatuses.has(child.status),
  ).length;
  const childrenLoading = Boolean(state.selected && !conversation);
  const runs = sql.data?.runs || [];
  const paused = runs.filter((run) => run.status === "paused").length;
  return (
    <>
      <Menu.Root modal={false} open={menuOpen} onOpenChange={setMenuOpen}>
        <Menu.Trigger asChild>
          <button
            type="button"
            ref={menuTrigger}
            onContextMenu={(event) => {
              event.preventDefault();
              setMenuOpen(true);
            }}
            className="agent-icon-button agent-composer-control"
            aria-label="Действия чата"
            title="Действия чата"
          >
            <DotsThree size={18} weight="bold" />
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
            onCloseAutoFocus={(event) => {
              if (openingSheet.current) event.preventDefault();
              openingSheet.current = false;
            }}
          >
            <Menu.Item
              disabled={state.busy && !onNewChat}
              onSelect={() => {
                if (!onNewChat) return state.setSelected("");
                openingSheet.current = true;
                onNewChat();
              }}
            >
              <ChatCircle size={17} />
              Новый разговор
            </Menu.Item>
            <Menu.Item
              disabled={state.busy}
              onSelect={() => {
                openingSheet.current = true;
                onHistory();
              }}
            >
              <ClockCounterClockwise size={17} />
              История чатов
            </Menu.Item>
            <Menu.Separator />
            <Menu.Item onSelect={() => show("agents")}>
              <UsersThree size={17} />
              Саб-агенты
            </Menu.Item>
            <Menu.Item onSelect={() => show("sql")}>
              <Database size={17} />
              SQL-запросы
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>

      <Dialog.Root
        modal={false}
        open={section !== null}
        onOpenChange={(open) => {
          if (!open) setSection(null);
        }}
      >
        <Dialog.Portal container={portalContainer}>
          <Dialog.Content
            className="agent-rail-details"
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => event.stopPropagation()}
            onInteractOutside={() => {
              restoreFocus.current = false;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (restoreFocus.current)
                menuTrigger.current?.focus({ preventScroll: true });
            }}
          >
            <div className="agent-rail-details-heading">
              <Dialog.Title>
                {section === "sql" ? "SQL в этом чате" : "Саб-агенты задачи"}
              </Dialog.Title>
              <Dialog.Close
                className="agent-icon-button"
                aria-label="Закрыть подробности активности"
              >
                <X size={18} />
              </Dialog.Close>
            </div>
            <div className="agent-rail-details-body">
              {section === "sql" ? (
                <>
                  {sql.error && (
                    <div className="agent-rail-error" role="status">
                      <p>
                        {sql.stale
                          ? "Последние известные данные. "
                          : "Данные недоступны. "}
                        {sql.error}
                      </p>
                      <button
                        type="button"
                        className="text-button"
                        disabled={sql.loading}
                        onClick={() => void sql.refresh()}
                      >
                        Повторить
                      </button>
                    </div>
                  )}
                  {sql.data ? (
                    <>
                      <p className="agent-rail-hint">
                        Активных запросов: {sql.data.activeCount} · На паузе:{" "}
                        {paused}
                      </p>
                      <SqlDetails
                        runs={runs}
                        onOpenRun={onOpenRun}
                        onOpened={() => {
                          restoreFocus.current = false;
                          setSection(null);
                        }}
                      />
                    </>
                  ) : !state.selected ? (
                    <p className="agent-rail-empty">
                      Выберите чат, чтобы увидеть запуски SQL.
                    </p>
                  ) : (
                    !sql.error && (
                      <p className="agent-rail-empty">
                        Загружаем активность SQL…
                      </p>
                    )
                  )}
                </>
              ) : childrenLoading ? (
                <p className="agent-rail-empty">
                  {state.error
                    ? "Сведения о саб-агентах недоступны."
                    : "Загружаем сведения о саб-агентах…"}
                </p>
              ) : (
                <>
                  {children.length > 0 && (
                    <p className="agent-rail-hint">
                      {active
                        ? `Активных: ${childCount} · Всего: ${children.length}`
                        : `В последней задаче: ${children.length}`}
                    </p>
                  )}
                  <SubagentDetails children={children} live={Boolean(active)} />
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
