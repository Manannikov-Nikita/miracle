import { useEffect, useRef, useState, type FormEvent } from "react";
import type { QueryExportSettings } from "../../shared/query-exports";
import { api, json } from "../api";
import { ErrorBox, Spinner } from "./UI";

const route = "/api/settings/query-exports";
const mib = 1024 * 1024;

export default function QueryExportSettingsForm({
  onSaved,
  onSaving,
}: {
  onSaved: () => void;
  onSaving: (saving: boolean) => void;
}) {
  const [settings, setSettings] = useState<QueryExportSettings>();
  const [error, setError] = useState<Error>();
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [retry, setRetry] = useState(0);
  const submitting = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    void api<QueryExportSettings>(route, { signal: controller.signal }).then(
      (value) => {
        if (!controller.signal.aborted) setSettings(value);
      },
      (reason: Error) => {
        if (!controller.signal.aborted) setError(reason);
      },
    );
    return () => controller.abort();
  }, [retry]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const data = new FormData(event.currentTarget);
    const exportFolder = String(data.get("exportFolder")).trim();
    const maxRows = Number(data.get("maxRows"));
    const maxSize = Number(data.get("maxSize"));
    const maxBytes = maxSize * mib;
    setSaved(false);
    if (
      !Number.isSafeInteger(maxRows) ||
      maxRows < 1 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1
    ) {
      setError(
        new Error(
          "Укажите целое число строк и размер, соответствующий целому числу байт.",
        ),
      );
      return;
    }
    submitting.current = true;
    setSaving(true);
    onSaving(true);
    setError(undefined);
    try {
      setSettings(
        await api<QueryExportSettings>(route, {
          method: "PUT",
          body: json({ exportFolder, maxRows, maxBytes }),
        }),
      );
      setSaved(true);
      onSaved();
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
    } finally {
      submitting.current = false;
      setSaving(false);
      onSaving(false);
    }
  }

  return (
    <>
      <div className="color-settings-heading">
        <div>
          <h3>Parquet в DuckDB</h3>
          <p>
            DuckDB читает Parquet из выбранной папки проекта. Сюда сохраняются
            новые экспорты SQL. При смене папки существующие файлы остаются на
            месте.
          </p>
        </div>
      </div>
      {settings ? (
        <form
          key={JSON.stringify(settings)}
          className="query-export-settings"
          onSubmit={save}
          onChange={() => setSaved(false)}
          aria-busy={saving}
        >
          <label>
            Папка экспорта в проекте
            <input
              name="exportFolder"
              defaultValue={settings.exportFolder}
              maxLength={4096}
              required
              disabled={saving}
              spellCheck={false}
            />
          </label>
          <label>
            Максимум строк
            <input
              name="maxRows"
              type="number"
              min={1}
              max={Number.MAX_SAFE_INTEGER}
              step={1}
              defaultValue={settings.maxRows}
              disabled={saving}
              required
            />
          </label>
          <label>
            Объём результата, МиБ
            <input
              name="maxSize"
              type="number"
              min={1 / mib}
              max={Number.MAX_SAFE_INTEGER / mib}
              step="any"
              defaultValue={settings.maxBytes / mib}
              disabled={saving}
              required
            />
          </label>
          <button type="submit" className="button primary" disabled={saving}>
            {saving && <Spinner />}
            Сохранить
          </button>
        </form>
      ) : error ? (
        <button
          type="button"
          className="button"
          onClick={() => setRetry((value) => value + 1)}
        >
          Повторить загрузку
        </button>
      ) : (
        <p className="color-settings-note" role="status">
          Загружаем настройки…
        </p>
      )}
      {saved && (
        <p className="color-settings-note" role="status">
          Настройки DuckDB сохранены.
        </p>
      )}
      {error && <ErrorBox error={error} />}
    </>
  );
}
