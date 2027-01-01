import { memo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { GridFour } from "@phosphor-icons/react";
import { presentationGridSchema } from "../../shared/board-schema";
import {
  PRESENTATION_GRID_LIMITS,
  presentationSize,
  presentationGridLines,
} from "../../shared/presentation";
import type { PresentationGrid } from "../../shared/types";
import { slideGridSettings } from "./presentation-grid";
import "./presentation-grid.css";

export const presentationGridFields = [
  ["columns", "Колонки"],
  ["gutter", "Межколонник"],
  ["marginX", "Боковые поля"],
  ["marginY", "Верхнее и нижнее поля"],
  ["rowStep", "Шаг по вертикали"],
] as const;

export function PresentationGridSettings({
  grid,
  disabled,
  onChange,
}: {
  grid?: PresentationGrid;
  disabled: boolean;
  onChange: (grid: PresentationGrid) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <button
          className="board-tools-icon presentation-grid-settings"
          type="button"
          disabled={disabled}
          aria-label="Сетка слайда"
          title={`Сетка слайда · ${grid?.visible ? "Скрыть" : "Показать"}`}
          data-shortcut="G / П"
          aria-keyshortcuts="G"
          data-visible={grid?.visible || undefined}
        >
          <GridFour size={17} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="board-dialog-overlay" />
        <Dialog.Content className="board-dialog presentation-grid-dialog">
          <Dialog.Title>Сетка слайда</Dialog.Title>
          <Dialog.Description>
            Размеры задаются в пикселях слайда.
          </Dialog.Description>
          <PresentationGridForm
            grid={slideGridSettings(grid)}
            disabled={disabled}
            onCancel={() => setOpen(false)}
            onChange={(next) => {
              onChange(next);
              setOpen(false);
            }}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function PresentationGridForm({
  grid,
  disabled,
  onChange,
  onCancel,
  onDraftChange,
  matches,
}: {
  grid: PresentationGrid;
  disabled: boolean;
  onChange: (grid: PresentationGrid) => void;
  onCancel?: () => void;
  onDraftChange?: () => void;
  matches?: (key: string) => boolean;
}) {
  const [draft, setDraft] = useState(() => ({
    columns: String(grid.columns),
    gutter: String(grid.gutter),
    marginX: String(grid.marginX),
    marginY: String(grid.marginY),
    rowStep: String(grid.rowStep),
    visible: grid.visible,
  }));
  const [error, setError] = useState("");
  return (
    <form
      className="presentation-grid-form"
      onChange={() => {
        setError("");
        onDraftChange?.();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (disabled) return;
        const result = presentationGridSchema.safeParse({
          ...draft,
          snap: draft.visible,
          columns: Number(draft.columns),
          gutter: Number(draft.gutter),
          marginX: Number(draft.marginX),
          marginY: Number(draft.marginY),
          rowStep: Number(draft.rowStep),
        });
        if (result.success) onChange(result.data);
        else
          setError(
            result.error.issues[0]?.message ?? "Проверьте параметры сетки.",
          );
      }}
    >
      <div className="presentation-grid-fields">
        {presentationGridFields.map(([name, label]) => (
          <label key={name} data-settings-match={matches?.(name)}>
            {label}
            <input
              type="number"
              value={draft[name]}
              min={PRESENTATION_GRID_LIMITS[name].min}
              max={PRESENTATION_GRID_LIMITS[name].max}
              step={1}
              required
              disabled={disabled}
              onChange={(event) =>
                setDraft({ ...draft, [name]: event.target.value })
              }
            />
          </label>
        ))}
      </div>
      <div className="presentation-grid-options">
        <label data-settings-match={matches?.("visible")}>
          <input
            type="checkbox"
            checked={draft.visible}
            disabled={disabled}
            onChange={(event) =>
              setDraft({ ...draft, visible: event.target.checked })
            }
          />
          Показывать сетку
        </label>
      </div>
      {error && (
        <span className="presentation-slide-color-error" role="alert">
          {error}
        </span>
      )}
      <div className={onCancel ? "board-dialog-actions" : "settings-save"}>
        {onCancel && <button type="button" onClick={onCancel}>Отмена</button>}
        <button type="submit" className={onCancel ? "button primary board-primary" : "button primary"} disabled={disabled}>
          Сохранить
        </button>
      </div>
    </form>
  );
}

export const PresentationGridOverlay = memo(function PresentationGridOverlay({
  grid,
  size = presentationSize(),
}: {
  grid: PresentationGrid;
  size?: { width: number; height: number };
}) {
  const { frame, columns, x, y } = presentationGridLines(grid, size);
  return (
    <svg
      className="presentation-grid-overlay"
      viewBox={`0 0 ${size.width} ${size.height}`}
      width={size.width}
      height={size.height}
      aria-hidden="true"
    >
      {columns.map(({ start, end }) => (
        <rect
          key={start}
          x={start}
          y={frame.y}
          width={end - start}
          height={frame.bottom - frame.y}
        />
      ))}
      {x.map((line) => (
        <line
          key={`x${line}`}
          x1={line}
          y1={frame.y}
          x2={line}
          y2={frame.bottom}
        />
      ))}
      {y.map((line) => (
        <line
          key={`y${line}`}
          x1={frame.x}
          y1={line}
          x2={frame.right}
          y2={line}
        />
      ))}
    </svg>
  );
});
