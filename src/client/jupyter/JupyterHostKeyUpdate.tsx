import { useEffect, useRef, useState } from "react";
import { Check, Copy, ShieldCheck } from "@phosphor-icons/react";
import type {
  JupyterHostKeyPreview,
  JupyterProfile,
} from "../../shared/jupyter";
import {
  api,
  isSshFingerprint,
  json,
  type ApiRequestError,
  type JupyterHostKeyAttempt,
} from "../api";
import { ErrorBox, IconButton, Modal, Spinner } from "../components/UI";
import "./jupyter-host-key.css";

type Review =
  | { step: "loading" }
  | { step: "failed"; error: unknown; stale?: boolean }
  | {
      step: "ready" | "saving";
      preview: JupyterHostKeyPreview;
      checked: boolean;
    };

function Fingerprint({
  value,
  previous = false,
}: {
  value: string;
  previous?: boolean;
}) {
  const [status, setStatus] = useState("");
  const title = previous ? "Прежний отпечаток" : "Новый отпечаток";
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("Скопировано");
    } catch {
      setStatus("Выделите отпечаток и скопируйте вручную.");
    }
  }
  return (
    <div className="jupyter-fingerprint">
      <div>
        <strong>{title}</strong>
        <span role="status">{status}</span>
        <IconButton label={`Скопировать ${title.toLowerCase()}`} onClick={copy}>
          {status === "Скопировано" ? <Check size={16} /> : <Copy size={16} />}
        </IconButton>
      </div>
      <code dir="ltr">{value}</code>
    </div>
  );
}

export default function JupyterHostKeyUpdate({
  profile,
  attempt,
  disabled,
  onUpdated,
  onReconnect,
}: {
  profile: JupyterProfile;
  attempt: JupyterHostKeyAttempt;
  disabled: boolean;
  onUpdated: () => void;
  onReconnect: () => void;
}) {
  const [review, setReview] = useState<Review>();
  const request = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const endpoint = `/api/jupyter/profiles/${encodeURIComponent(profile.id)}/host-key`;
  const { attemptId, fingerprint } = attempt;
  const adding = fingerprint === null;
  const action = adding ? "Добавить ключ" : "Обновить ключ";
  const saving = review?.step === "saving";
  useEffect(() => () => request.current?.abort(), []);

  function close() {
    if (saving) return;
    request.current?.abort();
    request.current = null;
    setReview(undefined);
  }

  async function load() {
    if (disabled || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setReview({ step: "loading" });
    try {
      const preview = await api<JupyterHostKeyPreview>(endpoint + "/preview", {
        method: "POST",
        body: json({ attemptId, fingerprint }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      const validFingerprints = adding
        ? preview.previousFingerprint === null && isSshFingerprint(preview.fingerprint)
        : preview.fingerprint === fingerprint && isSshFingerprint(preview.previousFingerprint);
      if (
        !validFingerprints ||
        typeof preview.challengeId !== "string" ||
        !preview.challengeId ||
        typeof preview.host !== "string" ||
        !preview.host ||
        typeof preview.lookupHost !== "string" ||
        !preview.lookupHost ||
        !Number.isInteger(preview.port) ||
        preview.port < 1 ||
        preview.port > 65535 ||
        typeof preview.keyType !== "string" ||
        !preview.keyType
      )
        throw new Error(
          "Не удалось подтвердить отпечаток. Закройте окно и подключитесь к серверу заново.",
        );
      setReview({ step: "ready", preview, checked: false });
    } catch (error) {
      if (!controller.signal.aborted)
        setReview({
          step: "failed",
          error,
          stale: (error as ApiRequestError)?.status === 409,
        });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  async function confirm() {
    if (
      disabled ||
      request.current ||
      review?.step !== "ready" ||
      !review.checked
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    setReview({ ...review, step: "saving" });
    try {
      const result = await api<{ ok: boolean }>(endpoint + "/confirm", {
        method: "POST",
        body: json({
          challengeId: review.preview.challengeId,
          fingerprint: review.preview.fingerprint,
        }),
        signal: controller.signal,
      });
      if (result.ok !== true)
        throw new Error("Сервер не подтвердил сохранение ключа.");
    } catch (error) {
      // Discard both the challenge and the user's confirmation after a failure.
      if (!controller.signal.aborted) setReview({ step: "failed", error });
      return;
    } finally {
      if (request.current === controller) request.current = null;
    }
    if (!controller.signal.aborted) {
      setReview(undefined);
      onUpdated();
    }
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="button small"
        disabled={disabled}
        onClick={load}
        aria-haspopup="dialog"
      >
        {action}…
      </button>
      <Modal
        open={!!review}
        dismissible={!saving}
        className="jupyter-host-key"
        title={`${action} SSH-сервера?`}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        onCloseAutoFocus={(event) => {
          if (trigger.current) {
            event.preventDefault();
            trigger.current.focus();
          }
        }}
      >
        <p>Профиль «{profile.name}»</p>
        {review?.step === "loading" && (
          <p role="status">
            <Spinner /> Получаем ключ сервера…
          </p>
        )}
        {review?.step === "failed" && <ErrorBox error={review.error} />}
        {review && "preview" in review && (
          <>
            <dl>
              <dt>SSH-сервер</dt>
              <dd>
                <code>{review.preview.host}</code>
              </dd>
              <dt>Порт</dt>
              <dd>{review.preview.port}</dd>
              <dt>Запись в known_hosts</dt>
              <dd>
                <code>{review.preview.lookupHost}</code>
              </dd>
              <dt>Тип ключа</dt>
              <dd>
                <code>{review.preview.keyType}</code>
              </dd>
            </dl>
            {review.preview.previousFingerprint && (
              <Fingerprint value={review.preview.previousFingerprint} previous />
            )}
            <Fingerprint value={review.preview.fingerprint} />
            <p>
              Сверьте новый отпечаток с администратором по независимому каналу.
              Miracle {adding ? "добавит" : "обновит"} ключ в{" "}
              <code>~/.ssh/known_hosts</code> и повторит подключение. Изменение
              затронет и другие программы, которые читают эту запись.
            </p>
            <label>
              <input
                type="checkbox"
                checked={review.checked}
                disabled={saving}
                onChange={(event) =>
                  setReview({ ...review, checked: event.target.checked })
                }
              />
              Я сверил новый отпечаток по независимому каналу. Он совпадает.
            </label>
          </>
        )}
        <div className="modal-actions">
          <button
            type="button"
            className="button"
            disabled={saving}
            onClick={close}
          >
            Отмена
          </button>
          {review?.step === "failed" && review.stale ? (
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={() => {
                close();
                onReconnect();
              }}
            >
              Подключиться заново
            </button>
          ) : review?.step === "failed" ? (
            <button
              type="button"
              className="button primary"
              disabled={disabled}
              onClick={load}
            >
              Обновить данные
            </button>
          ) : (
            <button
              type="button"
              className="button primary"
              onClick={confirm}
              disabled={disabled || review?.step !== "ready" || !review.checked}
            >
              {saving ? (
                <Spinner />
              ) : (
                <ShieldCheck size={16} aria-hidden="true" />
              )}
              {saving ? "Сохраняем…" : action}
            </button>
          )}
        </div>
      </Modal>
    </>
  );
}
