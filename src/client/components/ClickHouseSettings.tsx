import { useId, useLayoutEffect, useRef, useState } from "react";
import { Plus, Trash } from "@phosphor-icons/react";
import { CLICKHOUSE_SETTING_CATALOG } from "../../shared/clickhouse-options";
import { clickHouseSettingError } from "../../shared/clickhouse-setting-validation";
import { IconButton } from "./UI";

type Setting = { id: string; name: string; value: string; saved?: boolean };
type CatalogEntry = { name: string; label?: string };

function rowError(row: Setting, rows: Setting[]) {
  const name = row.name.trim();
  if (!row.saved && !name && !row.value) return;
  if (!name) return "Укажите имя параметра.";
  if (rows.some(other => other !== row && other.name.trim() === name))
    return "Такой параметр уже указан.";
  return clickHouseSettingError(name, row.value);
}

function SettingName({
  value, label, catalog, used, disabled, errorId, onChange, onConfirm,
}: {
  value: string;
  label: string;
  catalog: readonly CatalogEntry[];
  used: ReadonlySet<string>;
  disabled: boolean;
  errorId?: string;
  onChange: (value: string) => void;
  onConfirm: () => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const query = value.trim().toLowerCase();
  const suggest = () => catalog
    .filter(item => !used.has(item.name) &&
      (item.name.toLowerCase().includes(query) || item.label?.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.name.toLowerCase().startsWith(query)) - Number(a.name.toLowerCase().startsWith(query)))
    .slice(0, 8);
  const choices = open && !disabled ? suggest() : [];
  const expanded = choices.length > 0;
  const active = expanded && choices[highlighted];
  const activeId = active ? listId + "-" + highlighted : undefined;
  useLayoutEffect(() => {
    if (activeId)
      document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);
  const choose = (entry: CatalogEntry) => {
    onChange(entry.name);
    setOpen(false);
    setHighlighted(-1);
  };
  return (
    <div className="connection-setting-name">
      <input
        role="combobox"
        aria-label={label}
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={activeId}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        autoComplete="off"
        spellCheck={false}
        placeholder="Имя параметра"
        value={value}
        disabled={disabled}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setHighlighted(-1);
        }}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setHighlighted(-1);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape" && expanded) {
            event.preventDefault();
            event.stopPropagation();
            setOpen(false);
            setHighlighted(-1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (active) choose(active);
            onConfirm();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const count = (open ? choices : suggest()).length;
            if (!count) return;
            event.preventDefault();
            setOpen(true);
            const next = event.key === "ArrowDown"
              ? (highlighted + 1) % count
              : highlighted > 0 ? highlighted - 1 : count - 1;
            setHighlighted(next);
          }
        }}
      />
      {expanded && (
        <div className="connection-setting-suggestions" id={listId} role="listbox" aria-label="Параметры ClickHouse">
          {choices.map((entry, index) => (
            <div
              key={entry.name}
              id={listId + "-" + index}
              role="option"
              aria-selected={highlighted === index}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(entry)}
            >
              <strong>{entry.name}</strong>
              {entry.label && <small>{entry.label}</small>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function ClickHouseSettings({
  settings,
  names,
  disabled = false,
  onChange,
  onError,
}: {
  settings: Record<string, string>;
  names: readonly string[];
  disabled?: boolean;
  onChange: (settings: Record<string, string>) => void;
  onError: (error: string | undefined) => void;
}) {
  const [rows, setRows] = useState<Setting[]>(() =>
    Object.entries(settings).map(([name, value]) => ({
      id: crypto.randomUUID(), name, value, saved: true,
    })),
  );
  const errors = rows.map(row => rowError(row, rows));
  const firstError = errors.find(Boolean);
  const pendingFocus = useRef<string | null>(null);
  const group = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => onError(firstError), [firstError, onError]);
  useLayoutEffect(() => () => onError(undefined), [onError]);
  useLayoutEffect(() => {
    const next = pendingFocus.current;
    if (!next) return;
    pendingFocus.current = null;
    group.current?.querySelector<HTMLInputElement>(
      `[data-setting-id="${next}"] [role="combobox"]`,
    )?.focus();
  }, [rows]);
  const catalog = [
    ...CLICKHOUSE_SETTING_CATALOG,
    ...names.filter(name => !CLICKHOUSE_SETTING_CATALOG.some(item => item.name === name))
      .map(name => ({ name })),
  ];
  function update(next: Setting[]) {
    setRows(next);
    if (next.some(row => rowError(row, next))) return;
    const valid = Object.fromEntries(next.filter(row => row.name.trim())
      .map(row => [row.name.trim(), row.value]));
    if (Object.keys(valid).length !== Object.keys(settings).length ||
      Object.entries(valid).some(([name, value]) => !Object.hasOwn(settings, name) || settings[name] !== value))
      onChange(valid);
  }
  return (
    <div className="connection-settings" ref={group} role="group" aria-label="Параметры запроса ClickHouse">
      {rows.length > 0 && (
        <div className="connection-setting connection-setting-headings" aria-hidden="true">
          <span>Параметр</span><span>Значение</span>
        </div>
      )}
      {rows.map((row, index) => {
        const error = errors[index];
        const errorId = error && id + "-" + row.id;
        const valueId = id + "-value-" + row.id;
        const name = row.name.trim();
        const patch = (change: Partial<Setting>) =>
          update(rows.map(item => item === row ? { ...item, ...change } : item));
        return (
          <div className="connection-setting" key={row.id} data-setting-id={row.id}>
            <SettingName
              label={`Параметр ClickHouse ${index + 1}`}
              value={row.name}
              used={new Set(rows.filter(other => other !== row).map(other => other.name.trim()))}
              catalog={catalog}
              errorId={errorId}
              disabled={disabled}
              onChange={(value) => patch({ name: value })}
              onConfirm={() => document.getElementById(valueId)?.focus()}
            />
            <input
              id={valueId}
              aria-label={name ? `Значение ${name}` : `Значение параметра ${index + 1}`}
              aria-invalid={error ? true : undefined}
              aria-describedby={errorId}
              autoComplete="off"
              spellCheck={false}
              placeholder="Значение"
              value={row.value}
              disabled={disabled}
              onChange={(event) => patch({ value: event.target.value })}
            />
            <IconButton
              label={name ? `Удалить параметр ${name}` : `Удалить строку ${index + 1}`}
              onClick={() => update(rows.filter(item => item !== row))}
              disabled={disabled}
            >
              <Trash size={15} aria-hidden="true" />
            </IconButton>
            {error && <small className="connection-setting-error" id={errorId}>{error}</small>}
          </div>
        );
      })}
      <button
        type="button"
        className="button small connection-setting-add"
        aria-label="Добавить параметр ClickHouse"
        disabled={disabled}
        onClick={() => {
          const id = crypto.randomUUID();
          pendingFocus.current = id;
          setRows([...rows, { id, name: "", value: "" }]);
        }}
      >
        <Plus size={14} aria-hidden="true" /> Добавить параметр
      </button>
    </div>
  );
}
