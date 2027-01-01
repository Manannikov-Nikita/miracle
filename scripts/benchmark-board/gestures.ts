import type { ReactFlowInstance } from "@xyflow/react";
import type { BoardCanvasNode } from "../../src/client/board/edge-flow";
import { frame, ms, sampleIdle } from "./timing";
import { waitOverview } from "./stress-analytics";

type Camera = Pick<ReactFlowInstance, "setViewport" | "getViewport">;
const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function gestureViewport(count: number) {
  if (count === 134) return { x: -1450, y: -430, zoom: 0.8 };
  if (count === 481) return { x: 0, y: 0, zoom: 0.55 };
  if (count === 418) return { x: -1765, y: 204, zoom: 1.5 };
  if (count === 26) return { x: 80, y: -342, zoom: 1.4 };
  if (count === 1000) return { x: 0, y: 0, zoom: 0.35 };
  throw Error(`Unexpected gesture scene size: ${count}`);
}

// Keep the report compact for copying all three runs from the application.
function stats(gaps: number[]) {
  const sorted = gaps.slice().sort((x, y) => x - y);
  return [
    ms(gaps.reduce((sum, gap) => sum + gap, 0)),
    ms(sorted[Math.ceil(0.95 * sorted.length) - 1]),
    ms(sorted.at(-1)!),
    gaps.filter(gap => gap > 16.67).length,
    gaps.filter(gap => gap > 50).length,
  ];
}

async function measure(scene: HTMLElement, pane: HTMLElement, flow: Camera, count: number) {
  const startY = count === 26 ? 40 : 100;
  const r = pane.getBoundingClientRect();
  const pointer = (type: string, x: number, y: number) => pane.dispatchEvent(new PointerEvent(type, {
    clientX: r.x + x, clientY: r.y + y, pointerId: 1, isPrimary: true,
    pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1,
    bubbles: true, cancelable: true,
  }));
  await flow.setViewport(gestureViewport(count));
  pointer("pointerdown", 100, startY);
  pointer("pointerup", 100, startY);
  await wait(500);

  const pan: number[] = [], steps: number[] = [];
  let last = await frame(), previousX = flow.getViewport().x;
  let moves = 0;
  const observer = new MutationObserver(records => { moves += records.length; });
  observer.observe(scene.querySelector(".react-flow__viewport")!, { attributes: true, attributeFilter: ["style"] });
  try {
    for (let i = 0; i < 320; i++) {
      const deltaX = (i < 160 ? -8 : 8) * (count === 418 ? 1 : -1);
      for (let j = 0; j < 3; j++) {
        pane.dispatchEvent(new WheelEvent("wheel", {
          deltaX, clientX: r.x + 500, clientY: r.y + 400, bubbles: true, cancelable: true,
        }));
      }
      const now = await frame();
      pan.push(now - last);
      last = now;
      const x = flow.getViewport().x;
      steps.push(ms(Math.abs(x - previousX)));
      previousX = x;
    }
    await frame();
    await frame();
  } finally {
    observer.disconnect();
  }
  const end = flow.getViewport();
  await wait(450);

  pointer("pointerdown", 100, startY);
  const selection: number[] = [], live: number[] = [];
  last = await frame();
  for (let i = 1; i <= 75; i++) {
    pointer("pointermove", 100 + 940 * i / 75, startY + (710 - startY) * i / 75);
    const now = await frame();
    selection.push(now - last);
    live.push(Number(scene.querySelector<SVGElement>(".board-marquee-outlines")?.dataset.count ?? 0));
    last = now;
  }
  const select = stats(selection);
  // Measure synchronous dispatch separately from the next two frame intervals.
  const start = performance.now();
  pointer("pointerup", 1040, 710);
  const ev = ms(performance.now() - start);
  const first = ms(await frame() - last);
  const up = ms(await frame() - last);
  await wait(250);
  return {
    n: count, w: r.width, h: r.height,
    slow: pan.flatMap((gap, i) => gap > 16.67 ? [[i, ms(gap)]] : []).slice(0, 14),
    pan: stats(pan), moves, steps: [Math.min(...steps), Math.max(...steps)], end,
    select, ev, first, up, live: [live.findIndex(n => n > 0), Math.max(...live)],
    selected: scene.querySelectorAll(".react-flow__node.selected").length,
    handles: scene.querySelectorAll("[data-connection-role]").length,
    dom: scene.querySelectorAll(".react-flow__node").length,
    boxes: scene.querySelectorAll(".board-group-bounds path").length,
    grips: scene.querySelectorAll(".board-group-grip").length,
  };
}

async function flicks(scene: HTMLElement, pane: HTMLElement, flow: Camera, nodes: BoardCanvasNode[], mode: "flick" | "stop" | "jump") {
  const count = nodes.length;
  const initial = gestureViewport(count);
  await flow.setViewport(initial);
  await wait(600);
  const r = pane.getBoundingClientRect();
  const objects = nodes.filter(n => n.type === "artifact" && !n.hidden);
  const live = scene.querySelector(".react-flow__nodes")!;
  const ids = new Set<string>();
  const update = (node: Node, added: boolean) => {
    if (!(node instanceof HTMLElement)) return;
    const id = node.dataset.id;
    if (id) added ? ids.add(id) : ids.delete(id);
  };
  live.childNodes.forEach(n => update(n, true));
  const observer = new MutationObserver(records => {
    for (const change of records) {
      change.removedNodes.forEach(n => update(n, false));
      change.addedNodes.forEach(n => update(n, true));
    }
  });
  observer.observe(live, { childList: true });
  let misses = 0, peak = 0, error = 0, samples = 0;
  const pan: number[] = [], tail: number[] = [];
  let expectedX = initial.x, expectedY = initial.y;
  const profile = [8, 24, 64, 112, 160, 152, 100, 60, 32, 8];
  let last = await frame();
  try {
    const steps = mode === "jump" ? 1 : mode === "stop" ? 20 : 160;
    for (let i = 0; i < steps; i++) {
      const step = mode === "jump" ? 720 : profile[i % 10] * (i % 40 < 20 ? 1 : -1);
      const dx = (count === 418 ? -step : step) * (count === 26 ? 0.5 : 1);
      const dy = (i < 40 ? 0 : i < 80 ? 0.5 : i < 120 ? 0.25 : -0.25) * step;
      const events = mode === "jump" ? 1 : 2;
      for (let j = 0; j < events; j++) pane.dispatchEvent(new WheelEvent("wheel", {
        deltaX: 2 * dx / events, deltaY: 2 * dy / events,
        clientX: r.x + 500, clientY: r.y + 400, bubbles: true, cancelable: true,
      }));
      expectedX -= dx;
      expectedY -= dy;
      const now = await frame();
      pan.push(now - last);
      last = now;
      const { x, y, zoom } = flow.getViewport();
      error = Math.max(error, Math.abs(x - expectedX), Math.abs(y - expectedY));
      const visible = objects.filter(n => n.position.x * zoom + x < r.width && n.position.y * zoom + y < r.height &&
        (n.position.x + (n.measured?.width ?? n.width ?? 0)) * zoom + x > 0 &&
        (n.position.y + (n.measured?.height ?? n.height ?? 0)) * zoom + y > 0);
      samples += visible.length;
      const missing = visible.filter(n => !ids.has(n.id));
      if (missing.length) {
        const previews = new Set(Array.from(scene.querySelectorAll<HTMLElement>("[data-pan-preview]"), n => n.dataset.panPreview));
        const unseen = missing.filter(n => !previews.has(n.id)).length;
        if (unseen) misses++;
        peak = Math.max(peak, unseen);
      }
    }
    const stop = last;
    while (last - stop < 600) {
      const now = await frame();
      tail.push(now - last);
      last = now;
    }
  } finally { observer.disconnect(); }
  return { n: count, w: r.width, h: r.height, pan: stats(pan), misses, peak, samples, error: ms(error),
    tail: stats(tail), end: flow.getViewport(), dom: ids.size,
    rest: scene.querySelectorAll("[data-pan-preview]").length,
    tailSlow: tail.flatMap((gap, i) => gap > 16.67 ? [[i, ms(gap)]] : []).slice(0, 25),
    slow: pan.flatMap((gap, i) => gap > 16.67 ? [[i, ms(gap)]] : []).slice(0, 20) };
}

// Drag a real selected shape through XYFlow. Compare its on-screen displacement
// with the entire selection overlay, including any transient CSS translations.
export async function groupDrag(scene: HTMLElement, pane: HTMLElement, flow: Camera, count: number, all = false,
    analytics?: BoardCanvasNode[]) {
  const map = count === 134;
  const start = performance.now();
  await flow.setViewport(all ? { x: 0, y: 0, zoom: 0.15 }
    : map ? { x: -430, y: -65, zoom: 0.31 } : gestureViewport(count));
  const thumbnails = analytics
    ? await waitOverview(scene, analytics, flow.getViewport(), pane.getBoundingClientRect()) : undefined;
  const prepare = analytics ? ms(performance.now() - start) : undefined;
  await wait(all ? 1500 : 600);
  const idle = analytics ? await sampleIdle() : undefined;
  const r = pane.getBoundingClientRect();
  const pointer = (type: string, x: number, y: number) => pane.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: "mouse",
    button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: r.x + x, clientY: r.y + y,
  }));
  // An extended marquee can include cards outside the mounted viewport.
  const [left, top, right, bottom] = all ? [0, 0, 1200, 735] : analytics ? [0, 0, 974, 667]
    : map ? [194, 147, 995, 504] : [100, 100, 1040, 710];
  pointer("pointerdown", left, top);
  await frame();
  pointer("pointermove", right, bottom);
  const beforeSelection = await frame();
  pointer("pointerup", right, bottom);
  // Committing a large marquee and moving it are distinct costs. Allow
  // one paint after pointerup, matching the release measurement below.
  await frame();
  const selection = ms(await frame() - beforeSelection);
  await wait(300);

  // The marquee auto-pans at the window boundary. Aim at the actual
  // centre of the same shape after this movement, clear of edge labels.
  const handle = analytics && !all ? "227" : "252";
  const target = (all || analytics) && scene.querySelector(`.react-flow__node[data-id="${handle}"]`)?.getBoundingClientRect();
  const [x, y] = target ? [target.x + target.width / 2 - r.x, target.y + target.height / 2 - r.y]
    : map ? [686, 289] : count === 481 ? [372, 254] : [583, 434];
  const hit = document.elementFromPoint(r.x + x, r.y + y);
  const card = hit?.closest(".board-shape-content")?.closest(".react-flow__node.selected");
  const outline = scene.querySelector(".board-group-bounds");
  const selected = scene.querySelectorAll(".react-flow__node.selected").length;
  const links = scene.querySelectorAll("[data-board-group-edge] .react-flow__edge-path").length;
  if (all && selected !== count) throw Error("Выбрано " + selected + " из " + count);
  if ((all || analytics) && card?.getAttribute("data-id") !== handle) throw Error("Фигура для переноса закрыта");
  if (!hit || !card || !outline || selected < 2) throw Error("Проверьте выделение и положение фигуры");
  const mouse = (type: string, dx: number, dy: number) =>
    (type === "mousedown" ? hit : window).dispatchEvent(new MouseEvent(type, {
      bubbles: true, cancelable: true, view: window, button: 0, buttons: type === "mouseup" ? 0 : 1,
      clientX: r.x + x + dx, clientY: r.y + y + dy,
    }));
  const initial = card.getBoundingClientRect(), box = outline.getBoundingClientRect();
  // Follow the table, line chart and rich text of one panel throughout the
  // drag. Linked charts have no separate connector paths on the canvas.
  const landmarks = (analytics ? [231, 232, 235].map(id =>
    scene.querySelector(`.react-flow__node.selected[data-id="${id}"]`)) : all ? [
    scene.querySelector("[data-board-group-edge] .react-flow__edge-path"),
    scene.querySelector(".board-edge-label[data-board-group-edge]"),
    scene.querySelector(".react-flow__node.selected:last-child"),
  ] : []).filter((el): el is Element => el !== null).map(el => ({ el, origin: el.getBoundingClientRect() }));
  const gaps: number[] = [];
  let bad = 0, drift = 0, distance = 0, updates = 0;
  let previous = initial;
  // D3 listens on the window during a drag. A hardware hover without any
  // buttons pressed can otherwise replace the synthetic drag coordinates
  // and start auto-panning. Leave clicks and actual user drags alone.
  const hover = (event: MouseEvent) => {
    if (event.isTrusted && event.buttons === 0) event.stopImmediatePropagation();
  };
  let interrupted = false;
  const cancel = () => { interrupted = true; };
  window.addEventListener("mousemove", hover, true);
  window.addEventListener("blur", cancel);
  let last: number, pickup: number;
  try {
    const beforePickup = await frame();
    mouse("mousedown", 0, 0);
    // XYFlow records the pointer origin only after crossing its drag threshold.
    mouse("mousemove", 5, 0);
    last = await frame();
    pickup = ms(last - beforePickup);
    for (let i = 1; i <= 80; i++) {
      if (interrupted) throw Error("Окно потеряло фокус во время переноса");
      const angle = i * Math.PI / 40;
      mouse("mousemove", 5 + Math.round(160 * Math.sin(angle)), Math.round(96 * Math.sin(2 * angle)));
      const now = await frame();
      gaps.push(now - last);
      last = now;
      const p = card.getBoundingClientRect(), b = outline.getBoundingClientRect();
      if (p.x !== previous.x || p.y !== previous.y) updates++;
      previous = p;
      const dx = p.x - initial.x, dy = p.y - initial.y;
      let error = Math.hypot(dx - (b.x - box.x), dy - (b.y - box.y));
      for (const { el, origin } of landmarks) {
        const now = el.getBoundingClientRect();
        error = Math.max(error, Math.hypot(dx - (now.x - origin.x), dy - (now.y - origin.y)));
      }
      if (error > 0.5) bad++;
      drift = Math.max(drift, error);
      distance = Math.max(distance, Math.hypot(dx, dy));
    }
  } finally {
    window.removeEventListener("mousemove", hover, true);
    window.removeEventListener("blur", cancel);
    mouse("mouseup", 5, 0);
  }
  await frame();
  const up = ms(await frame() - last);
  await wait(250);
  if (distance < 100 || !card.isConnected) throw Error("Перенос группы не состоялся");
  const end = card.getBoundingClientRect();
  return { n: count, w: r.width, h: r.height, selected, links, selection, pickup, drag: stats(gaps), up, updates, bad,
    landmarks: all || analytics ? landmarks.length : undefined, thumbnails, prepare, idle,
    drift: ms(drift), distance: ms(distance), end: [ms(end.x - initial.x), ms(end.y - initial.y)] };
}

export function instrumentBoard(scene: HTMLElement, flow: Camera, _scope: string, count: number, nodes: BoardCanvasNode[]) {
  const pane = scene.querySelector<HTMLElement>(".react-flow__pane")!;
  const main = document.createElement("section");
  main.style.cssText = "position:absolute;top:10px;left:90px;z-index:101;color:white;background:#323232;display:flex";
  const run = document.createElement("button"), report = document.createElement("output");
  run.textContent = "Три прогона";
  report.id = "board-measurements";
  report.style.cssText = "width:160px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;user-select:text";
  const fast = document.createElement("button");
  fast.textContent = "Рывки";
  const hold = document.createElement("button");
  hold.textContent = "Рамка";
  hold.onclick = () => {
    const r = pane.getBoundingClientRect();
    const dispatch = (type: string, x: number, y: number) => pane.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, isPrimary: true, pointerType: "mouse",
      button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: r.x + x, clientY: r.y + y,
    }));
    if (hold.textContent === "Рамка") {
      dispatch("pointerdown", 100, 100);
      dispatch("pointermove", 1040, 710);
      hold.textContent = "Отпустить";
    } else {
      dispatch("pointerup", 1040, 710);
      hold.textContent = "Рамка";
    }
  };
  const stop = document.createElement("button");
  stop.textContent = "Остановка";
  const jump = document.createElement("button");
  jump.textContent = "Импульс";
  const drag = document.createElement("button");
  drag.textContent = "Перенос";
  drag.hidden = ![134, 481, 1000].includes(count);
  main.append(run, fast, stop, jump, hold, drag, report);
  scene.append(main);
  const start = async (mode: "regular" | "flick" | "stop" | "jump" | "drag") => {
    run.disabled = fast.disabled = hold.disabled = stop.disabled = jump.disabled = drag.disabled = true;
    report.textContent = "Идёт замер";
    const all = [];
    try {
      for (let i = 0; i < 3; i++) {
        all.push(mode === "regular" ? await measure(scene, pane, flow, count)
          : mode === "drag" ? await groupDrag(scene, pane, flow, count)
          : await flicks(scene, pane, flow, nodes, mode));
        report.textContent = "Готово " + (i + 1);
      }
      report.textContent = JSON.stringify(all);
    } catch (error) {
      report.textContent = String(error);
    } finally {
      run.disabled = fast.disabled = hold.disabled = stop.disabled = jump.disabled = drag.disabled = false;
    }
  };
  run.onclick = () => start("regular");
  fast.onclick = () => start("flick");
  stop.onclick = () => start("stop");
  jump.onclick = () => start("jump");
  drag.onclick = () => start("drag");
}
