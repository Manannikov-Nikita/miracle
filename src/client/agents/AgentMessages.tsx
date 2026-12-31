import CommentChips from "../comments/CommentChips";
import { agentCommentsSchema } from "../../shared/agent-comments";
import { useId, useState } from "react";
import MessageContent from "./AgentMessageContent";
import AgentWidget from "./AgentWidget";
import { CaretRight, ShieldCheck } from "@phosphor-icons/react";
import type { AgentMessage, AgentNotebookReference } from "../../shared/agents";
import type { AgentChatState } from "./useAgentChat";
import AgentActivity from "./AgentActivity";
import AgentHelpers from "./AgentHelpers";
import { splitAgentQuote, type AgentQuote } from "./agent-quote";
import { AgentRunUsage } from "./AgentRunUsage";
import { transcriptTurns } from "./agent-transcript";
import { AgentContextChips } from "./AgentFileMentions";
import AgentMessageImages from "./AgentMessageImages";
import AgentQuestion, { isPendingQuestion } from "./AgentQuestion";
import AgentWalkthrough from "./AgentWalkthrough";

function MessageReferences({ context }: { context: unknown }) {
  if (!context || typeof context !== "object") return null;
  const value = context as Record<string, unknown>;
  const target = value.jupyterNotebook;
  const notebookPath =
    target &&
    typeof target === "object" &&
    "path" in target &&
    typeof target.path === "string"
      ? target.path
      : undefined;
  const cell = target && typeof target === "object" && "cell" in target ? target.cell : undefined;
  const notebookCell = cell && typeof cell === "object" && "id" in cell && typeof cell.id === "string" &&
    "index" in cell && typeof cell.index === "number" && Number.isSafeInteger(cell.index) && cell.index >= 0
    ? { id: cell.id, index: cell.index } : undefined;
  const notebooks = Array.isArray(value.jupyterNotebooks) ? value.jupyterNotebooks.filter(
    (ref): ref is AgentNotebookReference => ref && typeof ref.connectionId === "string" && typeof ref.path === "string",
  ) : [];
  const pinnedActive = notebooks.some((ref) => ref.path === notebookPath && target && typeof target === "object" &&
    "connectionId" in target && ref.connectionId === target.connectionId);
  const filePaths = Array.isArray(value.filePaths)
    ? value.filePaths.filter((path): path is string => typeof path === "string")
    : [];
  const boardNodes = Array.isArray(value.boardNodes)
    ? value.boardNodes.filter((node): node is { id: string; title: string } =>
        Boolean(
          node &&
          typeof node === "object" &&
          typeof node.id === "string" &&
          typeof node.title === "string",
        ),
      )
    : [];
  const boardEdges = Array.isArray(value.boardEdges)
    ? value.boardEdges.filter((edge): edge is { id: string; label: string } =>
        Boolean(
          edge &&
          typeof edge === "object" &&
          typeof edge.id === "string" &&
          typeof edge.label === "string",
        ),
      )
    : [];
  const editorTarget =
    typeof value.editorDocumentId === "string" &&
    typeof value.editorDocumentName === "string"
      ? { id: value.editorDocumentId, name: value.editorDocumentName }
      : undefined;
  const comments = Array.isArray(value.comments) && agentCommentsSchema.safeParse(value.comments);
  return (<>
    {comments && comments.success && <CommentChips notes={comments.data} />}
    <AgentContextChips
      notebookPath={pinnedActive ? undefined : notebookPath}
      notebooks={notebooks}
      notebookCell={notebookCell}
      filePaths={filePaths}
      boardNodes={boardNodes}
      boardEdges={boardEdges}
      editorTarget={editorTarget}
    />
  </>);
}

function SteerReceipt({ value }: { value: unknown }) {
  if (!value) return null;
  const receipt =
    typeof value === "object" ? (value as Record<string, unknown>) : {};
  return (
    <span className="agent-steer-label">
      {receipt.status === "sending"
        ? "Передаём уточнение…"
        : receipt.status === "failed"
          ? "Доставка не подтверждена"
          : "Уточнение по ходу работы"}
      {receipt.status === "failed" && typeof receipt.error === "string" && (
        <span className="agent-steer-error">{receipt.error}</span>
      )}
    </span>
  );
}

function approvalInfo(message: AgentMessage, state: AgentChatState) {
  const approvalId =
    typeof message.details?.approvalId === "string"
      ? message.details.approvalId
      : "";
  const decision =
    state.resolvedApprovals.get(approvalId) || message.details?.decision;
  const pending =
    Boolean(approvalId) &&
    state.active?.id === message.turnId &&
    state.active?.status === "waiting" &&
    !decision &&
    !message.details?.resolved;
  const label =
    decision === "allow"
      ? message.details?.automatic === true
        ? "Разрешено автоматически"
        : "Разрешено"
      : decision === "deny"
        ? "Отклонено"
        : pending
          ? "Нужно разрешение"
          : "Запрос закрыт";
  return { approvalId, decision, pending, label };
}

function Approval({
  message,
  state,
}: {
  message: AgentMessage;
  state: AgentChatState;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const { approvalId, pending, label } = approvalInfo(message, state);
  const worker = message.details?.worker;
  const workerName =
    worker && typeof worker === "object" && "name" in worker && typeof worker.name === "string"
      ? worker.name.trim()
      : "";
  const { command, reason, cwd, tool, input } = message.details ?? {};
  const bash = tool === "Bash" && input && typeof input === "object" ? input : undefined;
  const script = command ?? (bash && "command" in bash ? bash.command : undefined);
  const explanation = reason ?? (bash && "description" in bash ? bash.description : undefined);
  const hasCommand = typeof script === "string" && script.length > 0;
  const actions = pending && (
    <div className="agent-approval-actions">
      <button type="button" disabled={state.interactionBusy}
        onClick={() => void state.approve(approvalId, "allow").catch(() => {})}>
        {hasCommand ? "Разрешить один раз" : "Разрешить"}
      </button>
      <button type="button" disabled={state.interactionBusy}
        onClick={() => void state.approve(approvalId, "deny").catch(() => {})}>
        Отклонить
      </button>
    </div>
  );
  if (pending && hasCommand) {
    return (
      <article className="agent-message approval pending agent-shell-approval">
        <div className="agent-approval-row">
          <ShieldCheck size={16} aria-hidden />
          <strong>Выполнить команду?</strong>
          {workerName && <span className="agent-approval-worker">
            Помощник «<bdi>{workerName}</bdi>»
          </span>}
        </div>
        {typeof explanation === "string" && explanation !== script && <div>{explanation}</div>}
        <pre className="agent-command-preview" dir="ltr">{script}</pre>
        {typeof cwd === "string" && cwd && <div>Папка запуска · <bdi>{cwd}</bdi></div>}
        {actions}
      </article>
    );
  }
  return (
    <article
      className={`agent-message approval ${pending ? "pending" : "resolved"}`}
    >
      <div className="agent-approval-row">
        <button
          type="button"
          className={`agent-approval-trigger${workerName ? " with-worker" : ""}`}
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={() => setExpanded((value) => !value)}
        >
          <ShieldCheck size={14} />
          <span className="agent-approval-label">{label}</span>
          <span className="agent-approval-preview">{message.content}</span>
          <CaretRight size={12} className="agent-approval-caret" />
          {workerName && (
            <span className="agent-approval-worker">
              Помощник «<bdi>{workerName}</bdi>»
            </span>
          )}
        </button>
        {actions}
      </div>
      <div id={detailsId} hidden={!expanded} className="agent-approval-content">
        {expanded && (
          <>
            <MessageContent content={message.content} />
            {message.details && (
              <details className="agent-approval-details">
                <summary>Запрашиваемое действие</summary>
                <pre>{JSON.stringify(message.details, null, 2)}</pre>
              </details>
            )}
          </>
        )}
      </div>
    </article>
  );
}

function Approvals({
  messages,
  state,
}: {
  messages: AgentMessage[];
  state: AgentChatState;
}) {
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const resolved: AgentMessage[] = [];
  let denied = 0;
  for (const message of messages) {
    const info = approvalInfo(message, state);
    if (info.pending) continue;
    resolved.push(message);
    if (info.decision === "deny") denied += 1;
  }
  if (!resolved.length) return null;
  return (
    <div className="agent-approvals">
      <button
        type="button"
        className="agent-approvals-summary"
        aria-expanded={expanded}
        aria-controls={detailsId}
        onClick={() => setExpanded((value) => !value)}
      >
        <ShieldCheck size={14} aria-hidden="true" />
        <span>Разрешения · {resolved.length}</span>
        {denied > 0 && <span>Отклонено: {denied}</span>}
        <CaretRight size={12} aria-hidden="true" />
      </button>
      <div
        id={detailsId}
        hidden={!expanded}
        className="agent-approvals-list"
      >
        {expanded &&
          resolved.map((message) => (
            <Approval key={message.id} message={message} state={state} />
          ))}
      </div>
    </div>
  );
}

function isPendingInteraction(message: AgentMessage, state: AgentChatState) {
  switch (message.role) {
    case "approval": return approvalInfo(message, state).pending;
    case "question": return isPendingQuestion(message, state.active);
    case "walkthrough": return message.details?.walkthrough?.status === "active";
    default: return false;
  }
}

export function AgentPendingInteractions({ state }: { state: AgentChatState }) {
  const conversation = state.conversation;
  if (!conversation || conversation.chat.id !== state.selected) return null;
  const pending = conversation.messages.filter(message => isPendingInteraction(message, state));
  if (!pending.length) return null;
  return (
    <section className="agent-pending-interactions" aria-label="Запросы агента">
      {pending.map(message => {
        const Card = message.role === "walkthrough" ? AgentWalkthrough
          : message.role === "question" ? AgentQuestion : Approval;
        return <Card key={message.id} message={message} state={state} />;
      })}
    </section>
  );
}

export default function AgentMessages({ state, onQuote }: {
  state: AgentChatState;
  onQuote?: (quote: AgentQuote) => void;
}) {
  const conversation = state.conversation;
  const active =
    state.active?.chatId === conversation?.chat.id ? state.active : null;
  const groups = transcriptTurns(
    conversation?.messages || [],
    conversation?.turns || [],
    active,
  );
  return (
    <>
      {groups.map((group) => {
        const visibleMessages = group.messages.filter(
          (message) => message.role !== "action" && message.role !== "approval" &&
            !isPendingInteraction(message, state),
        );
        const approvals = group.messages.filter(
          (message) => message.role === "approval",
        );
        const hasActivity =
          Boolean(group.turn) ||
          group.messages.some((message) => message.role === "action");
        return (
          <section
            className="agent-turn"
            key={group.id}
            data-turn-id={group.id}
          >
            {visibleMessages.map((message) => {
              if (message.role === "walkthrough" && message.details?.walkthrough)
                return <AgentWalkthrough key={message.id} message={message} state={state} />;
              if (message.role === "question")
                return (
                  <AgentQuestion
                    key={message.id}
                    message={message}
                    state={state}
                  />
                );
              const user = message.role === "user";
              const assistant = message.role === "assistant";
              const author = user ? "Вы" : conversation?.chat.provider === "claude" ? "Claude" : "Codex";
              const quoted = user ? splitAgentQuote(message.content) : undefined;
              const content = quoted?.content ?? message.content;
              const canQuote = (user || assistant) && conversation?.chat.id === state.selected;
              return (
                <article
                  key={message.id}
                  className={`agent-message ${message.role}`}
                  data-agent-message={message.id}
                  tabIndex={canQuote ? -1 : undefined}
                >
                  <small
                    className={
                      message.role === "system"
                        ? "agent-message-label"
                        : "sr-only"
                    }
                  >
                    {user || assistant ? author : "Уведомление"}
                  </small>
                  {user && (
                    <>
                      <SteerReceipt value={message.details?.steer} />
                      <MessageReferences
                        context={
                          message.details?.context || group.turn?.context
                        }
                      />
                      <AgentMessageImages images={message.details?.images} />
                      {quoted && (
                        <blockquote className="agent-quoted-message">
                          <strong>{quoted.author}</strong>
                          <span>{quoted.text}</span>
                        </blockquote>
                      )}
                    </>
                  )}
                  {assistant && message.details?.widget ? (
                    <AgentWidget key={message.id} widget={message.details.widget} />
                  ) : (
                    <MessageContent content={content} messageId={message.id}
                      author={author} onQuote={canQuote ? onQuote : undefined} />
                  )}
                </article>
              );
            })}
            <Approvals messages={approvals} state={state} />
            {group.turn && <AgentHelpers messages={group.messages} turn={group.turn} />}
            {hasActivity && (
              <AgentActivity messages={group.messages} turn={group.turn} />
            )}
            {group.turn?.usage && <AgentRunUsage usage={group.turn.usage} />}
          </section>
        );
      })}
    </>
  );
}
