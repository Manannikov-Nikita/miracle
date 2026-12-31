import { useState } from "react";
import { useViewport } from "@xyflow/react";
import { PaintBucket, PencilSimple } from "@phosphor-icons/react";
import { FRAME_SPACING_LIMIT, getBoardFrame, type BoardFrame } from "../../shared/board-frames";
import type { BoardNode } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";
import CanvasFormatBar, { FormatDivider } from "./CanvasFormatBar";
import FrameAspectMenu from "./FrameAspectMenu";
import FrameMembersMenu from "./FrameMembersMenu";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { NumberField, SurfaceIcon, SurfacePaddingField } from "./ShapeSettings";
import { useProjectedFormatPosition } from "./useProjectedFormatPosition";
import "./frame-tools.css";

export default function FrameTools({ node, nodes, canEdit, change }: {
  node: BoardNode;
  nodes: BoardNode[];
  canEdit: (id: string) => boolean;
  change: (next: BoardNode) => void;
}) {
  const frame = getBoardFrame(node.data)!;
  const [title, setTitle] = useState<string>();
  const { x, y, zoom } = useViewport();
  const size = { width: node.width ?? 480, height: node.height ?? 300 };
  const { layer, bar } = useProjectedFormatPosition({
    x: x + node.position.x * zoom,
    y: y + node.position.y * zoom,
    width: size.width * zoom,
    height: size.height * zoom,
  }, { caption: node.data.title ? 21 * zoom : 0 });
  const patch = (fields: Partial<BoardFrame>) => change({
    ...node, data: { ...node.data, kind: "frame", frame: { ...frame, ...fields } },
  });
  const hasMembers = frame.childIds.length > 0;
  const autoSize = hasMembers && frame.layout !== "free";
  const radius = frame.cornerRadius ?? 0;
  return (
    <div ref={layer} className="canvas-format-layer">
      <CanvasFormatBar ref={bar} className="frame-tools" aria-label="Форматирование фрейма">
        <FrameAspectMenu
          size={size}
          locked={!!frame.lockAspectRatio}
          disabled={autoSize}
          onResize={next => change({ ...node, ...next })}
          onLock={lockAspectRatio => patch({ lockAspectRatio })}
        />
        <FormatDivider />
        <span className="table-format-color">
          <ColorPicker beside={bar} label="Фон фрейма" value={frame.background}
            onChange={background => patch({ background })} />
          <PaintBucket size={16} aria-hidden="true" />
        </span>
        <ShapeFieldMenu label="Скругление углов" description={radius + " px"}
          trigger={<SurfaceIcon field="radius" size={17} />}>
          <NumberField label="Скругление углов, px" inlineUnit="px" min={0} max={200}
            disabled={false} value={radius} onChange={cornerRadius => patch({ cornerRadius })} />
        </ShapeFieldMenu>
        {hasMembers && (
          <ShapeFieldMenu label="Внутренний отступ" trigger={<SurfaceIcon field="padding" size={17} />}
            description={typeof frame.padding === "number" ? frame.padding + " px" : "По сторонам"}>
            <SurfacePaddingField value={frame.padding} label="Внутренний отступ"
              ariaLabel="Внутренний отступ, px" disabled={false} max={FRAME_SPACING_LIMIT}
              onChange={padding => patch({ padding })} />
          </ShapeFieldMenu>
        )}
        <FormatDivider />
        <ShapeFieldMenu label="Название фрейма" description={node.data.title || "Без названия"}
          trigger={<PencilSimple size={16} aria-hidden="true" />}
          onOpen={() => setTitle(undefined)}
          onClose={cancelled => {
            if (!cancelled && title !== undefined && title !== node.data.title)
              change({ ...node, data: { ...node.data, title } });
          }}>
          <input className="frame-title-input" type="text" aria-label="Название фрейма"
            placeholder="Без названия" maxLength={500} value={title ?? node.data.title}
            onChange={event => setTitle(event.target.value)} />
        </ShapeFieldMenu>
        {hasMembers && (
          <FrameMembersMenu node={node} nodes={nodes} canEdit={canEdit} disabled={false} change={patch} />
        )}
      </CanvasFormatBar>
    </div>
  );
}
