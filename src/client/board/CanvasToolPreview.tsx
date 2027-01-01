import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { BoardNode } from "../../shared/types";
import { visualTableCaption } from "../../shared/visual-table";
import { resolveBoardDataColors } from "../../shared/board-role-colors";
import { useRoleColors } from "../colors/role-colors";
import type { CanvasPoint } from "./canvas-tools";
import ShapeContent from "./ShapeContent";
import FunctionPlot from "./FunctionPlot";
import TextBlockContent from "./TextBlockContent";
import StickyNoteEditor from "./StickyNoteEditor";
import MarkdownEditor from "./MarkdownEditor";
import { chartSurfaceColors } from "./chart-surface";
import { tableFontSize } from "../../shared/tableTypes";
import { slideTableDefaults } from "./presentation-table-style";
import "./canvas-tool-preview.css";

const ignoreChange = () => {};

export default function CanvasToolPreview({
  node,
  point,
  zoom,
  drawing,
  presentation = false,
  background,
}: {
  node: BoardNode;
  point: CanvasPoint;
  zoom: number;
  drawing?: boolean;
  presentation?: boolean;
  background?: string;
}) {
  const colors = background || presentation ? chartSurfaceColors(background ?? "#ffffff") : undefined;
  const tool = resolveBoardDataColors(node.data, useRoleColors());
  const frame = tool.kind === "frame" ? tool.frame : undefined;
  const area = frame || (tool.shape && tool.shape.type !== "line");
  const table = node.data.visualTable;
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const style = {
    left: point.x,
    top: point.y,
    width: node.width,
    height: node.height,
    transform: `translate(-50%, -50%) scale(${scale})` +
      (tool.shape?.rotation ? ` rotate(${tool.shape.rotation}deg)` : ""),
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
      data-shape-preview={area ? (drawing ? "draw" : "place") : undefined}
      style={style}
      aria-hidden="true"
      inert
    >
      <article
        data-board-table-card={(!presentation && tool.kind === "table") || undefined}
        data-captionless-table={(!presentation && tool.kind === "table") || undefined}
        style={frame && {
          borderRadius: frame.cornerRadius ?? 0,
          backgroundColor: drawing ? "var(--xy-selection-background-color)" : frame.background,
        }}
        className={`board-artifact board-artifact-${node.data.kind}${presentation ? " presentation-artifact" : ""}`}
      >
        <div className="board-node-body">
          {node.data.kind === "function-plot" && (
            <FunctionPlot spec={node.data.functionPlot} width={node.width!} height={node.height!} ink={colors?.text} />
          )}
          {node.data.kind === "table" && table && (
            <table
              className="board-table-tool-preview"
              style={{ fontSize: presentation ? slideTableDefaults.rowFontSize : tableFontSize.default }}
            >
              <tbody>
                <tr>
                  {table.columns.map((column) => (
                    <td key={column.id}>{visualTableCaption(table, column)}</td>
                  ))}
                </tr>
                {table.rows?.map((row) => (
                  <tr key={row.id}>
                    {table.columns.map((column) => (
                      <td key={column.id} />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {node.data.kind === "shape" && (
            <ShapeContent
              width={node.width!}
              height={node.height!}
              shape={tool.shape}
              ink={drawing && tool.shape?.type !== "line" ? colors?.accent : colors?.text}
              text={node.data.text ?? ""}
              editable={false}
              onChange={ignoreChange}
            />
          )}
          {node.data.kind === "text" && (
            <TextBlockContent
              text={node.data.text ?? ""}
              textStyle={tool.textStyle}
              textRuns={tool.textRuns}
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
