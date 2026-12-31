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

function inspectTable(body: HTMLElement, bounds: Bounds) {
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
  for (let i = 0; i < Math.min(cells.length, 8); i++) {
    const cell = cells[i];
    if (cell.querySelector("input, textarea, [contenteditable=true]")) continue;
    sample(cell.querySelector(".table-cell-text, .ag-cell-value") ?? cell);
  }
  return {
    ...(Number.isSafeInteger(columnCount) && columnCount > 0
      ? { columnCount }
      : {}),
    renderedHeaders,
    clippedHeaders,
    horizontalOverflow: viewport.scrollWidth > viewport.clientWidth + 1,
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

function inspectChart(body: HTMLElement, bounds: Bounds) {
  const plot = body.querySelector(
    '.board-chart.bk-chart:not([data-detail="thumbnail"]) .bk-plot',
  );
  if (!plot || !visible(plot)) return;
  const labels = inspectChartLabels(plot, bounds);
  const svg = plot.querySelector("svg[role=img]");
  const area =
    svg && visible(svg) && intersection(svg.getBoundingClientRect(), bounds);
  if (!area) return labels ? { axisNames: [], ...labels } : undefined;
  const axisNames: string[] = [];
  for (const label of svg.querySelectorAll("text.bk-axis-name")) {
    if (!intersection(label.getBoundingClientRect(), area) || !visible(label))
      continue;
    const name = label.textContent
      ?.trim()
      .slice(0, 80)
      .replace(/[\uD800-\uDBFF]$/, "");
    if (name) axisNames.push(name);
    if (axisNames.length === 3) break;
  }
  return { axisNames, ...labels };
}

export function inspectBoardView(
  boardId: string,
  nodeIds: string[],
  windows: AgentWindow[],
): AgentNodeObservation[] {
  const unseen = (nodeId: string) => ({ nodeId, observed: false }) as const;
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
  if (!ids.size) return nodeIds.map(unseen);

  // The slide strip and presenter also render ReactFlow nodes with identical IDs.
  const flow = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".board-workspace .board-canvas > .react-flow:not(.presentation-readonly-flow)",
    ),
  ).find((candidate) => {
    const id = candidate.closest<HTMLElement>("[data-agent-window]")?.dataset
      .agentWindow;
    return !!id && ids.has(id) && visible(candidate);
  });
  if (!flow) return nodeIds.map(unseen);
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
    const table = inspectTable(body, bounds);
    const chart = inspectChart(body, bounds);
    // On sticky notes the inner text grows freely. The outer note clips it.
    const area = body.querySelector<HTMLElement>(
      ".board-note-text, .board-text-content, .board-shape-text-area",
    );
    const text = area?.querySelector<HTMLElement>(
      ".board-text-value, .board-shape-text",
    );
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
      ...(area && text && visible(text)
        ? { textOverflow: overflows(text, area) }
        : {}),
      ...(table && { table }),
      ...(chart && { chart }),
    };
  });
}
