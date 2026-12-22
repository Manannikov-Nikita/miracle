import { copyFrameNode, frameSelectionIds } from "../../shared/board-frames";
import { chartNodes, detachChart, hiddenSource, isChartSource } from "../../shared/linked-charts";
import { z } from "zod";
import { boardDocumentSchema } from "../../shared/board-schema";
import {
  PRESENTATION_WIDTH,
  PRESENTATION_HEIGHT,
  presentationInsertionOffset,
  presentationInsertionScale,
} from "../../shared/presentation";
import { getNodeVisualBounds } from "../../shared/board-geometry";
import { unionBounds } from "../../shared/board-layout";
import { validateCanvasInsertion } from "./presentation-model";
import { groupSelectionIds } from "./board-groups";
import type { Board } from "../../shared/types";

export const BOARD_CLIPBOARD_MIME = "application/x-miracle-board+json";
const TEXT_PREFIX = "MIRACLE_BOARD_V1\n";
const MAX_BYTES = 2 * 1024 * 1024;
const byteLength = (text: string) => new TextEncoder().encode(text).byteLength;
const fragmentSchema = z
  .object({
    version: z.literal(1),
    copyId: z.uuid(),
    workspaceId: z.string().min(1).max(200),
    boardId: z.string().min(1).max(200),
    slideId: z.string().min(1).max(200).optional(),
    document: boardDocumentSchema,
  })
  .strict();
export type BoardFragment = z.infer<typeof fragmentSchema>;
type ClipboardData = Pick<DataTransfer, "getData" | "setData">;

export function nativeBoardClipboardTarget(target: EventTarget | null) {
  return (
    (target instanceof Element &&
      !!target.closest(
        'input,textarea,[contenteditable]:not([contenteditable="false"]),.monaco-editor,.cm-editor,[role="textbox"],.board-sql-table',
      )) ||
    !!window.getSelection()?.toString()
  );
}

export function createBoardFragment(
  board: Board,
  workspaceId: string,
  selected: ReadonlySet<string>,
  slideId?: string,
): BoardFragment | null {
  const canvas = board.document.nodes.filter(node => node.slideId === slideId);
  const members = frameSelectionIds(canvas, groupSelectionIds(canvas, selected));
  const nodes = board.document.nodes
    .filter((node) => node.slideId === slideId && members.has(node.id))
    .map(({ slideId: _, ...node }) => node);
  if (!nodes.length) return null;
  const ids = new Set(nodes.map((node) => node.id));
  // Keep the clipboard self-contained, including only one copy per source.
  const dependencies = new Set(nodes.map(n => n.data.linkedTableId));
  for (const n of canvas)
    if (dependencies.has(n.id) && !ids.has(n.id)) nodes.push(hiddenSource(n));
  return {
    version: 1,
    copyId: crypto.randomUUID(),
    workspaceId,
    boardId: board.id,
    slideId,
    document: {
      schemaVersion: 1,
      nodes,
      edges: board.document.edges
        .filter(
          (edge) =>
            edge.source &&
            edge.target &&
            ids.has(edge.source) &&
            ids.has(edge.target),
        )
        .map(({ slideId: _, ...edge }) => edge),
    },
  };
}

export function writeBoardClipboard(
  clipboard: ClipboardData,
  fragment: BoardFragment,
) {
  const raw = JSON.stringify(fragment);
  if (byteLength(raw) > MAX_BYTES)
    throw new Error("Слишком много данных для буфера. Выделите меньше блоков.");
  // Text fallback survives browsers/OS clipboard bridges that strip custom MIME.
  clipboard.setData("text/plain", TEXT_PREFIX + raw);
  try {
    clipboard.setData(BOARD_CLIPBOARD_MIME, raw);
  } catch {
    /* Text fallback remains usable. */
  }
}

export function copyBoardSelection(
  clipboard: ClipboardData,
  board: Board,
  workspaceId: string,
  selected: ReadonlySet<string>,
  slideId?: string,
) {
  const fragment = createBoardFragment(board, workspaceId, selected, slideId);
  if (!fragment) return false;
  writeBoardClipboard(clipboard, fragment);
  return true;
}

export function readBoardClipboard(
  clipboard: ClipboardData,
): BoardFragment | null {
  const custom = clipboard.getData(BOARD_CLIPBOARD_MIME);
  // System clipboards can normalize the leading line break to CRLF.
  const text = custom ? "" : clipboard.getData("text/plain").replace("\r\n", "\n");
  const raw =
    custom ||
    (text.startsWith(TEXT_PREFIX) ? text.slice(TEXT_PREFIX.length) : "");
  if (!raw || raw.length > MAX_BYTES || byteLength(raw) > MAX_BYTES)
    return null;
  try {
    const parsed = fragmentSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || !parsed.data.document.nodes.length) return null;
    const ids = new Set(parsed.data.document.nodes.map((node) => node.id));
    // A node fragment only contains links wholly inside its selection.
    if (
      parsed.data.document.edges.some(
        (edge) =>
          !edge.source ||
          !edge.target ||
          !ids.has(edge.source) ||
          !ids.has(edge.target),
      )
    )
      return null;
    return parsed.data;
  } catch {
    return null;
  }
}

export function pasteBoardFragment(
  fragment: BoardFragment,
  board: Board,
  center: { x: number; y: number },
  pasteIndex: number,
  destination?: { slideId?: string; placement?: "center" | "pointer" },
) {
  const source = { ...fragment.document };
  const slideId = destination?.slideId;
  const sameCanvas = fragment.boardId === board.id && fragment.slideId === slideId;
  if (slideId) {
    source.nodes = chartNodes(source.nodes).filter(n => !n.data.sourceOnly)
      .map(n => n.data.linkedTableId ? detachChart(n) : n);
  } else if (sameCanvas) {
    const present = new Set(board.document.nodes.filter(isChartSource).map(n => n.id));
    source.nodes = source.nodes.filter(n => !n.data.sourceOnly || !present.has(n.id));
  }
  const slide =
    board.document.kind === "presentation"
      ? board.document.slides?.find((slide) => slide.id === slideId)
      : undefined;
  if (board.document.kind === "presentation" && !slide)
    throw new Error("Слайд для вставки удалён.");
  const grid = slide?.grid;
  const box = unionBounds(
    source.nodes.filter(n => !n.data.sourceOnly).map(
      grid
        ? getNodeVisualBounds
        : (node) => ({
            x: node.position.x,
            y: node.position.y,
            right: node.position.x + (node.width ?? 480),
            bottom: node.position.y + (node.height ?? 300),
          }),
    ),
  );
  const { x: left, y: top, right, bottom } = box;
  const margin = 32;
  const width = right - left;
  const height = bottom - top;
  const scale = grid
    ? presentationInsertionScale(box, grid)
    : slideId
      ? Math.min(
          1,
          (PRESENTATION_WIDTH - 2 * margin) / width,
          (PRESENTATION_HEIGHT - 2 * margin) / height,
        )
      : 1;
  const base =
    sameCanvas && !destination?.placement
      ? { x: left + 32, y: top + 32 }
      : {
          x: center.x - (width * scale) / 2,
          y: center.y - (height * scale) / 2,
        };
  const scaled = source.nodes.map((node) => ({
    ...node,
    position: {
      x: (node.position.x - left) * scale,
      y: (node.position.y - top) * scale,
    },
    width: scale === 1 ? node.width : (node.width ?? 480) * scale,
    height: scale === 1 ? node.height : (node.height ?? 300) * scale,
  }));
  const scaledBox = grid
    ? unionBounds(scaled.map(getNodeVisualBounds))
    : undefined;
  // An oversized group is scaled uniformly and kept within the slide.
  const clamp = (value: number, end: number) =>
    Math.max(margin, Math.min(value, end));
  const offset = (column: number, row = column) => {
    const x = base.x + column * 32;
    const y = base.y + row * 32;
    if (grid && scaledBox) {
      const shift = presentationInsertionOffset(
        {
          x: scaledBox.x + x,
          right: scaledBox.right + x,
          y: scaledBox.y + y,
          bottom: scaledBox.bottom + y,
        },
        grid,
      );
      return { x: x + shift.x, y: y + shift.y };
    }
    return scale < 1
      ? {
          x: clamp(x, PRESENTATION_WIDTH - margin - width * scale),
          y: clamp(y, PRESENTATION_HEIGHT - margin - height * scale),
        }
      : { x, y };
  };
  const existingPositions = new Set(
    board.document.nodes
      .filter((node) => node.slideId === slideId)
      .map((node) => `${node.position.x}:${node.position.y}`),
  );
  let index = pasteIndex;
  let origin = offset(index);
  if (scale === 1 && !destination?.placement) {
    const occupied = (point: { x: number; y: number }) =>
      scaled.some(({ position }) =>
        existingPositions.has(
          `${position.x + point.x}:${position.y + point.y}`,
        ),
      );
    if (grid && occupied(origin)) {
      // Work back into the slide at either margin. Once a full diagonal
      // is occupied, try other rows rather than stacking a copy invisibly.
      const steps = Math.ceil(PRESENTATION_WIDTH / 32) + 2;
      const directions = [
        [1, 1],
        [-1, -1],
        [-1, 1],
        [1, -1],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ];
      search: for (let distance = 1; distance <= steps; distance++) {
        for (const [dx, dy] of directions) {
          const candidate = offset(dx * distance, dy * distance);
          if (!occupied(candidate)) {
            origin = candidate;
            break search;
          }
        }
      }
    } else if (!grid) {
      while (occupied(origin)) origin = offset(++index);
    }
  }
  const ids = new Map(
    source.nodes.map((node) => [node.id, crypto.randomUUID()]),
  );
  const groupIds = new Map<string, string>();
  const nodes = scaled.map((node) => ({
    ...copyFrameNode(node, ids, groupIds, scale),
    slideId,
    position: {
      x: origin.x + node.position.x,
      y: origin.y + node.position.y,
    },
  }));
  const edges = source.edges.map((edge) => ({
    ...structuredClone(edge),
    id: crypto.randomUUID(),
    slideId,
    bend: edge.bend && { x: edge.bend.x * scale, y: edge.bend.y * scale },
    source: ids.get(edge.source!)!,
    target: ids.get(edge.target!)!,
  }));
  const document = {
    ...board.document,
    nodes: [...board.document.nodes, ...nodes],
    edges: [...board.document.edges, ...edges],
  };
  validateCanvasInsertion(document);
  return { document, ids: new Set(nodes.filter(n => !n.data.sourceOnly).map(n => n.id)), nextIndex: index + 1 };
}
