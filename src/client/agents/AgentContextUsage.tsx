/*
 * Context Breakdown presentation adapted from Pasta UI.
 * Copyright (c) 2026 Pasta UI
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
 * THE SOFTWARE.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { CaretUp, X } from "@phosphor-icons/react";
import type {
  AgentContextSnapshot,
  AgentContextCategory,
} from "../../shared/agent-context";
import {
  contextBreakdown,
  tokenCount,
  type ContextBreakdownRow,
} from "./agent-context-breakdown";
import "./agent-context-usage.css";

const number = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const format = (value: number) => number.format(value);
const plurals = new Intl.PluralRules("ru-RU");
function formatTokens(value: number) {
  const plural = plurals.select(value);
  return `${format(value)} ${plural === "one" ? "токен" : plural === "few" ? "токена" : "токенов"}`;
}
function percent(value: number) {
  return value > 0 && value < 0.1 ? "<0,1%" : `${format(value)}%`;
}

function ContextBar({
  rows,
  percentage,
}: {
  rows: ContextBreakdownRow[];
  percentage: number | null;
}) {
  if (percentage === null) return null;
  const segments = rows.filter((row) => row.width > 0);
  return (
    <span className="agent-context-bar" aria-hidden="true">
      {segments.length ? (
        segments.map((row) => (
          <span
            key={row.id}
            className={`agent-context-segment agent-context-tone-${row.id}`}
            style={{ width: `${row.width}%` }}
          />
        ))
      ) : (
        <span
          className="agent-context-segment agent-context-tone-used"
          style={{ width: `${Math.min(percentage, 100)}%` }}
        />
      )}
    </span>
  );
}

const nativeLabels: Readonly<Record<string, string>> = {
  system_prompt: "Системные инструкции",
  system_tools: "Системные инструменты",
  mcp_tools: "Инструменты MCP",
  mcp_instructions: "Инструкции MCP",
  mcp_tools_deferred: "Инструменты MCP",
  system_tools_deferred: "Системные инструменты",
  custom_agents: "Пользовательские агенты",
  memory_files: "Файлы памяти",
  skills: "Навыки",
  messages: "Сообщения",
  autocompact_buffer: "Буфер автосжатия",
  compact_buffer: "Буфер сжатия",
  free_space: "Свободное место",
};

const kindLabels = { free: "Свободно", buffer: "Резерв", deferred: "Отложено" };

type CategoryRow = {
  label: string;
  tokens: number | null;
  kind?: AgentContextCategory["kind"];
  id?: ContextBreakdownRow["id"];
};

function CategoryTable({
  name,
  rows,
  usedTokens,
  showEstimatedShares = true,
}: {
  name: string;
  rows: CategoryRow[];
  usedTokens: number | null;
  showEstimatedShares?: boolean;
}) {
  return (
    <table className="agent-context-table" aria-label={name}>
      <thead>
        <tr>
          <th scope="col">Категория</th>
          <th scope="col">Токены</th>
          <th scope="col">Доля занятого</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => {
          const occupied = !row.kind || row.kind === "used";
          const exact = row.id === "reasoning";
          const prefix = exact ? "" : "≈";
          return (
            <tr
              key={row.id ?? index}
              data-context-category={row.id}
              data-context-kind={row.kind}
            >
              <th scope="row">
                {row.id && (
                  <span
                    className={`agent-context-dot agent-context-tone-${row.id}`}
                    aria-hidden="true"
                  />
                )}
                {row.label}
                {row.kind && row.kind !== "used" && (
                  <small>{kindLabels[row.kind]}</small>
                )}
              </th>
              <td>
                {row.tokens === null
                  ? "Неизвестно"
                  : `${prefix}${format(row.tokens)}`}
              </td>
              <td>
                {occupied &&
                (exact || showEstimatedShares) &&
                usedTokens &&
                row.tokens !== null
                  ? `${prefix}${percent((row.tokens / usedTokens) * 100)}`
                  : "—"}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function MiracleEstimates({
  usage,
  data,
}: {
  usage: AgentContextSnapshot;
  data: ReturnType<typeof contextBreakdown>;
}) {
  const { usedTokens, estimatedTokens, residual, rows } = data;
  return (
    <>
      <p className="agent-context-note">
        Видимое содержимое Miracle
        {usedTokens !== null && estimatedTokens !== null && (
          <>
            {" "}
            · <strong>≈{formatTokens(estimatedTokens)}</strong>
          </>
        )}
        .{" "}
        {usage.estimateMethod === "o200k_base"
          ? "Токенизация o200k_base."
          : "Оценка по длине текста, 4 символа на токен."}
      </p>
      <CategoryTable
        name="Оценка Miracle"
        rows={
          usedTokens === null ? rows.filter((row) => row.id !== "other") : rows
        }
        usedTokens={usedTokens}
        showEstimatedShares={residual !== null}
      />
      <p className="agent-context-note">
        {usedTokens === null
          ? "Для расчёта долей нужен замер провайдера."
          : residual === null && estimatedTokens !== null
            ? "Сумма категорий превышает замер провайдера. Остаток и доли оценочных категорий неизвестны."
            : "«Без разбивки» — остаток после вычета категорий из замера. На него могут влиять скрытые инструкции CLI, вложения и сжатие истории."}{" "}
        Miracle учитывает весь предложенный каталог инструментов. CLI может
        отложить загрузку части каталога.
      </p>
    </>
  );
}

const counterLabels = [
  ["inputTokens", "Ввод", false],
  ["cachedInputTokens", "Прочитано из кеша", true],
  ["cacheCreationInputTokens", "Записано в кеш", true],
  ["outputTokens", "Вывод", false],
  ["reasoningOutputTokens", "Из них на рассуждения", true],
] as const;

function RequestCounters({ usage }: { usage: AgentContextSnapshot }) {
  const counts = counterLabels.flatMap(([key, label, subset]) => {
    const value = tokenCount(usage.tokenDetails?.[key]);
    return value === null ? [] : [{ key, label, subset, value }];
  });
  if (!counts.length) return null;
  return (
    <details className="agent-context-details">
      <summary>Счётчики последнего запроса</summary>
      <dl
        className="agent-context-counters"
        aria-label="Счётчики последнего запроса"
      >
        {counts.map(({ key, label, subset, value }) => (
          <div className={subset ? "is-subset" : undefined} key={key}>
            <dt>{label}</dt>
            <dd>{format(value)}</dd>
          </div>
        ))}
      </dl>
      {counts.some(
        (row) =>
          row.key === "cachedInputTokens" ||
          row.key === "cacheCreationInputTokens",
      ) && (
        <p className="agent-context-note">Токены кеша уже учтены во вводе.</p>
      )}
    </details>
  );
}

export default function AgentContextUsage({
  usage,
  chatKey,
  updating = false,
}: {
  usage?: AgentContextSnapshot | null;
  chatKey: string;
  updating?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [maxHeight, setMaxHeight] = useState<number>();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const data = contextBreakdown(usage);
  const { usedTokens, contextWindow, percentage, availableTokens, rows } = data;
  const known = usedTokens !== null;
  const localOnly = !known && data.estimatedTokens !== null;
  const nativeReport = Array.isArray(usage?.categories);
  const nativeRows = (usage?.categories ?? []).map(
    ({ id, name, tokens, kind }) => ({
      label: id && Object.hasOwn(nativeLabels, id) ? nativeLabels[id] : name,
      tokens,
      kind,
    }),
  );
  const barRows = nativeReport ? [] : rows;
  const measured = usage?.measuredAt ? new Date(usage.measuredAt) : null;
  const validTime = measured && Number.isFinite(measured.getTime());
  const summary = known
    ? contextWindow !== null
      ? `${nativeReport ? "≈" : ""}${format(usedTokens)} / ${format(contextWindow)}`
      : `${nativeReport ? "≈" : ""}${formatTokens(usedTokens)}`
    : localOnly
      ? `Только оценка Miracle · ≈${format(data.estimatedTokens!)}`
      : "Нет данных";

  useEffect(() => {
    setOpen(false);
  }, [chatKey]);
  useLayoutEffect(() => {
    if (!open || !container.current) return;
    const anchor = container.current;
    const agentPanel = anchor.closest(".agent-panel");
    const pane = anchor.closest(".agent-main-pane") || agentPanel;
    // Standalone presentations keep the CSS fallback when there is no agent pane.
    if (!pane) return;
    const measure = () => {
      const safeTop = Math.max(0, pane.getBoundingClientRect().top) + 8;
      const available = anchor.getBoundingClientRect().top - safeTop - 8;
      setMaxHeight(Math.min(440, Math.max(0, Math.floor(available))));
    };
    measure();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    for (const element of new Set([
      anchor.closest(".agent-composer-zone"),
      pane,
      agentPanel,
    ])) {
      if (element) observer?.observe(element);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpen(false);
    };
    // Capture before the parent agent panel's Escape handler, even from its textarea.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", escape, true);
    };
  }, [open]);

  return (
    <div className="agent-context-usage" ref={container}>
      <button
        type="button"
        className="agent-context-trigger"
        ref={trigger}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Контекст: ${summary}${percentage !== null ? ` токенов, ${percent(percentage)} использовано` : ""}`}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="agent-context-summary">
          <span>Контекст{updating && known ? " · последний замер" : ""}</span>
          <span className="agent-context-trigger-total">
            {summary}
            {percentage !== null && <span> · {percent(percentage)}</span>}
          </span>
          <CaretUp
            size={12}
            aria-hidden="true"
            className={open ? "is-open" : undefined}
          />
        </span>
        <ContextBar rows={barRows} percentage={percentage} />
      </button>
      {open && (
        <section
          className="agent-context-panel"
          id={id}
          aria-labelledby={`${id}-title`}
          style={maxHeight === undefined ? undefined : { maxHeight }}
        >
          <div className="agent-context-heading">
            <h3 id={`${id}-title`}>Контекст агента</h3>
            <button
              type="button"
              className="agent-context-close"
              aria-label="Закрыть сведения о контексте"
              onClick={() => {
                setOpen(false);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          <p className="agent-context-total">
            {known
              ? summary
              : localOnly
                ? `≈${formatTokens(data.estimatedTokens!)}`
                : "Использование недоступно"}
          </p>
          {usage ? (
            <>
              <p className="agent-context-meta">
                <span>
                  {localOnly && "Оценка Miracle · "}
                  {usage.provider === "codex" ? "Codex" : "Claude"}
                  {usage.model && ` · ${usage.model}`}
                </span>
                {validTime && (
                  <time
                    dateTime={usage.measuredAt}
                    title={measured.toLocaleString("ru-RU")}
                  >
                    {known ? "Последний замер в " : "Оценка в "}
                    {measured.toLocaleTimeString("ru-RU", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </time>
                )}
              </p>
              <ContextBar rows={barRows} percentage={percentage} />
              <p className="agent-context-capacity">
                {percentage !== null ? (
                  <>
                    <span>{percent(percentage)} окна занято</span>
                    <span data-context-category="available">
                      До лимита {formatTokens(availableTokens!)}
                    </span>
                  </>
                ) : contextWindow !== null ? (
                  `Размер окна · ${formatTokens(contextWindow)}`
                ) : (
                  "Размер окна неизвестен"
                )}
              </p>
              {percentage !== null && percentage >= 100 && (
                <p className="agent-context-note">
                  {percentage > 100
                    ? "Использование превышает размер окна, сообщённый провайдером."
                    : "Окно контекста заполнено."}
                </p>
              )}
              <p className="agent-context-note">
                {!known
                  ? `${usage.provider === "codex" ? "Codex" : "Claude"} не передал число занятых токенов.`
                  : nativeReport
                    ? "Claude Code оценил текущее заполнение окна."
                    : usage.provider === "claude"
                      ? "Claude сообщил объём ввода последнего запроса с учётом кеша."
                      : "Codex сообщил общее число токенов последнего запроса."}
                {updating && " Агент работает, ожидаем новый замер."}
              </p>
              {nativeRows.length > 0 ? (
                <>
                  <h4 className="agent-context-section-title">
                    Состав по оценке Claude
                  </h4>
                  <CategoryTable
                    name="Категории Claude"
                    rows={nativeRows}
                    usedTokens={usedTokens}
                  />
                  <details className="agent-context-details">
                    <summary>Оценка видимого содержимого Miracle</summary>
                    <MiracleEstimates usage={usage} data={data} />
                  </details>
                </>
              ) : (
                <>
                  <h4 className="agent-context-section-title">
                    {known ? "Состав занятого контекста" : "Оценка Miracle"}
                  </h4>
                  <MiracleEstimates usage={usage} data={data} />
                </>
              )}
              <RequestCounters usage={usage} />
            </>
          ) : (
            <p className="agent-context-note">
              Провайдер ещё не передал замер использования контекста.
            </p>
          )}
        </section>
      )}
    </div>
  );
}
