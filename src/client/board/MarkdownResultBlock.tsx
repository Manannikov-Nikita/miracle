import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChartBar,
  Code,
  SlidersHorizontal,
  Table,
} from "@phosphor-icons/react";
import {
  resultBlockSchema,
  type MarkdownResult,
} from "../../shared/markdown-result";
import type { ResultPage } from "../../shared/types";
import { api } from "../api";
import { ColorEditContext, useColorDraft } from "../colors/color-edit";
import { ErrorBox, IconButton, Modal, Spinner } from "../components/UI";
import { defaultChart } from "./model";
import { Chart, ChartSettings } from "./ResultView";
import TableSettings from "./TableSettings";
import { createTableSpec, snapshotTableSpec } from "./tableModel";
import TableView from "./TableView";
import "./board-base.css";
import "./board.css";
import "./markdown-result.css";

export default function MarkdownResultBlock({
  block,
  readOnly,
  preview = false,
  onChange,
  onSource,
}: {
  block: MarkdownResult;
  readOnly: boolean;
  preview?: boolean;
  onChange(next: MarkdownResult): void;
  onSource(): void;
}) {
  const [page, setPage] = useState<ResultPage>();
  const [error, setError] = useState<Error>();
  const [retry, setRetry] = useState(0);
  const [draft, setDraft] = useState<MarkdownResult>();
  // Markdown widgets render in their own React root outside the board.
  const colorEdit = useRef<object | null>(null);
  const original = useRef<MarkdownResult | undefined>(undefined);
  // A read-only transition or an external edit invalidates the open draft.
  useEffect(() => {
    if (
      draft &&
      (readOnly ||
        (original.current !== block &&
          JSON.stringify(original.current) !== JSON.stringify(block)))
    ) {
      setDraft(undefined);
    }
  }, [block, readOnly, draft]);
  const trigger = useRef<HTMLButtonElement | null>(null);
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
        <strong title={block.title}>{block.title || "Результат SQL"}</strong>
        {result && (
          <small>
            {result.rowCount.toLocaleString("ru-RU")} × {result.columns.length}
          </small>
        )}
        <IconButton
          label="Показать таблицу"
          aria-pressed={block.view === "table"}
          disabled={readOnly && !preview}
          onClick={() => onChange({ ...block, view: "table" })}
        >
          <Table size={16} />
        </IconButton>
        <IconButton
          label="Построить график"
          aria-pressed={block.view === "chart"}
          disabled={(readOnly && !preview) || !chart}
          onClick={() => onChange({ ...block, view: "chart", chart })}
        >
          <ChartBar size={16} />
        </IconButton>
        {!readOnly && (
          <IconButton
            label={
              block.view === "chart" ? "Настройки графика" : "Настройки таблицы"
            }
            aria-haspopup="dialog"
            disabled={!result}
            onClick={(event) => {
              trigger.current = event.currentTarget;
              original.current = block;
              setDraft(block);
            }}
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
                boardGrid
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
          {draft && !readOnly && (
            <Modal
              open
              title="Редактор результата SQL"
              className="md-result-editor"
              onOpenChange={(open) => {
                if (!open) setDraft(undefined);
              }}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <ColorEditContext.Provider value={colorEdit}>
                <ResultEditor
                  page={page}
                  draft={draft}
                  setDraft={setDraft}
                  cancel={() => setDraft(undefined)}
                  apply={() => {
                    setDraft(undefined);
                    if (draft !== block) onChange(draft);
                  }}
                />
              </ColorEditContext.Provider>
            </Modal>
          )}
        </>
      )}
    </section>
  );
}

function ResultEditor({
  page,
  draft,
  setDraft,
  cancel,
  apply,
}: {
  page: ResultPage;
  draft: MarkdownResult;
  setDraft: (next: MarkdownResult) => void;
  cancel: () => void;
  apply: () => void;
}) {
  const { result } = page;
  const { onChange: update, onKeyDownCapture } = useColorDraft(draft, setDraft);
  const chart = useMemo(
    () => draft.chart ?? defaultChart(result.columns),
    [draft.chart, result],
  );
  const table = useMemo(
    () =>
      draft.table
        ? snapshotTableSpec(result.columns, draft.table)
        : createTableSpec(result.columns),
    [result.columns, draft.table],
  );
  // Invalid fenced blocks are treated as plain Markdown and lose their
  // snapshot reference. Validate against the same schema the reader uses.
  const validation = useMemo(() => resultBlockSchema.safeParse(draft), [draft]);
  const isChart = draft.view === "chart";
  const changeTable = (next: MarkdownResult["table"]) =>
    update({ ...draft, table: next });
  return (
    <>
      <div className="md-result-workbench">
        <div className="md-result-preview">
          <div className="md-result-toolbar">
            <div role="group" aria-label="Вид результата">
              <button
                type="button"
                aria-pressed={!isChart}
                onClick={() => update({ ...draft, view: "table" })}
              >
                <Table size={16} /> Таблица
              </button>
              <button
                type="button"
                aria-pressed={isChart}
                onClick={() => update({ ...draft, view: "chart", chart })}
              >
                <ChartBar size={16} /> График
              </button>
            </div>
            <small>
              {result.rowCount.toLocaleString("ru-RU")} ×{" "}
              {result.columns.length}
            </small>
          </div>
          <div className="md-result-body">
            {isChart ? (
              <Chart
                result={result}
                spec={chart}
                table={draft.table}
                waitingForMetadata={false}
              />
            ) : (
              <TableView
                boardGrid
                result={result}
                initialRows={page.rows}
                spec={draft.table}
                onChange={changeTable}
              />
            )}
          </div>
        </div>
        <aside
          key={draft.view}
          className="md-result-settings"
          onKeyDownCapture={onKeyDownCapture}
          aria-label={isChart ? "Параметры графика" : "Параметры таблицы"}
        >
          {isChart ? (
            <ChartSettings
              result={result}
              spec={chart}
              table={draft.table}
              onChange={(chart) => update({ ...draft, chart })}
              onTableChange={changeTable}
            />
          ) : (
            <TableSettings
              result={result}
              spec={table}
              onChange={changeTable}
            />
          )}
        </aside>
      </div>
      <div className="modal-actions">
        {!validation.success && (
          <span role="alert" className="md-result-invalid">
            {validation.error.issues[0]?.path.includes("thresholds")
              ? "Проверьте пороги. Порядок числа должен быть от −1000 до 1000."
              : "Проверьте настройки таблицы и графика. Эти параметры нельзя сохранить в Markdown."}
          </span>
        )}
        <button type="button" className="button" onClick={cancel}>
          Отмена
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!validation.success}
          onClick={apply}
        >
          Применить
        </button>
      </div>
    </>
  );
}
