import { TextAlignCenter, TextAlignLeft, TextAlignRight } from "@phosphor-icons/react";
import { createElement } from "react";

function verticalTextIcon(path: string) {
  return function VerticalTextIcon({ size = 16 }: { size?: number }) {
    return createElement(
      "svg",
      { width: size, height: size, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", "aria-hidden": true },
      createElement("path", {
        d: path,
        strokeWidth: 1.6,
        strokeLinecap: "round",
        strokeLinejoin: "round",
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
      { value: "top", label: "Текст сверху", Icon: verticalTextIcon("M3 3h14 M10 17V7 M6 11l4-4 4 4") },
      { value: "middle", label: "Текст посередине", Icon: verticalTextIcon("M3 10h14 M10 2v5 M7 4l3 3 3-3 M10 18v-5 M7 16l3-3 3 3") },
      { value: "bottom", label: "Текст снизу", Icon: verticalTextIcon("M3 17h14 M10 3v10 M6 9l4 4 4-4") },
    ],
  },
] as const;
