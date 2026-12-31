import type { ReactFlowInstance } from "@xyflow/react";
import { benchmarkBoard } from "./fixtures";

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
const ms = (n: number) => Math.round(n * 10) / 10;

export async function measureBoard(
  scene: HTMLElement,
  flow: Pick<ReactFlowInstance, "setViewport" | "getZoom">,
  count: number,
  initial: number,
  start: number,
  onReady?: (open: Record<string, unknown>) => Promise<void>,
) {
  const edgeCount = count / 5;
  const trace = new URLSearchParams(location.search).has("trace");
  const result: Record<string, unknown> = { count, edges: edgeCount, initial, visibility: document.visibilityState };
  const record = (name: string, gaps: number[]) => {
    if (trace) result[name + "Frames"] = gaps.map(ms);
    const sorted = gaps.sort((a, b) => a - b);
    result[name] = { total: ms(gaps.reduce((sum, gap) => sum + gap, 0)),
      p95: ms(sorted[Math.ceil(sorted.length * .95) - 1]), max: ms(sorted.at(-1)!),
      stalls: gaps.filter(n => n > 50).length };
  };
  const sample = () => ({
    nodes: scene.querySelectorAll(".react-flow__node-artifact").length,
    edges: scene.querySelectorAll(".react-flow__edge-path").length,
    labels: scene.querySelectorAll(".board-edge-label").length,
    dom: scene.querySelectorAll("*").length,
    grids: scene.querySelectorAll(".ag-root").length,
    editors: scene.querySelectorAll(".cm-editor").length,
    previews: scene.querySelectorAll("[data-board-overview]").length,
  });
  // The application windows the scene. Check expected IDs independently of
  // the window filter, including links passing between two distant nodes.
  // The standalone renderer still mounts the entire fixture.
  const checkScene = (sampled: ReturnType<typeof sample>) => {
    if (count !== 400 && count !== 1000) throw new Error("Неизвестный размер доски");
    const zoom = flow.getZoom();
    const fixture = benchmarkBoard(count, zoom);
    const ids = new Set([...scene.querySelectorAll(".react-flow__node-artifact")].map(el => el.getAttribute("data-id")));
    const links = new Set([...scene.querySelectorAll(".react-flow__edge[data-id]")].map(el => el.getAttribute("data-id")));
    const right = scene.clientWidth / zoom, bottom = scene.clientHeight / zoom;
    for (const { id, position } of fixture.nodes) {
      if (onReady && (position.x >= right || position.y >= bottom)) continue;
      if (!ids.has(id)) throw new Error("Не нарисован блок " + id);
    }
    for (const edge of fixture.edges) {
      const { position, width } = fixture.nodes[Number(edge.source)];
      if (onReady && (position.x + width! >= right || position.y + 72 >= bottom)) continue;
      if (!links.has(edge.id)) throw new Error("Не нарисована стрелка " + edge.id);
    }
    if (sampled.nodes > count || sampled.edges > edgeCount || sampled.labels !== sampled.edges ||
        (!onReady && (sampled.nodes !== count || sampled.edges !== edgeCount)))
      throw new Error("Неверное количество блоков, стрелок или подписей");
  };
  const checkCards = () => {
    const bounds = scene.getBoundingClientRect();
    const bodies = scene.querySelectorAll(".board-artifact-table > .board-node-body, .board-artifact-markdown > .board-node-body");
    for (const body of bodies) {
      const rect = body.getBoundingClientRect();
      if (rect.left > bounds.right + 200 || rect.top > bounds.bottom + 200 ||
          rect.right < bounds.left - 200 || rect.bottom < bounds.top - 200) continue;
      const table = body.parentElement!.classList.contains("board-artifact-table");
      if (!body.querySelector(table ? ".ag-root .ag-cell" : ".cm-editor"))
        throw new Error(`Не загружен блок ${body.closest("[data-id]")?.getAttribute("data-id")}`);
    }
  };
  // Wait for dynamic chunks and a quiet DOM, outside the camera measurements.
  const settle = async (since: number, previous?: number) => {
    let last = performance.now();
    const observer = new MutationObserver(() => { last = performance.now(); });
    observer.observe(scene, { childList: true, subtree: true });
    const gaps: number[] = [];
    let now: number;
    do {
      now = await frame();
      if (previous !== undefined) {
        gaps.push(now - previous);
        previous = now;
      }
    } while (now - last < 350 && now - since < 20000);
    observer.disconnect();
    if (now - last < 350) throw new Error("Доска не стабилизировалась за 20 секунд");
    if (gaps.length) record("restore", gaps);
    return ms(now - since);
  };
  result.openMs = await settle(start);
  const open = sample();
  checkScene(open);
  if (Math.abs(flow.getZoom() - initial) > 0.001)
    throw new Error(`Открыто ${open.nodes} блоков при масштабе ${flow.getZoom()}`);
  if (initial === 1) checkCards();
  else if (open.previews !== open.nodes || open.grids || open.editors)
    throw new Error("В обзоре активны редакторы");
  result.open = open;
  if (onReady) await onReady(result);
  const phase = async (name: string, steps: number, view: (t: number) => {zoom: number; x: number; y: number}) => {
    const gaps: number[] = [];
    let prev = await frame();
    for (let i = 1; i <= steps + 8; i++) {
      if (i <= steps) await flow.setViewport(view(i / steps));
      const tick = await frame();
      gaps.push(tick - prev);
      prev = tick;
    }
    record(name, gaps);
    return prev;
  };
  if (initial === 1) await phase("out", 30, t => ({ x: 0, y: 0, zoom: 1 - .85 * t }));
  await new Promise(resolve => setTimeout(resolve, 750));
  const far = sample();
  checkScene(far);
  result.far = far;
  await phase("panZoom", 90, t => {
    const motion = Math.sin(Math.PI * t) ** 2;
    return { zoom: .15 + .18 * motion, x: -660 * motion, y: -320 * motion };
  });
  const lastFrame = await phase("in", 30, t => ({ x: 0, y: 0, zoom: .15 + .85 * t }));
  result.restoreMs = await settle(performance.now(), lastFrame);
  const close = sample();
  result.close = close;
  result.zoom = ms(flow.getZoom());
  checkScene(close);
  if (result.zoom !== 1) throw new Error("Не удалось вернуться к 100%");
  checkCards();
  return result;
}
