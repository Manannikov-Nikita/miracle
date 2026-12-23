import { Butterfly, Diamond, Leaf, Lightning, LockSimple, Moon, Planet } from "@phosphor-icons/react";
import type { CSSProperties } from "react";
import { chatWorkColor, chatWorkIcon, type AgentEntityWork } from "../../shared/agent-work";

const emblems = [Lightning, Planet, Leaf, Diamond, Moon, Butterfly];

export function AgentEmblem({ chatId, size = 14 }: { chatId: string; size?: number }) {
  const Icon = emblems[chatWorkIcon(chatId)];
  return (
    <Icon
      className="agent-emblem"
      size={size}
      weight="fill"
      style={{ color: chatWorkColor(chatId) }}
      aria-hidden="true"
    />
  );
}

export function workStyle(work?: AgentEntityWork) {
  return work ? { "--agent-work-color": chatWorkColor(work.chatId) } as CSSProperties : undefined;
}

export function workTitle(work?: AgentEntityWork, label = "Агент работает") {
  if (!work) return undefined;
  const title = work.chatTitle?.trim();
  const worker = work.worker?.name;
  if (!title) return worker ? `Работает ${worker}` : label;
  const { target } = work;
  const part = target.kind === "notebook-cell" ? "ячейку"
    : target.kind === "board-node" ? "блок"
    : target.kind === "board-edge" ? "связь"
    : target.kind === "board-slide" ? "слайд" : undefined;
  if (part) return `Агент «${title}»${worker ? " · " + worker : ""} редактирует ${part}.`;
  return `Файл редактирует агент «${title}»${worker ? " · " + worker : ""}. Доступно только чтение.`;
}

export function AgentWorkIndicator({
  work,
  compact = false,
  label = "Агент работает",
}: {
  work?: AgentEntityWork;
  compact?: boolean;
  label?: string;
}) {
  if (!work) return null;
  const title = workTitle(work, label);
  return (
    <span
      className={`agent-work-indicator${compact ? " compact" : ""}${work.worker ? " agent-worker" : ""}`}
      role="status"
      aria-label={title}
      title={title}
    >
      <AgentEmblem chatId={work.chatId} />
      {!compact && !work.worker && <LockSimple size={12} aria-hidden="true" />}
      <span className={compact ? "sr-only" : "agent-work-name"}>
        {work.worker?.name || work.chatTitle?.trim() || label}
      </span>
    </span>
  );
}

export function AgentFileLock({ work }: { work?: AgentEntityWork }) {
  if (!work) return null;
  return (
    <span className="agent-file-lock" title={workTitle(work)}>
      <AgentWorkIndicator compact work={work} />
    </span>
  );
}
