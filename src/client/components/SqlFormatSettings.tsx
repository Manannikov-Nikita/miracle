import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useId, useMemo, useState } from "react";
import type { Engine } from "../../shared/types";
import AgentSqlPreview from "../agents/AgentSqlPreview";
import { formatSql } from "../sql-files";
import {
  defaultSqlFormat,
  saveSqlFormatPreferences,
  useSqlFormatPreferences,
  type SqlFormatPreferences,
} from "../sql-format-preferences";
import { Select } from "./Select";
import "./sql-format-settings.css";

const example = `select region as area, sum(amount) as total FROM sales
where day = {{date}} and amount > 0 GROUP BY region;
SELECT COUNT(*) from sales;`;

const engines = [
  { value: "trino", label: "Trino" },
  { value: "clickhouse", label: "ClickHouse" },
  { value: "duckdb", label: "DuckDB" },
];

function FormatChoice<T extends string | number>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (choice: T) => void;
}) {
  const id = useId();
  return (
    <div className="sql-format-choice">
      <label htmlFor={id}>{label}</label>
      <Select
        id={id}
        value={String(value)}
        options={options.map(([key, title]) => ({
          value: String(key),
          label: title,
        }))}
        onValueChange={(next) => {
          const choice = options.find(([key]) => String(key) === next);
          if (choice) onChange(choice[0]);
        }}
      />
    </div>
  );
}

export default function SqlFormatSettings() {
  const settings = useSqlFormatPreferences();
  const [engine, setEngine] = useState<Engine>("trino");
  const [failed, setFailed] = useState(false);
  const preview = useMemo(
    () => formatSql(example, engine, settings),
    [engine, settings],
  );
  const save = (next: SqlFormatPreferences | null) =>
    setFailed(!saveSqlFormatPreferences(next));
  const isDefault = (
    Object.keys(defaultSqlFormat) as (keyof SqlFormatPreferences)[]
  ).every((key) => settings[key] === defaultSqlFormat[key]);

  return (
    <>
      <div className="color-settings-heading sql-format-heading">
        <div>
          <h3>Форматирование SQL</h3>
          <p>Применяется по команде «Форматировать SQL» (⌥⌘L / Ctrl+Alt+L).</p>
        </div>
        <button
          type="button"
          className="button small"
          disabled={isDefault}
          onClick={() => save(null)}
        >
          <ArrowCounterClockwise size={14} aria-hidden />
          Сбросить
        </button>
      </div>
      {failed && (
        <p className="color-settings-error" role="alert">
          Не удалось сохранить настройки форматирования в браузере.
        </p>
      )}
      <div className="sql-format-layout">
        <div className="sql-format-controls">
          <FormatChoice
            label="Отступ"
            value={settings.indent}
            options={[
              [2, "2 пробела"],
              [4, "4 пробела"],
              [8, "8 пробелов"],
              ["tab", "Табуляция"],
            ]}
            onChange={(indent) => save({ ...settings, indent })}
          />
          <FormatChoice
            label="Ключевые слова"
            value={settings.keywordCase}
            options={[
              ["upper", "SELECT, FROM"],
              ["lower", "select, from"],
              ["preserve", "Как в запросе"],
            ]}
            onChange={(keywordCase) => save({ ...settings, keywordCase })}
          />
          <FormatChoice
            label="Функции Trino и DuckDB"
            value={settings.functionCase}
            options={[
              ["upper", "SUM(), COUNT()"],
              ["lower", "sum(), count()"],
              ["preserve", "Как в запросе"],
            ]}
            onChange={(functionCase) => save({ ...settings, functionCase })}
          />
          <FormatChoice
            label="Положение AND и OR"
            value={settings.logicalOperatorNewline}
            options={[
              ["before", "В начале строки"],
              ["after", "В конце строки"],
            ]}
            onChange={(logicalOperatorNewline) =>
              save({ ...settings, logicalOperatorNewline })
            }
          />
          <FormatChoice
            label="Между запросами"
            value={settings.linesBetweenQueries}
            options={[
              [0, "Без пустых строк"],
              [1, "1 пустая строка"],
              [2, "2 пустые строки"],
              [3, "3 пустые строки"],
            ]}
            onChange={(linesBetweenQueries) =>
              save({ ...settings, linesBetweenQueries })
            }
          />
          <label className="sql-format-align">
            <input
              type="checkbox"
              checked={settings.alignAliases}
              onChange={(event) =>
                save({ ...settings, alignAliases: event.target.checked })
              }
            />
            Выравнивать AS в SELECT
          </label>
        </div>
        <section className="sql-format-preview" aria-label="Предпросмотр SQL">
          <div className="sql-format-preview-heading">
            <span>Предпросмотр</span>
            <Select
              aria-label="Диалект предпросмотра"
              options={engines}
              value={engine}
              onValueChange={(next) => setEngine(next as Engine)}
            />
          </div>
          <AgentSqlPreview sql={preview} />
          {engine === "clickhouse" && (
            <p className="color-settings-note">
              В ClickHouse регистр имён функций сохраняется.
            </p>
          )}
        </section>
      </div>
      <p className="color-settings-note">
        Настройки сохраняются сразу в этом браузере для всех SQL-вкладок.
      </p>
    </>
  );
}
