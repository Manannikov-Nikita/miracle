import { ArrowDown, ArrowUp, Minus, Stack } from "@phosphor-icons/react";
import { FRAME_SPACING_LIMIT, getBoardFrame, type BoardFrame } from "../../shared/board-frames";
import type { BoardNode } from "../../shared/types";
import { boardCardLabel, hasBoardCardHeading } from "../../shared/board-card-heading";
import { NumberField } from "../components/NumberField";
import ShapeFieldMenu from "./ShapeFieldMenu";

function memberLabel(node?: BoardNode) {
  return node && hasBoardCardHeading(node.data)
    ? boardCardLabel(node.data)
    : node?.data.title || "Без названия";
}

type Props = {
  node: BoardNode;
  nodes: BoardNode[];
  disabled: boolean;
  change: (frame: BoardFrame) => void;
  canEdit: (id: string) => boolean;
};

export default function FrameMembersMenu(props: Props) {
  const count = getBoardFrame(props.node.data)?.childIds.length;
  if (!count) return null;
  return (
    <ShapeFieldMenu
      label="Блоки во фрейме"
      description={String(count)}
      trigger={<Stack size={16} aria-hidden="true" />}
      disabled={props.disabled}
    >
      <FrameMembers {...props} />
    </ShapeFieldMenu>
  );
}

function FrameMembers({ node, nodes, disabled, change, canEdit }: Props) {
  const frame = getBoardFrame(node.data)!;
  const automatic = frame.layout !== "free";
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const reorder = (index: number, delta: number) => {
    const childIds = [...frame.childIds];
    [childIds[index], childIds[index + delta]] = [
      childIds[index + delta],
      childIds[index],
    ];
    change({ ...frame, childIds });
  };
  return (
    <div className="board-frame-members-menu">
      {automatic && (
        <div className="board-frame-gap">
          <span>Между блоками</span>
          <NumberField
            label="Между блоками, px"
            inlineUnit="px"
            value={frame.gap}
            min={0}
            max={FRAME_SPACING_LIMIT}
            disabled={disabled}
            onChange={(gap) => change({ ...frame, gap })}
          />
        </div>
      )}
      <ol className="board-frame-members" aria-label="Блоки во фрейме">
        {frame.childIds.map((id, index) => {
          const title = memberLabel(byId.get(id));
          return (
            <li key={id}>
              <span title={title}>{title}</span>
              {automatic && <>
                <button
                  type="button"
                  disabled={disabled || index === 0}
                  title="Переместить выше"
                  aria-label={`Переместить выше: ${title}`}
                  onClick={() => reorder(index, -1)}
                >
                  <ArrowUp size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={disabled || index === frame.childIds.length - 1}
                  title="Переместить ниже"
                  aria-label={`Переместить ниже: ${title}`}
                  onClick={() => reorder(index, 1)}
                >
                  <ArrowDown size={16} aria-hidden="true" />
                </button>
              </>}
              <button
                type="button"
                disabled={disabled || !canEdit(id)}
                title="Вынести из фрейма"
                aria-label={`Вынести из фрейма: ${title}`}
                onClick={() => change({ ...frame, childIds: frame.childIds.filter(child => child !== id) })}
              >
                <Minus size={16} aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
