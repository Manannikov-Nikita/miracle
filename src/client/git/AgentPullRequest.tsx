import { useEffect, useState } from "react";
import {
  ArrowSquareOut,
  CheckCircle,
  GitBranch,
  GitPullRequest,
  Robot,
} from "@phosphor-icons/react";
import type { AgentPrPreview, AgentPrResult } from "../../shared/project-git";
import { AgentEmblem } from "../agents/AgentWorkIndicator";
import { api, json } from "../api";
import { Select } from "../components/Select";
import { ErrorBox, Spinner } from "../components/UI";
import GitDiffView from "./GitDiffView";

const endpoint = "/api/project/git/agent-pr";
const failed = (cause: unknown) =>
  cause instanceof Error ? cause.message : "Не удалось подготовить ветку.";

export default function AgentPullRequest({
  refresh,
  disabled,
  unsaved,
  onBusy,
  onDelivered,
}: {
  refresh: number;
  disabled: boolean;
  unsaved: boolean;
  onBusy: (value: boolean) => void;
  onDelivered: () => void;
}) {
  const [chatId, choose] = useState("");
  const [retry, setRetry] = useState(0);
  const [data, setData] = useState<AgentPrPreview>();
  const [path, setPath] = useState("");
  const [message, setMessage] = useState("");
  const [remoteId, setRemote] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<AgentPrResult>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setResult(undefined);
    setData(undefined);
    setRemote("");
    const url = chatId
      ? endpoint + "?chatId=" + encodeURIComponent(chatId)
      : endpoint;
    void api<AgentPrPreview>(url, { signal: controller.signal }).then(
      (value) => {
        if (controller.signal.aborted) return;
        setData(value);
        setPath(value.files[0] ?? "");
        const agent = value.agents.find((a) => a.chatId === value.chatId);
        setMessage(agent?.title ?? "");
      },
      (cause) => {
        if (!controller.signal.aborted) setError(failed(cause));
      },
    );
    return () => controller.abort();
  }, [chatId, refresh, retry]);

  const blocked =
    disabled ||
    saving ||
    !!error ||
    !data?.chatId ||
    data.busy ||
    !data.files.length ||
    !message.trim();
  async function submit() {
    if (blocked || !data) return;
    setSaving(true);
    onBusy(true);
    try {
      const delivery = await api<AgentPrResult>(endpoint, {
        method: "POST",
        body: json({
          chatId: data.chatId,
          revision: data.revision,
          message: message.trim(),
          ...(remoteId ? { remoteId } : {}),
        }),
      });
      setResult(delivery);
      onDelivered();
    } catch (cause) {
      setError(failed(cause));
    } finally {
      setSaving(false);
      onBusy(false);
    }
  }

  if (result)
    return (
      <div className="git-empty git-clean" role="status">
        <CheckCircle size={24} />
        <strong>
          {result.pushed ? "Ветка отправлена" : "Локальная ветка создана"}
        </strong>
        <code>
          {result.branch} · {result.sha.slice(0, 10)}
        </code>
        <p>Текущая ветка, файлы и индекс остались без изменений.</p>
        {result.warning && <p className="git-notice">{result.warning}</p>}
        {result.prUrl && (
          <a
            className="button primary"
            href={result.prUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            <ArrowSquareOut size={16} /> Открыть PR
          </a>
        )}
        <button
          type="button"
          className="button"
          onClick={() => setRetry((n) => n + 1)}
        >
          К изменениям
        </button>
      </div>
    );

  if (error)
    return (
      <ErrorBox
        actions={
          <button
            type="button"
            className="button"
            onClick={() => setRetry((n) => n + 1)}
          >
            Обновить
          </button>
        }
      >
        <span>{error}</span>
      </ErrorBox>
    );
  if (!data)
    return (
      <div className="git-empty" role="status">
        <Spinner /> Проверяем файлы…
      </div>
    );
  if (!data.agents.length)
    return (
      <div className="git-empty" role="status">
        <Robot size={24} />
        <strong>Нет изменений агентов</strong>
        <p>Здесь появятся файлы, которые агенты изменили в этом репозитории.</p>
      </div>
    );
  return (
    <div className="git-agent-pr">
      <div className="git-pr-pickers">
        <label>
          Чат агента
          <Select
            aria-label="Чат агента"
            disabled={saving}
            value={data.chatId}
            onValueChange={choose}
            options={data.agents.map(({ chatId: id, title }) => {
              const duplicate = data.agents.some((a) => a.chatId !== id && a.title === title);
              const label = duplicate ? title + " · " + id.slice(0, 6) : title;
              return {
                value: id,
                label,
                content: (
                  <span className="git-pr-agent" title={label}>
                    <AgentEmblem size={16} chatId={id} />
                    <span>{label}</span>
                  </span>
                ),
              };
            })}
          />
        </label>
        <label>
          Назначение
          <Select
            aria-label="Назначение"
            disabled={saving}
            value={remoteId}
            onValueChange={setRemote}
            options={[
              { value: "", label: "Только локальная ветка" },
              ...data.remotes.map((r) => ({
                value: r.id,
                label: r.name + " · " + r.label,
              })),
            ]}
          />
        </label>
      </div>
      {data.busy && (
        <p className="git-notice">
          Агент ещё работает. После завершения хода обновите список.
        </p>
      )}
      {unsaved && (
        <p className="git-notice">
          Сохраните файлы редактора перед подготовкой PR.
        </p>
      )}
      {!!data.locked && (
        <p className="git-notice">
          Пропущено занятых файлов — {data.locked}. Чтобы включить их, обновите
          список после завершения работы других агентов.
        </p>
      )}
      {!!data.excluded && (
        <p className="git-notice">
          Исключено файлов — {data.excluded}. Проверьте авторство правок,
          индекс, тип и содержимое файлов.
        </p>
      )}
      {!data.files.length ? (
        <div className="git-empty">
          Нет файлов, которые можно включить в PR этого чата.
        </div>
      ) : (
        <>
          <div className="git-pr-summary">
            <GitBranch size={16} />{" "}
            <code>
              {data.base} · {data.head.slice(0, 7)} → {data.branch}
            </code>
            <span>Файлов в коммите — {data.files.length}</span>
          </div>
          <div className="git-change-browser">
            <ul className="git-file-list" aria-label="Файлы агента">
              {data.files.map((file) => (
                <li key={file} className={file === path ? "active" : ""}>
                  <button
                    type="button"
                    title={file}
                    aria-pressed={file === path}
                    onClick={() => setPath(file)}
                  >
                    <span className="git-file-name">{file}</span>
                  </button>
                </li>
              ))}
            </ul>
            <GitDiffView path={path} revision={data.revision} open />
          </div>
          <form
            className="git-commit"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label>
              Сообщение коммита
              <textarea
                rows={2}
                maxLength={10000}
                disabled={saving}
                aria-label="Сообщение коммита"
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
            </label>
            <div className="git-commit-footer">
              <p>
                {remoteId
                  ? "Отправится только новая ветка с указанными файлами. PR открывается отдельно."
                  : "В новую ветку войдут только указанные файлы. Все правки в рабочей папке сохранятся."}
              </p>
              <button
                type="submit"
                className="button primary"
                disabled={blocked}
              >
                {saving ? <Spinner /> : <GitPullRequest size={17} />}
                {remoteId
                  ? "Создать и отправить ветку"
                  : "Создать локальную ветку"}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
