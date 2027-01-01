import { useMemo, useRef, type ReactNode } from "react";
import TextBlockContent, { type TextFormatTarget, type TextEdit } from "./TextBlockContent";
import TextFormatBar from "./TextFormatBar";
import ShapeFormatControls from "./ShapeFormatControls";
import {
  isRectangularShape,
  rectangleCornerRadii,
  resolveShape,
  type ResolvedShape,
  type ShapeKind,
  type ShapeSpec,
} from "../../shared/shapes";
import { useBoardFont } from "../font-preferences";
import "./shapes.css";
import LineShapeContent from "./LineShapeContent";
import { SHAPE_CURVES, SHAPE_POLYGON_POINTS } from "./shape-geometry";
import { curvePath, Geometry } from "./ShapeGlyph";

// Fit whole periods between the midpoints of adjacent corners, including
// half of each circular arc. One closed stroke keeps the miter at every turn.
function rectangleDashes(
  width: number, height: number, radii: number[],
  { strokeStyle, strokeWidth }: ResolvedShape,
) {
  if (strokeStyle === "solid" || !strokeWidth || !width || !height) return;
  const dotted = strokeStyle === "dotted";
  const period = strokeWidth * (dotted ? 2.5 : 6);
  const sides = [width, height, width, height].map((length, i) => {
    const corners = radii[i] + radii[(i + 1) % 4];
    const span = length - corners + corners * Math.PI / 4;
    // Bound the SVG attribute size for hairlines on very large boards.
    const count = Math.max(1, Math.min(1024, Math.round(span / period)));
    const step = span / count;
    const half = dotted ? 0 : step / 3;
    return { count, half, gap: step - 2 * half };
  });
  return {
    strokeDasharray: sides.map(({ count, half, gap }, i) => {
      const corner = sides[(i + 3) % 4].half + half;
      return `${corner} ${gap}` + ` ${2 * half} ${gap}`.repeat(count - 1);
    }).join(" "),
    // SVG starts at the end of the top-left arc, not its midpoint.
    strokeDashoffset: sides[3].half + radii[0] * Math.PI / 4,
  };
}

function rectangleOutline(width: number, height: number, spec: ResolvedShape) {
  const { cornerRadius, strokeWidth } = spec;
  const radii = rectangleCornerRadii(width, height, cornerRadius);
  const outer = [radii.topLeft, radii.topRight, radii.bottomRight, radii.bottomLeft];
  const uniform = outer.every(radius => radius === outer[0]);
  const corners = (uniform ? [outer[0]] : outer).map(radius => `${radius}px`).join(" ");
  const half = strokeWidth / 2;
  const centerline = outer.map(radius => Math.max(0, radius - half));
  const [tl, tr, br, bl] = centerline;
  const w = Math.max(0, width - strokeWidth);
  const h = Math.max(0, height - strokeWidth);
  const arc = (radius: number, x: number, y: number) =>
    radius ? ` A${radius} ${radius} 0 0 1 ${x} ${y}` : "";
  return {
    silhouette: `inset(0 round ${corners})`,
    dashes: rectangleDashes(w, h, centerline, spec),
    // Clip square miter joins when the stroke is wider than a rounded corner.
    clipStroke: outer.some(radius => radius > 0 && radius <= half),
    geometry: uniform ? { width: "100%", height: "100%", rx: tl } : {
      d: `M${tl} 0 H${w - tr}${arc(tr, w, tr)}` +
        ` V${h - br}${arc(br, w - br, h)}` +
        ` H${bl}${arc(bl, 0, h - bl)}` +
        ` V${tl}${arc(tl, tl, 0)} Z`,
    },
  };
}

function clipPath(type: ShapeKind, width: number, height: number) {
  const curve = SHAPE_CURVES[type];
  if (curve) return 'path("' + curvePath(curve.outline, width, height) + '")';
  if (type === "ellipse") return "ellipse(50% 50% at 50% 50%)";
  return `polygon(${SHAPE_POLYGON_POINTS[type]!.map(
    ({ x, y }) => `${x}% ${y}%`,
  ).join(", ")})`;
}

type ShapeContentProps = {
  width: number;
  height: number;
  text: string;
  shape?: ShapeSpec;
  ink?: string;
  editable: boolean;
  block?: TextFormatTarget;
  onChange: (patch: TextEdit) => void;
  onFinishEditing?: () => void;
  onHistory?: (redo: boolean) => void;
};

export default function ShapeContent(props: ShapeContentProps) {
  const anchor = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  if (props.shape?.type !== "line") return <TextShapeContent {...props} />;
  return (
    <>
      <LineShapeContent shape={props.shape} ink={props.ink} anchor={anchor} />
      {props.block?.selected && (
        <TextFormatBar
          anchor={anchor}
          toolbar={toolbar}
          label="Форматирование линии"
          onFinish={() => anchor.current?.closest<HTMLElement>(".board-workspace")?.focus({ preventScroll: true })}
        >
          <ShapeFormatControls
            shape={props.block.data.shape ?? props.shape}
            ink={props.ink}
            toolbar={toolbar}
            onChange={(shape) => props.onChange({ shape })}
          />
        </TextFormatBar>
      )}
    </>
  );
}

function TextShapeContent({
  width,
  height,
  text,
  shape,
  ink,
  editable: isEditing,
  block,
  onChange,
  onFinishEditing,
  onHistory,
}: ShapeContentProps) {
  const fontFamily = useBoardFont("shape", shape?.fontFamily);
  const spec = { ...resolveShape(shape, ink), fontFamily };
  return (
    <ShapeSurface width={width} height={height} spec={spec} isEditing={isEditing}>
      <TextBlockContent
        shapeText={spec}
        shapeShortSide={Math.min(width, height)}
        label="Текст фигуры"
        block={block}
        text={text}
        textStyle={spec}
        textRuns={block?.data.textRuns}
        editable={!!block && (isEditing || block.selected)}
        active={isEditing}
        onChange={onChange}
        onFinishEditing={onFinishEditing}
        onHistory={onHistory}
      />
    </ShapeSurface>
  );
}

export function ShapeSurface({ width, height, spec, isEditing, children }: {
  width: number;
  height: number;
  spec: ResolvedShape;
  isEditing?: boolean;
  children?: ReactNode;
}) {
  // A large dashed rectangle may have thousands of stroke segments. Their
  // positions stay identical while typing, dragging or changing the color.
  const rectangle = useMemo(
    () => isRectangularShape(spec.type) || spec.type === "pill"
      ? rectangleOutline(width, height, spec) : undefined,
    [width, height, spec.type, spec.cornerRadius, spec.strokeWidth, spec.strokeStyle],
  );
  const halfStroke = spec.strokeWidth / 2;
  const silhouette = rectangle?.silhouette ?? (children ? clipPath(spec.type, width, height) : undefined);
  const dash =
    spec.strokeStyle === "dashed"
      ? `${spec.strokeWidth * 4} ${spec.strokeWidth * 2}`
      : spec.strokeStyle === "dotted"
        ? `0 ${spec.strokeWidth * 2.5}`
        : undefined;

  return (
    <div
      className={`board-shape-content board-shape-${spec.type}${isEditing ? " board-shape-editing" : ""}`}
      style={{ clipPath: rectangle?.clipStroke ? silhouette : undefined }}
    >
      <svg
        className="board-shape-outline"
        viewBox={rectangle ? undefined : "0 0 100 100"}
        preserveAspectRatio={rectangle ? undefined : "none"}
        aria-hidden="true"
        focusable="false"
        style={{
          inset: halfStroke,
          width: `calc(100% - ${spec.strokeWidth}px)`,
          height: `calc(100% - ${spec.strokeWidth}px)`,
        }}
      >
        <Geometry
          type={spec.type}
          {...rectangle?.geometry}
          fill={spec.fill}
          fillOpacity={spec.fillOpacity}
          stroke={spec.stroke}
          strokeOpacity={spec.strokeOpacity}
          strokeWidth={spec.strokeWidth}
          strokeDasharray={rectangle?.dashes?.strokeDasharray ?? dash}
          strokeDashoffset={rectangle?.dashes?.strokeDashoffset}
          strokeLinecap={spec.strokeStyle === "dotted" ? "round" : "butt"}
          strokeLinejoin={rectangle ? "miter" : "round"}
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {children && (
        <div className="board-shape-text-clip" style={{ clipPath: silhouette }}>
          {children}
        </div>
      )}
    </div>
  );
}
