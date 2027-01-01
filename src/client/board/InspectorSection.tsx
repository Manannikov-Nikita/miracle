import { useId, type ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react";

export default function InspectorSection({
  name,
  label = name,
  value = "",
  title = value,
  defaultOpen,
  children,
}: {
  name: string;
  label?: ReactNode;
  value?: string;
  title?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const valueId = useId();
  return (
    <details className="board-inspector-section" open={defaultOpen}>
      <summary aria-label={name} aria-describedby={value ? valueId : undefined}>
        <CaretRight size={12} aria-hidden="true" />
        <span>{label}</span>
        {value && (
          <span
            id={valueId}
            className="board-inspector-section-value"
            title={title}
          >
            {value}
          </span>
        )}
      </summary>
      <div className="board-inspector-section-fields">{children}</div>
    </details>
  );
}
