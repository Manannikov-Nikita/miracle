import { useEffect, useRef, useState, type FormEvent } from "react";
import type { QueryExportSettings } from "../../shared/query-exports";
import { api, json } from "../api";
import { ErrorBox, Spinner } from "./UI";

const route = "/api/settings/query-exports";
const mib = 1024 * 1024;

export default function QueryExportSettingsForm() {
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
    setError(undefined);
    try {
      setSettings(
        await api<QueryExportSettings>(route, {
          method: "PUT",
          body: json({ maxRows, maxBytes }),
        }),
      );
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason : new Error(String(reason)));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <div className="color-settings-heading">
        <div>
          <h3>Экспорт результатов SQL</h3>
          <p>Лимиты действуют для каждого файла Parquet.</p>
        </div>
      </div>
      {settings ? (
        <form
          key={`${settings.maxRows}:${settings.maxBytes}`}
          className="query-export-settings"
          onSubmit={save}
          onChange={() => setSaved(false)}
          aria-busy={saving}
        >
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
          Загружаем лимиты…
        </p>
      )}
      {saved && (
        <p className="color-settings-note" role="status">
          Лимиты сохранены.
        </p>
      )}
      {error && <ErrorBox error={error} />}
    </>
  );
}
