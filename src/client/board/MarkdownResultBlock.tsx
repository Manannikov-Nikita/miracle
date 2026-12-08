import { useEffect, useMemo, useState } from "react";
import {
  ChartBar,
  Code,
  SlidersHorizontal,
  Table,
} from "@phosphor-icons/react";
import type { MarkdownResult } from "../../shared/markdown-result";
import type { ResultPage } from "../../shared/types";
import { api } from "../api";
import { ErrorBox, IconButton, Spinner } from "../components/UI";
import { defaultChart } from "./model";
import { Chart, ChartSettings } from "./ResultView";
import TableView from "./TableView";
import "./markdown-result.css";

export default function MarkdownResultBlock({
  block,
  readOnly,
  onChange,
  onSource,
}: {
  block: MarkdownResult;
  readOnly: boolean;
  onChange(next: MarkdownResult): void;
  onSource(): void;
}) {
  const [page, setPage] = useState<ResultPage>();
  const [error, setError] = useState<Error>();
  const [retry, setRetry] = useState(0);
  const [settings, setSettings] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setError(undefined);
    api<ResultPage>(
      `/api/result-sets/${encodeURIComponent(block.resultSetId)}/rows?offset=0&limit=200`,
      { signal: controller.signal },
    )
      .then((result) => {
        if (!controller.signal.aborted) setPage(result);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause);
      });
    return () => controller.abort();
  }, [block.resultSetId, retry]);
  const result =
    page?.result.id === block.resultSetId ? page.result : undefined;
  const chart = useMemo(
    () => block.chart ?? (result ? defaultChart(result.columns) : undefined),
    [result, block.chart],
  );
  return (
    <section
      className="md-result"
      aria-label="Встроенный результат SQL"
      contentEditable={false}
    >
      <div className="md-result-toolbar">
        <strong>Результат SQL</strong>
        {result && (
          <small>
            {result.rowCount.toLocaleString("ru-RU")} × {result.columns.length}
          </small>
        )}
        <IconButton
          label="Показать таблицу"
          aria-pressed={block.view === "table"}
          disabled={readOnly}
          onClick={() => onChange({ ...block, view: "table" })}
        >
          <Table size={16} />
        </IconButton>
        <IconButton
          label="Построить график"
          aria-pressed={block.view === "chart"}
          disabled={readOnly || !chart}
          onClick={() => onChange({ ...block, view: "chart", chart })}
        >
          <ChartBar size={16} />
        </IconButton>
        {block.view === "chart" && !readOnly && (
          <IconButton
            label="Настройки графика"
            aria-expanded={settings}
            onClick={() => setSettings((open) => !open)}
          >
            <SlidersHorizontal size={16} />
          </IconButton>
        )}
        {!readOnly && (
          <IconButton label="Редактировать Markdown блока" onClick={onSource}>
            <Code size={16} />
          </IconButton>
        )}
      </div>
      {error ? (
        <ErrorBox
          error={error}
          title="Снимок SQL недоступен."
          hint="Проверьте, что файл открыт в проекте, где сохранён результат."
          actions={
            <button type="button" onClick={() => setRetry((n) => n + 1)}>
              Повторить загрузку
            </button>
          }
        />
      ) : !page || !result ? (
        <span role="status">
          <Spinner /> Загрузка снимка…
        </span>
      ) : (
        <>
          <div className="md-result-body">
            {block.view === "chart" ? (
              <Chart
                result={result}
                spec={chart}
                table={block.table}
                waitingForMetadata={false}
              />
            ) : (
              <TableView
                result={result}
                initialRows={page.rows}
                spec={block.table}
                onChange={
                  readOnly
                    ? undefined
                    : (table) => onChange({ ...block, table })
                }
              />
            )}
          </div>
          {settings && block.view === "chart" && chart && !readOnly && (
            <div className="md-result-settings">
              <ChartSettings
                result={result}
                spec={chart}
                table={block.table}
                onChange={(chart) => onChange({ ...block, chart })}
                onTableChange={(table) => onChange({ ...block, table })}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
