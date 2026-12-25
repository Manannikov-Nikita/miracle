import { Fragment, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import {
  PANE_MIN_WIDTH, PANE_ORDER, isPairMode, paneColumns, readPaneLayout, resetPaneLayout, savePaneLayout,
  type Pane, type PaneView,
} from "../workspace-panes";

function gridKey(workspaceId: string, axis: string) {
  return `miracle:workspace-grid:${workspaceId}:${axis}`;
}

export function resetGridSizes(workspaceId: string) {
  for (const axis of ["width", "left", "right"]) localStorage.removeItem(gridKey(workspaceId, axis));
}

function readPercentage(key: string) {
  const size = Number(localStorage.getItem(key));
  return size > 5 && size < 95 ? size : 50;
}

/** One horizontal divider per column, so the two rows can be resized independently. */
function Split({
  vertical, storageKey, initial, min, label, onSave, onReset, children,
}: {
  vertical?: boolean;
  storageKey: string;
  initial?: number;
  min: string[];
  label: string;
  onSave?: (value: number) => void;
  onReset?: () => number;
  children: ReactNode[];
}) {
  const group = useGroupRef();
  const id = useId();
  const firstId = id + "-first";
  const secondId = id + "-second";
  const first = initial ?? readPercentage(storageKey);
  const sizes = (value: number) => ({ [firstId]: value, [secondId]: 100 - value });
  const reset = useEffectEvent(() => group.current?.setLayout(sizes(onReset?.() ?? 50)));
  useEffect(() => {
    window.addEventListener("miracle:reset-layout", reset);
    return () => window.removeEventListener("miracle:reset-layout", reset);
  }, []);
  if (children.length < 2) return children[0] ?? null;
  return (
    <Group
      key={storageKey}
      groupRef={group}
      orientation={vertical ? "vertical" : "horizontal"}
      defaultLayout={sizes(first)}
      onLayoutChanged={(layout, { isUserInteraction, requestedLayout }) => {
        if (!isUserInteraction) return;
        const value = (requestedLayout ?? layout)[firstId];
        if (onSave) onSave(value);
        else localStorage.setItem(storageKey, String(value));
      }}
    >
      <Panel id={firstId} minSize={min[0]}>{children[0]}</Panel>
      <Separator
        className={`resize-separator ${vertical ? "horizontal" : "vertical"}`}
        aria-label={label}
        disableDoubleClick
        onDoubleClick={() => {
          if (!onReset) localStorage.removeItem(storageKey);
          group.current?.setLayout(sizes(onReset?.() ?? 50));
        }}
      />
      <Panel id={secondId} minSize={min[1]}>{children[1]}</Panel>
    </Group>
  );
}

export function WorkspaceGrid({ workspaceId, view, dividerLabel, children }: {
  workspaceId: string;
  view: PaneView;
  dividerLabel: string;
  children: (pane: Pane) => ReactNode;
}) {
  const columns = paneColumns(view);
  const [mounts] = useState(() => new Map(PANE_ORDER.map(p => [p, document.createElement("div")])));
  const parking = useRef<HTMLDivElement>(null);
  const cells = useRef(new Map<Pane, HTMLDivElement>());
  // The pane and every editor beneath it retain their React identity when the
  // resizable groups change depth, swap positions or collapse to one pane.
  useLayoutEffect(() => {
    for (const [pane, mount] of mounts) {
      const parent = cells.current.get(pane) ?? parking.current;
      if (!parent || mount.parentNode === parent) continue;
      if (mount.isConnected && parent.isConnected && "moveBefore" in parent && typeof parent.moveBefore === "function")
        parent.moveBefore(mount, null);
      else parent.append(mount);
    }
  });
  const mode = view.mode;
  const [left, right] = columns.map(c => c[0]);
  const pair = isPairMode(mode) ? mode : undefined;
  const widthKey = pair ? `${workspaceId}:${pair}:${left}` : gridKey(workspaceId, "width");
  return (
    <div className="main-split">
      {PANE_ORDER.map(pane =>
        <Fragment key={pane}>{createPortal(children(pane), mounts.get(pane)!)}</Fragment>,
      )}
      <Split
        storageKey={widthKey}
        initial={pair ? readPaneLayout(workspaceId, pair)[left] : undefined}
        min={columns.map(column => Math.max(...column.map(p => PANE_MIN_WIDTH[p])) + "px")}
        label={dividerLabel}
        onSave={pair ? size => savePaneLayout(workspaceId, pair, { [left]: size, [right]: 100 - size }) : undefined}
        onReset={pair ? () => {
          resetPaneLayout(workspaceId, pair);
          return readPaneLayout(workspaceId, pair)[left];
        } : undefined}
      >
        {columns.map((column, i) => (
          <Split
            key={i}
            storageKey={gridKey(workspaceId, i === 0 ? "left" : "right")}
            vertical
            min={["150px", "150px"]}
            label={columns.length === 1 ? "Высота окон" : i === 0 ? "Высота окон слева" : "Высота окон справа"}
          >
            {column.map(p => (
              <div key={p} className="workspace-cell" data-stacked={column.length === 2 || undefined} ref={node => {
                if (node) cells.current.set(p, node);
                else cells.current.delete(p);
              }} />
            ))}
          </Split>
        ))}
      </Split>
      <div ref={parking} className="workspace-parked" />
    </div>
  );
}
