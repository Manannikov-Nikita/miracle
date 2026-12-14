import {
  ArrowCounterClockwise,
  MagnifyingGlass,
  X,
} from "@phosphor-icons/react";
import { useId, useMemo, useRef, useState } from "react";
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

import {
  formatFields,
  formatSections,
  type FormatSection,
} from "./sql-format-fields";

const scopes = [
  { engine: undefined, label: "Общие" },
  { engine: "clickhouse", label: "ClickHouse" },
  { engine: "trino", label: "Trino" },
  { engine: "duckdb", label: "DuckDB" },
  { engine: "jdbc", label: "JDBC" },
] as const;

const fixedCase = new Set<FormatKey>([
  "functionCase",
  "identifierCase",
  "dataTypeCase",
]);

function searchGroups(text: string) {
  const terms = text.trim().toLowerCase().split(/\s+/);
  const seen = new Set<FormatKey>();
  return formatSections.flatMap((section) =>
    section.groups.flatMap(([title, keys]) => {
      const matches = keys.filter((key) => {
        if (seen.has(key)) return false;
        const label = [title, section.label, formatFields[key][0]]
          .join(" ")
          .toLowerCase();
        if (!terms.every((term) => label.includes(term))) return false;
        seen.add(key);
        return true;
      });
      return matches.length
        ? [{ title: title || section.label, keys: matches, section }]
        : [];
    }),
  );
}

function LineWidth({
  disabled,
  id,
  value,
  onChange,
}: {
  disabled: boolean;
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
        disabled={disabled}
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
  const [sectionLabel, setSectionLabel] = useState(formatSections[0].label);
  const section =
    formatSections.find((item) => item.label === sectionLabel) ??
    formatSections[0];
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const [activeField, setActiveField] = useState<FormatKey>();
  const filtering = search.trim().length > 0;
  const groups = filtering
    ? searchGroups(search)
    : section.groups.map(([title, keys]) => ({ title, keys, section }));
  const current =
    (activeField &&
      groups.find((g) => g.keys.includes(activeField))?.section) ||
    groups[0]?.section ||
    section;
  const preview = useMemo(() => {
    try {
      return formatSql(current.example, engine ?? "trino", settings);
    } catch {
      return null;
    }
  }, [engine, settings, current]);
  function showSection(next: FormatSection) {
    setSectionLabel(next.label);
    setSearch("");
    setActiveField(undefined);
  }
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
        aria-label={"Вернуть общее значение: " + formatFields[key][0]}
        onClick={() => save({ [key]: undefined })}
      >
        <ArrowCounterClockwise size={13} aria-hidden />
        Вернуть
      </button>
    );
  }

  function field(key: FormatKey) {
    const [label, choices] = formatFields[key];
    const value = settings[key];
    const fixed = engine === "clickhouse" && fixedCase.has(key);
    const disabled =
      fixed ||
      (settings.disabled && key !== "disabled") ||
      (key === "caseIndentWhen" && !settings.caseWrapWhen) ||
      (key === "caseAlignThen" &&
        (!settings.caseWrapWhen || settings.caseWrapThen)) ||
      (key === "caseAlignElse" &&
        !settings.caseAlignThen &&
        !settings.caseWrapThen);
    const onFocus = () => {
      if (filtering) setActiveField(key);
    };
    if (typeof value === "boolean")
      return (
        <div key={key} className="sql-format-label" onFocus={onFocus}>
          <label className="sql-format-align">
            <input
              type="checkbox"
              checked={value}
              disabled={disabled}
              onChange={(event) => save({ [key]: event.target.checked })}
            />
            {label}
          </label>
          {resetField(key)}
        </div>
      );
    return (
      <div className="sql-format-choice" key={key} onFocus={onFocus}>
        <div className="sql-format-label">
          <label htmlFor={id + key}>{label}</label>
          {resetField(key)}
        </div>
        {key === "maxLineLength" ? (
          <LineWidth
            key={engine ?? "general"}
            id={id + key}
            disabled={disabled}
            value={settings.maxLineLength}
            onChange={(maxLineLength) => save({ maxLineLength })}
          />
        ) : (
          choices && (
            <Select
              id={id + key}
              disabled={disabled}
              value={fixed ? "preserve" : String(value)}
              options={choices.map(([v, label]) => ({
                value: String(v),
                label,
              }))}
              onValueChange={(next) => {
                const found = choices.find(([v]) => String(v) === next);
                if (found) save({ [key]: found[0] });
              }}
            />
          )
        )}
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
      <div
        role="group"
        aria-label="Правила форматирования"
        className="sql-format-sections"
      >
        {formatSections.map((item) => (
          <button
            type="button"
            key={item.label}
            aria-pressed={!filtering && item === section}
            onClick={() => showSection(item)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="sql-format-layout">
        <div className="sql-format-sidebar">
          <div className="sql-format-filter">
            <MagnifyingGlass size={15} aria-hidden />
            <input
              ref={searchInput}
              data-escape-scope={search ? true : undefined}
              aria-label="Поиск правил форматирования"
              placeholder="Найти настройку"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setActiveField(undefined);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && search) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearch("");
                }
              }}
            />
            {search && (
              <button
                type="button"
                aria-label="Очистить поиск настроек"
                onClick={() => {
                  setSearch("");
                  searchInput.current?.focus();
                }}
              >
                <X size={14} />
              </button>
            )}
          </div>
          <div
            className="sql-format-controls"
            key={filtering ? search : section.label}
          >
            {groups.map(({ title, keys }) => (
              <div key={keys[0]} className="sql-format-group">
                {title && <h4>{title}</h4>}
                {keys.map(field)}
              </div>
            ))}
            {!groups.length && (
              <p className="color-settings-note" role="status">
                Таких настроек нет
              </p>
            )}
          </div>
        </div>
        <section
          className="sql-format-preview"
          aria-label="Предпросмотр SQL"
          style={{ tabSize: settings.tabSize }}
        >
          <div className="sql-format-preview-heading">
            <span>Предпросмотр</span>
            <span>⌥⌘L / Ctrl+Alt+L</span>
          </div>
          {preview === null ? (
            <p className="color-settings-note" role="alert">
              Не удалось отформатировать пример
            </p>
          ) : (
            <AgentSqlPreview
              key={current.label}
              sql={preview}
              highlightChanges
            />
          )}
          {settings.disabled && (
            <p className="color-settings-note">
              Форматирование отключено. Показываем исходный SQL.
            </p>
          )}
          {engine === "clickhouse" &&
            groups.some((g) => g.keys.some((k) => fixedCase.has(k))) && (
              <p className="color-settings-note">
                ClickHouse сохраняет регистр имён, функций и типов данных.
              </p>
            )}
        </section>
      </div>
    </div>
  );
}
