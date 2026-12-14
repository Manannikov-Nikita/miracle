import { useLayoutEffect, useRef } from "react";
import {
  Function as FunctionIcon,
  Hash,
  MagnifyingGlass,
} from "@phosphor-icons/react";
import { columnTypes } from "./sql-column-types";
import {
  formatVisualFormulaColumnReference,
  normalizeVisualFormulaQuotes,
} from "../../shared/visual-table-formula";
import type {
  SqlFormulaFunctionSuggestion,
  SqlFormulaOperatorSuggestion,
  SqlFormulaSuggestion,
} from "./sql-formula-suggestions";
import "./sql-table-formula-suggestions.css";

type Props = {
  listId: string;
  items: readonly SqlFormulaSuggestion[];
  activeIndex: number;
  call?: SqlFormulaFunctionSuggestion | SqlFormulaOperatorSuggestion;
  onActivate: (index: number) => void;
  onAccept: (index: number) => void;
};

export default function SqlTableFormulaSuggestions({
  listId,
  items,
  activeIndex,
  call,
  onActivate,
  onAccept,
}: Props) {
  const list = useRef<HTMLUListElement>(null);
  const activeOption = useRef<HTMLLIElement>(null);
  const active = items[activeIndex];
  const detail = active ?? call;

  useLayoutEffect(() => {
    const container = list.current;
    const option = activeOption.current;
    if (!container || !option) return;
    const start = option.offsetTop;
    const end = start + option.offsetHeight;
    if (start < container.scrollTop) container.scrollTop = start;
    else if (end > container.scrollTop + container.clientHeight)
      container.scrollTop = end - container.clientHeight;
  }, [active, activeIndex]);

  if (!items.length && !detail) return null;

  return (
    <div className="sql-formula-suggestions">
      {items.length > 0 && (
        <ul
          id={listId}
          ref={list}
          role="listbox"
          aria-label="Подсказки к формуле"
          className="sql-formula-suggestions-list"
          onMouseDown={(event) => {
            if (event.button === 0) event.preventDefault();
          }}
        >
          {items.map((item, index) => {
            const selected = index === activeIndex;
            const Icon =
              item.kind === "column"
                ? columnTypes[item.columnType].icon
                : item.kind === "operator"
                  ? MagnifyingGlass
                  : item.kind === "literal"
                    ? Hash
                    : FunctionIcon;
            return (
              <li
                key={`${item.kind}-${item.id}`}
                id={`${listId}-${index}`}
                ref={selected ? activeOption : undefined}
                role="option"
                aria-selected={selected}
                aria-describedby={selected ? `${listId}-detail` : undefined}
                aria-keyshortcuts={selected ? "Tab" : undefined}
                className="menu-item"
                data-highlighted={selected ? "" : undefined}
                onMouseMove={() => {
                  if (!selected) onActivate(index);
                }}
                onClick={() => onAccept(index)}
              >
                <Icon
                  className="sql-formula-suggestion-icon"
                  size={16}
                  aria-hidden="true"
                />
                <span
                  className="sql-formula-suggestion-label"
                  title={item.label}
                >
                  {item.label}
                  {item.kind === "function" && (
                    <span
                      className="sql-formula-suggestion-call"
                      aria-hidden="true"
                    >
                      ()
                    </span>
                  )}
                </span>
                {selected && <kbd aria-hidden="true">Tab</kbd>}
              </li>
            );
          })}
        </ul>
      )}
      {detail && (
        <div
          key={`${detail.kind}-${detail.id}`}
          id={`${listId}-detail`}
          className="sql-formula-suggestion-detail"
        >
          {detail.kind !== "column" ? (
            <>
              <code className="sql-formula-suggestion-signature">
                {detail.signature}
              </code>
              <p>{detail.description}</p>
              <dl>
                <dt>Пример</dt>
                <dd>
                  <code>{detail.example}</code>
                </dd>
                {detail.inputs && (
                  <>
                    <dt>
                      {detail.kind === "operator" ? "Условие" : "Аргументы"}
                    </dt>
                    <dd>{detail.inputs}</dd>
                  </>
                )}
              </dl>
            </>
          ) : (
            <>
              <strong>{detail.label}</strong>
              <p>Тип столбца · {columnTypes[detail.columnType].label}</p>
              <dl>
                <dt>Ссылка</dt>
                <dd>
                  <code>
                    {formatVisualFormulaColumnReference(detail.label)}
                  </code>
                </dd>
                {detail.formula && (
                  <>
                    <dt>Формула столбца</dt>
                    <dd>
                      <code>
                        {normalizeVisualFormulaQuotes(detail.formula)}
                      </code>
                    </dd>
                  </>
                )}
              </dl>
            </>
          )}
        </div>
      )}
    </div>
  );
}
