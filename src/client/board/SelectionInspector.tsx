import { X } from "@phosphor-icons/react";
import { useLayoutEffect, useRef } from "react";
import { BOARD_CARD_HEADING_SIZES, hasBoardCardHeading } from "../../shared/board-card-heading";
import { resolveShape } from "../../shared/shapes";
import type { BoardNode } from "../../shared/types";
import { useFonts } from "../font-preferences";
import { chartSurfaceColors } from "./chart-surface";
import { resolveRoleColor } from "../../shared/color-roles";
import { useRoleColors } from "../colors/role-colors";
import { ColorField, NumberField, ShapeAppearanceFields, TextSettings } from "./ShapeSettings";
import { commonValues, noteInk, selectionText, type SelectionStyle } from "./selection-style";

export default function SelectionInspector({
  nodes,
  ink,
  disabled,
  close,
  change,
}: {
  nodes: BoardNode[];
  ink: (node: BoardNode) => string;
  disabled: boolean;
  close: () => void;
  change: (edit: SelectionStyle) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement as HTMLElement | null;
    const element = panel.current;
    element?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) && trigger?.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  const fonts = useFonts();
  const roles = useRoleColors();
  const surface = roles.background;
  const shapeNodes = nodes.filter((n) => n.data.kind === "shape");
  const shapes = shapeNodes.map((n) => resolveShape(n.data.shape, ink(n)));
  const filled = shapes.filter((shape) => shape.type !== "line");
  const rectangles = shapes.filter(
    (shape) => shape.type === "rectangle" || shape.type === "rounded-rectangle",
  );
  const shape = commonValues(shapes);
  const strokeInk = commonValues(shapeNodes.map((node) => ({
    color: node.data.shape?.type === "line" || node.data.shape?.fill === "transparent"
      ? ink(node) : undefined,
  }))).color;
  const texts = nodes.flatMap((node) => {
    const { data } = node;
    const canvas = !node.slideId && (data.kind === "markdown" || data.kind === "text")
      ? roles.text : ink(node);
    const value = selectionText(node, canvas, fonts, roles);
    if (!value) return [];
    const background = data.textStyle?.background;
    const automatic = data.kind === "markdown" && background && background !== "transparent"
      ? chartSurfaceColors(resolveRoleColor(background, roles)).text
      : data.kind === "shape" && data.shape?.fill !== "transparent"
        ? undefined
        : data.kind === "note" ? noteInk(data.color, roles, node.slideId ? canvas : undefined) : canvas;
    const inherited = data.kind === "shape"
      ? !data.shape?.textColor
      : !data.textStyle?.textColor && !data.textRuns?.some((run) => run.textColor);
    return [{ kind: data.kind, value, automatic, inherited }];
  });
  const textInk = commonValues(texts).automatic;
  const emphasis = texts.filter((t) => t.kind !== "markdown");
  const horizontal = texts.filter((t) => t.kind !== "note");
  const vertical = horizontal.filter((t) => t.kind !== "markdown");
  const { bold, italic, underline } = commonValues(emphasis.map((t) => t.value));
  const text = {
    ...commonValues(texts.map((t) => t.value)),
    bold,
    italic,
    underline,
    textAlign: commonValues(horizontal.map((t) => t.value)).textAlign,
    verticalAlign: commonValues(vertical.map((t) => t.value)).verticalAlign,
  };
  const backgrounds = nodes.flatMap(({ data, slideId }) => {
    if (data.kind === "text" || (data.kind === "markdown" && !slideId)) {
      const markdown = data.kind === "markdown";
      return [{
        background: data.textStyle?.background ?? (markdown ? surface : "transparent"),
        markdown,
        inherited: !data.textStyle?.background,
      }];
    }
    return [];
  });
  const frames = nodes.flatMap(({ data }) =>
    data.kind === "frame"
      ? [{ background: data.frame.background, cornerRadius: data.frame.cornerRadius ?? 0 }]
      : [],
  );
  const cards = nodes
    .filter((n) => !n.slideId && hasBoardCardHeading(n.data))
    .map(({ data }) => {
      const surface = data.view === "chart" && data.chart?.surface;
      const colors =
        surface && surface.mode === "solid"
          ? chartSurfaceColors(resolveRoleColor(surface.color ?? "#ffffff", roles)) : roles;
      return {
        defaultTitle: colors.text,
        defaultSubtitle: colors.muted,
        autoTitle: !data.titleColor,
        autoSubtitle: !data.subtitleColor,
        titleColor: data.titleColor ?? colors.text,
        subtitleColor: data.subtitleColor ?? colors.muted,
        titleFontSize: data.titleFontSize ?? BOARD_CARD_HEADING_SIZES.title,
        subtitleFontSize: data.subtitleFontSize ?? BOARD_CARD_HEADING_SIZES.subtitle,
      };
    });
  const heading = commonValues(cards);
  // Only offer a shared default when the swatch represents every target.
  const automatic = (color: string | undefined, selected: boolean, edit: SelectionStyle) =>
    color ? { color, label: "Авто", selected, onSelect: () => change(edit) } : undefined;
  const label = (name: string, count: number) =>
    count === nodes.length ? name : `${name} · ${count} из ${nodes.length}`;

  return (
    <aside
      className="board-inspector nodrag nopan nowheel nokey"
      aria-label="Общие свойства"
      tabIndex={-1}
      ref={panel}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) close();
        event.stopPropagation();
      }}
    >
      <header>
        <strong>Общие свойства · {nodes.length}</strong>
        <button type="button" aria-label="Закрыть свойства" title="Закрыть свойства" onClick={close}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      <div className="board-inspector-body shape-settings shape-inspector">
        {disabled && (
          <span className="board-selection-count" role="status">
            Изменение выделенных объектов недоступно
          </span>
        )}
        {shapes.length > 0 && (
          <fieldset className="shape-settings-section">
            <legend>{label("Фигуры", shapes.length)}</legend>
            {filled.length > 0 && (
              <ColorField
                label="Заливка"
                value={commonValues(filled).fill}
                disabled={disabled}
                allowTransparent
                onChange={(fill) => change({ kind: "shape", patch: { fill } })}
              />
            )}
            <ColorField
              label="Обводка"
              value={shape.stroke}
              disabled={disabled}
              allowTransparent
              transparentLabel="Без обводки"
              defaultOption={automatic(strokeInk, shapeNodes.every((n) => !n.data.shape?.stroke), {
                kind: "shape", patch: { stroke: undefined },
              })}
              onChange={(stroke) => change({ kind: "shape", patch: { stroke } })}
            />
            <ShapeAppearanceFields
              value={{ ...shape, cornerRadius: commonValues(rectangles).cornerRadius }}
              rounded={rectangles.length > 0}
              disabled={disabled}
              update={(patch) => change({ kind: "shape", patch })}
            />
          </fieldset>
        )}
        {texts.length > 0 && (
          <TextSettings
            value={text}
            defaultColor={automatic(textInk, texts.every((t) => t.inherited), {
              kind: "text", patch: { textColor: undefined },
            })}
            disabled={disabled}
            legend={label("Текст", texts.length)}
            showEmphasis={emphasis.length > 0}
            showHorizontal={horizontal.length > 0}
            showVertical={vertical.length > 0}
            update={(patch) => change({ kind: "text", patch })}
          />
        )}
        {backgrounds.length > 0 && (
          <ColorField
            label={label("Фон текста", backgrounds.length)}
            value={commonValues(backgrounds).background}
            defaultOption={automatic(
              backgrounds.every((b) => b.markdown) ? surface : undefined,
              backgrounds.every((b) => b.inherited),
              { kind: "background", patch: { background: undefined } },
            )}
            disabled={disabled}
            allowTransparent
            onChange={(background) => change({ kind: "background", patch: { background } })}
          />
        )}
        {frames.length > 0 && (
          <fieldset className="shape-settings-section">
            <legend>{label("Фреймы", frames.length)}</legend>
            <ColorField
              label="Фон фрейма"
              value={commonValues(frames).background}
              disabled={disabled}
              onChange={(background) => change({ kind: "frame", patch: { background } })}
            />
            <NumberField
              label="Скругление углов, px"
              value={commonValues(frames).cornerRadius}
              disabled={disabled}
              min={0}
              max={200}
              onChange={(cornerRadius) => change({ kind: "frame", patch: { cornerRadius } })}
            />
          </fieldset>
        )}
        {cards.length > 0 && (
          <fieldset className="shape-settings-section">
            <legend>{label("Заголовки карточек", cards.length)}</legend>
            <ColorField
              label="Заголовок"
              value={heading.titleColor}
              defaultOption={automatic(heading.defaultTitle, !!heading.autoTitle, {
                kind: "heading", patch: { titleColor: undefined },
              })}
              disabled={disabled}
              onChange={(titleColor) => change({ kind: "heading", patch: { titleColor } })}
            />
            <ColorField
              label="Подзаголовок"
              value={heading.subtitleColor}
              defaultOption={automatic(heading.defaultSubtitle, !!heading.autoSubtitle, {
                kind: "heading", patch: { subtitleColor: undefined },
              })}
              disabled={disabled}
              onChange={(subtitleColor) => change({ kind: "heading", patch: { subtitleColor } })}
            />
            <div className="shape-settings-grid">
              <NumberField
                label="Размер заголовка"
                value={heading.titleFontSize}
                disabled={disabled}
                min={BOARD_CARD_HEADING_SIZES.min}
                max={BOARD_CARD_HEADING_SIZES.max}
                onChange={(titleFontSize) => change({ kind: "heading", patch: { titleFontSize } })}
              />
              <NumberField
                label="Размер подзаголовка"
                value={heading.subtitleFontSize}
                disabled={disabled}
                min={BOARD_CARD_HEADING_SIZES.min}
                max={BOARD_CARD_HEADING_SIZES.max}
                onChange={(subtitleFontSize) => change({ kind: "heading", patch: { subtitleFontSize } })}
              />
            </div>
          </fieldset>
        )}
      </div>
    </aside>
  );
}
