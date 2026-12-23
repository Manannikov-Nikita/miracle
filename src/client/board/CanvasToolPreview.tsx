import { useMemo, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  createToolNode,
  type CanvasPoint,
  type CanvasTool,
} from "./canvas-tools";
import ShapeContent from "./ShapeContent";
import TextBlockContent from "./TextBlockContent";
import StickyNoteEditor from "./StickyNoteEditor";
import MarkdownEditor from "./MarkdownEditor";
import { chartSurfaceColors } from "./chart-surface";
import { boardTableGridDimensions } from "./table-content-size";
import "./canvas-tool-preview.css";

const ignoreChange = () => {};

export default function CanvasToolPreview({
  tool,
  point,
  zoom,
  presentation = false,
  background,
}: {
  tool: CanvasTool;
  point: CanvasPoint;
  zoom: number;
  presentation?: boolean;
  background?: string;
}) {
  const colors = background || presentation ? chartSurfaceColors(background ?? "#ffffff") : undefined;
  const node = useMemo(
    () =>
      createToolNode(
        tool,
        { x: 0, y: 0 },
        {
          id: "canvas-tool-preview",
          slideId: presentation ? "preview" : undefined,
          textColor: colors?.text,
        },
      ),
    [tool, colors?.text, presentation],
  );
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const style = {
    left: point.x,
    top: point.y,
    width: node.width,
    height: node.height,
    transform: `translate(-50%, -50%) scale(${scale})`,
    ...(colors && {
      "--board-text": colors.text,
      "--board-muted": colors.muted,
      "--board-border": colors.grid,
      "--board-border-subtle": colors.grid,
      "--board-raised": colors.raised,
      "--board-accent": colors.accent,
    }),
  } as CSSProperties;

  return createPortal(
    <div
      className="canvas-tool-preview board-workspace"
      style={style}
      aria-hidden="true"
      inert
    >
      <article
        data-board-table-card={(!presentation && tool.kind === "table") || undefined}
        data-captionless-table={(!presentation && tool.kind === "table") || undefined}
        style={
          node.data.kind === "frame"
            ? { backgroundColor: node.data.frame?.background }
            : undefined
        }
        className={`board-artifact board-artifact-${node.data.kind}${presentation ? " presentation-artifact" : ""}`}
      >
        {!presentation &&
          (tool.kind === "note" || tool.kind === "markdown") && (
            <header className="board-node-header">
              {tool.kind !== "note" && <strong>{node.data.title}</strong>}
            </header>
          )}
        <div className="board-node-body">
          {node.data.kind === "table" && (
            <table className="board-table-tool-preview">
              <thead>
                <tr style={{ height: boardTableGridDimensions.headerHeight + 1 }}>
                  {node.data.visualTable?.columns.map((column) => (
                    <th key={column.id}>{column.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {node.data.visualTable?.rows?.map((row) => (
                  <tr key={row.id} style={{ height: boardTableGridDimensions.rowHeight }}>
                    {node.data.visualTable?.columns.map((column) => (
                      <td key={column.id}>—</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {node.data.kind === "shape" && (
            <ShapeContent
              width={node.width}
              height={node.height}
              shape={node.data.shape}
              ink={colors?.text}
              text={node.data.text ?? ""}
              editable={false}
              onChange={ignoreChange}
            />
          )}
          {node.data.kind === "text" && (
            <TextBlockContent
              text={node.data.text ?? ""}
              textStyle={{ ...node.data.textStyle, textColor: colors?.text }}
              textRuns={node.data.textRuns}
              editable={false}
              onChange={ignoreChange}
            />
          )}
          {node.data.kind === "note" && (
            <StickyNoteEditor
              value={node.data.text ?? ""}
              readOnly
              onChange={ignoreChange}
            />
          )}
          {node.data.kind === "markdown" && (
            <MarkdownEditor
              value={node.data.text ?? ""}
              readOnly
              onChange={ignoreChange}
            />
          )}
        </div>
      </article>
    </div>,
    document.body,
  );
}
