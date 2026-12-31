import { PaintBucket, Square, TextHOne, TextHTwo } from "@phosphor-icons/react";
import { useRef, type ComponentProps, type RefObject } from "react";
import { BOARD_CARD_HEADING_SIZES } from "../../shared/board-card-heading";
import { BOARD_IMAGE_BORDER_COLOR } from "../../shared/board-images";
import { commonCornerRadius, isRectangularShape, resolveShape } from "../../shared/shapes";
import type { BoardNode } from "../../shared/types";
import ColorPicker from "../colors/ColorPicker";
import { useRoleColors } from "../colors/role-colors";
import { AlignmentToolbar } from "./AlignmentToolbar";
import { FormatDivider } from "./CanvasFormatBar";
import GroupImageControls from "./GroupImageControls";
import GroupTextControls from "./GroupTextControls";
import { commonValues, selectionHeadings, type SelectionStyle } from "./selection-style";
import ShapeFieldMenu from "./ShapeFieldMenu";
import { GroupShapeControls } from "./ShapeFormatControls";
import { NumberField, SurfaceIcon } from "./ShapeSettings";
import { useTextFormatPosition } from "./useTextFormatPosition";

type Controls = {
  nodes: BoardNode[];
  ink: (node: BoardNode) => string;
  toolbar: RefObject<HTMLDivElement | null>;
  change: (edit: SelectionStyle) => void;
};

function SharedControls({ nodes, ink, toolbar, change }: Controls) {
  const roles = useRoleColors();
  const shapes = nodes.every(node => node.data.kind === "shape");
  const images = nodes.every(node => node.data.kind === "image" && node.data.image);
  if (images) return <><GroupImageControls nodes={nodes} change={change} /><FormatDivider /></>;

  const headings = selectionHeadings(nodes, roles);
  if (headings.length === nodes.length) {
    const values = commonValues(headings);
    return (
      <>
        {([
          ["Заголовок", "titleColor", "titleFontSize", TextHOne],
          ["Подзаголовок", "subtitleColor", "subtitleFontSize", TextHTwo],
        ] as const).map(([label, color, size, Icon]) => (
          <ShapeFieldMenu key={color} label={label}
            description={values[size] === undefined ? "Разные размеры" : values[size] + " px"}
            trigger={<Icon size={16} aria-hidden="true" />}>
            <ColorPicker beside={toolbar} label={label} value={values[color] ?? roles.text}
              mixed={values[color] === undefined}
              onChange={value => change({ kind: "heading", patch: { [color]: value } })} />
            <NumberField label={label + ", px"} inlineUnit="px" disabled={false}
              min={BOARD_CARD_HEADING_SIZES.min} max={BOARD_CARD_HEADING_SIZES.max} value={values[size]}
              onChange={value => change({ kind: "heading", patch: { [size]: value } })} />
          </ShapeFieldMenu>
        ))}
        <FormatDivider />
      </>
    );
  }

  // Only surface fields supported by every member. Different block kinds
  // store the same visual property in different places.
  const fills = !shapes && nodes.map(({ data, slideId }) => {
    if (data.kind === "shape" && data.shape?.type !== "line") return resolveShape(data.shape).fill;
    if (data.kind === "note") return data.color ?? (slideId ? "transparent" : "#ffefa0");
    if (data.kind === "frame") return data.frame.background;
    if (data.kind === "text") return data.textStyle?.background ?? "transparent";
    if (data.kind === "markdown" && !slideId) return data.textStyle?.background ?? roles.background;
  });
  const fill = fills && fills.every(Boolean) ? commonValues(fills.map(color => ({ color }))) : null;
  const rounding = !shapes && nodes.flatMap(({ data, width = 480, height = 300 }) => {
    if (data.kind === "frame") return [{ value: data.frame.cornerRadius ?? 0, max: 200 }];
    const side = Math.min(width, height);
    if (data.kind === "shape" && isRectangularShape(data.shape?.type ?? "rectangle")) {
      const percent = commonCornerRadius(resolveShape(data.shape).cornerRadius);
      return [{ value: percent === undefined ? undefined : Number((percent * side / 100).toFixed(2)), max: side / 2 }];
    }
    if (data.kind !== "image" || !data.image) return [];
    const radius = data.image.cornerRadius ?? 0;
    return [{ value: typeof radius === "number" ? radius : undefined, max: side / 2 }];
  });
  const radii = rounding && rounding.length === nodes.length ? rounding : undefined;
  const pixels = radii && commonValues(radii).value;
  const edges = !shapes && nodes.flatMap(node => {
    const { data } = node;
    if (data.kind === "shape" && data.shape?.type !== "line") {
      const shape = resolveShape(data.shape, ink(node));
      return [{ color: shape.stroke, width: shape.strokeWidth }];
    }
    if (data.kind !== "image" || !data.image) return [];
    return [{ color: data.image.borderColor ?? BOARD_IMAGE_BORDER_COLOR, width: data.image.borderWidth ?? 0 }];
  });
  const border = edges && edges.length === nodes.length ? commonValues(edges) : undefined;
  const text = nodes.every(({ data, slideId }) => data.kind === "text" ||
    (data.kind === "shape" && data.shape?.type !== "line") || (data.kind === "note" && data.text) ||
    (data.kind === "markdown" && !slideId));
  const surface = shapes || fill || radii || border;
  return (
    <>
      {shapes && <GroupShapeControls nodes={nodes} ink={ink} toolbar={toolbar} change={change} />}
      {fill && (
        <span className="table-format-color">
          <ColorPicker beside={toolbar} label={nodes.every(node => node.data.kind === "note") ? "Цвет стикера" : "Заливка"}
            value={fill.color ?? roles.background} mixed={fill.color === undefined}
            className={fill.color === undefined ? "shape-color-mixed" : undefined}
            allowTransparent={nodes.every(({ data, slideId }) => data.kind !== "frame" && (data.kind !== "note" || !!slideId))}
            onChange={color => change({ kind: "fill", color })} />
          <PaintBucket size={16} aria-hidden="true" />
        </span>
      )}
      {radii && (
        <ShapeFieldMenu label="Скругление углов" trigger={<SurfaceIcon field="radius" size={17} />}
          description={pixels === undefined ? "Разные радиусы" : pixels + " px"}>
          <NumberField label="Скругление углов, px" inlineUnit="px" value={pixels}
            min={0} max={Math.min(...radii.map(item => item.max))} disabled={false}
            onChange={pixels => change({ kind: "radius", pixels })} />
        </ShapeFieldMenu>
      )}
      {border && (
        <ShapeFieldMenu label="Граница" trigger={<Square size={16} aria-hidden="true" />}
          description={border.width === undefined ? "Разная толщина" : border.width + " px"}>
          <ColorPicker beside={toolbar} label="Цвет границы" value={border.color ?? BOARD_IMAGE_BORDER_COLOR}
            mixed={border.color === undefined} onChange={color => change({ kind: "border", color })} />
          <NumberField label="Толщина границы, пикс." inlineUnit="px" value={border.width}
            min={0} max={12} step={0.5} disabled={false}
            onChange={width => change({ kind: "border", width })} />
        </ShapeFieldMenu>
      )}
      {surface && <FormatDivider />}
      {text && (
        <>
          <GroupTextControls nodes={nodes} ink={ink} toolbar={toolbar} change={change} />
          <FormatDivider />
        </>
      )}
    </>
  );
}

export default function GroupToolbar({
  anchor, nodes, ink, change, ...actions
}: Omit<Controls, "toolbar"> & Omit<ComponentProps<typeof AlignmentToolbar>, "children" | "ref" | "count"> & {
  anchor: RefObject<HTMLDivElement | null>;
}) {
  const toolbar = useRef<HTMLDivElement>(null);
  useTextFormatPosition(anchor, toolbar);
  return (
    <div className="canvas-format-layer board-group-tools-layer">
      <AlignmentToolbar {...actions} ref={toolbar} count={nodes.length}>
        {!actions.locked && !actions.inspecting && (
          <SharedControls nodes={nodes} ink={ink} change={change} toolbar={toolbar} />
        )}
      </AlignmentToolbar>
    </div>
  );
}
