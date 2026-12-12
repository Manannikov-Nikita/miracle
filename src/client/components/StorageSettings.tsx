import { useEffect, useState } from "react";
import {
  ArrowClockwise,
  ArrowLeft,
  Broom,
  CheckCircle,
  Warning,
} from "@phosphor-icons/react";
import {
  storageActions,
  type StorageAction,
  type StorageGroup,
  type StorageUsage,
} from "../../shared/storage-usage";
import { api } from "../api";
import { ErrorBox, Spinner } from "./UI";
import "./storage-settings.css";

const format = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const units = ["Б", "КиБ", "МиБ", "ГиБ", "ТиБ", "ПиБ"];

function size(bytes: number) {
  let index = 0;
  while (bytes >= 1024 && index < units.length - 1) {
    bytes /= 1024;
    index++;
  }
  return `${format.format(bytes)} ${units[index]}`;
}

function Breakdown({
  rows,
  capacity,
}: {
  rows: [string, StorageGroup | number][];
  capacity?: number;
}) {
  const values = rows.map(([label, value]) => ({
    label,
    ...(typeof value === "number" ? { bytes: value, count: undefined } : value),
  }));
  return (
    <div className="storage-breakdown">
      {capacity !== undefined && (
        <div className="storage-meter" aria-hidden="true">
          {values.map(({ label, bytes }) => (
            <span
              key={label}
              style={{ width: `${capacity ? (100 * bytes) / capacity : 0}%` }}
            />
          ))}
        </div>
      )}
      <dl>
        {values.map(({ label, bytes, count }) => (
          <div key={label}>
            <dt>
              {label}
              {count !== undefined && <span> · {format.format(count)}</span>}
            </dt>
            <dd title={`${format.format(bytes)} Б`}>{size(bytes)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Report({ usage }: { usage: StorageUsage }) {
  const { disk, snapshots, database, partial } = usage;
  const total =
    disk.project.bytes + disk.database + disk.auxiliary + disk.cache;
  const used =
    snapshots.pinned.bytes + snapshots.active.bytes + snapshots.temporary.bytes;
  return (
    <>
      <div className="storage-group">
        <h4>
          Размер файлов{" "}
          <strong>
            {partial && "≥ "}
            {size(total)}
          </strong>
        </h4>
        <Breakdown
          capacity={total}
          rows={[
            ["Локальные файлы из проводника", disk.project],
            ["База SQLite", disk.database],
            ["Журнал SQLite и служебные файлы", disk.auxiliary],
            ["Кэш снимков DuckDB", disk.cache],
          ]}
        />
        {partial && (
          <p className="storage-warning" role="status">
            Размер указан частично. Некоторые папки недоступны или достигнут
            предел обхода.
          </p>
        )}
      </div>
      <div className="storage-group">
        <h4>
          Снимки SQL
          <strong>
            {size(used)} из {size(snapshots.quotaBytes)}
          </strong>
        </h4>
        <Breakdown
          capacity={snapshots.quotaBytes}
          rows={[
            ["В досках, презентациях и Markdown", snapshots.pinned],
            ["В активных и приостановленных запросах", snapshots.active],
            ["Временные", snapshots.temporary],
          ]}
        />
        {used >= snapshots.quotaBytes && (
          <p className="storage-warning" role="status">
            Квота снимков исчерпана.
          </p>
        )}
        <p className="color-settings-note">
          Снимки уже входят в размер базы и её журнала. Квота учитывает объём
          результатов SQL. Miracle каждый час удаляет временные снимки старше 24
          часов. SQLite может повторно использовать освободившееся место без
          уменьшения файла.
        </p>
      </div>
      <details className="storage-more">
        <summary>Другие данные внутри SQLite</summary>
        <Breakdown
          rows={[
            ["Изображения в чатах и на досках", database.images],
            ["Сообщения и контекст агента", database.messages],
            ["Доски, запросы и документы редактора", database.documents],
            ["История изменений проекта и запусков SQL", database.history],
            ["Кэш метаданных подключений", database.metadata],
            ["Доступно для повторного использования", database.reusable],
          ]}
        />
        <p className="color-settings-note">
          Здесь показан объём основных данных без индексов и служебной
          информации SQLite.
        </p>
      </details>
    </>
  );
}

function cleanupOptions({ snapshots, database, disk, compact }: StorageUsage) {
  const { temporary } = snapshots;
  return {
    temporary: {
      title: "Временные снимки SQL",
      caption: "Результаты без закрепления · " + format.format(temporary.count),
      available: temporary.count > 0,
      volume: size(temporary.bytes),
      warning:
        "Строки пропадут без возможности отмены. Ссылки из чатов, открытых вкладок и несохранённых отчётов могут перестать работать. Сохраните нужное на доске или в Markdown. При повторном запуске SQL данные могут отличаться.",
      confirm: "Удалить снимки",
      done:
        "Временные снимки удалены. В квоте SQL освободилось " +
        size(temporary.bytes) +
        ". Размер файла базы может остаться прежним.",
    },
    duckdb: {
      title: "Кэш снимков DuckDB",
      caption: "Временные таблицы из сохранённых результатов",
      available: disk.cache > 0,
      volume: size(disk.cache),
      warning:
        "Запросы к временным таблицам перестанут работать. Попросите агента создать таблицы заново из исходных снимков. Для удалённых снимков придётся повторить SQL.",
      confirm: "Удалить таблицы",
      done: "Временные таблицы DuckDB удалены. Исходные снимки сохранены.",
    },
    metadata: {
      title: "Кэш схем подключений",
      caption: "Сведения о схемах, таблицах и столбцах",
      available: database.metadata > 0,
      volume: size(database.metadata),
      warning:
        "При следующей загрузке структуры и подсказок понадобится доступ к источнику. Без подключения часть подсказок будет недоступна. Настройки и пароли сохранятся.",
      confirm: "Очистить кэш",
      done: "Кэш схем очищен. Сведения загрузятся при обращении к источнику.",
    },
    compact: {
      title: "Сжатие базы SQLite",
      caption:
        "Свободные страницы · " +
        size(database.reusable) +
        "   /   Журнал · " +
        size(compact.walBytes),
      available: database.reusable + compact.walBytes > 0,
      volume: "≈ " + size(compact.estimatedSavings),
      warning:
        "Данные сохранятся. Пока идёт сжатие, проект может не отвечать. Дождитесь окончания операции." +
        (compact.scratchBytes
          ? " Для работы нужно до " +
            size(compact.scratchBytes) +
            " свободного места."
          : "") +
        " Итоговый размер зависит от содержимого журнала.",
      confirm: "Сжать базу",
      done: "Сжатие завершено.",
    },
  };
}

function Cleanup({
  usage,
  busy,
  onCancel,
  onConfirm,
}: {
  usage: StorageUsage;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (action: StorageAction) => void;
}) {
  const [selected, select] = useState<StorageAction>();
  const options = cleanupOptions(usage);
  const choice = selected && options[selected];
  return (
    <>
      <div className="color-settings-heading">
        <div>
          <h3>Очистка хранилища</h3>
          <p>
            Выберите одно действие. Файлы проекта, чаты, история SQL,
            закреплённые снимки и результаты активных или приостановленных
            запросов сохранятся.
          </p>
        </div>
        <button
          type="button"
          className="button"
          onClick={onCancel}
          disabled={busy}
        >
          <ArrowLeft size={15} /> К обзору
        </button>
      </div>
      <div
        className="storage-options"
        role="radiogroup"
        aria-label="Что очистить"
      >
        {storageActions.map((action) => {
          const option = options[action];
          return (
            <label key={action}>
              <input
                type="radio"
                name="storage-action"
                checked={selected === action}
                disabled={busy || !option.available}
                aria-label={option.title}
                onChange={() => select(action)}
              />
              <span>
                {option.title}
                <small>{option.caption}</small>
              </span>
              <strong>{option.volume}</strong>
            </label>
          );
        })}
      </div>
      <div className="storage-review" aria-live="polite">
        {selected && choice ? (
          <>
            <div>
              <Warning size={18} />
              <div>
                <strong>Что изменится</strong>
                <p>{choice.warning}</p>
              </div>
            </div>
            <div className="storage-buttons">
              <button
                type="button"
                className="button"
                onClick={onCancel}
                disabled={busy}
              >
                Отмена
              </button>
              <button
                type="button"
                className={
                  selected === "temporary" || selected === "duckdb"
                    ? "button danger"
                    : "button primary"
                }
                disabled={busy}
                onClick={() => onConfirm(selected)}
              >
                {busy && <Spinner />}
                {choice.confirm}
              </button>
            </div>
          </>
        ) : (
          <p className="color-settings-note">
            {storageActions.some((action) => options[action].available)
              ? "После удаления снимков или кэша схем место внутри базы можно использовать повторно. Чтобы уменьшить файл на диске, отдельно сожмите базу."
              : "Сейчас здесь нечего очищать."}
          </p>
        )}
      </div>
    </>
  );
}

export default function StorageSettings() {
  const [usage, setUsage] = useState<StorageUsage>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; before?: number }>();
  const saved =
    notice?.before !== undefined && usage
      ? notice.before - usage.disk.database - usage.compact.walBytes
      : undefined;
  async function confirm(action: StorageAction) {
    if (!usage || busy) return;
    setBusy(true);
    try {
      await api<void>("/api/settings/storage/cleanup", {
        method: "POST",
        body: JSON.stringify({ action, revision: usage.cleanup[action] }),
      });
      setNotice({
        text: cleanupOptions(usage)[action].done,
        before:
          action === "compact"
            ? usage.disk.database + usage.compact.walBytes
            : undefined,
      });
      setUsage(undefined);
      setLoading(true);
      setAttempt((n) => n + 1);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason
          : new Error("Не удалось выполнить очистку. Обновите отчёт."),
      );
    } finally {
      setBusy(false);
      setReview(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    setLoading(true);
    void api<StorageUsage>("/api/settings/storage", {
      signal: controller.signal,
    })
      .then(
        (result) => {
          if (!controller.signal.aborted) setUsage(result);
        },
        (reason) => {
          if (!controller.signal.aborted) setError(reason);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [attempt]);

  if (review && usage)
    return (
      <Cleanup
        usage={usage}
        busy={busy}
        onCancel={() => setReview(false)}
        onConfirm={confirm}
      />
    );

  return (
    <>
      <div className="color-settings-heading">
        <div>
          <h3>Хранилище проекта</h3>
          <p>
            Локальные документы и данные Miracle. Удалённые файлы Jupyter и
            папка Git не учитываются.
          </p>
        </div>
        <div className="storage-buttons">
          <button
            type="button"
            className="button"
            disabled={loading}
            onClick={() => {
              setNotice(undefined);
              setAttempt((n) => n + 1);
            }}
          >
            {loading ? <Spinner /> : <ArrowClockwise size={15} />}
            {error ? "Повторить" : "Обновить"}
          </button>
          <button
            type="button"
            className="button"
            disabled={loading || !!error || !usage}
            onClick={() => {
              setNotice(undefined);
              setReview(true);
            }}
          >
            <Broom size={15} /> Очистить…
          </button>
        </div>
      </div>
      {notice && (
        <div role="status" className="storage-success">
          <CheckCircle size={18} />
          <span>
            {notice.text}
            {saved !== undefined &&
              (saved > 0
                ? " База и журнал занимают на " + size(saved) + " меньше."
                : " Объём базы и журнала не уменьшился.")}
          </span>
        </div>
      )}
      {error && <ErrorBox error={error} />}
      {usage && <Report usage={usage} />}
    </>
  );
}
