import { ArrowCounterClockwise } from "@phosphor-icons/react";
import { useId, useMemo, useState } from "react";
import type { Engine } from "../../shared/types";
import AgentSqlPreview from "../agents/AgentSqlPreview";
import { formatSql } from "../sql-files";
import {
  defaultSqlFormat,
  MIN_SQL_WIDTH,
  MAX_SQL_WIDTH,
  saveSqlFormatPreferences,
  useSqlFormatPreferences,
  type FormatKey,
  type SqlFormatPreferences,
} from "../sql-format-preferences";
import { Select } from "./Select";
import "./sql-format-settings.css";

const example = `with sales_data as (
  select region, price * qty + tax as amount FROM sales
  where day = {{date}} and qty > 0
)
select region as area, sum(amount) as total from sales_data GROUP BY region;
SELECT ROUND(12.345, 2);`;

const scopes = [
  { engine: undefined, label: "Общие" },
  { engine: "clickhouse", label: "ClickHouse" },
  { engine: "trino", label: "Trino" },
  { engine: "duckdb", label: "DuckDB" },
] as const;

const labels: Record<FormatKey, string> = {
  indent: "Отступ",
  keywordCase: "Ключевые слова",
  functionCase: "Регистр функций",
  maxLineLength: "Длина строки",
  cteParentheses: "Открывающая скобка CTE",
  cteBody: "Текст после скобки CTE",
  logicalOperatorNewline: "Положение AND и OR",
  linesBetweenQueries: "Между запросами",
  alignAliases: "Выравнивать AS в SELECT",
};

function LineWidth({
  id,
  value,
  onChange,
}: {
  id: string;
  value: number;
  onChange: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <div className="sql-format-width">
      <input
        id={id}
        type="number"
        placeholder="Авто"
        min={MIN_SQL_WIDTH}
        max={MAX_SQL_WIDTH}
        aria-describedby={id + "-hint"}
        value={draft ?? (value || "")}
        onChange={({ currentTarget }) => {
          setDraft(currentTarget.value);
          if (currentTarget.validity.valid)
            onChange(currentTarget.valueAsNumber || 0);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={() => setDraft(undefined)}
      />
      <span id={id + "-hint"}>
        {MIN_SQL_WIDTH}–{MAX_SQL_WIDTH} знаков
      </span>
    </div>
  );
}

export default function SqlFormatSettings() {
  const id = useId();
  const [engine, setEngine] = useState<Engine>();
  const { settings, overrides } = useSqlFormatPreferences(engine);
  const [failed, setFailed] = useState(false);
  const preview = useMemo(
    () => formatSql(example, engine ?? "trino", settings),
    [engine, settings],
  );
  const save = (changes: Partial<SqlFormatPreferences> | null) =>
    setFailed(!saveSqlFormatPreferences(engine, changes));
  const isDefault = engine
    ? Object.keys(overrides).length === 0
    : (Object.keys(defaultSqlFormat) as FormatKey[]).every(
        (key) => settings[key] === defaultSqlFormat[key],
      );

  function resetField(key: FormatKey) {
    if (!(key in overrides)) return null;
    return (
      <button
        type="button"
        className="sql-format-inherit"
        title="Вернуть общее значение"
        aria-label={"Вернуть общее значение: " + labels[key]}
        onClick={() => save({ [key]: undefined })}
      >
        <ArrowCounterClockwise size={13} aria-hidden />
        Вернуть
      </button>
    );
  }

  function fieldLabel(key: FormatKey) {
    return (
      <div className="sql-format-label">
        <label htmlFor={id + key}>{labels[key]}</label>
        {resetField(key)}
      </div>
    );
  }

  function choice<
    K extends Exclude<FormatKey, "alignAliases" | "maxLineLength">,
  >(key: K, options: [SqlFormatPreferences[K], string][]) {
    const fixed = engine === "clickhouse" && key === "functionCase";
    return (
      <div className="sql-format-choice">
        {fieldLabel(key)}
        <Select
          id={id + key}
          disabled={fixed}
          value={fixed ? "preserve" : String(settings[key])}
          options={options.map(([value, label]) => ({
            value: String(value),
            label,
          }))}
          onValueChange={(next) => {
            const option = options.find(([value]) => String(value) === next);
            if (option) save({ [key]: option[0] });
          }}
        />
      </div>
    );
  }

  return (
    <div className="sql-format-settings">
      <div className="color-settings-heading sql-format-heading">
        <div>
          <h3>Форматирование SQL</h3>
          <p>
            {engine
              ? "Неизменённые параметры берутся из общих настроек."
              : "Общие настройки действуют во всех диалектах."}
          </p>
        </div>
        <button
          type="button"
          className="button small"
          disabled={isDefault}
          title={
            engine
              ? "Вернуть общие значения для этого диалекта"
              : "Сбросить общие настройки"
          }
          onClick={() => save(null)}
        >
          <ArrowCounterClockwise size={14} aria-hidden />
          Сбросить
        </button>
      </div>
      <div className="sql-format-scopes" role="group" aria-label="Диалект SQL">
        {scopes.map((item) => (
          <button
            type="button"
            key={item.label}
            aria-pressed={engine === item.engine}
            onClick={() => {
              setEngine(item.engine);
              setFailed(false);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>
      {failed && (
        <p className="color-settings-error" role="alert">
          Не удалось сохранить настройки форматирования в браузере.
        </p>
      )}
      <div className="sql-format-layout">
        <div className="sql-format-controls">
          {choice("indent", [
            [2, "2 пробела"],
            [4, "4 пробела"],
            [8, "8 пробелов"],
            ["tab", "Табуляция"],
          ])}
          {choice("keywordCase", [
            ["upper", "SELECT, FROM"],
            ["lower", "select, from"],
            ["preserve", "Как в запросе"],
          ])}
          {choice("functionCase", [
            ["upper", "SUM(), COUNT()"],
            ["lower", "sum(), count()"],
            ["preserve", "Как в запросе"],
          ])}
          <div className="sql-format-choice">
            {fieldLabel("maxLineLength")}
            <LineWidth
              key={engine ?? "general"}
              id={id + "maxLineLength"}
              value={settings.maxLineLength}
              onChange={(maxLineLength) => save({ maxLineLength })}
            />
          </div>
          {choice("cteParentheses", [
            ["sameLine", "После AS"],
            ["newLine", "С новой строки"],
          ])}
          {choice("cteBody", [
            ["fit", "В той же строке, если помещается"],
            ["newLine", "Всегда с новой строки"],
          ])}
          {choice("logicalOperatorNewline", [
            ["before", "В начале строки"],
            ["after", "В конце строки"],
          ])}
          {choice("linesBetweenQueries", [
            [0, "Без пустых строк"],
            [1, "1 пустая строка"],
            [2, "2 пустые строки"],
            [3, "3 пустые строки"],
          ])}
          <div className="sql-format-label">
            <label className="sql-format-align">
              <input
                type="checkbox"
                checked={settings.alignAliases}
                onChange={(event) =>
                  save({ alignAliases: event.target.checked })
                }
              />
              {labels.alignAliases}
            </label>
            {resetField("alignAliases")}
          </div>
        </div>
        <section className="sql-format-preview" aria-label="Предпросмотр SQL">
          <div className="sql-format-preview-heading">
            <span>Предпросмотр</span>
            <span>⌥⌘L / Ctrl+Alt+L</span>
          </div>
          <AgentSqlPreview sql={preview} />
          {engine === "clickhouse" && (
            <p className="color-settings-note">
              ClickHouse сохраняет регистр имён функций.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
