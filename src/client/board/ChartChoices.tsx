import { useId, type ReactNode } from "react";

// Keep a single tab stop per setting. Native radios handle arrows and expose
// the selected option even when the visible control is just a pictogram.
export default function ChartChoices<T extends string | number>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly {
    value: T;
    label: string;
    icon?: ReactNode;
    hint?: string;
  }[];
  disabled?: boolean;
  onChange: (choice: T) => void;
}) {
  const name = useId();
  return (
    <div className="chart-choice-group" role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label
          key={option.value}
          data-tooltip={option.hint ?? (option.icon ? option.label : undefined)}
        >
          <input
            type="radio"
            name={name}
            aria-label={option.label}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          {option.icon ?? option.label}
        </label>
      ))}
    </div>
  );
}
