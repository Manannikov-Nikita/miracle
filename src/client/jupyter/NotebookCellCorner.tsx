import { CircleNotch, Clock, Hourglass, TextAlignLeft, X } from "@phosphor-icons/react";
import type { AgentEntityWork } from "../../shared/agent-work";
import { AgentWorkIndicator, workTitle } from "../agents/AgentWorkIndicator";
import { IconButton } from "../components/UI";

const agentLabels = {
  preparing: "Агент готовит запуск",
  queued: "Запуск агента в очереди",
  running: "Выполняет агент",
};

export function NotebookCellCorner({
  work, running, agentRun, pending, onCancel, onFormat,
}: {
  work?: AgentEntityWork;
  running?: boolean;
  agentRun?: keyof typeof agentLabels;
  pending?: "preparing" | "queued";
  onCancel?: () => void;
  onFormat?: () => void;
}) {
  // An agent may be executing this cell while a manual run waits for it.
  const status = [
    agentRun && agentLabels[agentRun],
    running && "Выполняется ячейка",
    pending && (pending === "preparing" ? "Подготовка запуска" : "В очереди"),
  ].filter(Boolean).join(" · ");
  const title = work && status ? status + " · " + workTitle(work) : status;
  const icon = running || agentRun === "running"
    ? <CircleNotch size={16} weight="bold" className="spin" aria-hidden="true" />
    : (agentRun ?? pending) === "preparing"
      ? <Hourglass size={15} aria-hidden="true" />
      : <Clock size={16} aria-hidden="true" />;

  return (
    <div className="jupyter-cell-corner" data-tooltip={title || undefined}>
      {status ? (
        <>
          <span className="sr-only" role="status">{status}</span>
          {onCancel ? (
            <IconButton
              className="jupyter-cancel-queued"
              label={status + " · Отменить запуск"}
              title={title + " · Отменить запуск"}
              onClick={onCancel}
            >
              {icon}
              <X size={15} aria-hidden="true" />
            </IconButton>
          ) : icon}
        </>
      ) : work ? (
        <AgentWorkIndicator work={work} compact />
      ) : onFormat ? (
        <IconButton
          label="Форматировать SQL в тройных кавычках"
          data-shortcut="Mod+Alt+L"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onFormat}
        >
          <TextAlignLeft size={15} />
        </IconButton>
      ) : null}
    </div>
  );
}
