import { useId, useRef, useState, type FormEvent } from "react";
import { X } from "@phosphor-icons/react";
import { DEFAULT_EXPORT_FOLDER } from "../../shared/query-exports";
import type { QuerySource } from "../../shared/types";
import { api, json } from "../api";
import { ErrorBox, IconButton, Spinner } from "./UI";
import "./sql-query-export.css";

export interface QueryExportReceipt {
  path: string;
  rowCount: number;
}

export default function SqlQueryExport({
  source,
  name,
  fromResult,
  exportFolder = DEFAULT_EXPORT_FOLDER,
  onClose,
  onComplete,
}: {
  source: QuerySource;
  name: string;
  fromResult?: boolean;
  exportFolder?: string;
  onClose: () => void;
  onComplete: (receipt: QueryExportReceipt) => void;
}) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [error, setError] = useState<Error>();
  const [receipt, setReceipt] = useState<QueryExportReceipt>();
  const defaultName = name
    .trim()
    .replace(/\.sql$/i, "")
    .replace(/[\\/]/g, "_");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || receipt) return;
    const data = new FormData(event.currentTarget);
    const folder = String(data.get("folder")).trim().replace(/\/+$/, "");
    const name = String(data.get("name")).trim();
    if (!name || /[\\/]/.test(name)) {
      setError(new Error("Введите имя файла без пути к папке."));
      return;
    }
    const filename = /\.parquet$/i.test(name) ? name : `${name}.parquet`;
    const path = folder ? `${folder}/${filename}` : filename;
    submitting.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api<QueryExportReceipt>("/api/query-exports", {
        method: "POST",
        body: json({ source, path }),
      });
      setReceipt(result);
      onComplete(result);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <section
      className="sql-query-export"
      aria-labelledby={id}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !submitting.current) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div className="sql-query-export-heading">
        <h3 id={id}>Сохранить результат в Parquet</h3>
        <IconButton label="Закрыть экспорт" disabled={busy} onClick={onClose}>
          <X size={15} />
        </IconButton>
      </div>
      {!receipt && (
        <p className="sql-query-export-note">
          {fromResult
            ? `SQL для результата вкладки «${name}» выполнится повторно.`
            : `SQL из вкладки «${name}»`}
        </p>
      )}
      {receipt ? (
        <div className="sql-query-export-receipt" role="status">
          <code>{receipt.path}</code>
          <span>{receipt.rowCount.toLocaleString("ru-RU")} строк</span>
        </div>
      ) : (
        <form onSubmit={submit} aria-busy={busy}>
          <label>
            Подпапка внутри {exportFolder}/
            <input
              name="folder"
              placeholder={`Корень ${exportFolder}/`}
              spellCheck={false}
              disabled={busy}
            />
          </label>
          <label>
            Имя файла
            <input
              autoFocus
              name="name"
              spellCheck={false}
              defaultValue={defaultName || "query"}
              maxLength={255}
              disabled={busy}
              required
            />
          </label>
          <button type="submit" className="button primary" disabled={busy}>
            {busy && <Spinner />}
            {busy ? "Сохраняем…" : "Сохранить"}
          </button>
        </form>
      )}
      {error && (
        <ErrorBox
          error={error}
          title="Не удалось сохранить Parquet"
          hint={error.message}
        />
      )}
    </section>
  );
}
