import { useEffect, useRef, useState } from "react";
import { ArrowRight, Crosshair, Stop } from "@phosphor-icons/react";
import type { AgentMessage } from "../../shared/agents";
import type { WalkthroughAction } from "../../shared/agent-walkthrough";
import { agentBrowserViewId, requestAgentFocus } from "./AgentWindowBridge";
import type { AgentChatState } from "./useAgentChat";
import "./agent-interactions.css";

export default function AgentWalkthrough({
  message,
  state,
}: {
  message: AgentMessage;
  state: AgentChatState;
}) {
  const walkthrough = message.details!.walkthrough!;
  const { index, status, steps, viewId } = walkthrough;
  const step = steps[index];
  const active = status === "active";
  const owner = viewId === agentBrowserViewId;
  const [attempt, setAttempt] = useState(0);
  const [shown, setShown] = useState<{ key: string; error?: string }>();
  const stepKey = `${walkthrough.revision}:${attempt}`;
  const focusError = shown?.key === stepKey ? shown.error : undefined;
  const [actionError, setActionError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const busy = useRef(false);
  const { windowId, slideId, nodeId, edgeId, cellId } = step.target;

  useEffect(() => {
    setActionError("");
    if (!active || !owner) return;
    let disposed = false;
    void requestAgentFocus({ windowId, slideId, nodeId, edgeId, cellId }).then(
      () => {
        if (!disposed) setShown({ key: stepKey });
      },
      (failure: Error) => {
        if (!disposed) setShown({ key: stepKey, error: failure.message });
      },
    );
    return () => {
      disposed = true;
      void requestAgentFocus(null).catch(() => {});
    };
  }, [active, owner, windowId, slideId, nodeId, edgeId, cellId, stepKey]);

  async function submit(action: WalkthroughAction) {
    if (busy.current) return;
    busy.current = true;
    setSubmitting(true);
    setActionError("");
    try {
      await state.interactWalkthrough(message, action, agentBrowserViewId);
    } catch (error) {
      setActionError((error as Error).message);
    } finally {
      busy.current = false;
      setSubmitting(false);
    }
  }
  const history = active ? steps.slice(0, index) : steps.slice(0, index + 1);
  return (
    <article
      className={`agent-message agent-question agent-walkthrough ${active ? "pending" : "resolved"}`}
    >
      <div className="agent-question-heading">
        <Crosshair size={16} aria-hidden="true" />
        {active
          ? `Шаг ${index + 1} из ${steps.length}`
          : status === "completed"
            ? "Показ завершён"
            : "Показ остановлен"}
      </div>
      {history.length > 0 && (
        <details className="agent-walkthrough-history">
          <summary>{active ? "Предыдущие шаги" : "Пройденные шаги"}</summary>
          <ol>
            {history.map((item, i) => (
              <li key={i}>{item.text}</li>
            ))}
          </ol>
        </details>
      )}
      {active && (
        <>
          <p className="agent-walkthrough-text">{step.text}</p>
          {focusError && (
            <p role="status" className="agent-question-error">
              {focusError}
            </p>
          )}
          <div className="agent-walkthrough-actions">
            {owner ? (
              <>
                <button
                  type="button"
                  className="agent-question-submit"
                  disabled={submitting || shown?.key !== stepKey}
                  onClick={(event) => {
                    if (event.detail < 2) void submit("next");
                  }}
                >
                  {index + 1 === steps.length ? "Завершить" : "Дальше"}{" "}
                  <ArrowRight size={14} aria-hidden="true" />
                </button>
                {focusError && (
                  <button
                    type="button"
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    Показать снова
                  </button>
                )}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submit("stop")}
                >
                  <Stop size={13} aria-hidden="true" /> Остановить
                </button>
              </>
            ) : (
              <button
                type="button"
                className="agent-question-submit"
                disabled={submitting}
                onClick={() => void submit("resume")}
              >
                Показать в этом окне
              </button>
            )}
          </div>
        </>
      )}
      {actionError && (
        <p className="agent-question-error" role="alert">
          {actionError}
        </p>
      )}
    </article>
  );
}
