import { useEffect, useId, useState, type FormEvent } from "react";
import {
  ArrowLeft,
  Database,
  Eye,
  EyeSlash,
  PencilSimple,
  Plus,
  Trash,
  PlugsConnected,
  ShieldCheck,
} from "@phosphor-icons/react";
import { JupyterConnectionForm } from "../jupyter/JupyterConnectionForm";
import JupyterHostKeyUpdate from "../jupyter/JupyterHostKeyUpdate";
import JupyterTokenRetryForm from "../jupyter/JupyterTokenRetryForm";
import { tokenRetryRevision } from "../jupyter/useJupyterConnection";
import { jupyterConnectionLabel } from "../jupyter/jupyter-connection-label";
import type { useJupyterProfiles } from "../jupyter/useJupyterProfiles";
import type { NotebookWorkspace } from "../jupyter/useJupyterNotebook";
import type { JupyterProfile } from "../../shared/jupyter";
import type { Connection, ConnectionInput } from "../../shared/types";
import QueryExportSettingsForm from "./QueryExportSettings";
import { DEFAULT_EXPORT_FOLDER } from "../../shared/query-exports";
import { LOCAL_DUCKDB_ID } from "../../shared/local-duckdb";
import { sameSqlPasswordRecipient } from "../../shared/sql-password";
import { parseTrinoJdbcUrl } from "../../shared/trino-url";
import { api, json } from "../api";
import { describeError } from "../error-message";
import { EmptyState, ErrorBox, IconButton, Modal, Spinner } from "./UI";
import { ConnectionIcon, connectionTypeNames } from "./ConnectionIcon";
import ClickHouseConnectionOptions, {
  clickhouseFormError,
} from "./ClickHouseConnectionOptions";
import JdbcConnectionOptions, { jdbcFormError } from "./JdbcConnectionOptions";
import TrinoConnectionOptions, {
  trinoFormError,
} from "./TrinoConnectionOptions";
import { useTrinoLogin } from "./useTrinoLogin";
import "./settings-layout.css";
import "./Connections.css";
const blank: ConnectionInput = {
  name: "",
  engine: "clickhouse",
  url: "http://localhost:8123",
  username: "",
  database: "",
};
type TestStatus = { ok: true; message: string } | { ok: false; error: unknown };
function operationErrorTitle(error: unknown, fallback: string) {
  return describeError(error, { context: "connection" }).title ===
    "Не удалось проверить подключение."
    ? fallback
    : undefined;
}
export default function Connections({
  open,
  initialCreate,
  onClose,
  jupyter,
  savedJupyter,
  onJupyterOpened,
  connections,
  onChanged,
  onNotify,
}: {
  open: boolean;
  initialCreate?: "sql" | "jupyter";
  onClose: () => void;
  jupyter?: NotebookWorkspace;
  savedJupyter?: ReturnType<typeof useJupyterProfiles>;
  onJupyterOpened?: () => void;
  connections: Connection[];
  onChanged: (id?: string) => void;
  onNotify: (m: string, t?: "error" | "success" | "info") => void;
}) {
  const [editing, setEditing] = useState<Connection | null | undefined>(initialCreate ? null : undefined);
  const [form, setForm] = useState<ConnectionInput>(blank);
  const [clickhouseSettingsError, setClickhouseSettingsError] = useState<string>();
  const profiles = savedJupyter?.profiles ?? [];
  const refreshProfiles = savedJupyter?.refresh;
  const [jupyterForm, setJupyterForm] = useState(initialCreate === "jupyter");
  const [editedProfile, setEditedProfile] = useState<JupyterProfile>();
  const [openingId, setOpeningId] = useState("");
  useEffect(() => {
    if (open) refreshProfiles?.();
  }, [open, refreshProfiles]);
  const passwordId = useId();
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [jdbcUrl, setJdbcUrl] = useState("");
  const [jdbcError, setJdbcError] = useState<unknown>();
  const login = useTrinoLogin(
    form,
    editing?.id,
    open &&
      editing !== undefined &&
      form.engine === "trino" &&
      !!form.trino?.externalAuthentication,
  );
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState("");
  const [saveError, setSaveError] = useState<{
    form: ConnectionInput;
    error: unknown;
  }>();
  const [status, setStatus] = useState<Record<string, TestStatus | undefined>>(
    {},
  );
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    profileName?: string;
  }>();
  const [deleteError, setDeleteError] = useState<unknown>();
  const [readingFile, setReadingFile] = useState(false);
  const [draftTesting, setDraftTesting] = useState(false);
  const [draftStatus, setDraftStatus] = useState<
    TestStatus & { form: ConnectionInput }
  >();
  useEffect(() => {
    if (!open) {
      setEditing(undefined);
      setJupyterForm(false);
      setEditedProfile(undefined);
      setOpeningId("");
      setSaveError(undefined);
      setPasswordVisible(false);
      setJdbcUrl("");
      setJdbcError(undefined);
    }
  }, [open]);
  function leaveForm() {
    if (initialCreate) onClose();
    else setEditing(undefined);
  }
  function edit(c?: Connection) {
    if (c?.engine === "duckdb") {
      setJupyterForm(false);
      setEditedProfile(undefined);
      setEditing(c);
      return;
    }
    setJupyterForm(false);
    setEditedProfile(undefined);
    setEditing(c ?? null);
    setForm(
      c
        ? {
            name: c.name,
            engine: c.engine,
            url: c.url,
            username: c.username,
            database: c.database || "",
            catalog: c.catalog || "",
            schema: c.schema || "",
            jdbc: c.jdbc,
            clickhouse: c.clickhouse
              ? {
                  requestTimeoutMs: c.clickhouse.requestTimeoutMs,
                  compression: c.clickhouse.compression,
                  tls: c.clickhouse.tls
                    ? { certificateAuth: c.clickhouse.tls.certificateAuth }
                    : undefined,
                  settings: c.clickhouse.settings
                    ? { ...c.clickhouse.settings }
                    : undefined,
                }
              : undefined,
            trino: c.trino
              ? { externalAuthentication: c.trino.externalAuthentication }
              : undefined,
          }
        : { ...blank },
    );
    setSaveError(undefined);
    setDraftStatus(undefined);
    setReadingFile(false);
    setPasswordVisible(false);
    setJdbcUrl("");
    setJdbcError(undefined);
  }
  const recipientChanged =
    !!editing?.hasPassword && !sameSqlPasswordRecipient(editing, form, editing.url);
  const needsPasswordChoice = recipientChanged && form.password === undefined;
  const passwordDisabled =
    (editing?.hasPassword && form.password === "") || !!form.clickhouse?.tls?.certificateAuth;
  const passwordHint = form.engine === "jdbc"
    ? "Адрес, пользователь или драйвер изменился. Введите пароль заново или выберите «Без пароля»."
    : "Введите пароль для нового адреса или пользователя либо выберите «Без пароля».";

  function changeRecipient(patch: Partial<ConnectionInput>) {
    setPasswordVisible(false);
    setForm((current) => {
      const next = { ...current, ...patch };
      if (!sameSqlPasswordRecipient(current, next, editing?.url))
        next.password = patch.password;
      return next;
    });
  }

  function importJdbc() {
    try {
      const imported = parseTrinoJdbcUrl(jdbcUrl);
      changeRecipient({
        url: imported.url,
        username: imported.username ?? form.username,
        ...(imported.password !== undefined ? { password: imported.password } : {}),
        catalog: imported.catalog ?? "",
        schema: imported.schema ?? "",
        trino: {
          ...form.trino,
          externalAuthentication: imported.externalAuthentication,
        },
      });
      setJdbcUrl("");
      setJdbcError(undefined);
    } catch (error) {
      setJdbcError(error);
    }
  }
  function validate() {
    const optionsError = form.engine === "jdbc"
      ? jdbcFormError(form.url, form.jdbc)
      : form.engine === "clickhouse"
        ? clickhouseSettingsError || clickhouseFormError(form.url, form.clickhouse, editing?.clickhouse)
        : trinoFormError(form.url, form.trino, editing?.trino);
    return optionsError || (needsPasswordChoice ? passwordHint : undefined);
  }
  function resetExpiredLogin(error: unknown) {
    if (
      /^TRINO_AUTH_(?:REQUIRED|EXPIRED)$/.test(
        (error as { code?: string })?.code ?? "",
      )
    )
      login.cancel();
  }
  async function testDraft() {
    setSaveError(undefined);
    const validation = validate();
    if (validation) {
      setDraftStatus({ form, error: validation, ok: false });
      return;
    }
    setDraftTesting(true);
    setDraftStatus(undefined);
    try {
      const result = await api<{ ok: true; version?: string }>(
        "/api/connections/test",
        {
          method: "POST",
          body: json({
            ...form,
            id: editing?.id,
            authSessionId: login.authSessionId,
          }),
        },
      );
      setDraftStatus({
        form,
        message: `Доступно${result.version ? " · " + result.version : ""}`,
        ok: true,
      });
    } catch (error) {
      resetExpiredLogin(error);
      setDraftStatus({ form, error, ok: false });
    } finally {
      setDraftTesting(false);
    }
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (readingFile) return;
    setDraftStatus(undefined);
    const validation = validate();
    if (validation) {
      setSaveError({ form, error: validation });
      return;
    }
    setBusy(true);
    setSaveError(undefined);
    try {
      const body = {
        ...form,
        authSessionId: login.authSessionId,
      };
      await api(`/api/connections${editing ? "/" + editing.id : ""}`, {
        method: editing ? "PATCH" : "POST",
        body: json(body),
      });
      if (editing)
        setStatus((current) => ({ ...current, [editing.id]: undefined }));
      onChanged(editing?.id);
      leaveForm();
      if (!initialCreate) onNotify("Подключение сохранено", "success");
    } catch (e) {
      resetExpiredLogin(e);
      setSaveError({ form, error: e });
    } finally {
      setBusy(false);
    }
  }
  async function test(c: Connection) {
    setTesting(c.id);
    setStatus((s) => ({ ...s, [c.id]: undefined }));
    try {
      const r = await api<{ ok: true; version?: string }>(
        `/api/connections/${c.id}/test`,
        { method: "POST" },
      );
      setStatus((s) => ({
        ...s,
        [c.id]: {
          ok: true,
          message: `Доступно${r.version ? " · " + r.version : ""}`,
        },
      }));
    } catch (e) {
      setStatus((s) => ({ ...s, [c.id]: { ok: false, error: e } }));
    } finally {
      setTesting("");
    }
  }
  async function remove() {
    if (!deleteTarget) return;
    const deleteId = deleteTarget.id;
    setBusy(true);
    setDeleteError(undefined);
    try {
      if (deleteTarget.profileName) {
        await savedJupyter!.remove(deleteId);
        setDeleteTarget(undefined);
        onNotify("Подключение удалено", "success");
        return;
      }
      await api(`/api/connections/${deleteId}`, { method: "DELETE" });
      setDeleteTarget(undefined);
      onChanged(deleteId);
      onNotify(
        "Подключение удалено. Сохранённые снимки остаются на досках.",
        "success",
      );
    } catch (e) {
      setDeleteError(e);
    } finally {
      setBusy(false);
    }
  }
  const formPending = busy || draftTesting || jupyter?.busy === "connect";
  const failedProfile = profiles.find(
    (p) => p.id === jupyter?.connectionFailure?.profileId,
  );
  async function openJupyter(profile: JupyterProfile, retry?: { token: string }) {
    if (!jupyter) return;
    setOpeningId(profile.id);
    if (jupyter.connection?.profileId === profile.id) return onJupyterOpened?.();
    const connected = await jupyter.connect(profile, retry);
    if (retry) {
      refreshProfiles?.();
      if (connected) onNotify("Токен Jupyter сохранён", "success");
    }
    if (connected) onJupyterOpened?.();
  }
  const creating = editing === null && !editedProfile;
  const editedEngine = editing === null && editedProfile ? "jupyter" : editing?.engine;
  return (
    <>
      <Modal
        open={open}
        dismissible={!formPending}
        onOpenChange={(o) => {
          if (!o) onClose();
        }}
        title={
          editing !== undefined
            ? editing || editedProfile
              ? "Настройки подключения"
              : "Новое подключение"
            : "Подключения"
        }
        description={creating ? undefined : "Источники данных вашей рабочей области"}
        className={creating ? "settings-layout connection-create-dialog" : undefined}
        wide={!creating}
      >
        {creating && (
          <div
            className="settings-tabs engine-picker"
            role="group"
            aria-label="Тип подключения"
          >
            {(["clickhouse", "trino", "jdbc"] as const).map((engine) => (
              <button
                type="button"
                key={engine}
                aria-pressed={!jupyterForm && form.engine === engine}
                className="engine-option"
                onClick={() => {
                  setJupyterForm(false);
                  if (engine !== form.engine) {
                    setClickhouseSettingsError(undefined);
                    setJdbcUrl("");
                    setJdbcError(undefined);
                    changeRecipient({
                      engine,
                      clickhouse: undefined,
                      trino: undefined,
                      jdbc: engine === "jdbc" ? { jars: [] } : undefined,
                      database: "",
                      catalog: "",
                      schema: "",
                      url:
                        engine === "clickhouse"
                          ? "http://localhost:8123"
                          : engine === "trino" ? "http://localhost:8080" : "",
                    });
                  }
                }}
                disabled={formPending || readingFile}
              >
                <ConnectionIcon engine={engine} size={18} />
                <span>{connectionTypeNames[engine]}</span>
              </button>
            ))}
            {jupyter && (
              <button
                type="button"
                className="engine-option"
                aria-pressed={jupyterForm}
                disabled={formPending || readingFile}
                onClick={() => setJupyterForm(true)}
              >
                <ConnectionIcon engine="jupyter" size={18} />
                <span>Jupyter</span>
              </button>
            )}
          </div>
        )}
        {editedEngine && (
          <div className="connection-engine">
            <ConnectionIcon engine={editedEngine} badge />
            <span>{connectionTypeNames[editedEngine]}</span>
          </div>
        )}
        {editing?.engine === "duckdb" ? (
          <div className="connection-form">
            <QueryExportSettingsForm onSaving={setBusy} onSaved={() => onChanged(LOCAL_DUCKDB_ID)} />
            <div className="modal-actions connection-form-actions">
              <button type="button" className="button" disabled={busy} onClick={() => setEditing(undefined)}>
                <ArrowLeft size={16} aria-hidden="true" /> Назад
              </button>
            </div>
          </div>
        ) : editing !== undefined && jupyterForm ? (
          <JupyterConnectionForm
            profile={editedProfile}
            busy={busy}
            onBusy={setBusy}
            onBack={leaveForm}
            onSaved={() => {
              refreshProfiles?.();
              leaveForm();
              if (!initialCreate) onNotify("Подключение сохранено", "success");
            }}
          />
        ) : editing !== undefined ? (
          <form
            onSubmit={save}
            className="connection-form"
            aria-busy={formPending}
          >
            <fieldset
              key={form.engine}
              className="connection-form-fields"
              aria-label="Параметры подключения"
              disabled={formPending || readingFile}
            >
              {form.engine === "trino" && (
                <details className="connection-options">
                  <summary>Импорт JDBC URL</summary>
                  <div className="connection-options-body">
                    <label>
                      JDBC URL Trino
                      <input
                        aria-label="JDBC URL Trino"
                        autoComplete="off"
                        spellCheck={false}
                        value={jdbcUrl}
                        onChange={(event) => {
                          setJdbcUrl(event.target.value);
                          setJdbcError(undefined);
                        }}
                        placeholder="jdbc:trino://host:8443/catalog/schema?SSL=true"
                      />
                    </label>
                    <button
                      type="button"
                      className="button small"
                      disabled={!jdbcUrl.trim()}
                      onClick={importJdbc}
                    >
                      Импортировать JDBC URL
                    </button>
                    {jdbcError !== undefined && <ErrorBox error={jdbcError} />}
                  </div>
                </details>
              )}
              <label>
                Название
                <input
                  autoFocus
                  required
                  maxLength={120}
                  value={form.name}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, name: e.target.value }))
                  }
                  placeholder="Например, Analytics · production"
                />
              </label>
              {form.engine === "jdbc" ? (
                <JdbcConnectionOptions
                  key={editing?.id ?? "new"}
                  url={form.url}
                  options={form.jdbc}
                  onUrlChange={(url) => changeRecipient({ url })}
                  onChange={(jdbc) => changeRecipient({ jdbc })}
                  onPendingChange={setReadingFile}
                />
              ) : (
                <label>
                  HTTP-адрес сервера
                  <input
                    required
                    type="url"
                    value={form.url}
                    onChange={(e) => changeRecipient({ url: e.target.value })}
                    placeholder={
                      form.engine === "clickhouse"
                        ? "https://clickhouse.company.ru:8443"
                        : "https://trino.company.ru"
                    }
                  />
                  <small className="muted">
                    Адрес должен быть доступен серверу Miracle. Для внешних
                    подключений используйте HTTPS.
                  </small>
                  <small className="muted">
                    Если {form.engine === "clickhouse" ? "ClickHouse" : "Trino"}{" "}
                    работает на этом компьютере, используйте{" "}
                    <code>
                      http://127.0.0.1:
                      {form.engine === "clickhouse" ? "8123" : "8080"}
                    </code>
                    .
                  </small>
                </label>
              )}
              <div className="form-row">
                <label>
                  Пользователь
                  <input
                    required={
                      form.engine === "clickhouse" ||
                      (form.engine === "trino" && !form.trino?.externalAuthentication)
                    }
                    autoComplete="off"
                    value={form.username}
                    onChange={(e) => changeRecipient({ username: e.target.value })}
                    placeholder="readonly"
                  />
                </label>
                <div className="connection-password-field">
                  <label htmlFor={passwordId}>Пароль</label>
                  <div className="connection-password">
                    <input
                      id={passwordId}
                      type={passwordVisible ? "text" : "password"}
                      disabled={passwordDisabled}
                      aria-describedby={needsPasswordChoice ? passwordId + "-hint" : undefined}
                      autoComplete="new-password"
                      value={form.password || ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, password: e.target.value || undefined }))
                      }
                      placeholder={
                        editing?.hasPassword && !recipientChanged && form.password !== ""
                          ? "Сохранён · оставьте пустым"
                          : "Пароль подключения"
                      }
                    />
                    <button
                      type="button"
                      className="button"
                      aria-label={
                        passwordVisible ? "Скрыть пароль" : "Показать пароль"
                      }
                      title={
                        passwordVisible ? "Скрыть пароль" : "Показать пароль"
                      }
                      aria-pressed={passwordVisible}
                      disabled={passwordDisabled}
                      onClick={() => setPasswordVisible((visible) => !visible)}
                    >
                      {passwordVisible ? (
                        <EyeSlash size={17} />
                      ) : (
                        <Eye size={17} />
                      )}
                    </button>
                  </div>
                  {editing?.hasPassword && (
                    <label className="connection-checkbox">
                      <input
                        type="checkbox"
                        name="withoutPassword"
                        checked={form.password === ""}
                        onChange={(e) => {
                          const password = e.target.checked ? "" : undefined;
                          setForm((current) => ({ ...current, password }));
                        }}
                      />
                      {recipientChanged ? "Без пароля" : "Удалить сохранённый пароль"}
                    </label>
                  )}
                  {needsPasswordChoice && (
                    <small id={passwordId + "-hint"} className="muted">
                      {passwordHint}
                    </small>
                  )}
                </div>
              </div>
              {form.engine === "clickhouse" ? (
                <label>
                  База данных
                  <input
                    value={form.database || ""}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, database: e.target.value }))
                    }
                    placeholder="default"
                  />
                </label>
              ) : (
                <div className="form-row">
                  <label>
                    Каталог
                    <input
                      value={form.catalog || ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, catalog: e.target.value }))
                      }
                      placeholder={form.engine === "jdbc" ? "По умолчанию" : "tpch"}
                    />
                  </label>
                  <label>
                    Схема
                    <input
                      value={form.schema || ""}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, schema: e.target.value }))
                      }
                      placeholder={form.engine === "jdbc" ? "По умолчанию" : "tiny"}
                    />
                  </label>
                </div>
              )}
              {form.engine === "trino" && (
                <div className="connection-browser-login">
                  <label className="connection-checkbox">
                    <input
                      type="checkbox"
                      aria-label="Вход через браузер"
                      checked={!!form.trino?.externalAuthentication}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          trino: {
                            ...current.trino,
                            externalAuthentication: event.target.checked,
                          },
                        }))
                      }
                    />
                    Вход через браузер
                  </label>
                  {form.trino?.externalAuthentication && (
                    <div className="connection-options-body">
                      <p className="muted connection-option-hint">
                        Войдите через корпоративную страницу авторизации. После
                        перезапуска Miracle вход потребуется повторить.
                      </p>
                      <div className="connection-login-actions">
                        {login.pending ? (
                          <button
                            type="button"
                            className="button small"
                            onClick={login.cancel}
                          >
                            Отменить вход
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="button small"
                            onClick={(event) => {
                              if (!event.currentTarget.form?.reportValidity())
                                return;
                              const validation = validate();
                              if (validation) {
                                setDraftStatus({
                                  form,
                                  error: validation,
                                  ok: false,
                                });
                                return;
                              }
                              void login.start();
                            }}
                          >
                            Войти через браузер
                          </button>
                        )}
                        {login.state.status === "pending" &&
                          login.state.redirectUrl && (
                            <a
                              className="button small"
                              href={login.state.redirectUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Открыть страницу входа
                            </a>
                          )}
                      </div>
                      {login.state.status === "starting" && (
                        <span role="status">Подготовка входа…</span>
                      )}
                      {login.state.status === "pending" && (
                        <span role="status">
                          {login.state.browserLaunchFailed
                            ? "Браузер не открылся автоматически. Нажмите «Открыть страницу входа»."
                            : "Ожидаем вход в браузере…"}
                        </span>
                      )}
                      {login.state.status === "authenticated" && (
                        <span role="status" className="success-text">
                          Вход выполнен
                        </span>
                      )}
                      {login.state.status === "error" && (
                        <ErrorBox
                          error={login.state.error}
                          context="connection"
                          engine="trino"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}
              {form.engine === "clickhouse" ? (
                <ClickHouseConnectionOptions
                  key={editing?.id ?? "new"}
                  url={form.url}
                  options={form.clickhouse}
                  saved={editing?.clickhouse}
                  connectionId={editing?.url === form.url && editing?.username === form.username ? editing.id : undefined}
                  onSettingsError={setClickhouseSettingsError}
                  disabled={busy || draftTesting}
                  onPendingChange={setReadingFile}
                  onUrlChange={(url) => changeRecipient({ url })}
                  onChange={(clickhouse) =>
                    setForm((current) => ({ ...current, clickhouse }))
                  }
                />
              ) : form.engine === "trino" ? (
                <TrinoConnectionOptions
                  key={editing?.id ?? "new"}
                  url={form.url}
                  options={form.trino}
                  saved={editing?.trino}
                  disabled={busy || draftTesting}
                  onPendingChange={setReadingFile}
                  onUrlChange={(url) => changeRecipient({ url })}
                  onChange={(trino) =>
                    setForm((current) => ({ ...current, trino }))
                  }
                />
              ) : null}
              <div className="info-box">
                <ShieldCheck size={18} />
                <span>
                  Доступные операции определяют права пользователя и его роли в базе данных.{" "}
                  {form.engine === "jdbc"
                    ? "Драйвер получит адрес базы и данные для входа."
                    : "Данные подключения доступны только серверу."}
                </span>
              </div>
            </fieldset>
            <div className="connection-form-footer">
              {saveError?.form === form && (
                <ErrorBox
                  error={saveError.error}
                  context="connection"
                  engine={form.engine}
                  title={operationErrorTitle(
                    saveError.error,
                    "Не удалось сохранить подключение.",
                  )}
                />
              )}
              {draftStatus?.form === form && (!clickhouseSettingsError || !draftStatus.ok) &&
                (draftStatus.ok ? (
                  <div
                    role="status"
                    className="success-text connection-test-status"
                  >
                    {draftStatus.message}
                  </div>
                ) : (
                  <ErrorBox
                    error={draftStatus.error}
                    context="connection"
                    engine={form.engine}
                  />
                ))}
              <div className="modal-actions connection-form-actions">
                <button
                  type="button"
                  className="button"
                  title={initialCreate ? "К настройке проекта" : "К списку подключений"}
                  disabled={formPending}
                  onClick={leaveForm}
                >
                  <ArrowLeft size={16} aria-hidden="true" />
                  Назад
                </button>
                <div className="connection-submit-actions">
                  <button
                    type="button"
                    className="button"
                    disabled={
                      busy ||
                      draftTesting ||
                      readingFile ||
                      login.pending
                    }
                    onClick={(event) => {
                      if (event.currentTarget.form?.reportValidity())
                        void testDraft();
                    }}
                  >
                    {draftTesting ? <Spinner /> : <PlugsConnected size={15} />}{" "}
                    Проверить
                  </button>
                  <button
                    className="button primary"
                    disabled={
                      busy ||
                      draftTesting ||
                      readingFile ||
                      login.pending
                    }
                  >
                    {busy && <Spinner />}
                    Сохранить
                  </button>
                </div>
              </div>
            </div>
          </form>
        ) : (
          <>
            <div className="connection-list">
              {connections.map((c) => {
                if (c.id === LOCAL_DUCKDB_ID)
                  return (
                    <div className="connection-item" key={c.id}>
                      <ConnectionIcon engine={c.engine} badge />
                      <div className="connection-detail">
                        <strong title={c.name}>{c.name}</strong>
                        <span>Встроенное подключение · Parquet в {c.exportFolder ?? DEFAULT_EXPORT_FOLDER}/</span>
                      </div>
                      <div className="connection-item-actions">
                        <IconButton label={`Настроить ${c.name}`} onClick={() => edit(c)}>
                          <PencilSimple size={16} />
                        </IconButton>
                      </div>
                    </div>
                  );
                const testStatus = status[c.id];
                return (
                  <div className="connection-item" key={c.id}>
                    <ConnectionIcon engine={c.engine} badge />
                    <div className="connection-detail">
                      <strong title={c.name}>{c.name}</strong>
                      <span title={c.url}>
                        {connectionTypeNames[c.engine]} ·{" "}
                        {c.engine === "jdbc" && !c.jdbc ? "Нужно настроить заново" : c.url}
                      </span>
                      {testStatus &&
                        (testStatus.ok ? (
                          <small className="success-text" role="status">
                            {testStatus.message}
                          </small>
                        ) : (
                          <ErrorBox
                            error={testStatus.error}
                            context="connection"
                            engine={c.engine}
                          />
                        ))}
                    </div>
                    <div className="connection-item-actions">
                      <IconButton
                        label={`Проверить ${c.name}`}
                        disabled={Boolean(testing)}
                        onClick={() => test(c)}
                      >
                        {testing === c.id ? (
                          <Spinner />
                        ) : (
                          <PlugsConnected size={16} />
                        )}
                      </IconButton>
                      <IconButton
                        label={`Настроить ${c.name}`}
                        onClick={() => edit(c)}
                      >
                        <PencilSimple size={16} />
                      </IconButton>
                      <IconButton
                        label={`Удалить ${c.name}`}
                        onClick={() => {
                          setDeleteError(undefined);
                          setDeleteTarget({ id: c.id });
                        }}
                      >
                        <Trash size={16} />
                      </IconButton>
                    </div>
                  </div>
                );
              })}
              {jupyter &&
                profiles.map((profile) => {
                  const active = jupyter.connection?.profileId === profile.id;
                  const blocked = !!jupyter.connection && !active;
                  const { host, transport, address } = jupyterConnectionLabel(profile);
                  const failure = jupyter.connectionFailure;
                  const showFailure =
                    jupyter.errorKind === "connect"
                      ? (failure?.profileId ?? openingId) === profile.id
                      : jupyter.errorKind === "restore" && failedProfile === profile;
                  const retryRevision = showFailure && !jupyter.connection &&
                    tokenRetryRevision(profile, failure?.tokenRetry);
                  const attempt =
                    transport === "ssh" &&
                    failure?.sshHost === profile.sshHost &&
                    failure?.sshPort === profile.sshPort
                      ? failure?.hostKey
                      : undefined;
                  return (
                    <div className={retryRevision ? "connection-item with-token-retry" : "connection-item"} key={profile.id}>
                      <ConnectionIcon engine="jupyter" badge />
                      <div className="connection-detail">
                        <strong>{profile.name}</strong>
                        <span title={address}>
                          Jupyter · {host}
                          {transport === "ssh" && profile.sshPort ? `:${profile.sshPort}` : ""}
                        </span>
                        {showFailure && (
                          <ErrorBox
                            error={failure ?? jupyter.error}
                            actions={
                              attempt && !jupyter.connection && (
                                <JupyterHostKeyUpdate
                                  key={attempt.attemptId}
                                  profile={profile}
                                  attempt={attempt}
                                  disabled={formPending || !!jupyter.busy || !!savedJupyter?.error}
                                  onReconnect={() => void openJupyter(profile)}
                                  onUpdated={() => {
                                    onNotify(
                                      attempt.fingerprint === null
                                        ? "Ключ SSH-сервера добавлен"
                                        : "Ключ SSH-сервера обновлён",
                                      "success",
                                    );
                                    void openJupyter(profile);
                                  }}
                                />
                              )
                            }
                          />
                        )}
                        {retryRevision && (
                          <JupyterTokenRetryForm
                            key={retryRevision}
                            hasToken={profile.hasToken}
                            disabled={formPending || !!jupyter.busy || !!savedJupyter?.error}
                            onRetry={(token) => void openJupyter(profile, { token })}
                          />
                        )}
                      </div>
                      <div className="connection-item-actions">
                        <IconButton
                          label={
                            active
                              ? `Открыть ${profile.name}`
                              : `Подключить ${profile.name}`
                          }
                          disabled={
                            formPending || blocked || jupyter.busy === "restore"
                          }
                          title={
                            blocked
                              ? "Сначала отключите текущий Jupyter"
                              : active
                                ? `Открыть ${profile.name}`
                                : `Подключить ${profile.name}`
                          }
                          onClick={() => openJupyter(profile)}
                        >
                          {openingId === profile.id &&
                          jupyter.busy === "connect" ? (
                            <Spinner />
                          ) : (
                            <PlugsConnected size={16} />
                          )}
                        </IconButton>
                        <IconButton
                          label={`Настроить ${profile.name}`}
                          disabled={formPending}
                          onClick={() => {
                            edit();
                            setEditedProfile(profile);
                            setJupyterForm(true);
                          }}
                        >
                          <PencilSimple size={16} />
                        </IconButton>
                        <IconButton
                          label={`Удалить ${profile.name}`}
                          disabled={formPending || active}
                          onClick={() => {
                            setDeleteError(undefined);
                            setDeleteTarget({
                              id: profile.id,
                              profileName: profile.name,
                            });
                          }}
                        >
                          <Trash size={16} />
                        </IconButton>
                      </div>
                    </div>
                  );
                })}
              {jupyter?.busy === "restore" && (
                <p role="status">Восстанавливается подключение Jupyter…</p>
              )}
              {jupyter?.errorKind === "restore" && !failedProfile && (
                <ErrorBox error={jupyter.error} />
              )}
              {savedJupyter?.error !== undefined && (
                <ErrorBox error={savedJupyter.error} />
              )}
              {!connections.length && !profiles.length && (
                <EmptyState
                  icon={<Database size={30} />}
                  title="Подключите первый источник"
                  description="Выберите источник в настройках нового подключения."
                  action={
                    <button className="button primary" onClick={() => edit()}>
                      <Plus size={16} />
                      Добавить подключение
                    </button>
                  }
                />
              )}
            </div>
            {(connections.length > 0 || profiles.length > 0) && (
              <div className="modal-actions">
                <button
                  className="button primary"
                  disabled={formPending}
                  onClick={() => edit()}
                >
                  <Plus size={16} />
                  Новое подключение
                </button>
              </div>
            )}
          </>
        )}
      </Modal>
      <Modal
        open={!!deleteTarget}
        dismissible={!busy}
        onOpenChange={(o) => {
          if (!o) setDeleteTarget(undefined);
        }}
        title="Удалить подключение?"
        description={
          deleteTarget?.profileName
            ? `Настройки подключения и токен для «${deleteTarget.profileName}» будут удалены из проекта.`
            : "Таблицы и графики сохранят свои данные и исходный SQL."
        }
      >
        {deleteError !== undefined && (
          <ErrorBox
            error={deleteError}
            context="connection"
            engine={connections.find((c) => c.id === deleteTarget?.id)?.engine}
            title={operationErrorTitle(
              deleteError,
              "Не удалось удалить подключение.",
            )}
          />
        )}
        <div className="modal-actions">
          <button
            className="button"
            onClick={() => setDeleteTarget(undefined)}
            disabled={busy}
          >
            Отмена
          </button>
          <button className="button danger" onClick={remove} disabled={busy}>
            Удалить
          </button>
        </div>
      </Modal>
    </>
  );
}
