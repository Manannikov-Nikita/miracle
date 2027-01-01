import { useCallback, useLayoutEffect, useMemo, useState, type KeyboardEvent } from "react";
import {
  VISUAL_TABLE_LIMITS,
  type VisualTableResult,
  type VisualTableSpec,
} from "../../shared/visual-table";
import { formatCellAt, tableKeyCell } from "./table-cell-selection";

type Options = {
  host: HTMLDivElement | null;
  enabled: boolean;
  spec: VisualTableSpec;
  offset: number;
  limit?: number;
  evaluation: { data?: VisualTableResult; stale: boolean; error?: string };
  append: (id: string, columnId: string) => boolean;
};

// Holding ↓ while navigating to the end must not create rows by itself.
// Once the first row is confirmed, the live table can keep appending.
export function nextRowAppendPhase(phase: "preview" | "adding" | undefined, repeat: boolean) {
  return !phase || (phase === "preview" && repeat) ? "preview" : "adding";
}

export function useTableRowAppend({
  host, enabled, spec, offset, limit, evaluation, append,
}: Options) {
  const [run, setRun] = useState<{ rowId?: string; columnId: string; phase: "preview" | "adding" }>();
  const cancel = useCallback(() => setRun(undefined), []);
  const [batch, setBatch] = useState<{ base: VisualTableResult; firstId: string }>();
  const { data: result, stale, error } = evaluation;
  const manual = !spec.sourceResultSetId && !spec.filters?.length && !spec.sort;

  // Keep the evaluated order and values. Newly appended rows can take focus
  // immediately, even when the previous calculation is still in flight.
  const data = useMemo(() => {
    const rows = spec.rows;
    if (!manual || !stale || error || !batch || !rows ||
        rows[batch.base.totalRowCount]?.id !== batch.firstId) return result;
    const { base } = batch;
    if (offset !== base.offset && offset < base.totalRowCount) return result;
    return {
      ...base, offset, totalRowCount: rows.length, sourceRowCount: rows.length,
      rows: [
        ...(offset === base.offset ? base.rows : []),
        ...rows.slice(Math.max(offset, base.totalRowCount)),
      ],
    };
  }, [batch, manual, offset, spec.rows, result, stale, error]);
  useLayoutEffect(() => {
    if (batch && data === result) setBatch(undefined);
  }, [batch, data, result]);

  const count = spec.rows?.length ?? 0;
  const lastId = data?.rows.at(-1)?.id;
  const atEnd = enabled && manual && !error && data && data.offset === offset &&
    data.totalRowCount === count && offset + data.rows.length === count &&
    (count ? lastId === (spec.rowOrder?.at(-1) ?? spec.rows?.at(-1)?.id) : spec.headerRow === false);
  const available = atEnd && count < VISUAL_TABLE_LIMITS.manualRows && count - offset < (limit ?? Infinity);

  useLayoutEffect(() => {
    if (!run) return;
    // At the limit the last addition still needs to scroll into view.
    if (!host || !atEnd || run.rowId !== lastId || (run.phase === "preview" && !available)) return cancel();
    const doc = host.ownerDocument;
    const focus = (event: FocusEvent) => {
      const target = event.target;
      const cell = target instanceof Element && host.contains(target) ? formatCellAt(target) : undefined;
      if (!cell || cell.columnId !== run.columnId ||
          (cell.kind === "cell" ? cell.rowId : undefined) !== run.rowId) cancel();
    };
    doc.addEventListener("pointerdown", cancel, true);
    doc.addEventListener("focusin", focus, true);
    doc.defaultView?.addEventListener("blur", cancel);
    return () => {
      doc.removeEventListener("pointerdown", cancel, true);
      doc.removeEventListener("focusin", focus, true);
      doc.defaultView?.removeEventListener("blur", cancel);
    };
  }, [host, atEnd, available, lastId, run, cancel]);

  const preview = run?.phase === "preview";
  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
        !available || !data) {
      if (preview && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      if (run) cancel();
      return;
    }
    const cell = tableKeyCell(event.nativeEvent);
    if (!cell || (cell.kind === "cell" ? cell.rowId !== lastId : count !== 0)) return cancel();
    event.preventDefault();
    event.stopPropagation();
    const { columnId } = cell;
    const phase = run && run.rowId === lastId && run.columnId === columnId ? run.phase : undefined;
    if (nextRowAppendPhase(phase, event.repeat) === "preview") {
      if (!phase) setRun({ rowId: lastId, columnId, phase: "preview" });
      return;
    }
    const id = crypto.randomUUID();
    if (!append(id, columnId)) return cancel();
    if (data === result) setBatch({ base: data, firstId: id });
    setRun({ rowId: id, columnId, phase: "adding" });
  }
  return { data, active: !!run, preview, cancel, onKeyDownCapture };
}
