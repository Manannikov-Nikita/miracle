import { useEffect, useState, type ReactNode } from "react";

export function NumberField({
  label,
  ariaLabel = label,
  inlineUnit,
  icon,
  value,
  min,
  max,
  step = 1,
  disabled,
  onChange,
}: {
  label: string;
  ariaLabel?: string;
  inlineUnit?: string;
  icon?: ReactNode;
  value: number | undefined;
  min: number;
  max: number;
  step?: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const current = value === undefined ? "" : String(value);
  const [draft, setDraft] = useState(current);
  useEffect(() => setDraft(current), [current]);
  const number = Number(draft);
  const valid =
    (value === undefined && draft === "") ||
    draft.trim() !== "" &&
    Number.isFinite(number) &&
    number >= min &&
    number <= max;
  return (
    <label
      className={inlineUnit ? "board-number-with-unit" : undefined}
      title={inlineUnit || icon ? label : undefined}
    >
      {icon}
      {!inlineUnit && !icon && label}
      <input
        type="number"
        aria-label={ariaLabel}
        aria-invalid={!valid || undefined}
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={value === undefined ? "—" : undefined}
        disabled={disabled}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          const number = Number(next);
          if (
            next.trim() !== "" &&
            Number.isFinite(number) &&
            number >= min &&
            number <= max
          )
            onChange(number);
        }}
        onBlur={() => setDraft(current)}
        onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter") {
            event.preventDefault();
            setDraft(current);
            event.currentTarget.blur();
          }
        }}
      />
      {inlineUnit && <span aria-hidden="true">{inlineUnit}</span>}
    </label>
  );
}
