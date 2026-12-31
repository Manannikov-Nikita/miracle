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
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
import { CaretUp, Info, X } from "@phosphor-icons/react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { TOOLTIP_DELAY } from "../shortcuts";
import type { AgentContextSnapshot } from "../../shared/agent-context";
import {
  contextBreakdown,
  tokenCount,
  type ContextBreakdownRow,
  type ContextSegment,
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

function ContextHint({ label, children }: { label: string; children: string }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger
        ref={button}
        type="button"
        className="agent-context-hint"
        data-tooltip=""
        aria-label={label}
        onClick={(event) => {
          // Radix normally closes a tooltip on click. Also let touch users open it.
          event.preventDefault();
          setOpen(true);
        }}
      >
        <Info size={15} aria-hidden="true" />
      </Tooltip.Trigger>
      <Tooltip.Content
        className="agent-context-hint-content"
        side="bottom"
        align="end"
        sideOffset={4}
        collisionBoundary={button.current?.closest(".agent-panel")}
        collisionPadding={8}
        onEscapeKeyDown={(event) => event.stopPropagation()}
      >
        {children}
      </Tooltip.Content>
    </Tooltip.Root>
  );
}

function ContextBar({
  segments,
  scale,
  unknown = false,
}: {
  segments: ContextSegment[];
  scale: "window" | "estimate";
  unknown?: boolean;
}) {
  return (
    <span
      className="agent-context-bar"
      data-context-scale={scale}
      data-state={
        unknown ? "unknown" : scale === "estimate" ? "estimate" : "measured"
      }
      aria-hidden="true"
    >
      {segments
        .filter((part) => part.width > 0)
        .map((part, index) => (
          <span
            key={index}
            className={`agent-context-segment agent-context-tone-${part.tone}`}
            style={{ width: `${part.width}%` }}
          />
        ))}
    </span>
  );
}

const kindLabels = { free: "Свободно", buffer: "Резерв", deferred: "Отложено" };

function CategoryTable({
  name,
  rows,
  usedTokens,
  showEstimatedShares = true,
}: {
  name: string;
  rows: ContextBreakdownRow[];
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
          const exact = !row.kind && row.id === "reasoning";
          const prefix = exact ? "" : "≈";
          return (
            <tr
              key={`${row.id}-${index}`}
              data-context-category={row.id}
              data-context-kind={row.kind}
            >
              <th scope="row">
                <span
                  className={`agent-context-dot agent-context-tone-${row.tone}`}
                  aria-hidden="true"
                />
                {row.label}
                {row.kind &&
                  row.kind !== "used" &&
                  !(row.kind === "free" && row.label === "Свободное место") && (
                    <small> · {kindLabels[row.kind]}</small>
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
  const { usedTokens, estimatedTokens, residual, rows, estimateSegments } =
    data;
  const showComposition =
    estimateSegments.length > 0 &&
    (residual === null || data.contextWindow === null);
  const method =
    usage.estimateMethod === "o200k_base"
      ? "Токенизация o200k_base."
      : "Оценка по длине текста, 4 символа на токен.";
  const balance =
    usedTokens === null
      ? "Для расчёта долей нужен замер провайдера."
      : residual === null && estimatedTokens !== null
        ? "Сумма категорий превышает замер провайдера, поэтому остаток и доли неизвестны."
        : "В остаток «Без разбивки» входят токены, которые Miracle не смог отнести к категории.";
  return (
    <>
      <div className="agent-context-section-heading">
        <h4>Оценка Miracle</h4>
        {estimatedTokens !== null && usedTokens !== null && (
          <span>≈{formatTokens(estimatedTokens)}</span>
        )}
        <ContextHint label="Как рассчитана разбивка Miracle">
          {`Miracle оценивает видимую переписку и данные проекта. ${method} ${balance} В оценку входит весь каталог инструментов. CLI может отложить загрузку части каталога.`}
        </ContextHint>
      </div>
      {showComposition && (
        <ContextBar segments={estimateSegments} scale="estimate" />
      )}
      <CategoryTable
        name="Оценка Miracle"
        rows={
          usedTokens === null ? rows.filter((row) => row.id !== "other") : rows
        }
        usedTokens={usedTokens}
        showEstimatedShares={residual !== null}
      />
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
  const cacheCount = counts.find(
    (row) =>
      row.key === "cachedInputTokens" || row.key === "cacheCreationInputTokens",
  );
  return (
    <details className="agent-context-details">
      <summary>Счётчики последнего запроса</summary>
      <dl
        className="agent-context-counters"
        aria-label="Счётчики последнего запроса"
      >
        {counts.map(({ key, label, subset, value }) => (
          <div className={subset ? "is-subset" : undefined} key={key}>
            <dt>
              {label}
              {key === cacheCount?.key && (
                <ContextHint label="Как учитывается кеш">
                  Токены, прочитанные из кеша или записанные в него, уже учтены
                  во вводе.
                </ContextHint>
              )}
            </dt>
            <dd>{format(value)}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

export default function AgentContextUsage({
  usage,
  chatKey,
  updating = false,
  openRef,
}: {
  usage?: AgentContextSnapshot | null;
  chatKey: string;
  updating?: boolean;
  openRef?: Ref<() => void>;
}) {
  const [open, setOpen] = useState(false);
  const [bounds, setBounds] = useState<{
    maxHeight: number;
    top?: number;
    bottom?: "auto";
  }>();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useImperativeHandle(openRef, () => () => {
    setOpen(true);
    trigger.current?.focus({ preventScroll: true });
  }, []);
  const id = useId();
  const data = contextBreakdown(usage);
  const {
    usedTokens,
    contextWindow,
    percentage,
    availableTokens,
    native,
    windowSegments,
  } = data;
  const known = usedTokens !== null;
  const localOnly = !known && data.estimatedTokens !== null;
  const nativeReport = Array.isArray(usage?.categories);
  const measured = usage?.measuredAt ? new Date(usage.measuredAt) : null;
  const validTime = measured && Number.isFinite(measured.getTime());
  const providerName = usage?.provider === "codex" ? "Codex" : "Claude";
  const source = !usage
    ? "Замер появится, когда провайдер сообщит число занятых токенов."
    : !known
      ? `${providerName} ещё не передал число занятых токенов. Miracle оценивает только видимое содержимое.`
      : nativeReport
        ? "Claude Code оценил заполнение окна и состав контекста."
        : usage.provider === "claude"
          ? "Claude сообщил объём ввода последнего запроса с учётом кеша."
          : "Codex сообщил общее число токенов последнего запроса.";
  const capacityHint =
    percentage === null
      ? " Для расчёта заполненности нужны и замер, и размер окна модели."
      : "";
  const measurementHint =
    source +
    capacityHint +
    (updating ? " Агент работает, ожидаем новый замер." : "");
  const summary = known
    ? contextWindow !== null
      ? `${nativeReport ? "≈" : ""}${format(usedTokens)} / ${format(contextWindow)}`
      : `${nativeReport ? "≈" : ""}${formatTokens(usedTokens)}`
    : localOnly
      ? `Оценка Miracle · ≈${format(data.estimatedTokens!)}`
      : updating
        ? "Ожидаем замер"
        : "Нет данных";

  useEffect(() => {
    setOpen(false);
  }, [chatKey]);
  useLayoutEffect(() => {
    if (!open || !container.current) return;
    const anchor = container.current;
    const agentPanel = anchor.closest(".agent-panel");
    const pane = anchor.closest(".agent-main-pane") || agentPanel;
    const viewport = window.visualViewport;
    const measure = () => {
      const paneRect = pane?.getBoundingClientRect();
      const viewportTop = viewport?.offsetTop ?? 0;
      const top = Math.max(viewportTop, paneRect?.top ?? 0) + 8;
      const anchorTop = anchor.getBoundingClientRect().top;
      const above = Math.floor(anchorTop - top - 8);
      // A tall draft or an onscreen keyboard can leave less than a header and
      // two rows above the trigger. In that case, open from the pane's top.
      if (above < 112 && paneRect) {
        const viewportBottom =
          viewportTop + (viewport?.height ?? window.innerHeight);
        const bottom = Math.min(paneRect.bottom, viewportBottom) - 8;
        setBounds({
          top: top - anchorTop,
          bottom: "auto",
          maxHeight: Math.max(0, Math.floor(bottom - top)),
        });
      } else {
        setBounds({ maxHeight: Math.max(0, above) });
      }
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
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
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
      const owner = container.current?.closest(".agent-panel");
      if (owner && event.target instanceof Element && event.target.closest(".agent-panel") !== owner)
        return;
      // The focused or hovered Radix tooltip gets the first Escape.
      if (container.current?.querySelector('[role="tooltip"]')) return;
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
        data-shortcut={open ? "Escape" : undefined}
        ref={trigger}
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Контекст: ${summary}, ${percentage !== null ? `${percent(percentage)} использовано` : "заполненность неизвестна"}`}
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
        <ContextBar
          segments={windowSegments}
          scale="window"
          unknown={percentage === null}
        />
      </button>
      {open && (
        <Tooltip.Provider delayDuration={TOOLTIP_DELAY} skipDelayDuration={0}>
          <section
            className="agent-context-panel"
            id={id}
            aria-labelledby={`${id}-title`}
            style={bounds}
          >
            <div className="agent-context-heading">
              <h3 id={`${id}-title`}>Контекст агента</h3>
              <ContextHint label="Как измеряется контекст">
                {measurementHint}
              </ContextHint>
              <button
                type="button"
                className="agent-context-close"
                aria-label="Закрыть сведения о контексте"
                data-shortcut="Escape"
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus({ preventScroll: true });
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <div
              className="agent-context-body"
              tabIndex={0}
              role="group"
              aria-labelledby={`${id}-title`}
            >
              <p className="agent-context-total">
                {known
                  ? summary
                  : localOnly
                    ? `≈${formatTokens(data.estimatedTokens!)}`
                    : "Использование недоступно"}
              </p>
              <ContextBar
                segments={windowSegments}
                scale="window"
                unknown={percentage === null}
              />
              {usage ? (
                <>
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
                  <p className="agent-context-meta">
                    <span>
                      {localOnly && "Оценка Miracle · "}
                      {providerName}
                      {usage.model && ` · ${usage.model}`}
                    </span>
                    {validTime && (
                      <time
                        dateTime={usage.measuredAt}
                        title={measured.toLocaleString("ru-RU")}
                      >
                        {measured.toLocaleTimeString("ru-RU", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </time>
                    )}
                  </p>
                  {native.rows.length > 0 ? (
                    <>
                      <h4 className="agent-context-section-heading">
                        Категории Claude
                      </h4>
                      <CategoryTable
                        name="Категории Claude"
                        rows={native.rows}
                        showEstimatedShares={native.consistent}
                        usedTokens={usedTokens}
                      />
                      <details className="agent-context-details">
                        <summary>Оценка видимого содержимого Miracle</summary>
                        <MiracleEstimates usage={usage} data={data} />
                      </details>
                    </>
                  ) : (
                    <MiracleEstimates usage={usage} data={data} />
                  )}
                  <RequestCounters usage={usage} />
                </>
              ) : null}
            </div>
          </section>
        </Tooltip.Provider>
      )}
    </div>
  );
}
