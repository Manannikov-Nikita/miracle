import { lazy, Suspense, useEffect, useState } from "react";
import type { Board, BoardSummary } from "../../shared/types";
import { api } from "../api";
import { Select } from "../components/Select";
import { readPresentationTemplate } from "./create-canvas-document";

const Preview = lazy(() => import("./PresentationTemplatePreview"));

export default function PresentationTemplatePicker({
  value,
  onChange,
  disabled,
}: {
  value?: Board;
  onChange(value?: Board): void;
  disabled: boolean;
}) {
  const [templates, setTemplates] = useState<BoardSummary[]>();
  const [id, setId] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void api<BoardSummary[]>("/api/boards?kind=presentation", { signal })
      .then(items => {
        if (signal.aborted) return;
        const available = items.filter(item => item.isTemplate);
        setTemplates(available);
        setId(available[0]?.id ?? "");
      })
      .catch((failure: Error) => {
        if (!signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [retry]);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    void readPresentationTemplate(id, signal)
      .then(board => {
        if (!signal.aborted) onChange(board);
      })
      .catch((failure: Error) => {
        if (!signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [id, onChange]);

  if (templates?.length === 0)
    return (
      <div className="template-info" role="status">
        В проекте пока нет шаблонов. Откройте презентацию и выберите
        «Экспорт презентации» → «Сохранить как шаблон».
      </div>
    );
  return (
    <>
      {templates && (
        <label>
          Шаблон
          <Select
            aria-label="Шаблон"
            disabled={disabled}
            value={id}
            options={templates.map(item => ({ value: item.id, label: item.name }))}
            onValueChange={next => {
              if (next === id) return;
              onChange(undefined);
              setError("");
              setId(next);
            }}
          />
        </label>
      )}
      {error ? (
        <div className="template-info" role="alert">
          {error}{" "}
          <button type="button" onClick={() => {
            setError("");
            setTemplates(undefined);
            setId("");
            setRetry(count => count + 1);
          }}>Обновить список</button>
        </div>
      ) : value ? (
        <Suspense fallback={<div role="status">Загрузка миниатюры…</div>}>
          <Preview key={value.id} board={value} />
        </Suspense>
      ) : (
        <div className="template-info" role="status">Загрузка шаблонов…</div>
      )}
    </>
  );
}
