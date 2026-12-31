import { createRef, Fragment, useEffect, useEffectEvent, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { moveWorkspaceMount } from "./workspace-mount";
import { Group, Panel, Separator, useGroupRef } from "react-resizable-panels";
import {
  PANE_MIN_WIDTH, PANE_ORDER, isPairMode, paneColumns, readPaneLayout, resetPaneLayout, savePaneLayout,
  type Pane, type PaneView,
} from "../workspace-panes";

export type GridSizes = {
  leftPercent?: number;
  topLeftPercent?: number;
  topRightPercent?: number;
};

export type WorkspaceGridHandle = {
  sizes(): GridSizes;
  resize(sizes: GridSizes): void;
};

type Divider = {
  size(): number | undefined;
  resize(value: number): void;
};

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
  ref, vertical, storageKey, initial, min, label, onSave, onReset, children,
}: {
  ref: Ref<Divider>;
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
  const save = (value: number) => {
    if (onSave) onSave(value);
    else localStorage.setItem(storageKey, String(value));
  };
  useImperativeHandle(ref, () => ({
    // getLayout reflects pixel constraints even when they override the saved preference.
    size: () => group.current?.getLayout()[firstId],
    resize(value) {
      group.current?.setLayout(sizes(value));
      save(value);
    },
  }));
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
        save((requestedLayout ?? layout)[firstId]);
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

export function WorkspaceGrid({ workspaceId, view, dividerLabel, gridRef, children }: {
  workspaceId: string;
  view: PaneView;
  dividerLabel: string;
  gridRef?: Ref<WorkspaceGridHandle>;
  children: (pane: Pane) => ReactNode;
}) {
  const columns = paneColumns(view);
  const [mounts] = useState(() => new Map(PANE_ORDER.map(p => [p, document.createElement("div")])));
  const parking = useRef<HTMLDivElement>(null);
  const cells = useRef(new Map<Pane, HTMLDivElement>());
  const [dividers] = useState(() => ({
    leftPercent: createRef<Divider>(),
    topLeftPercent: createRef<Divider>(),
    topRightPercent: createRef<Divider>(),
  }));
  useImperativeHandle(gridRef, () => {
    const axes = Object.keys(dividers) as (keyof GridSizes)[];
    return {
      sizes() {
        const sizes: GridSizes = {};
        for (const axis of axes) {
          const value = dividers[axis].current?.size();
          if (value !== undefined) sizes[axis] = value;
        }
        return sizes;
      },
      resize(sizes) {
        // Validate the entire request before touching any divider.
        for (const axis of axes) {
          const value = sizes[axis];
          if (value === undefined) continue;
          if (!Number.isFinite(value) || value <= 0 || value >= 100)
            throw new Error(`Укажите размер ${axis} в процентах между 0 и 100.`);
          if (dividers[axis].current?.size() === undefined)
            throw new Error(`В текущей раскладке нет разделителя ${axis}.`);
        }
        for (const axis of axes) {
          const value = sizes[axis];
          if (value !== undefined) dividers[axis].current?.resize(value);
        }
      },
    };
  }, [dividers]);
  // The pane and every editor beneath it retain their React identity when the
  // resizable groups change depth, swap positions or collapse to one pane.
  useLayoutEffect(() => {
    for (const [pane, mount] of mounts) {
      const parent = cells.current.get(pane) ?? parking.current;
      if (parent) moveWorkspaceMount(mount, parent);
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
        ref={dividers.leftPercent}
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
            ref={i === 0 ? dividers.topLeftPercent : dividers.topRightPercent}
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
