import { useEffect, useState, type ReactNode } from "react";
import { Select } from "../components/Select";

export type Option = { value: string; label: string; disabled?: boolean };

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="table-setting-field" data-unlabeled={!label || undefined}>
      {label && <span>{label}</span>}
      {children}
    </label>
  );
}

export function Choice({
  label,
  caption = label,
  value,
  options,
  disabled,
  change,
  placeholder,
}: {
  label: string;
  caption?: string;
  value: string;
  options: Option[];
  disabled: boolean;
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <Field label={caption}>
      <Select
        aria-label={label}
        value={value}
        placeholder={placeholder}
        options={options}
        disabled={disabled}
        onValueChange={change}
      />
    </Field>
  );
}

// Commit on blur/Enter so an empty or incomplete numerical draft never reaches persisted state.
export function Draft({
  label,
  caption = label,
  unit,
  value,
  change,
  disabled,
  numeric,
  min,
  max,
  integer = false,
  allowEmpty = true,
  commitUnchanged = false,
  validate,
  placeholder,
  maxLength = 200,
}: {
  label: string;
  caption?: string;
  unit?: string;
  value: string;
  change: (value: string) => void;
  disabled: boolean;
  numeric?: boolean;
  min?: number;
  max?: number;
  integer?: boolean;
  allowEmpty?: boolean;
  commitUnchanged?: boolean;
  validate?: (value: string) => string | undefined;
  placeholder?: string;
  maxLength?: number;
}) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  const validationError = validate?.(draft);
  useEffect(() => {
    setDraft(value);
    setInvalid(false);
  }, [value]);
  const commit = () => {
    if (disabled || (!commitUnchanged && draft === value) || validationError)
      return;
    const next = numeric ? draft.trim() : draft;
    const number = Number(next);
    if (
      numeric &&
      ((next === "" && !allowEmpty) ||
        (next !== "" &&
          (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(next) ||
            !Number.isFinite(number) ||
            (integer && !Number.isInteger(number)) ||
            (min !== undefined && number < min) ||
            (max !== undefined && number > max))))
    ) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    change(next);
  };
  const input = (
    <input
      aria-label={label}
      aria-invalid={invalid || !!validationError || undefined}
      disabled={disabled}
      value={draft}
      inputMode={integer ? "numeric" : numeric ? "decimal" : undefined}
      placeholder={placeholder}
      maxLength={numeric ? 100 : maxLength}
      onChange={(e) => {
        setDraft(e.target.value);
        setInvalid(false);
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          setDraft(value);
          setInvalid(false);
        }
      }}
    />
  );
  return (
    <Field label={caption}>
      {unit ? (
        <span className="board-number-with-unit">
          {input}
          <span aria-hidden="true">{unit}</span>
        </span>
      ) : (
        input
      )}
      {validationError && (
        <span className="table-setting-error" role="alert">
          {validationError}
        </span>
      )}
      {invalid && (
        <span className="table-setting-error" role="alert">
          {integer ? "Целое число" : "Число"}
          {min !== undefined ? ` от ${min}` : ""}
          {max !== undefined ? ` до ${max}` : ""}
        </span>
      )}
    </Field>
  );
}
