// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import type { Board, ChartSpec } from "../src/shared/types";
import { saveAnimations } from "../src/client/appearance";
import { chartSeries } from "../src/client/board/model";
import PresentationShow, {
  exitPresentationFullscreen,
  openPresentationPresenter,
  requestPresentationFullscreen,
} from "../src/client/board/PresentationShow";

const spec: ChartSpec = {
  kind: "bar",
  legend: true,
  x: "month",
  y: ["amount"],
  series: "channel",
};
const columns = [
  { id: "month", name: "Месяц", type: "String" },
  { id: "amount", name: "Сумма", type: "UInt64" },
  { id: "channel", name: "Канал", type: "String" },
];
const series = chartSeries(
  columns,
  [
    ["Январь", 10, "Онлайн"],
    ["Январь", 12, "Магазин"],
    ["Февраль", 20, "Онлайн"],
    ["Февраль", 15, "Магазин"],
  ],
  spec,
);
const tableRender = vi.hoisted(() => vi.fn());
vi.mock("../src/client/board/ResultView", async () => {
  const { default: BoardChartPlot } =
    await import("../src/client/board/BoardChartPlot");
  return {
    default: (props: { view: string }) => {
      if (props.view === "custom") return createElement("iframe");
      if (props.view === "table") {
        tableRender(props);
        return createElement("div", { role: "grid" });
      }
      return createElement(BoardChartPlot, {
        spec,
        label: "Продажи",
        columns,
        series,
      });
    },
  };
});
const board: Board = {
  id: "deck",
  name: "Отчёт",
  revision: 1,
  updatedAt: "2026-11-18",
  document: {
    schemaVersion: 1,
    kind: "presentation",
    slides: [
      {
        id: "one",
        title: "Результат",
        background: "#ffffff",
        backgroundGradient: { endColor: "#e0e7ff", angle: 90 },
      },
      { id: "two", title: "План", background: "#fff" },
    ],
    edges: [],
    nodes: (["chart", "custom", "table"] as const).map((view, i) => ({
      id: view,
      slideId: "one",
      type: "artifact",
      position: { x: 30 + i * 300, y: 40 },
      width: 280,
      height: 180,
      data: { kind: "result", title: view, view, resultSetId: "result" },
    })),
  },
};
let host: HTMLDivElement, root: Root;
const onClose = vi.fn();
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(320);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(PresentationShow, {
        board,
        initialSlideId: "one",
        onClose,
        trigger: host,
      }),
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  onClose.mockClear();
  tableRender.mockClear();
});
const key = (target: Element, key: string) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const chart = () =>
  dialog().querySelector<SVGSVGElement>('[aria-label="Продажи"]')!;
it("fits the entire slide within a mismatched stage aspect ratio", () => {
  const frame = dialog().querySelector<HTMLElement>(
    ".presentation-show-frame",
  )!;
  expect(Number.parseFloat(frame.style.width)).toBeCloseTo(568.89);
  expect(Number.parseFloat(frame.style.height)).toBeCloseTo(320);
});

it("refits each slide when navigating a mixed portrait and legacy deck", async () => {
  const [first, second] = board.document.slides!;
  await act(async () => root.render(createElement(PresentationShow, {
    board: {
      ...board,
      document: {
        ...board.document,
        slides: [first, { ...second, width: 720, height: 1280 }],
      },
    },
    initialSlideId: first.id,
    onClose,
    trigger: host,
  })));
  const frame = () => dialog().querySelector<HTMLElement>(".presentation-show-frame")!;
  await key(dialog(), "ArrowRight");
  expect(frame().style.width).toBe("180px");
  expect(frame().style.height).toBe("320px");
  await key(dialog(), "ArrowLeft");
  expect(Number.parseFloat(frame().style.width)).toBeCloseTo(568.89);
});

it("continues the projected slide gradient into the stage margins", () => {
  const stage = dialog().querySelector<HTMLElement>(
    ".presentation-show-stage",
  )!;
  expect(stage.style.backgroundImage).toContain("linear-gradient(90deg,");
  // The horizontal color endpoints coincide with the 568.89px-wide slide.
  expect(stage.style.backgroundImage).toMatch(/2\.5925\d*%/);
  expect(stage.style.backgroundImage).toMatch(/97\.4074\d*%/);
});

it("renders gradients in presentation show mode", () => {
  const surface = dialog().querySelector<HTMLElement>(
    ".presentation-show-scene",
  )!;
  expect(surface.style.backgroundImage).toBe(
    "linear-gradient(90deg, rgb(255, 255, 255), rgb(224, 231, 255))",
  );
});

it("allows scrolling tables without exposing editing controls in the show", () => {
  const grid = dialog().querySelector('article[aria-label="table"] [role="grid"]')!;
  expect(grid.closest("[inert]")).toBeNull();
  expect(tableRender).toHaveBeenLastCalledWith(expect.objectContaining({
    formattingActive: false,
    onVisualTableChange: undefined,
    onTableChange: undefined,
    onInspectSettings: undefined,
  }));
});

it("keeps charts keyboard-inspectable while custom content stays inert", async () => {
  const plot = chart();
  expect(plot.closest(".bk-chart")?.getAttribute("data-animate")).toBe("false");
  const buttons = [
    ...dialog().querySelectorAll<HTMLButtonElement>(".bk-legend button"),
  ];
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Онлайн",
    "Магазин",
  ]);
  const legend = buttons[0];
  expect(plot.closest("[inert]")).toBeNull();
  expect(plot.tabIndex).toBe(0);
  expect(legend.tabIndex).toBe(0);
  expect(
    dialog()
      .querySelector('article[aria-label="custom"] iframe')!
      .closest("[inert]"),
  ).toBeTruthy();
  await act(async () => {
    legend.click();
  });
  expect(legend.getAttribute("aria-pressed")).toBe("false");
  expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    legend.click();
  });
  await key(chart(), "Home");
  await key(chart(), "ArrowRight");
  const tooltip = dialog().querySelector('[role="tooltip"]')?.textContent;
  expect(tooltip).toContain("Февраль");
  expect(tooltip).toContain("Онлайн");
  expect(tooltip).not.toContain("Сумма · Онлайн");
  await key(chart(), "Escape");
  expect(dialog().querySelector('[role="tooltip"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await key(chart(), "Escape");
  expect(onClose).toHaveBeenCalledTimes(1);
});
it("dismisses a tooltip from the slide controls and keeps normal slide navigation", async () => {
  await key(chart(), "Home");
  expect(dialog().querySelector('[role="tooltip"]')).toBeTruthy();
  await key(dialog(), "Escape");
  expect(dialog().querySelector('[role="tooltip"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await key(dialog(), "PageDown");
  expect(dialog().querySelector('[role="status"]')?.textContent).toContain(
    "План",
  );
  await key(dialog(), "Home");
  expect(chart()).toBeTruthy();
});

it("lets the stage advance by pointer without treating chart clicks as navigation", async () => {
  await act(async () =>
    chart().dispatchEvent(new MouseEvent("click", { bubbles: true })),
  );
  expect(chart()).toBeTruthy();
  await act(async () =>
    dialog().querySelector<HTMLElement>(".presentation-show-stage")!.click(),
  );
  expect(chart()).toBeNull();
  const previous = dialog().querySelector<HTMLButtonElement>(
    '[aria-label="Предыдущий слайд"]',
  )!;
  await act(async () => previous.click());
  expect(chart()).toBeTruthy();
});

it("supports Space and Shift+Space on the stage", async () => {
  await key(dialog(), " ");
  expect(chart()).toBeNull();
  await act(async () => {
    dialog().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  expect(chart()).toBeTruthy();
});

it("requests fullscreen immediately and falls back when the browser denies it", async () => {
  const request = vi.fn().mockRejectedValue(new Error("Fullscreen denied"));
  Object.defineProperty(document.documentElement, "requestFullscreen", {
    configurable: true,
    value: request,
  });
  try {
    const entered = requestPresentationFullscreen();
    expect(request).toHaveBeenCalledTimes(1);
    expect(await entered).toBe(false);
  } finally {
    Reflect.deleteProperty(document.documentElement, "requestFullscreen");
  }
});

it("exits only fullscreen owned by the show", async () => {
  const exit = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(document, {
    fullscreenElement: { configurable: true, value: document.documentElement },
    exitFullscreen: { configurable: true, value: exit },
  });
  try {
    await exitPresentationFullscreen(Promise.resolve(false));
    expect(exit).not.toHaveBeenCalled();
    await exitPresentationFullscreen(Promise.resolve(true));
    expect(exit).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
  }
});

it("closes when the browser leaves fullscreen after granting the request", async () => {
  let fullscreenElement: HTMLElement | null = document.documentElement;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => fullscreenElement,
  });
  try {
    await act(async () =>
      root.render(
        createElement(PresentationShow, {
          board,
          initialSlideId: "one",
          onClose,
          trigger: host,
          fullscreenRequest: Promise.resolve(true),
        }),
      ),
    );
    fullscreenElement = null;
    await act(async () => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
  }
});

it("keeps a denied show open when another feature leaves fullscreen", async () => {
  let fullscreenElement: HTMLElement | null = document.documentElement;
  Object.defineProperty(document, "fullscreenElement", {
    configurable: true,
    get: () => fullscreenElement,
  });
  try {
    await act(async () =>
      root.render(
        createElement(PresentationShow, {
          board,
          initialSlideId: "one",
          onClose,
          trigger: host,
          fullscreenRequest: Promise.resolve(false),
        }),
      ),
    );
    fullscreenElement = null;
    await act(async () => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
  }
});

it("skips excluded slides when starting from one and when navigating backward", async () => {
  const withExcluded: Board = {
    ...board,
    document: {
      ...board.document,
      slides: [
        board.document.slides![0],
        {
          id: "excluded",
          title: "Заметки",
          background: "#ffffff",
          skipped: true,
        },
        board.document.slides![1],
      ],
    },
  };
  await act(async () => root.unmount());
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(PresentationShow, {
        board: withExcluded,
        initialSlideId: "excluded",
        onClose,
        trigger: host,
      }),
    ),
  );
  const status = () => dialog().querySelector('[role="status"]')?.textContent;
  expect(status()).toContain("2 / 2 · План");
  await key(dialog(), "ArrowLeft");
  expect(status()).toContain("1 / 2 · Результат");
  await key(dialog(), "ArrowRight");
  expect(status()).toContain("2 / 2 · План");
});

it("shows notes only in the presenter window and synchronizes its navigation", async () => {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  const popup = iframe.contentWindow!;
  vi.spyOn(window, "open").mockReturnValue(popup);
  const close = vi.spyOn(popup, "close").mockImplementation(() => {});
  const exitFullscreen = vi.fn().mockResolvedValue(undefined);
  Object.defineProperties(document, {
    fullscreenElement: { configurable: true, value: document.documentElement },
    exitFullscreen: { configurable: true, value: exitFullscreen },
  });
  const deck: Board = {
    ...board,
    document: {
      ...board.document,
      slides: [
        { ...board.document.slides![0], speakerNotes: "Объяснить прирост" },
        { ...board.document.slides![1], speakerNotes: "Согласовать сроки" },
      ],
    },
  };
  try {
    expect(openPresentationPresenter()).toBe(popup);
    expect(window.open).toHaveBeenCalledOnce();
    await act(async () =>
      root.render(
        createElement(PresentationShow, {
          board: deck,
          initialSlideId: "one",
          trigger: host,
          presenterWindow: popup,
          fullscreenRequest: Promise.resolve(true),
          onClose: () => root.render(null),
        }),
      ),
    );
    expect(dialog().textContent).not.toContain("Объяснить прирост");
    expect(popup.document.body.textContent).toContain("Объяснить прирост");
    expect(popup.document.body.textContent).toContain("План");
    await act(async () => { saveAnimations(false); });
    expect(popup.document.documentElement.hasAttribute("data-no-animations")).toBe(true);
    const next = popup.document.querySelector<HTMLButtonElement>(
      '[aria-label="Следующий слайд"]',
    )!;
    next.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    await vi.waitFor(() => {
      expect(popup.document.querySelector('[role="tooltip"] kbd')?.textContent).toBe("→");
    });
    expect(document.querySelector('[role="tooltip"] kbd')).toBeNull();
    next.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    expect(popup.document.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => next.click());
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain(
      "План",
    );
    expect(popup.document.body.textContent).toContain("Согласовать сроки");
    expect(popup.document.body.textContent).not.toContain("Объяснить прирост");
    await act(async () => { saveAnimations(true); });
    expect(popup.document.documentElement.hasAttribute("data-no-animations")).toBe(false);
    const end = Array.from(popup.document.querySelectorAll("button")).find(
      (button) => button.textContent === "Завершить показ",
    )!;
    await act(async () => end.click());
    expect(dialog()).toBeNull();
    expect(close).toHaveBeenCalledOnce();
    expect(exitFullscreen).toHaveBeenCalledOnce();
  } finally {
    Reflect.deleteProperty(document, "fullscreenElement");
    Reflect.deleteProperty(document, "exitFullscreen");
    iframe.remove();
  }
});
