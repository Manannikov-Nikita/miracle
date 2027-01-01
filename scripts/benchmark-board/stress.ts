import type { ReactFlowInstance, Viewport } from "@xyflow/react";
import type { BoardCanvasNode } from "../../src/client/board/edge-flow";
import { api } from "../../src/client/api";
import { isMacPlatform } from "../../src/client/shortcuts";
import { frame, ms, medianIdle, sampleIdle } from "./timing";
import { groupDrag } from "./gestures";
import { panelViewport, tableSizes } from "./analytics-fixture";
import { isScroll, readPanel, scrollModes, scrollTable, waitOverview, waitPanel } from "./stress-analytics";
import { traceInk } from "./stress-ink";
import { reportTable, type Mode, type Run } from "./stress-report";

type Camera = Pick<ReactFlowInstance, "setViewport" | "getViewport">;
type Motion = Exclude<Mode, "drag" | "all" | "brush" | "eraser" | `scroll${number}`>;
const profile = [8, 24, 64, 112, 160, 152, 100, 60, 32, 8];

function stats(gaps: number[]) {
  const values = [...gaps].sort((a, b) => a - b);
  return {
    total: ms(gaps.reduce((sum, gap) => sum + gap, 0)),
    p95: ms(values[Math.ceil(values.length * 0.95) - 1]),
    max: ms(values.at(-1)!),
    over16: gaps.filter(n => n > 1000 / 60 + .01).length,
    over50: gaps.filter(n => n > 50).length,
  };
}

// A second visibility calculation is independent of the editor's windowing.
// Only re-read markup on mount/unmount. Reading layout mid-frame here would
// force a synchronous style pass on thousands of SVGs in the measured loop.
function coverage(scene: HTMLElement, nodes: BoardCanvasNode[], width: number, height: number) {
  const live = scene.querySelector(".react-flow__nodes")!;
  const ids = new Set<string>();
  const previews = new Set<string>();
  const change = (node: Node, added: boolean) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.id) added ? ids.add(node.dataset.id) : ids.delete(node.dataset.id);
  };
  live.childNodes.forEach(n => change(n, true));
  const observer = new MutationObserver(records => {
    for (const record of records) {
      record.removedNodes.forEach(n => change(n, false));
      record.addedNodes.forEach(n => change(n, true));
    }
  });
  observer.observe(live, { childList: true });
  const objects = nodes.filter(n => n.type === "artifact" && !n.hidden).map(n => ({
    id: n.id, x: n.position.x, y: n.position.y,
    right: n.position.x + (n.measured?.width ?? n.width ?? 0),
    bottom: n.position.y + (n.measured?.height ?? n.height ?? 0),
  }));
  function sample({ x, y, zoom }: Viewport) {
    const left = -x / zoom, top = -y / zoom, right = (width - x) / zoom, bottom = (height - y) / zoom;
    let visible = 0, missing = 0, notLive = 0;
    for (const item of objects) {
      if (item.x >= right || item.y >= bottom || item.right <= left || item.bottom <= top) continue;
      visible++;
      if (ids.has(item.id)) continue;
      if (!notLive++) {
        previews.clear();
        const layer = scene.querySelector(".board-pan-layer");
        if (layer) for (const card of layer.querySelectorAll<HTMLElement>("[data-pan-preview]"))
          previews.add(card.dataset.panPreview!);
      }
      if (!previews.has(item.id)) missing++;
    }
    return { visible, missing, notLive };
  }
  return { sample, mounted: () => ids.size, close: () => observer.disconnect() };
}

// Probe the first press on a card that was far outside the original view.
// The browser retargets the ensuing mouse event after pointerdown. Checking
// the hit synchronously catches a lost click even if the next frame is fine.
function press(nodes: BoardCanvasNode[], rect: DOMRect, { x, y, zoom }: Viewport) {
  const cards = nodes.filter(n => n.type === "artifact" && n.data.kind === "shape" && Number(n.id) % 4 === 0)
    .map(n => ({ id: n.id, left: x + (n.position.x + (n.measured?.width ?? n.width ?? 186) / 2) * zoom,
      top: y + (n.position.y + (n.measured?.height ?? n.height ?? 144) / 2) * zoom }));
  const distance = (n: typeof cards[number]) => Math.hypot(n.left - rect.width * .76, n.top - rect.height * .72);
  const target = cards.sort((a, b) => distance(a) - distance(b))[0];
  const clientX = Math.floor(target.left + rect.x), clientY = Math.floor(target.top + rect.y);
  const element = () => document.elementFromPoint(clientX, clientY)!;
  const id = (el: Element) => el.closest<HTMLElement>(".react-flow__node")?.dataset.id;
  const initial = element();
  const event = { clientX, clientY, bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true };
  const start = performance.now();
  initial.dispatchEvent(new PointerEvent("pointerdown", { ...event, buttons: 1 }));
  const after = element();
  const elapsed = ms(performance.now() - start);
  after.dispatchEvent(new PointerEvent("pointerup", event));
  return { target: target.id, ready: id(initial) === target.id, hit: id(after) === target.id, elapsed };
}

async function motion(scene: HTMLElement, pane: HTMLElement, flow: Camera, nodes: BoardCanvasNode[], mode: Motion) {
  const rect = pane.getBoundingClientRect();
  const zoomOut = mode === "out" || mode === "press";
  const scaling = mode === "zoom" || zoomOut || mode === "burst" || mode === "rebound";
  const detail = mode === "detail";
  const initial = detail ? panelViewport(0) : { x: 0, y: 0, zoom: mode === "overview" ? 0.15 : scaling ? 0.65 : 0.35 };
  const start = initial.zoom;
  const finalPanel = tableSizes.length - 1;
  const zoomDelta = Math.log2(start / 0.15) / (48 * 0.002 * (isMacPlatform() ? 10 : 1));
  const wheel = (dx: number, dy: number, pinch = false) => pane.dispatchEvent(new WheelEvent("wheel", {
    deltaX: dx, deltaY: dy, ctrlKey: pinch, clientX: rect.x + 30, clientY: rect.y + 32,
    bubbles: true, cancelable: true, view: window,
  }));
  const analytics = nodes.some(n => n.type === "artifact" && n.data.view === "chart");
  const setup = performance.now();
  await flow.setViewport(initial);
  let thumbnails: number | undefined;
  if (analytics) {
    if (detail || scaling) await waitPanel(scene, 0);
    else thumbnails = await waitOverview(scene, nodes, initial, rect);
  }
  const prepare = analytics ? ms(performance.now() - setup) : undefined;
  const scope = coverage(scene, nodes, rect.width, rect.height);
  try {
    let last = await frame();
    const reset = last;
    const warmup: number[] = [];
    let ready = 0, mounted = 0, idle = 0;
    // At editing zoom, tables start their own layout after camera motion.
    // Counting XYFlow nodes alone would start the trace mid-mount.
    const warmupMs = scaling && nodes.some(n => n.type === "artifact" && n.data.kind === "table") ? 1400 : 600;
    while (true) {
      const now = await frame();
      warmup.push(now - last);
      last = now;
      ready = mounted !== scope.mounted() || scope.sample(flow.getViewport()).notLive ? 0 : ready + 1;
      mounted = scope.mounted();
      if (last - reset > 10000) throw Error("Холст не стабилизировался перед стартом");
      if (ready < 12 || last - reset < warmupMs) continue;
      // Wait for two quiet frame windows, using the fast quartile of the
      // warmup as a device-local reference (e.g. 8.3 ms or 16.7 ms).
      const sorted = [...warmup].sort((a, b) => a - b);
      const limit = sorted[Math.floor(sorted.length / 4)] * 1.5;
      idle = medianIdle(warmup);
      if (idle <= limit && medianIdle(warmup.slice(-12, -6)) <= limit) break;
    }
    const dom = scene.querySelectorAll("*").length;
    const gaps: number[] = [], recovery: number[] = [];
    let misses = 0, peak = 0, samples = 0, worstError = 0, moves = 0, expectedX = initial.x, expectedY = initial.y;
    const check = (view: Viewport) => {
      const { visible, missing } = scope.sample(view);
      samples += visible;
      if (missing) misses++;
      peak = Math.max(peak, missing);
    };
    const steps = detail ? 144 : zoomOut ? 48 : scaling ? 96 : mode === "stop" ? 20 : 120;
    const detailStep = (initial.x - panelViewport(finalPanel).x) / steps;
    last = await frame();
    for (let i = 0; i < steps; i++) {
      if (i === 48 && mode === "rebound") {
        // A second gesture can start halfway through restoring the first.
        // Check coverage throughout the pause, excluding it from motion time.
        const stopped = last;
        do {
          last = await frame();
          check(flow.getViewport());
        } while (last - stopped < 220);
      }
      let expectedZoom = start;
      if (scaling) {
        const count = mode === "burst" ? 4 : 1;
        for (let j = 0; j < count; j++) wheel(0, (i < 48 ? zoomDelta : -zoomDelta) / count, true);
        expectedZoom = start * Math.pow(.15 / start, Math.min(i + 1, 95 - i) / 48);
        expectedX = 30 * (1 - expectedZoom / start);
        expectedY = 32 * (1 - expectedZoom / start);
      } else {
        const step = detail ? detailStep : profile[i % 10] * (i % 40 < 20 ? 1 : -1) * (mode === "overview" ? .1 : 1);
        const dy = detail ? 0 : step * (i < 40 ? 0 : i < 80 ? .4 : .2);
        wheel(step, dy);
        wheel(step, dy);
        expectedX -= step;
        expectedY -= dy;
      }
      const now = await frame();
      gaps.push(now - last);
      last = now;
      const view = flow.getViewport();
      const error = Math.max(Math.abs(expectedZoom - view.zoom) * 1000,
        Math.abs(expectedX - view.x), Math.abs(expectedY - view.y));
      worstError = Math.max(error, worstError);
      if (error < .01) moves++;
      check(view);
    }
    const end = last;
    const click = mode === "press" ? press(nodes, rect, flow.getViewport()) : undefined;
    let complete = 0, quiet = 0;
    let nativeRestore: number | undefined, marks: Run["marks"];
    do {
      const now = await frame();
      recovery.push(now - last);
      last = now;
      const { notLive, missing } = scope.sample(flow.getViewport());
      if (missing) misses++;
      peak = Math.max(peak, missing);
      if (notLive) quiet = complete = 0;
      else if (!quiet++) complete = ms(now - end);
      if (detail && !marks && !notLive) {
        const panel = readPanel(scene, finalPanel);
        if (panel.rendered) {
          nativeRestore = ms(now - end);
          marks = panel.marks;
        }
      }
    } while ((last - end < 600 || quiet < 6 || (detail && !marks)) && last - end < 10000);
    if (detail && !marks) throw Error("После панорамы не появились графики, текст или таблица");
    return { mode, ...stats(gaps), idle, steps, moves, error: ms(worstError), samples, misses, peak, dom, mounted, click,
      thumbnails, prepare,
      restore: complete, nativeRestore, marks, tail: stats(recovery).max, remaining: scope.sample(flow.getViewport()).notLive };
  } finally { scope.close(); }
}

export function instrumentBoard(scene: HTMLElement, flow: Camera, _scope: string, count: number, nodes: BoardCanvasNode[]) {
  const pane = scene.querySelector<HTMLElement>(".react-flow__pane")!;
  const fixed = new URLSearchParams(location.search).get("fixed") === "1";
  if (fixed) {
    // Keep every measured pixel on screen, even on a narrower display.
    // Collapse the explorer if necessary instead of clipping the drawing area.
    const canvas = scene.closest<HTMLElement>(".board-canvas")!;
    canvas.style.maxWidth = "834px";
    canvas.style.maxHeight = "818px";
  }
  const kind = nodes.some(n => n.type === "artifact" && n.data.kind === "drawing") ? "ink"
    : nodes.some(n => n.type === "artifact" && n.data.view === "chart") ? "analytics"
    : nodes.some(n => n.type === "artifact" && n.data.kind === "table") ? "mixed"
    : nodes.some(n => n.type === "artifact" && n.data.shape?.type === "ellipse") ? "curves" : "links";
  const bar = document.createElement("section");
  bar.dataset.boardStress = "";
  bar.style.cssText = "position:absolute;top:8px;left:8px;right:8px;z-index:101;display:flex;flex-wrap:wrap;align-items:center;background:var(--surface);padding:6px;gap:6px;border-radius:8px;font-size:12px";
  const summary = document.createElement("details");
  summary.style.cssText = "flex-basis:100%;max-height:40vh;overflow:auto";
  summary.hidden = true;
  const out = document.createElement("output");
  out.id = "board-measurements";
  out.style.cssText = "display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text";
  const cameras: Motion[] = ["pan", "zoom", "overview", "stop"];
  function button(label: string, modes: Mode[], repeat: number) {
    const control = document.createElement("button");
    control.textContent = label;
    control.onclick = async () => {
      summary.hidden = true;
      bar.append(out);
      const buttons = bar.querySelectorAll("button");
      buttons.forEach(b => b.disabled = true);
      const results: Run[] = [];
      const rect = pane.getBoundingClientRect();
      let interrupted = false;
      const mark = () => { if (document.hidden) interrupted = true; };
      document.addEventListener("visibilitychange", mark);
      try {
        if (fixed && (rect.width !== 834 || rect.height !== 818))
          throw Error("Для холста 834 × 818 сверните проводник или увеличьте окно");
        // Leave selection and any document edits to the end of the suite.
        const sequence = Array.from({ length: repeat }, (_, i) => modes.map(mode => ({ mode, i }))).flat();
        sequence.sort((a, b) => Number(a.mode === "drag") - Number(b.mode === "drag"));
        for (const { mode, i } of sequence) {
          if (interrupted || document.hidden || !scene.isConnected) throw Error("Вкладка скрыта");
          out.textContent = kind + " · " + mode + " · " + (i + 1) + "/" + repeat;
          if (mode === "brush" || mode === "eraser") {
            const idle = await sampleIdle();
            const { gaps, ...ink } = await traceInk(scene, flow, mode === "eraser");
            results.push({ mode, idle, ...stats(gaps), ...ink });
          } else if (isScroll(mode)) {
            const { gaps, ...table } = await scrollTable(scene, flow, mode);
            results.push({ mode, ...stats(gaps), ...table });
          } else if (mode === "drag" || mode === "all") {
            const idle = kind === "analytics" ? undefined : await sampleIdle();
            const { drag, ...group } = await groupDrag(scene, pane, flow, count, mode === "all",
              kind === "analytics" ? nodes : undefined);
            if ((mode === "all" || kind === "analytics") && group.landmarks !== (kind === "ink" ? 1 : 3))
              throw Error("Недостаточно контрольных точек для переноса");
            const [total, p95, max, over16, over50] = drag;
            results.push({ mode, ...group, idle: group.idle ?? idle, total, p95, max, over16, over50 });
          } else results.push(await motion(scene, pane, flow, nodes, mode));
        }
        if (document.hidden || interrupted || !scene.isConnected) throw Error("Вкладка скрыта");
        const after = pane.getBoundingClientRect();
        if (rect.width !== after.width || rect.height !== after.height || rect.x !== after.x || rect.y !== after.y)
          throw Error("Размер холста изменился");
        const report = { kind, count, w: rect.width, h: rect.height, dpr: devicePixelRatio, interrupted, results };
        summary.replaceChildren(...reportTable(results));
        summary.open = true;
        summary.hidden = false;
        out.textContent = "Сохраняю отчёт…";
        const { file } = await api<{ file: string }>("/api/board-benchmark", {
          method: "POST", body: JSON.stringify(report),
        });
        out.textContent = file;
      } catch (reason) { out.textContent = String(reason); }
      finally {
        document.removeEventListener("visibilitychange", mark);
        buttons.forEach(b => b.disabled = false);
      }
    };
    bar.append(control);
  }
  const ink: Mode[] = kind === "ink" ? ["brush", "eraser"] : [];
  const data: Mode[] = kind === "analytics" ? ["detail", ...scrollModes] : [];
  button("Серия ×3", [...cameras, "burst", "rebound", "press", ...data, ...ink, "drag"], 3);
  if (data.length) button("Данные ×3", data, 3);
  button("Камера ×1", cameras, 1);
  button("Камера ×3", cameras, 3);
  button("Перенос ×3", ["drag"], 3);
  button("Все 1000 ×3", ["all"], 3);
  button("Зум ×3", ["zoom"], 3);
  button("Рывки ×3", ["pan"], 3);
  button("Отдаление ×1", ["out"], 1);
  button("Трекпад ×3", ["burst"], 3);
  button("Отклик ×3", ["press"], 3);
  button("Разворот ×3", ["rebound"], 3);
  if (kind === "ink") button("Перо ×3", ["brush", "eraser"], 3);
  bar.append(summary, out);
  // The format toolbar is a sibling of the flow with its own stacking
  // context. Keep it from intercepting benchmark buttons after a drag.
  const host = scene.parentElement!;
  host.querySelector("[data-board-stress]")?.remove();
  host.append(bar);
}
