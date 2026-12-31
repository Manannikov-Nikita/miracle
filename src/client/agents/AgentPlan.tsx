import { useId, useLayoutEffect, useRef, useState } from "react";
import { CaretRight, CheckSquare, ListChecks, MinusSquare, Square } from "@phosphor-icons/react";
import type { AgentMessage, AgentTurn } from "../../shared/agents";
import { activityPlan, type AgentPlanStep } from "./agent-activity-model";
import "./agent-plan.css";

type Props = { messages: readonly AgentMessage[]; turn?: AgentTurn | null };

// Claude sends a separate tool result after TodoWrite. Skip a rejected update
// without treating its result text as a new snapshot.
function latestPlan(messages: readonly AgentMessage[], turn: AgentTurn) {
  const rejected = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.role !== "action" || message.turnId !== turn.id || message.chatId !== turn.chatId) continue;
    const details = message.details;
    if (!details || details.worker || details.subagent || details.nativeReader || details.nativeReaderId) continue;
    if ((details.tool || details.name || message.content) === "TodoWrite" && details.id) {
      const id = `${details.activityScope ?? ""}:${details.id}`;
      if (details.isError || details.is_error || details.status === "failed" || details.status === "cancelled")
        rejected.add(id);
      if (rejected.has(id)) continue;
    }
    const steps = activityPlan(message);
    if (steps) return steps;
  }
}

const icons = { pending: Square, running: MinusSquare, completed: CheckSquare };
const labels = { pending: "Ожидает", running: "В работе", completed: "Готово" };

export function PlanSteps({ steps }: { steps: AgentPlanStep[] }) {
  const list = useRef<HTMLOListElement>(null);
  const current = steps.findIndex(step => step.status === "running");
  useLayoutEffect(() => {
    const element = list.current;
    const step = element?.children[current] as HTMLElement | undefined;
    if (!element || !step) return;
    // Scroll this list alone, leaving both chat history and composer in place.
    const bottom = step.offsetTop + step.offsetHeight;
    if (step.offsetTop < element.scrollTop || bottom > element.scrollTop + element.clientHeight)
      element.scrollTop = Math.min(step.offsetTop, Math.max(0, bottom - element.clientHeight));
  }, [current, steps[current]?.label, steps.length]);
  return (
    <ol className="agent-plan-steps" ref={list} aria-label="Шаги плана">
      {steps.map(({ label, status }, index) => {
        const Icon = icons[status];
        return (
          <li key={index} data-state={status} aria-current={status === "running" ? "step" : undefined}>
            <span role="checkbox" aria-readonly="true" aria-label={labels[status]}
              aria-checked={status === "running" ? "mixed" : status === "completed"}>
              <Icon size={16} weight={status === "pending" ? "regular" : "fill"} aria-hidden="true" />
            </span>
            <span>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

function LivePlan({ steps }: { steps: AgentPlanStep[] }) {
  const [open, setOpen] = useState(true);
  const id = useId();
  const count = steps.filter(step => step.status === "completed").length;
  const current = steps.find(step => step.status === "running");
  return (
    <section className="agent-plan" aria-label="План работы">
      <button type="button" className="agent-plan-toggle" aria-expanded={open} aria-controls={id}
        onClick={() => setOpen(value => !value)}>
        <ListChecks size={16} aria-hidden="true" />
        <span>План</span>
        <span className="agent-plan-count" aria-live="polite">{count} из {steps.length}</span>
        {!open && current && <span className="agent-plan-current">{current.label}</span>}
        <CaretRight size={13} aria-hidden="true" />
      </button>
      <div id={id} hidden={!open}>{open && <PlanSteps steps={steps} />}</div>
    </section>
  );
}

export default function AgentPlan({ messages, turn }: Props) {
  if (!turn || (turn.status !== "running" && turn.status !== "waiting")) return null;
  const steps = latestPlan(messages, turn);
  return steps?.length ? <LivePlan key={turn.chatId + ":" + turn.id} steps={steps} /> : null;
}
