import { ArrowDown, ArrowUp, Minus } from "@phosphor-icons/react";
import {
  FRAME_SPACING_LIMIT,
  getBoardFrame,
  frameSelectionIds,
  type BoardFrame,
} from "../../shared/board-frames";
import type { BoardNode } from "../../shared/types";
import { boardCardLabel, hasBoardCardHeading } from "../../shared/board-card-heading";
import ColorPicker from "../colors/ColorPicker";
import { Select } from "../components/Select";
import { NumberField, SurfacePaddingField } from "./ShapeSettings";

function memberLabel(node?: BoardNode) {
  return node && hasBoardCardHeading(node.data)
    ? boardCardLabel(node.data)
    : node?.data.title || "Без названия";
}

const modes = [
  { value: "free", label: "Свободная" },
  { value: "row", label: "Ряд" },
  { value: "column", label: "Колонка" },
];
export default function FrameSettings({
  node,
  nodes,
  disabled,
  change,
  canEdit,
}: {
  node: BoardNode;
  nodes: BoardNode[];
  disabled: boolean;
  change: (frame: BoardFrame) => void;
  canEdit: (id: string) => boolean;
}) {
  const frame = getBoardFrame(node.data)!;
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const owned = new Set(
    nodes.flatMap((item) => getBoardFrame(item.data)?.childIds ?? []),
  );
  const candidates = nodes.filter(
    (item) =>
      item.id !== node.id &&
      item.slideId === node.slideId &&
      !owned.has(item.id) &&
      canEdit(item.id) &&
      !frameSelectionIds(nodes, new Set([item.id])).has(node.id),
  );
  const reorder = (index: number, delta: number) => {
    const childIds = [...frame.childIds];
    [childIds[index], childIds[index + delta]] = [
      childIds[index + delta],
      childIds[index],
    ];
    change({ ...frame, childIds });
  };
  return (
    <fieldset className="shape-settings-section board-frame-settings">
      <legend>Фрейм</legend>
      <div className="shape-color-row">
        <span>Фон фрейма</span>
        <ColorPicker
          compact
          value={frame.background}
          disabled={disabled}
          label="Фон фрейма"
          onChange={(background) => change({ ...frame, background })}
        />
      </div>
      <label>
        Раскладка
        <Select
          value={frame.layout}
          options={modes}
          disabled={disabled}
          aria-label="Раскладка фрейма"
          onValueChange={(layout) =>
            change({ ...frame, layout: layout as BoardFrame["layout"] })
          }
        />
      </label>
      <NumberField
        label="Скругление углов, px"
        value={frame.cornerRadius ?? 0}
        min={0}
        max={200}
        disabled={disabled}
        onChange={(cornerRadius) => change({ ...frame, cornerRadius })}
      />
      {(frame.layout !== "free" || frame.childIds.length > 0) && (
        <div className="text-block-padding">
          <span>Внутренний отступ</span>
          <SurfacePaddingField
            key={node.id}
            label="Внутренний отступ"
            ariaLabel="Внутренний отступ, px"
            value={frame.padding}
            max={FRAME_SPACING_LIMIT}
            disabled={disabled}
            onChange={(padding) => change({ ...frame, padding })}
          />
        </div>
      )}
      {frame.layout !== "free" && (
        <NumberField
          label="Между блоками, px"
          value={frame.gap}
          min={0}
          max={FRAME_SPACING_LIMIT}
          disabled={disabled}
          onChange={(gap) => change({ ...frame, gap })}
        />
      )}
      {frame.childIds.length > 0 && (
        <ol className="board-frame-members" aria-label="Блоки во фрейме">
          {frame.childIds.map((id, index) => {
            const title = memberLabel(byId.get(id));
            return (
              <li key={id}>
                <span title={title}>{title}</span>
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  title="Переместить выше"
                  aria-label={`Переместить выше: ${title}`}
                  onClick={() => reorder(index, -1)}
                >
                  <ArrowUp />
                </button>
                <button
                  type="button"
                  disabled={disabled || index === frame.childIds.length - 1}
                  title="Переместить ниже"
                  aria-label={`Переместить ниже: ${title}`}
                  onClick={() => reorder(index, 1)}
                >
                  <ArrowDown />
                </button>
                <button
                  type="button"
                  disabled={disabled || !canEdit(id)}
                  title="Вынести из фрейма"
                  aria-label={`Вынести из фрейма: ${title}`}
                  onClick={() =>
                    change({
                      ...frame,
                      childIds: frame.childIds.filter((child) => child !== id),
                    })
                  }
                >
                  <Minus />
                </button>
              </li>
            );
          })}
        </ol>
      )}
      <Select
        value=""
        placeholder="Добавить блок во фрейм"
        aria-label="Добавить блок во фрейм"
        disabled={disabled || !candidates.length}
        options={candidates.map((item) => ({
          value: item.id,
          label: memberLabel(item),
        }))}
        onValueChange={(id) =>
          change({ ...frame, childIds: [...frame.childIds, id] })
        }
      />
    </fieldset>
  );
}
