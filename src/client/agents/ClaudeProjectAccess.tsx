import { useEffect, useRef, useState } from "react";
import { ArrowClockwise, FolderOpen } from "@phosphor-icons/react";
import type { ClaudeProjectTrust } from "../../shared/agents";
import { api } from "../api";

export function useClaudeProject(enabled: boolean) {
  const [review, setReview] = useState<ClaudeProjectTrust>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [changed, setChanged] = useState(false);
  useEffect(() => {
    setReview(undefined);
    setError("");
    if (!enabled) {
      setChanged(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    api<ClaudeProjectTrust>("/api/agent-profiles/claude-project", { signal })
      .then((project) => {
        if (signal.aborted) return;
        setReview(project);
        if (project.error || !project.revision)
          setError(project.error || "Не удалось проверить настройки проекта.");
      })
      .catch(() => {
        if (!signal.aborted)
          setError("Не удалось загрузить настройки проекта.");
      });
    return () => controller.abort();
  }, [enabled, attempt]);
  return {
    review,
    error,
    changed,
    blocked: enabled && (!review || !!error),
    refresh: (settingsChanged = false) => {
      if (settingsChanged) setChanged(true);
      setReview(undefined);
      setAttempt((value) => value + 1);
    },
    confirm: () => {
      setChanged(false);
      if (review) setReview({ ...review, trusted: true });
    },
  };
}

export function ClaudeProjectAccess({
  review,
  error,
  changed,
  refresh,
}: ReturnType<typeof useClaudeProject>) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (changed && (review || error))
      section.current?.scrollIntoView?.({ block: "nearest" });
  }, [changed, review, error]);
  return (
    <section ref={section} className="agent-project-access" aria-label="Доверие к проекту">
      <div className="agent-launch-row">
        <FolderOpen size={16} aria-hidden="true" />
        <strong>Настройки проекта Claude</strong>
        {error && (
          <button
            type="button"
            className="agent-launch-action"
            onClick={() => refresh()}
          >
            <ArrowClockwise size={14} /> Обновить
          </button>
        )}
      </div>
      {review && <code>{review.root}</code>}
      {error ? (
        <p className="agent-hint" role="alert">
          {error}
        </p>
      ) : !review ? (
        <p className="agent-hint" role="status">
          Проверяем настройки проекта…
        </p>
      ) : (
        <>
          {changed && !review.trusted && (
            <p className="agent-hint" role="alert">
              Настройки проекта изменились. Проверьте их и подтвердите доверие ещё раз.
            </p>
          )}
          {review.files.length > 0 && (
            <ul>
              {review.files.map(({ path, hooks }) => (
                <li key={path}>
                  <code>{path}</code>
                  {hooks.length > 0 && <span> · {hooks.join(", ")}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="agent-hint">
            {review.trusted
              ? "Вы разрешили Claude применять настройки этой папки."
              : "Подтверждая доверие, вы разрешаете Claude применять настройки этой папки."}{" "}
            Если настройки или хуки изменятся, Miracle снова попросит подтверждение.
          </p>
        </>
      )}
    </section>
  );
}
