import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowClockwise, FolderOpen } from "@phosphor-icons/react";
import type { ClaudeProjectTrust } from "../../shared/agents";
import { api } from "../api";

export function useClaudeProject(enabled: boolean) {
  const [review, setReview] = useState<ClaudeProjectTrust>();
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async (settingsChanged = false) => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setReview(undefined);
    setError("");
    if (settingsChanged) setChanged(true);
    try {
      const project = await api<ClaudeProjectTrust>(
        "/api/agent-profiles/claude-project",
        { signal },
      );
      if (signal.aborted) return false;
      setReview(project);
      if (project.error || !project.revision) {
        setError(project.error || "Не удалось проверить настройки проекта.");
        return false;
      }
      return project.trusted;
    } catch {
      if (!signal.aborted) setError("Не удалось загрузить настройки проекта.");
      return false;
    }
  }, []);
  useEffect(() => {
    if (enabled) void refresh();
    else {
      setReview(undefined);
      setError("");
      setChanged(false);
    }
    return () => request.current?.abort();
  }, [enabled, refresh]);
  return {
    review,
    error,
    changed,
    blocked: enabled && (!review || !!error),
    refresh,
    confirm: async () => {
      // Reading linked settings after consent can change the revision and hook list.
      if (review?.links?.length) {
        const trusted = await refresh();
        setChanged(!trusted);
        return trusted;
      }
      setChanged(false);
      if (review) setReview({ ...review, trusted: true });
      return true;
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
    <section
      ref={section}
      className="agent-project-access"
      aria-label="Доверие к проекту"
    >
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
      {!!review?.links?.length && (
        <ul className="agent-project-links" aria-label="Символические ссылки">
          {review.links.map(({ path, target }) => (
            <li key={path}>
              <code>{path}</code> → <code>{target}</code>
            </li>
          ))}
        </ul>
      )}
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
              Настройки проекта изменились. Проверьте их и подтвердите доверие
              ещё раз.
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
              : review.links?.length
                ? "Подтверждая доверие, вы разрешаете Miracle читать файлы по ссылкам даже за пределами проекта, а Claude — применять настройки этой папки. Хуки могут выполнять команды."
                : "Подтверждая доверие, вы разрешаете Claude применять настройки этой папки."}{" "}
            Если настройки или хуки изменятся, Miracle снова попросит
            подтверждение.
          </p>
        </>
      )}
    </section>
  );
}
