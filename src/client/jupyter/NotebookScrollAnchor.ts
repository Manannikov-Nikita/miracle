import { Component, type RefObject } from "react";
import type { JupyterCell } from "../../shared/jupyter";

interface Props {
  viewport: RefObject<HTMLDivElement | null>;
  cells: readonly JupyterCell[];
  cellKeys: readonly string[];
  revealingOutput: boolean;
}

interface Snapshot {
  editor: Element;
  offset: number;
}

// Keep a visible editor in place when an earlier cell commits a new output.
export class NotebookScrollAnchor extends Component<Props> {
  getSnapshotBeforeUpdate(previous: Props): Snapshot | null {
    const { viewport, cells, cellKeys, revealingOutput } = this.props;
    if (revealingOutput || previous.cells === cells) return null;

    const root = viewport.current;
    const editor = root?.ownerDocument.activeElement;
    if (!root || !editor?.matches(".cm-content, textarea") || !root.contains(editor)) return null;

    const index = Number(editor.closest(".jupyter-cell")?.getAttribute("data-cell-index"));
    if (!cellKeys[index] || previous.cellKeys[index] !== cellKeys[index]) return null;
    const outputChanged = previous.cells.some((cell, earlier) =>
      earlier < index &&
      previous.cellKeys[earlier] === cellKeys[earlier] &&
      cell.outputs !== cells[earlier]?.outputs,
    );
    if (!outputChanged) return null;

    const bounds = root.getBoundingClientRect();
    const position = editor.getBoundingClientRect();
    if (position.bottom <= bounds.top || position.top >= bounds.bottom) return null;
    return { editor, offset: position.top - bounds.top };
  }

  componentDidUpdate(_previous: Props, _state: unknown, snapshot: Snapshot | null) {
    const root = this.props.viewport.current;
    if (!root || !snapshot || root.ownerDocument.activeElement !== snapshot.editor) return;
    const offset = snapshot.editor.getBoundingClientRect().top - root.getBoundingClientRect().top;
    const shift = offset - snapshot.offset;
    if (shift) root.scrollTop += shift;
  }

  render() {
    return null;
  }
}
