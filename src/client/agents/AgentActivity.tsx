/*
 * Agent Activity presentation adapted from Pasta UI.
 * Source: https://github.com/syeddhasnainn/pastaui/blob/1f6de38bf4dc82cf17bb662361b3c03bebbfc4d4/src/components/ai/agent-activity.tsx
 * Copyright (c) 2026 Pasta UI
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { useEffect, useId, useState } from "react";
import {
  ArrowUpRight,
  CaretRight,
  Check,
  CircleNotch,
  FileText,
  Globe,
  ListChecks,
  MagnifyingGlass,
  NotePencil,
  Pause,
  Robot,
  TerminalWindow,
  WarningCircle,
  Wrench,
} from "@phosphor-icons/react";
import type { AgentMessage, AgentTurn } from "../../shared/agents";
import { agentObjectLinkSchema, type AgentObjectLink } from "../../shared/agent-object-link";
import { api } from "../api";
import {
  activityCount,
  activityItems,
  type AgentActivityItem,
} from "./agent-transcript";
import {
  activityDescription,
  activityGroups,
  activityHeading,
  activityInput,
  activityPlan,
  activityResultPreview,
  activityTarget,
  activityUrl,
  type AgentPlanStep,
} from "./agent-activity-model";
import { openAgentObjectLink } from "./AgentWindowBridge";
import { PlanSteps } from "./AgentPlan";
import AgentSqlPreview from "./AgentSqlPreview";
import { waitingForAnswer } from "./AgentQuestion";
import "./agent-activity-timeline.css";

const itemStateLabel = {
  running: "Выполняется",
  completed: "Завершено",
  failed: "Ошибка",
  cancelled: "Остановлено",
  unknown: "Результат неизвестен",
};
const categoryIcons = {
  read: FileText,
  search: MagnifyingGlass,
  edit: NotePencil,
  command: TerminalWindow,
  web: Globe,
  tool: Wrench,
  plan: ListChecks,
  subagent: Robot,
};

const seconds = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
function duration(value?: number) {
  if (value === undefined || !Number.isFinite(value) || value < 0) return;
  return value < 1000
    ? "<1 с"
    : seconds.format(value / 1000) + " с";
}
function ObjectSource({ target, label }: { target: AgentObjectLink; label: string }) {
  const [error, setError] = useState("");
  return (
    <>
      <button type="button" className="agent-activity-link" role="link" onClick={async () => {
        setError("");
        try {
          await openAgentObjectLink(target);
        } catch (reason) {
          if (reason instanceof Error && reason.name === "AbortError") return;
          setError(reason instanceof Error ? reason.message : "Не удалось открыть объект.");
        }
      }}>
        {label}<ArrowUpRight size={12} aria-hidden="true" />
      </button>
      {error && <span role="status" className="agent-object-link-error">{error}</span>}
    </>
  );
}

function ActivitySources({ item }: { item: AgentActivityItem }) {
  if (!item.resources.length) return null;
  return (
    <ul className="agent-activity-sources" aria-label="Связанные объекты">
      {item.resources.map(source => {
        const href = activityUrl(source.href);
        const target = !source.href && activityTarget(item, source);
        return (
          <li key={source.id}>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer">
                <Globe size={12} aria-hidden="true" />{source.label}
              </a>
            ) : target ? <ObjectSource target={target} label={source.label} /> : <span>{source.label}</span>}
          </li>
        );
      })}
    </ul>
  );
}

function rawEvents(item: AgentActivityItem) {
  const text = JSON.stringify(
    item.events.map(({ content, details, createdAt }) => ({ content, details, createdAt })),
    (key, value) => {
      if (/^(reasoning|thinking|redacted_thinking|encrypted_content)$/i.test(key) ||
          ["reasoning", "thinking", "redacted_thinking"].includes(value?.type)) return;
      if (typeof value === "string" && value.length > 16000) return value.slice(0, 16000) + "…";
      return value;
    }, 2,
  );
  return text.length > 32000 ? text.slice(0, 32000) + "…" : text;
}

const operationLabels = new Map([
  ["add_node", "Добавление блока"], ["update_node", "Изменение блока"], ["remove_node", "Удаление блока"],
  ["add_edge", "Добавление связи"], ["update_edge", "Изменение связи"], ["remove_edge", "Удаление связи"],
  ["add_slide", "Добавление слайда"], ["update_slide", "Изменение слайда"], ["remove_slide", "Удаление слайда"],
  ["reorder_slides", "Изменение порядка слайдов"],
]);

function ActivityDetails({ item, id }: { item: AgentActivityItem; id: string }) {
  const [showRaw, setShowRaw] = useState(false);
  const input = activityInput(item);
  const sql = typeof input?.sql === "string" ? input.sql : undefined;
  const result = activityResultPreview(item);
  const first = item.events[0].details;
  const changes = first?.source === "miracle" && first.tool === "board_patch" && Array.isArray(input?.operations)
    ? input.operations : [];
  let plan: AgentPlanStep[] | undefined;
  if (item.kind === "plan") {
    for (const event of item.events) plan = activityPlan(event) ?? plan;
  }
  const rich = sql || result || changes.length || plan?.length;
  return (
    <div className="agent-activity-details" id={id}>
      {!!plan?.length && <PlanSteps steps={plan} />}
      {sql && <AgentSqlPreview sql={sql} />}
      {result && (
        <div className="agent-activity-result">
          <table>
            <caption>Фрагмент результата</caption>
            <thead><tr>{result.headings.map((label, i) => <th key={i} scope="col">{label}</th>)}</tr></thead>
            <tbody>{result.rows.map((row, i) => (
              <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {!!changes.length && (
        <ul className="agent-activity-changes">
          {changes.map((op, index) => {
            const name = operationLabels.get(op?.type);
            if (!name) return null;
            const key = op.node?.id ?? op.edge?.id ?? op.slide?.id ?? op.id;
            const label = op.node?.data?.title ?? op.edge?.label ?? op.slide?.title ?? op.patch?.data?.title ?? key;
            const field = op.type.endsWith("_node") ? "nodeId" : op.type.endsWith("_slide") ? "slideId" : "edgeId";
            const target = typeof key === "string" && item.state === "completed" &&
              !op.type.startsWith("remove_") && agentObjectLinkSchema.safeParse({
                kind: field === "slideId" ? "presentation" : "board", id: input?.id, [field]: key,
              }).data;
            return (
              <li key={index}>{name}{" "}
                {typeof label === "string" && (target ? <ObjectSource target={target} label={label} /> : label)}
              </li>
            );
          })}
        </ul>
      )}
      {rich ? (
        <button type="button" className="agent-activity-details-trigger" aria-expanded={showRaw}
          onClick={() => setShowRaw(value => !value)}>
          Технические данные <CaretRight size={12} aria-hidden="true" />
        </button>
      ) : null}
      {(!rich || showRaw) && (
        <pre className="agent-activity-raw agent-activity-step-raw">{rawEvents(item)}</pre>
      )}
    </div>
  );
}

function ActivityStep({ items }: { items: AgentActivityItem[] }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const item = items[0];
  const grouped = items.length > 1;
  const Icon = categoryIcons[item.kind] || Wrench;
  const elapsed = duration(items.reduce((sum, step) => sum + (step.durationMs ?? NaN), 0));
  const title = activityHeading(items);
  const description = !grouped && activityDescription(item);
  return (
    <li className="agent-activity-step" data-state={item.state} data-group={grouped || undefined}>
      <span className="agent-activity-step-icon" aria-hidden="true">
        <Icon size={16} />
      </span>
      <div className="agent-activity-step-content">
        <div className="agent-activity-step-heading">
          <button
            type="button"
            className="agent-activity-details-trigger"
            aria-expanded={expanded}
            aria-controls={id}
            aria-label={"Подробности: " + title}
            onClick={() => setExpanded((value) => !value)}
          >
            <span>{title}</span>
            <CaretRight size={12} aria-hidden="true" />
          </button>
          {item.state !== "completed" && (
            <small className="agent-activity-step-state">{itemStateLabel[item.state]}</small>
          )}
          {elapsed && (
            <span className="agent-activity-step-duration">{elapsed}</span>
          )}
        </div>
        {description && (
          <p className="agent-activity-step-description">{description}</p>
        )}
        {item.state === "completed" && (
          <small className="sr-only agent-activity-step-state">{itemStateLabel[item.state]}</small>
        )}
        {!grouped && <ActivitySources item={item} />}
        {expanded && (grouped ? (
          <ol className="agent-activity-substeps" id={id} aria-label={title}>
            {items.map(call => <ActivityStep key={call.id} items={[call]} />)}
          </ol>
        ) : <ActivityDetails item={item} id={id} />)}
      </div>
    </li>
  );
}
export default function AgentActivity({
  messages,
  turn,
}: {
  messages: AgentMessage[];
  turn?: AgentTurn;
}) {
  const running = turn?.status === "running",
    waiting = turn?.status === "waiting";
  const active = running || waiting;
  const key = turn
    ? turn.chatId + ":" + turn.id
    : messages[0]?.turnId || "history";
  const [disclosure, setDisclosure] = useState({
    key,
    open: false,
    failuresOnly: false,
  });
  const open = disclosure.key === key && disclosure.open;
  const [detail, setDetail] = useState<{ key: string; messages?: AgentMessage[]; error?: string }>();
  const summary = turn?.activitySummary;
  const loaded = detail?.key === key ? detail : undefined;
  const path = open && summary && turn && !loaded?.messages
    ? `/api/chats/${turn.chatId}/turns/${turn.id}/actions`
    : undefined;
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api<AgentMessage[]>(path, { signal }).then(
      messages => { if (!signal.aborted) setDetail({ key, messages }); },
      error => { if (!signal.aborted) setDetail({ key, error: error.message }); },
    );
    return () => controller.abort();
  }, [path, key]);
  const items = summary && !open ? [] : activityItems(summary ? loaded?.messages ?? [] : messages, turn);
  const count = summary?.count ?? items.length;
  const id = useId();
  useEffect(() => {
    setDisclosure((current) =>
      current.key === key ? current : { key, open: false, failuresOnly: false },
    );
  }, [key]);
  const failures = items.filter((item) => item.state === "failed");
  const hasFailedAction = summary?.hasFailures ?? failures.length > 0;
  const canFilter = hasFailedAction && failures.length < items.length;
  const failuresOnly = canFilter && disclosure.failuresOnly;
  const failed = turn?.status === "failed" || (!turn && hasFailedAction);
  const cancelled =
    turn?.status === "cancelled" || turn?.status === "interrupted";
  const label = waiting
    ? waitingForAnswer(messages, turn)
      ? "Нужен ответ"
      : "Нужно разрешение"
    : failed
      ? "Ошибка"
      : cancelled
        ? "Остановлено"
        : running
          ? items.length
            ? "Работает"
            : "Думает"
          : hasFailedAction
            ? "Готово с замечаниями"
            : "Готово";
  const status = waiting
    ? "waiting"
    : failed
      ? "failed"
      : cancelled
        ? "cancelled"
        : running
          ? "running"
          : "completed";
  const Icon = failed
    ? WarningCircle
    : cancelled || waiting
      ? Pause
      : running
        ? CircleNotch
        : Check;
  const expanded = open && count > 0;
  const groups = activityGroups(failuresOnly ? failures : items);
  let current;
  if (active) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].state === "running" && items[i].kind !== "plan") {
        current = items[i];
        break;
      }
    }
  }
  const recent = groups.at(-1);
  const focus = !expanded && !waiting && !cancelled && !failed &&
    (current?.label || (recent?.[0].state === "completed" && activityHeading(recent)));
  return (
    <div className="agent-activity-summary agent-activity-timeline-summary">
      <button
        className="agent-activity-trigger"
        type="button"
        disabled={!count}
        aria-expanded={expanded}
        aria-controls={id}
        aria-label={
          count
            ? ["Действия агента", label, focus, activityCount(count)].filter(Boolean).join(" · ")
            : label
        }
        onClick={() => {
          if (loaded?.error) setDetail(undefined);
          setDisclosure({ key, open: !open, failuresOnly: false });
        }}
      >
        <Icon
          className="agent-activity-icon"
          data-state={status}
          size={14}
          aria-hidden="true"
        />
        <span className="agent-activity-label">{label}</span>
        {focus && <span className="agent-activity-focus">{focus}</span>}
        {count > 0 && (
          <>
            <span className="agent-activity-count">
              {activityCount(count)}
            </span>
            <CaretRight
              className="agent-activity-disclosure-caret"
              size={12}
              aria-hidden="true"
            />
          </>
        )}
      </button>
      {expanded && canFilter && (
        <button
          type="button"
          className="agent-activity-filter"
          aria-pressed={failuresOnly}
          onClick={() =>
            setDisclosure({ key, open, failuresOnly: !failuresOnly })
          }
        >
          Только ошибки · {failures.length}
        </button>
      )}
      {expanded && (
        <ol
          className="agent-activity-timeline"
          id={id}
          aria-label="Действия агента"
        >
          {summary && !loaded?.messages && <li>{loaded?.error || "Загружаем действия…"}</li>}
          {groups.map((group) => (
            <ActivityStep key={group[0].id} items={group} />
          ))}
          {active && (waiting || !current) && !failuresOnly && (
            <li className="agent-activity-current" data-state={status}>
              <Icon
                className="agent-activity-current-icon"
                size={16}
                aria-hidden="true"
              />
              <span>{waiting ? label : "Агент работает"}</span>
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
