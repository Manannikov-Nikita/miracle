import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import type { BoardCanvasNode } from "../../src/client/board/edge-flow";
import { panelBlocks, panelViewport, rowDate, tableSizes } from "./analytics-fixture";
import { frame, ms, sampleIdle } from "./timing";
import type { Mode } from "./stress-report";

type ScrollMode = Extract<Mode, `scroll${number}`>;
export const scrollModes = tableSizes.map(size => `scroll${size}` as const);
export function isScroll(mode: Mode): mode is ScrollMode {
  return scrollModes.some(name => name === mode);
}

const rowSelector = (i: number) => `.ag-grid-scrolling-container .ag-row[row-index="${i}"] [col-id="date"]`;

// A node wrapper alone is not proof of readiness. Look for actual SVG marks,
// formatted spans and a populated virtual grid, excluding overview previews.
export function readPanel(scene: HTMLElement, panel: number) {
  const block = (offset: number) => scene.querySelector(`.react-flow__node[data-id="${panel * panelBlocks + offset}"]`);
  const grid = block(6)?.querySelector<HTMLElement>(".sql-table-grid .ag-grid-viewport");
  const count = (index: number, selector: string) => block(index)?.querySelectorAll(selector).length ?? 0;
  const lines = count(7, ".bk-chart .bk-line[d]");
  const areas = count(8, ".bk-chart .bk-area-fill[d]");
  const bars = count(9, ".bk-chart .bk-bar");
  const spans = count(10, ".board-text-content span[style]");
  const marks = { lines, areas, bars, spans };
  const rendered = lines >= 2 && areas >= 1 && bars >= 6 && spans >= 3 &&
    !!grid?.querySelector(".ag-grid-scrolling-container [col-id='date']")?.textContent?.trim();
  return { grid, marks, rendered };
}

export async function waitPanel(scene: HTMLElement, panel: number) {
  const start = performance.now();
  while (true) {
    const { grid, marks, rendered } = readPanel(scene, panel);
    if (rendered && grid && grid.scrollHeight > grid.clientHeight && grid.clientHeight > 0) return { grid, marks };
    if (performance.now() - start > 10000)
      throw Error(`Раздел ${panel + 1} не готов · таблица ${grid ? grid.scrollHeight : "—"} · ${JSON.stringify(marks)}`);
    await frame();
  }
}

// Zoomed-out chart data can arrive in batches long after the node shells.
// Check every chart whose centre falls on the canvas, without requiring
// offscreen or barely clipped charts to be mounted by the windowing queue.
export async function waitOverview(scene: HTMLElement, nodes: BoardCanvasNode[], view: Viewport,
    { width, height }: DOMRect) {
  const expected = nodes.filter(n => {
    if (n.type !== "artifact" || n.data.view !== "chart") return false;
    const x = view.x + (n.position.x + (n.width ?? 0) / 2) * view.zoom;
    const y = view.y + (n.position.y + (n.height ?? 0) / 2) * view.zoom;
    return x >= 0 && x < width && y >= 0 && y < height;
  });
  const start = performance.now();
  while (true) {
    const live = new Set<string>();
    for (const mark of scene.querySelectorAll(".bk-chart-thumbnail [data-mark]")) {
      const id = mark.closest<HTMLElement>(".react-flow__node")?.dataset.id;
      if (id) live.add(id);
    }
    const loaded = expected.filter(n => live.has(n.id)).length;
    if (expected.length && loaded === expected.length) return loaded;
    if (performance.now() - start > 10000) throw Error(`Обзор · отрисовано ${loaded} из ${expected.length} графиков`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

async function waitRow(grid: HTMLElement, size: number, index: number) {
  const start = performance.now();
  const expected = rowDate(size, index);
  const selector = rowSelector(index);
  while (grid.querySelector(selector)?.textContent?.trim() !== expected) {
    if (!grid.isConnected || performance.now() - start > 3000)
      throw Error(`Не появилась строка ${index + 1} из ${size} за ${expected}`);
    await frame();
  }
}

// Script the real scroll viewport, not a synthetic wheel (which has no
// default scroll action). One full trip in each direction, 60 frames each.
// The grid refines estimated row heights during the trip, so a fixed distance
// measured at the top may finish several rows short of the end.
export async function scrollTable(scene: HTMLElement, flow: Pick<ReactFlowInstance, "setViewport" | "getViewport">,
    mode: ScrollMode) {
  const panel = scrollModes.indexOf(mode);
  const rows = tableSizes[panel];
  const initial = panelViewport(panel);
  const start = performance.now();
  await flow.setViewport(initial);
  const { grid, marks } = await waitPanel(scene, panel);
  grid.scrollTop = 0;
  await waitRow(grid, rows, 0);
  const prepare = ms(performance.now() - start);
  // Let the neighbouring charts and the grid's row measurements settle.
  await new Promise(resolve => setTimeout(resolve, 600));
  const idle = await sampleIdle();
  const gaps: number[] = [];
  let moves = 0, distance = 0;
  const steps = 120;
  const limit = () => grid.scrollHeight - grid.clientHeight;
  const leg = async (down: boolean) => {
    let last = await frame();
    let finalInput = 0;
    for (let i = 1; i <= steps / 2; i++) {
      const expected = Math.round(limit() * (down ? i : steps / 2 - i) / (steps / 2));
      if (i === steps / 2) finalInput = performance.now();
      grid.scrollTop = expected;
      const now = await frame();
      gaps.push(now - last);
      last = now;
      if (Math.abs(grid.scrollTop - expected) < 1) moves++;
    }
    if (down) {
      // Measuring the last few virtual rows can move the lower boundary.
      // Include any correction in the endpoint latency, outside the 60 steps.
      while (limit() - grid.scrollTop >= 1) {
        if (performance.now() - finalInput > 3000) throw Error("Высота таблицы не стабилизировалась");
        grid.scrollTop = limit();
        await frame();
      }
      distance = grid.scrollTop;
    }
    await waitRow(grid, rows, down ? rows - 1 : 0);
    return ms(performance.now() - finalInput);
  };
  const bottom = await leg(true);
  const top = await leg(false);
  const end = flow.getViewport();
  if (end.x !== initial.x || end.y !== initial.y || end.zoom !== initial.zoom ||
      grid !== readPanel(scene, panel).grid || grid.scrollTop !== 0 || !grid.isConnected)
    throw Error("При прокрутке таблицы сместилась камера или изменилась сетка");
  return { gaps, idle, rows, marks, steps, moves, distance, bottom, top, prepare };
}
