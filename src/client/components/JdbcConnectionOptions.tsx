import { useEffect, useId, useRef, useState } from "react";
import { UploadSimple, X } from "@phosphor-icons/react";
import {
  JDBC_MAX_JARS,
  JDBC_MAX_JAR_BYTES,
  jdbcDriverClassError,
  jdbcUrlError,
} from "../../shared/jdbc";
import type { JdbcOptions } from "../../shared/types";
import { api } from "../api";
import { ErrorBox, IconButton, Spinner } from "./UI";

const maxSize = JDBC_MAX_JAR_BYTES / 1024 ** 2;

export function jdbcFormError(url: string, options?: JdbcOptions) {
  return (
    jdbcUrlError(url) ||
    (!options?.jars.length ? "Выберите JAR-файл JDBC-драйвера." : undefined) ||
    jdbcDriverClassError(options?.driverClass ?? "")
  );
}

export default function JdbcConnectionOptions({
  url,
  options = { jars: [] },
  onUrlChange,
  onChange,
  onPendingChange,
}: {
  url: string;
  options?: JdbcOptions;
  onUrlChange: (value: string) => void;
  onChange: (options: JdbcOptions) => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const hint = useId();
  const [uploadError, setUploadError] = useState("");
  const [progress, setProgress] = useState("");
  const upload = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      upload.current?.abort();
    },
    [],
  );

  async function addFiles(files: File[]) {
    if (!files.length || upload.current) return;
    setUploadError("");
    const jars = [...options.jars];
    if (files.length + jars.length > JDBC_MAX_JARS)
      return setUploadError(`Можно подключить до ${JDBC_MAX_JARS} файлов JAR.`);
    if (
      files.some(
        (file) =>
          !/^[^/\\\u0000-\u001f]{1,251}\.jar$/i.test(file.name) ||
          !file.size ||
          file.size > JDBC_MAX_JAR_BYTES,
      )
    )
      return setUploadError(
        `Выберите непустые файлы .jar до ${maxSize} МиБ каждый.`,
      );
    const names = [...jars, ...files].map((jar) => jar.name);
    if (new Set(names).size !== names.length)
      return setUploadError(
        "Имена файлов совпадают. Для замены удалите прежний файл из списка.",
      );

    const controller = new AbortController();
    upload.current = controller;
    onPendingChange(true);
    try {
      // Read one JAR at a time and publish the classpath only when the entire selection is ready.
      for (const [index, file] of files.entries()) {
        setProgress(`Загрузка ${index + 1} из ${files.length}…`);
        const { sha256 } = await api<{ sha256: string }>("/api/jdbc/drivers", {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!jars.some((jar) => jar.sha256 === sha256))
          jars.push({ name: file.name, sha256 });
      }
      onChange({ ...options, jars });
    } catch (error) {
      if (!controller.signal.aborted)
        setUploadError(
          error instanceof Error
            ? error.message
            : "Не удалось загрузить драйвер JDBC.",
        );
    } finally {
      if (!controller.signal.aborted) {
        upload.current = null;
        setProgress("");
        onPendingChange(false);
      }
    }
  }

  return (
    <>
      <label>
        JDBC URL
        <input
          required
          aria-label="JDBC URL"
          autoComplete="off"
          spellCheck={false}
          maxLength={2000}
          value={url}
          onChange={(event) => onUrlChange(event.target.value)}
          placeholder="jdbc:postgresql://db.example.org:5432/analytics?sslmode=verify-full"
        />
        <small className="muted">
          Логин и пароль укажите отдельно. Для удалённой базы включите проверку
          TLS в параметрах драйвера.
        </small>
      </label>
      <div className="jdbc-driver">
        <div className="form-row">
          <label>
            Драйвер и зависимости
            <span className="button connection-file-picker">
              {progress ? (
                <Spinner />
              ) : (
                <UploadSimple size={16} aria-hidden="true" />
              )}
              <span role="status">
                {progress ||
                  (options.jars.length ? "Добавить JAR" : "Выбрать JAR")}
              </span>
              <input
                type="file"
                accept=".jar"
                multiple
                aria-label="Драйвер JDBC и зависимости"
                aria-describedby={hint}
                onChange={(event) => {
                  const files = Array.from(event.target.files ?? []);
                  event.target.value = "";
                  void addFiles(files);
                }}
              />
            </span>
            <small className="muted">
              JDK 11+ · до {JDBC_MAX_JARS} файлов по {maxSize} МиБ
            </small>
          </label>
          <label>
            Класс драйвера
            <input
              aria-label="Класс драйвера"
              autoComplete="off"
              spellCheck={false}
              maxLength={512}
              placeholder="Автоопределение"
              value={options.driverClass ?? ""}
              onChange={(event) =>
                onChange({
                  ...options,
                  driverClass: event.target.value.trim() || undefined,
                })
              }
            />
            <small className="muted">Например, org.postgresql.Driver</small>
          </label>
        </div>
        {options.jars.length > 0 && (
          <ul className="jdbc-files" aria-label="Выбранные JAR-файлы">
            {options.jars.map((jar) => (
              <li key={jar.sha256}>
                <span title={jar.name}>{jar.name}</span>
                <IconButton
                  label={`Убрать ${jar.name}`}
                  onClick={() => {
                    setUploadError("");
                    onChange({
                      ...options,
                      jars: options.jars.filter(
                        (item) => item.sha256 !== jar.sha256,
                      ),
                    });
                  }}
                >
                  <X size={14} aria-hidden="true" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <p id={hint} className="muted connection-option-hint">
          Выбирайте JAR только из доверенных источников. При подключении их код
          выполняется на вашем компьютере.
        </p>
        {uploadError && (
          <ErrorBox>
            <span>{uploadError}</span>
          </ErrorBox>
        )}
      </div>
    </>
  );
}
