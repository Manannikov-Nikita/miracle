import { TextAlignCenter, TextAlignLeft, TextAlignRight } from "@phosphor-icons/react";
import { createElement } from "react";

function verticalTextIcon(firstLine: number) {
  return function VerticalTextIcon({ size = 16 }: { size?: number }) {
    return createElement(
      "svg",
      { width: size, height: size, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", "aria-hidden": true },
      createElement("rect", { x: 1, y: 1, width: 14, height: 14, rx: 2, strokeOpacity: 0.6 }),
      createElement("path", {
        d: `M4 ${firstLine}h8m-8 2.5h5.5`,
        strokeWidth: 1.4,
        strokeLinecap: "round",
      }),
    );
  };
}

export const textAlignments = [
  {
    field: "textAlign",
    label: "Выравнивание текста по горизонтали",
    options: [
      { value: "left", label: "Текст по левому краю", Icon: TextAlignLeft },
      { value: "center", label: "Текст по центру", Icon: TextAlignCenter },
      { value: "right", label: "Текст по правому краю", Icon: TextAlignRight },
    ],
  },
  {
    field: "verticalAlign",
    label: "Выравнивание текста по вертикали",
    options: [
      { value: "top", label: "Текст сверху", Icon: verticalTextIcon(4) },
      { value: "middle", label: "Текст посередине", Icon: verticalTextIcon(6.75) },
      { value: "bottom", label: "Текст снизу", Icon: verticalTextIcon(9.5) },
    ],
  },
] as const;
