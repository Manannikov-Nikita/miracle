import {
  DEFAULT_PRESENTATION_GRID,
  presentationGridLines,
  presentationUsesDarkInk,
} from "./presentation.js";
import type { TextStyleSpec } from "./text-style.js";
import type { BoardNode, BoardNodeData, PresentationSlide } from "./types.js";

export const PRESENTATION_LAYOUTS = [
  "cover",
  "comparison",
  "metric",
  "chart",
] as const;
export type PresentationLayout = (typeof PRESENTATION_LAYOUTS)[number];

export const PRESENTATION_LAYOUT_LABELS = {
  cover: "Обложка",
  chart: "График и вывод",
  comparison: "Сравнение двух вариантов",
  metric: "Ключевой показатель",
} satisfies Record<PresentationLayout, string>;

type BlockBox = readonly [x: number, y: number, width: number, height: number];
const layoutWidth = 1440;
const layoutHeight = 780;

function pairedSpans({
  frame,
  columns,
}: ReturnType<typeof presentationGridLines>) {
  const width = frame.right - frame.x;
  const half = Math.floor(columns.length / 2);
  // Odd grids leave a center column between two equally wide groups.
  const leftEdge = columns[half - 1]?.end;
  if (half && leftEdge - frame.x >= Math.min(160, width * 0.32))
    return { leftEdge, rightStart: columns[columns.length - half].start };

  // A missing split or an oversized gutter should not collapse either card.
  const gap = Math.min(20, width * 0.05);
  const mid = frame.x + width / 2;
  return { leftEdge: mid - gap / 2, rightStart: mid + gap / 2 };
}

export function createPresentationLayout(
  layout: PresentationLayout,
  slide: PresentationSlide,
): BoardNode[] {
  const grid = presentationGridLines(slide.grid ?? DEFAULT_PRESENTATION_GRID, slide);
  const { frame } = grid;
  const width = frame.right - frame.x;
  const height = frame.bottom - frame.y;
  const scaleX = width / layoutWidth;
  const scaleY = height / layoutHeight;
  const scale = Math.min(1, scaleX, scaleY);
  const compact = width < 300 || height < 180;
  const { leftEdge, rightStart } = pairedSpans(grid);
  const columnWidth = (leftEdge - frame.x) / scaleX;
  const rightColumnX = (rightStart - frame.x) / scaleX;
  const light = presentationUsesDarkInk(slide.background);
  const surface = light ? "#edf3ff" : "#1d2a42";
  const alternate = light ? "#f5eeff" : "#302641";
  const ink = light ? "#18243b" : "#f2f5ff";
  const accent = light ? "#2455a1" : "#b2cbff";

  function node(
    [x, y, width, height]: BlockBox,
    data: BoardNodeData,
  ): BoardNode {
    return {
      id: crypto.randomUUID(),
      type: "artifact",
      slideId: slide.id,
      position: { x: frame.x + x * scaleX, y: frame.y + y * scaleY },
      width: width * scaleX,
      height: height * scaleY,
      data,
    };
  }

  function text(
    box: BlockBox,
    content: string,
    { fontSize, ...style }: TextStyleSpec & { fontSize: number },
    fontScale = scale,
  ) {
    return node(box, {
      kind: "text",
      title: content,
      text: content,
      textStyle: {
        textColor: ink,
        ...style,
        fontSize: Math.max(8, Math.floor(fontSize * fontScale)),
      },
    });
  }

  function panel(
    box: BlockBox,
    title: string,
    background: string,
    padding: number,
    children: BoardNode[],
  ) {
    return [
      node(box, {
        kind: "frame",
        title,
        frame: {
          layout: "free",
          background,
          padding: padding * scale,
          gap: 0,
          childIds: children.map((child) => child.id),
        },
      }),
      ...children,
    ];
  }

  const heading = { fontFamily: "display", bold: true } as const;
  const body = { fontFamily: "humanist" } as const;
  const label = PRESENTATION_LAYOUT_LABELS[layout];

  switch (layout) {
    case "cover":
      return panel([0, 80, layoutWidth, 600], label, surface, 80, [
        text(
          [80, 250, layoutWidth - 160, 140],
          compact ? "Ваша тема" : "Главная мысль выступления",
          { ...heading, fontSize: 96 },
        ),
        text(
          [80, 402, layoutWidth - 160, 100],
          compact ? "Тема и цель" : "Коротко обозначьте тему и цель.",
          { ...body, fontSize: 38 },
        ),
      ]);

    case "comparison": {
      const cardScale = Math.min(scale, (columnWidth * scaleX) / 710);
      const padding = columnWidth * (48 / 710);
      function card(x: number, option: string, prompt: string, color: string) {
        const name = `Вариант ${option}`;
        return panel([x, 200, columnWidth, 520], name, color, padding, [
          text(
            [x + padding, 270, columnWidth - 2 * padding, 80],
            compact ? option : name,
            { ...heading, fontSize: 46 },
            cardScale,
          ),
          text(
            [x + padding, 373, columnWidth - 2 * padding, 215],
            prompt,
            { ...body, fontSize: 38 },
            cardScale,
          ),
        ]);
      }

      return [
        text([0, 40, layoutWidth, 125], compact ? "Сравнение" : label, {
          ...heading,
          fontSize: 82,
          textColor: light ? "#000000" : "#ffffff",
        }),
        ...card(
          0,
          "А",
          compact ? "Подход" : "Опишите подход и его преимущества.",
          surface,
        ),
        ...card(
          rightColumnX,
          "Б",
          compact ? "Отличия" : "Укажите отличия и ограничения.",
          alternate,
        ),
      ];
    }

    case "chart": {
      const chart = node([36, 180, 810, 450], {
        kind: "table",
        title: "Динамика за четыре периода",
        view: "chart",
        visualTable: {
          version: 1,
          columns: [
            { id: "period", name: "Период", type: "text" },
            { id: "value", name: "Количество", type: "number" },
          ],
          rows: [18, 24, 21, 33].map((value, index) => ({
            id: "period-" + index,
            values: { period: ["Апр", "Май", "Июн", "Июл"][index], value },
          })),
          edits: [],
        },
        chart: {
          kind: "bar",
          x: "period",
          y: ["value"],
          legend: false,
          showLabels: true,
        },
      });
      return [
        text(
          [0, 0, layoutWidth, 100],
          compact ? "Динамика" : "Как изменился результат",
          {
            ...heading,
            fontSize: 64,
            textColor: light ? "#000000" : "#ffffff",
          },
        ),
        ...panel([0, 128, 888, 570], "Демонстрационные данные", surface, 36, [
          chart,
        ]),
        text([930, 174, 510, 100], "Вывод", {
          ...heading,
          fontSize: 48,
          textColor: light ? "#000000" : "#ffffff",
        }),
        text(
          [930, 306, 510, 268],
          compact
            ? "Уточните причину."
            : "Замените значения в таблице и объясните изменение.",
          { ...body, fontSize: 36, textColor: light ? "#000000" : "#ffffff" },
        ),
      ];
    }
    case "metric": {
      const padding = Math.min(80, columnWidth * 0.15);
      const metricScale = Math.min(scale, (columnWidth * scaleX) / 710);
      return panel([0, 120, layoutWidth, 560], label, surface, padding, [
        text(
          [padding, 194, layoutWidth - 2 * padding, 85],
          compact ? "Показатель" : label,
          { ...heading, fontSize: 56 },
        ),
        text(
          [padding, 292, columnWidth - padding, 185],
          "42%",
          { ...heading, fontSize: 144, textColor: accent },
          metricScale,
        ),
        text(
          [rightColumnX, 336, columnWidth - padding, 215],
          compact
            ? "Что измерено?"
            : "Укажите, что измерено и за какой период.",
          { ...body, fontSize: 42 },
          metricScale,
        ),
      ]);
    }
  }
}
