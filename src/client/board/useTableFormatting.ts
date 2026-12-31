import { useLayoutEffect, useMemo, type RefObject } from "react";
import { tableFontSize, type TableSpec } from "../../shared/tableTypes";
import { commonRangeStyle, type createTableFormatLookup, type TableFormatSelection } from "../../shared/visual-table-format";
import { useBoardFont } from "../font-preferences";
import { tableKeyCell, type TableCellGesture } from "./table-cell-selection";

export function useTableEnter(
  mountedHost: HTMLElement | null,
  gesture: RefObject<TableCellGesture>,
  tableSelected: boolean,
  activeFormat: TableFormatSelection | undefined,
  onCanvas: boolean,
) {
  useLayoutEffect(() => {
    if (!mountedHost || (!tableSelected && activeFormat?.kind !== "headerCell")) return;
    // A card click leaves focus on the canvas or node. A keyboard selection
    // leaves it on the grid or anchor cell, where AG Grid would start editing.
    const workspace = tableSelected && onCanvas
      ? mountedHost.closest<HTMLElement>(".board-workspace") : null;
    const scope = workspace ?? mountedHost;
    const enter = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (event.key !== "Enter" || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          gesture.current.dragging || !(target instanceof Element)) return;
      if (!tableSelected) {
        // Holding the key after moving focus must not start a rename.
        if (!event.repeat || !target.matches(".ag-header-cell[col-id]")) return;
      } else {
        const onCard = target === workspace || target === mountedHost.closest(".react-flow__node");
        const onSelection = activeFormat && mountedHost.contains(target) && tableKeyCell(event);
        if (!onCard && target !== mountedHost && !onSelection) return;
      }
      const api = gesture.current.api.current;
      const first = api?.getAllDisplayedColumns()[0];
      if (!api || !first) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      // Both headings and the first row of a plain table live in AG Grid's
      // header. Focus may already be there, in which case no focus event fires.
      gesture.current.select({ kind: "headerCell", columnId: first.getColId() });
      api.setFocusedHeader(first);
    };
    scope.addEventListener("keydown", enter, true);
    return () => scope.removeEventListener("keydown", enter, true);
  }, [mountedHost, tableSelected, activeFormat, onCanvas, gesture]);
}

export function useTableFormatStyle(
  toolbarTarget: TableFormatSelection | undefined,
  displayed: TableSpec | undefined,
  format: ReturnType<typeof createTableFormatLookup>,
) {
  const headerFormatActive = toolbarTarget?.kind === "header" || toolbarTarget?.kind === "headerCell" ||
    (toolbarTarget?.kind === "range" && toolbarTarget.includeHeader && !toolbarTarget.rowIds.length);
  const appearance = displayed?.appearance;
  const fontFamily = useBoardFont("table", headerFormatActive ? appearance?.headerFontFamily : appearance?.rowFontFamily);
  const fontSize = (headerFormatActive ? appearance?.headerFontSize : appearance?.rowFontSize) ?? tableFontSize.default;
  return useMemo(() => {
    // An explicit undefined means Auto. commonRangeStyle drops the key for mixed values.
    const defaults = { fontFamily, fontSize, lineHeight: undefined, textAlign: undefined, verticalAlign: "middle" as const };
    return toolbarTarget && ("rowIds" in toolbarTarget || "columnIds" in toolbarTarget)
      ? commonRangeStyle(toolbarTarget, format, defaults)
      : { ...defaults, ...(toolbarTarget && format(toolbarTarget)) };
  }, [toolbarTarget, format, fontFamily, fontSize]);
}
