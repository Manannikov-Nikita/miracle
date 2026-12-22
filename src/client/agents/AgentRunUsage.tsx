import { memo } from "react";
import type { AgentSpend } from "../../shared/agents";

const numbers = new Intl.NumberFormat("ru");
const fmt = (n?: number) => (n === undefined ? "—" : numbers.format(n));

export const AgentRunUsage = memo(function AgentRunUsage({
  usage,
}: {
  usage: AgentSpend;
}) {
  const hasTokens = usage.rows.some(
    (row) => row.inputTokens !== undefined || row.outputTokens !== undefined,
  );
  const total = usage.rows.reduce(
    (sum, row) => sum + (row.inputTokens ?? 0) + (row.outputTokens ?? 0),
    0,
  );
  return (
    <details className="agent-run-usage">
      <summary>
        {hasTokens
          ? `Токены за ход · ${fmt(total)}${usage.partial ? " · частично" : ""}`
          : "Расход токенов неизвестен"}
      </summary>
      <p>
        {usage.provider === "codex" ? "Codex" : "Claude"} · запусков{" "}
        {usage.launches}
        {usage.restarts > 0 &&
          ` · повторных запусков основного агента ${usage.restarts}`}
      </p>
      {usage.rows.map((row, index) => (
        <div key={index}>
          <strong>{row.name}</strong>
          {row.model && ` · ${row.model}`}
          {row.elapsedMs !== undefined &&
            ` · ${fmt(Math.round(row.elapsedMs / 1000))} с`}
          <p>
            Вход {fmt(row.inputTokens)} · из кеша {fmt(row.cachedInputTokens)} ·
            выход {fmt(row.outputTokens)}
          </p>
          {(row.cacheCreationInputTokens !== undefined ||
            row.reasoningOutputTokens !== undefined) && (
            <p>
              Запись в кеш {fmt(row.cacheCreationInputTokens)} · рассуждения{" "}
              {fmt(row.reasoningOutputTokens)}
            </p>
          )}
        </div>
      ))}
      <p>
        Кеш входит во входные токены, рассуждения входят в выходные. Время
        указано для запуска целиком.
      </p>
      {usage.partial && (
        <p>
          Доступны только переданные провайдером данные. Итог может быть
          неполным.
        </p>
      )}
    </details>
  );
});
