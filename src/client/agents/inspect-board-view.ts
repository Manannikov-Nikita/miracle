import type {
  AgentNodeObservation,
  AgentWindow,
} from "../../shared/agent-windows";

type Bounds = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

function intersection(a: Bounds, b: Bounds) {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

function visible(element: Element) {
  if (element.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  if (element.checkVisibility)
    return element.checkVisibility({
      checkOpacity: true,
      checkVisibilityCSS: true,
    });
  for (let el: Element | null = element; el; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.opacity === "0" ||
      style.contentVisibility === "hidden"
    )
      return false;
  }
  return true;
}

function luminance(value: string) {
  // Skip translucent, unresolved and wide-gamut colors.
  const rgb = /^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/.exec(value);
  if (!rgb) return;
  const [r, g, b] = rgb.slice(1).map((channel) => {
    const c = Number(channel) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function lowContrast(label: Element, table: Element) {
  const style = getComputedStyle(label);
  const ink = luminance(style.color);
  if (ink === undefined) return;
  let background: number | undefined;
  for (let el: Element | null = label; el; el = el.parentElement) {
    const css = getComputedStyle(el);
    if (
      (css.opacity && css.opacity !== "1") ||
      (css.filter && css.filter !== "none") ||
      (css.mixBlendMode && css.mixBlendMode !== "normal")
    )
      return;
    if (background === undefined) {
      if (css.backgroundImage && css.backgroundImage !== "none") return;
      const color = css.backgroundColor;
      if (color && color !== "rgba(0, 0, 0, 0)" && color !== "transparent") {
        background = luminance(color);
        if (background === undefined) return;
      }
    }
    if (el === table) break;
  }
  if (background === undefined) return;
  const ratio =
    (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
  const large =
    parseFloat(style.fontSize) >=
    (Number(style.fontWeight) >= 700 ? 18.67 : 24);
  return ratio < (large ? 3 : 4.5);
}

function overflows(text: HTMLElement, area = text) {
  return (
    text.scrollWidth > area.clientWidth + 1 ||
    text.scrollHeight > area.clientHeight + 1
  );
}

function inspectTable(node: HTMLElement, body: HTMLElement, bounds: Bounds) {
  const grid = body.querySelector<HTMLElement>(
    ".board-sql-table .sql-table-grid",
  );
  const table = grid ?? body.querySelector<HTMLElement>(".board-table-scroll");
  if (!table || !visible(table)) return;
  const viewport = grid
    ? grid.querySelector<HTMLElement>(".ag-grid-viewport")
    : table;
  if (!viewport) return;
  const headers = table.querySelectorAll<HTMLElement>(
    grid
      ? ".ag-header-cell[role=columnheader]"
      : ":scope > table > thead > tr > th",
  );
  const columnCount = grid
    ? Number(grid.dataset.visibleColumnCount)
    : headers.length;
  let renderedHeaders = 0;
  let clippedHeaders = 0;
  let samples = 0;
  let lowContrastSamples = 0;
  function sample(label: Element) {
    if (!intersection(label.getBoundingClientRect(), bounds) || !visible(label))
      return;
    const low = lowContrast(label, table!);
    if (low === undefined) return;
    samples++;
    if (low) lowContrastSamples++;
  }
  for (const header of headers) {
    const label =
      header.querySelector<HTMLElement>(
        grid
          ? ".sql-table-column-name, .ag-header-cell-text"
          : ".table-header-sort > span",
      ) ?? header;
    if (!header.getBoundingClientRect().width || !visible(header)) continue;
    renderedHeaders++;
    if (overflows(label)) clippedHeaders++;
    if (renderedHeaders <= 4) sample(label);
  }
  // Inspect a bounded sample of painted cells, never their contents or editors.
  const cells = table.querySelectorAll(
    grid ? ".ag-cell:not(.ag-cell-inline-editing)" : ".table-view-row > td",
  );
  let clippedCellSamples = 0;
  for (let i = 0; i < Math.min(cells.length, 8); i++) {
    const cell = cells[i];
    if (cell.querySelector("input, textarea, [contenteditable=true]")) continue;
    const value = cell.querySelector<HTMLElement>(".table-cell-text, .ag-cell-value");
    if (value && value.clientWidth && value.scrollWidth > value.clientWidth + 1 &&
        visible(value) && intersection(value.getBoundingClientRect(), bounds)) clippedCellSamples++;
    sample(value ?? cell);
  }
  // Compare CSS layout pixels, independently of camera zoom or rotation. A
  // non-scrollable grid can outgrow its saved rectangle with no scroll bar.
  const width = node.style.width.endsWith("px") ? parseFloat(node.style.width) : 0;
  const height = node.style.height.endsWith("px") ? parseFloat(node.style.height) : 0;
  return {
    ...(Number.isSafeInteger(columnCount) && columnCount > 0
      ? { columnCount }
      : {}),
    renderedHeaders,
    clippedHeaders,
    horizontalOverflow: viewport.scrollWidth > viewport.clientWidth + 1,
    ...(width > 0 && node.offsetWidth > width + 1 && { expandedWidth: node.offsetWidth }),
    ...(height > 0 && node.offsetHeight > height + 1 && { expandedHeight: node.offsetHeight }),
    ...(clippedCellSamples && { clippedCellSamples }),
    ...(samples ? { lowContrastSamples } : {}),
  };
}

function inspectChartLabels(plot: Element, bounds: Bounds) {
  const labels = plot.querySelectorAll<SVGTextElement>(
    "svg[role=img] text:is(.bk-value, .bk-inside, .bk-stack-total, .matrix-value, .trend-value)",
  );
  // Series are often rendered one after another. Sample across the whole
  // plot, bounding both layout reads and the pairwise collision check.
  const limit = Math.min(labels.length, 160);
  const boxes: Bounds[] = [];
  // Sparklines have a separate SVG per row.
  const frames = new Map<SVGSVGElement, Bounds>();
  let truncatedLabels = 0;
  for (let i = 0; i < limit; i++) {
    const label = labels[Math.floor((i * labels.length) / limit)];
    const svg = label.ownerSVGElement;
    if (!svg) continue;
    const frame = frames.get(svg) ?? svg.getBoundingClientRect();
    frames.set(svg, frame);
    const area = intersection(frame, bounds);
    if (!area) continue;
    const rect = label.getBoundingClientRect();
    const painted = intersection(rect, area);
    if (!painted || !visible(label)) continue;
    boxes.push(painted);
    // A nested SVG title may contain the unabridged value. Only inspect the
    // painted text and count clipping at the plot edge, not the viewport.
    if (
      rect.left < frame.left - 1 ||
      rect.right > frame.right + 1 ||
      rect.top < frame.top - 1 ||
      rect.bottom > frame.bottom + 1 ||
      Array.from(label.childNodes).some(
        (node) =>
          node.nodeType === Node.TEXT_NODE &&
          /(?:…|\.{3})\s*$/u.test(node.nodeValue ?? ""),
      )
    )
      truncatedLabels++;
  }
  if (!boxes.length) return;
  const overlappingLabels = boxes.filter((box, index) =>
    boxes.some((other, j) => index !== j && intersection(box, other)),
  ).length;
  return {
    labelsChecked: boxes.length,
    overlappingLabels,
    truncatedLabels,
    ...(limit < labels.length && { labelsSampled: true }),
  };
}

type ChartObservation = NonNullable<Extract<AgentNodeObservation, { observed: true }>["chart"]>;

// Only measure actual scroll containers. An SVG or a clipped label can also
// have a large scrollWidth without providing any way to scroll.
function chartScroll(element: Element | null) {
  return {
    horizontal: !!element && element.scrollWidth > element.clientWidth + 1,
    vertical: !!element && element.scrollHeight > element.clientHeight + 1,
  };
}

function inspectChart(body: HTMLElement, bounds: Bounds): ChartObservation | undefined {
  const native = body.querySelector(".board-chart.bk-chart");
  const custom = body.querySelector<HTMLElement>(".custom-chart");
  if (!native && !custom && !body.dataset.chartView) return;
  const status = (status: ChartObservation["status"]): ChartObservation => ({ status, axisNames: [] });
  if (body.closest("[data-board-overview], [data-chart-overview]") ||
      native?.matches('[data-detail="thumbnail"]')) return status("preview");
  // During a refresh the old plot is still mounted behind the skeleton.
  if (body.querySelector('.chart-load-content[aria-busy="true"], .custom-chart[aria-busy="true"]'))
    return status("loading");
  // The host resizes before its debounced iframe rebuild. Compare layout
  // pixels so a camera zoom alone never invalidates the current measurement.
  if (custom?.dataset.frameWidth !== undefined &&
      (Number(custom.dataset.frameWidth) !== custom.clientWidth ||
       Number(custom.dataset.frameHeight) !== custom.clientHeight))
    return status("loading");
  if (body.querySelector(".board-error") || custom?.dataset.chartStatus === "error") return status("error");
  if (body.querySelector(".chart-load-content > .board-loading, .bk-no-series, .bk-scatter-empty, .bk-histogram-empty"))
    return status("empty");
  if (body.querySelector(".board-loading, .chart-skeleton-frame")) return status("loading");
  if (custom) {
    // The retiring iframe stays hidden in the host until it acknowledges disposal.
    const frame = Array.from(custom.querySelectorAll("iframe")).find(visible);
    if (!frame || !intersection(frame.getBoundingClientRect(), bounds) ||
        custom.dataset.chartStatus !== "rendered") return status("not_visible");
    const { scrollX, scrollY } = custom.dataset;
    return {
      ...status("initialized"),
      ...(scrollX && scrollY && { plotScroll: { horizontal: scrollX === "true", vertical: scrollY === "true" } }),
    };
  }
  const plot = native?.querySelector(".bk-plot");
  if (!plot || !visible(plot)) return status("not_visible");
  const plotBounds = intersection(plot.getBoundingClientRect(), bounds);
  if (!plotBounds) return status("not_visible");
  // Sparkline rows have separate SVGs. Scrolling may hide the first one.
  let area: Bounds | null = null;
  let svg: Element | undefined;
  for (const candidate of plot.querySelectorAll("svg[role=img]")) {
    area = intersection(candidate.getBoundingClientRect(), plotBounds);
    if (area && visible(candidate)) {
      svg = candidate;
      break;
    }
  }
  if (!svg || !area) return status("not_visible");
  const axisNames: string[] = [];
  let truncatedAxisNames = 0;
  for (const label of svg.querySelectorAll("text.bk-axis-name")) {
    if (!intersection(label.getBoundingClientRect(), area) || !visible(label))
      continue;
    // truncateTick puts the ellipsis on the painted name. Exclude nested
    // tooltips and check before limiting the text included in the response.
    const name = Array.from(label.childNodes)
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.nodeValue)
      .join("").trim();
    if (!name) continue;
    if (name.endsWith("…")) truncatedAxisNames++;
    axisNames.push(name.slice(0, 80).replace(/[\uD800-\uDBFF]$/, ""));
    if (axisNames.length === 3) break;
  }
  const legend = native!.querySelector(".bk-legend");
  return {
    status: "rendered",
    plotScroll: chartScroll(plot.querySelector(".trend-scroll, .bk-gantt-scroll")),
    legendScroll: legend && visible(legend) ? chartScroll(legend) : null,
    axisNames,
    ...(truncatedAxisNames && { truncatedAxisNames }),
    ...inspectChartLabels(plot, plotBounds),
  };
}

const unseen = (nodeId: string) => ({ nodeId, observed: false }) as const;

function visibleFlow(boardId: string, windows: AgentWindow[]) {
  const ids = new Set(
    windows
      .filter(
        (item) =>
          item.visible &&
          !item.deleted &&
          item.documentId === boardId &&
          (item.kind === "board" || item.kind === "presentation"),
      )
      .map((item) => item.windowId),
  );
  if (!ids.size) return;

  // The slide strip and presenter also render ReactFlow nodes with identical IDs.
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      ".board-workspace .board-canvas > .react-flow:not(.presentation-readonly-flow)",
    ),
  ).find((candidate) => {
    const id = candidate.closest<HTMLElement>("[data-agent-window]")?.dataset
      .agentWindow;
    return !!id && ids.has(id) && visible(candidate);
  });
}

export function inspectBoardView(boardId: string, nodeIds: string[], windows: AgentWindow[]) {
  const flow = visibleFlow(boardId, windows);
  return flow ? inspectNodes(flow, nodeIds) : nodeIds.map(unseen);
}

// A window request can overtake the board update or the chart's snapshot
// fetch. Wait only in the initiating visible canvas, never pan or open it.
export async function inspectReadyBoardView(
  action: { id: string; nodeIds: string[]; revision?: number },
  list: () => AgentWindow[],
  remainingMs: number,
  signal: AbortSignal,
) {
  const { id, nodeIds, revision } = action;
  if (revision === undefined) return { nodes: inspectBoardView(id, nodeIds, list()) };
  const deadline = performance.now() + Math.min(1500, remainingMs - 250);
  const unavailable = { nodes: nodeIds.map(unseen) };
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const flow = visibleFlow(id, list());
    if (!flow) return unavailable;
    const current = Number(flow.parentElement?.dataset.boardRevision);
    if (current > revision) return unavailable;
    const delay = Math.min(50 * (attempt + 1), 200);
    const done = performance.now() + delay >= deadline;
    if (current === revision) {
      const nodes = inspectNodes(flow, nodeIds);
      const pending = nodes.some(item => {
        if (!item.observed) return attempt < 2;
        const chart = item.chart;
        return chart?.status === "loading" || chart?.status === "not_visible" ||
          (chart?.status === "initialized" && !chart.plotScroll);
      });
      if (!pending || done) return { nodes, revision };
    } else if (done) return unavailable;
    await new Promise(resolve => setTimeout(resolve, delay));
  }
}

function inspectNodes(flow: HTMLElement, nodeIds: string[]): AgentNodeObservation[] {
  const viewport = intersection(flow.parentElement!.getBoundingClientRect(), {
    left: 0,
    top: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  });
  if (!viewport) return nodeIds.map(unseen);
  const nodes = new Map<string, HTMLElement>();
  for (const el of flow.querySelectorAll<HTMLElement>(
    ".react-flow__nodes > .react-flow__node[data-id]",
  )) {
    const id = el.dataset.id!;
    if (nodeIds.includes(id) && el.closest(".react-flow") === flow)
      nodes.set(id, el);
  }

  return nodeIds.map((nodeId): AgentNodeObservation => {
    const el = nodes.get(nodeId);
    const body = el?.querySelector<HTMLElement>(
      ":scope > article.board-artifact > .board-node-body",
    );
    if (!el || !body || !visible(el)) return unseen(nodeId);
    const rect = el.getBoundingClientRect();
    const bounds = intersection(rect, viewport);
    if (!bounds) return unseen(nodeId);
    const table = inspectTable(el, body, bounds);
    const chart = inspectChart(body, bounds);
    // On sticky notes the inner text grows freely. The outer note clips it.
    const area = body.querySelector<HTMLElement>(
      ".board-note-text, .board-text-content, .board-shape-text-area",
    );
    const text = area?.querySelector<HTMLElement>(
      ".board-text-value, .board-shape-text",
    );
    // CodeMirror keeps its own scroll viewport inside a fixed-size card.
    const markdown = body.querySelector<HTMLElement>(".board-markdown-editor .cm-scroller");
    const textOverflow = area && text && visible(text)
      ? overflows(text, area)
      : markdown && markdown.clientWidth && markdown.clientHeight && visible(markdown)
        ? overflows(markdown)
        : undefined;
    return {
      nodeId,
      observed: true,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      partlyOutside:
        rect.left < viewport.left ||
        rect.top < viewport.top ||
        rect.right > viewport.right ||
        rect.bottom > viewport.bottom,
      ...(textOverflow !== undefined && { textOverflow }),
      ...(table && { table }),
      ...(chart && { chart }),
    };
  });
}
