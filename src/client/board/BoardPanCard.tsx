import { memo, useContext, type CSSProperties, type ReactNode } from "react";
import { Notebook } from "@phosphor-icons/react";
import { getBoardFrame } from "../../shared/board-frames";
import { paddingCss, paddingSides } from "../../shared/board-padding";
import {
  BOARD_CARD_HEADING_SIZES,
  hasBoardCardHeading,
  isBoardChartCard,
  isBoardTableCard,
} from "../../shared/board-card-heading";
import { resolveBoardDataColors } from "../../shared/board-role-colors";
import type { BoardNodeData } from "../../shared/types";
import type { ArtifactFlowNode } from "./ArtifactNode";
import { BoardActions } from "./board-actions";
import BoardContentPreview from "./BoardContentPreview";
import BoardTablePreview from "./BoardTablePreview";
import { chartSurfaceColors } from "./chart-surface";
import type { BoardCanvasNode } from "./edge-flow";
import { getNodeRotation, supportsDataRotation } from "./shape-geometry";
import { fontStack } from "./text-fonts";

// Live cards and the inert pan layer must paint the same local rectangle,
// including the original frame inside the projected bounds of a rotated shape.
export function boardCardPaint(data: ArtifactFlowNode["data"], presentation = false, autoFill?: string) {
  const noteFill = data.kind === "note" && /^#[\da-f]{6}$/i.test(data.color ?? "")
    ? data.color : undefined;
  const noteText = noteFill ? chartSurfaceColors(noteFill).text : undefined;

  const frame = getBoardFrame(data);
  const freeform =
    data.kind === "shape" ||
    data.kind === "text" ||
    data.kind === "image" ||
    data.kind === "drawing" ||
    data.kind === "function-plot" ||
    data.kind === "frame";
  const markdownCard = !presentation && data.kind === "markdown";
  const headerless = freeform || data.kind === "note" ||
    (markdownCard && (!data.title.trim() || data.title === "Markdown"));
  const tableNode = isBoardTableCard(data);
  const canvasChart = isBoardChartCard(data) && !presentation;
  const chartSurface = canvasChart ? data.chart?.surface : undefined;
  const chartFill = chartSurface?.mode === "solid"
    ? chartSurface.color ?? "#ffffff"
    : chartSurface?.mode === "auto" ? autoFill : undefined;
  const chartInk = chartFill && chartSurfaceColors(chartFill);
  const chartPadding = paddingSides(chartSurface?.padding ?? 8);
  const cardHeading = !presentation && hasBoardCardHeading(data);
  const tableCard = !presentation && tableNode;
  const captionless = cardHeading && !data.title.trim() && !data.subtitle?.trim();
  const markdownStyle = markdownCard ? data.textStyle : undefined;
  const markdownFill = markdownStyle?.background;
  const themedCard = tableCard || (canvasChart && !chartFill) || (markdownCard && !markdownFill);
  const markdownInk = markdownFill && markdownFill !== "transparent"
    ? chartSurfaceColors(markdownFill)
    : undefined;
  const transformKind = data.kind === "shape" || supportsDataRotation(data.kind)
    ? data.kind : undefined;
  const shapeFrame = transformKind ? data.shapeFrame : undefined;
  const rotation = getNodeRotation({ data });
  const style = {
    ...(noteFill && {
      backgroundColor: noteFill,
      "--note-ink": noteText,
    }),
    ...(markdownCard && {
      backgroundColor: markdownFill,
      "--markdown-font": fontStack(markdownStyle?.fontFamily ?? "sans"),
      "--markdown-size": `${markdownStyle?.fontSize ?? 15}px`,
      "--markdown-inset": paddingCss(markdownStyle?.padding ?? 18),
      "--markdown-align": markdownStyle?.textAlign,
      "--markdown-color": markdownStyle?.textColor,
    }),
    ...(markdownInk && {
      "--board-text": markdownInk.text,
      "--board-muted": markdownInk.muted,
      "--board-raised": markdownInk.raised,
      "--board-hover": markdownInk.raised,
      "--board-border": markdownInk.grid,
      "--board-accent": markdownInk.accent,
    }),
    ...(chartInk && {
      backgroundColor: chartFill,
      borderRadius: chartSurface?.radius ?? 8,
      "--board-text": chartInk.text,
      "--board-muted": chartInk.muted,
      "--board-raised": chartInk.raised,
      "--chart-inset-top": `${chartPadding.top}px`,
      "--chart-inset-left": `${chartPadding.left}px`,
      "--chart-inset-right": `${chartPadding.right}px`,
    }),
    ...(frame && {
      backgroundColor: frame.background,
      borderRadius: frame.cornerRadius ?? 0,
    }),
    ...((data.kind === "shape" || rotation !== 0) && {
      "--board-shape-rotation": `${rotation}deg`,
      ...(shapeFrame && {
        position: "absolute",
        left: shapeFrame.x,
        top: shapeFrame.y,
        width: shapeFrame.width,
        height: shapeFrame.height,
      }),
      transform: `rotate(${rotation}deg)`,
      transformOrigin: "center",
    }),
  } as CSSProperties;
  const attributes = {
    "data-canvas-table": tableNode || undefined,
    "data-table-fill-height": (tableNode && data.tableFillHeight) || undefined,
    "data-board-table-card": tableCard || undefined,
    "data-board-surface": themedCard || undefined,
    "data-captionless-table": (captionless && tableCard) || undefined,
    "data-captionless-chart": (captionless && !tableCard) || undefined,
    "data-chart-fill": chartFill,
  };
  return {
    style, attributes, frame, shapeFrame, rotation, transformKind, noteText,
    freeform, headerless, cardHeading, captionless, markdownCard, canvasChart, tableCard, tableNode,
  };
}

export function BoardCardHeading({ data, onDoubleClick, children }: {
  data: BoardNodeData;
  onDoubleClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <header
      className="board-node-header board-card-heading"
      onDoubleClick={onDoubleClick}
      style={
        {
          "--card-title-size": `${data.titleFontSize ?? BOARD_CARD_HEADING_SIZES.title}px`,
          "--card-subtitle-size": `${data.subtitleFontSize ?? BOARD_CARD_HEADING_SIZES.subtitle}px`,
          "--table-inset-left": isBoardTableCard(data) ? `${paddingSides(data.tablePadding).left}px` : undefined,
        } as CSSProperties
      }
    >
      <div className="board-card-captions">
        {data.title.trim() && <h3 title={data.title} style={{ color: data.titleColor }}>{data.title}</h3>}
        {data.subtitle?.trim() && (
          <p title={data.subtitle} style={{ color: data.subtitleColor }}>{data.subtitle}</p>
        )}
      </div>
      {children}
    </header>
  );
}

export function BoardNodeTitle({ data }: { data: BoardNodeData }) {
  return (
    <>
      {data.kind === "notebook-output" && (
        <span className="board-node-kind" aria-hidden="true">
          <Notebook size={16} />
        </span>
      )}
      <strong title={data.title}>{data.title}</strong>
    </>
  );
}

// These cards never register with React Flow or mount editors, grids or chart
// queries. The parent moves their common coordinate system as a single layer.
export default memo(function BoardPanCard({ node }: { node: BoardCanvasNode }) {
  const actions = useContext(BoardActions);
  if (node.type !== "artifact" || node.hidden || node.data.sourceOnly || node.style?.opacity === 0)
    return null;
  const data = actions.roleColors ? resolveBoardDataColors(node.data, actions.roleColors) : node.data;
  const { style, attributes, frame, shapeFrame, noteText, headerless, cardHeading, captionless, tableCard, canvasChart } =
    boardCardPaint(data);
  const width = node.measured?.width ?? node.width ?? 480;
  const height = node.measured?.height ?? node.height ?? 300;
  const preview = { data, width: shapeFrame?.width ?? width, height: shapeFrame?.height ?? height };
  return (
    <div
      data-pan-preview={node.id}
      className={node.className}
      style={{
        ...node.style,
        position: "absolute",
        left: node.position.x,
        top: node.position.y,
        width,
        height,
        zIndex: node.zIndex,
      }}
    >
      <article
        className={`board-artifact board-artifact-${data.kind}`}
        {...attributes}
        data-board-overview
        style={style}
      >
        {frame && actions.editable && <span className="board-frame-caption">{data.title}</span>}
        {cardHeading && !captionless && <BoardCardHeading data={data} />}
        {!headerless && !cardHeading && (
          <header className="board-node-header">
            <BoardNodeTitle data={data} />
          </header>
        )}
        <div
          className="board-node-body"
          data-canvas-chart={canvasChart || undefined}
          style={tableCard && data.tablePadding !== undefined ? { padding: paddingCss(data.tablePadding) } : undefined}
        >
          {tableCard ? <BoardTablePreview {...preview} /> : (
            <BoardContentPreview {...preview} ink={data.kind === "note" ? noteText ?? "#211d1a" : actions.canvasInk} />
          )}
        </div>
      </article>
    </div>
  );
});
