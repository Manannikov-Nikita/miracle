import { useEffect, useMemo } from "react";
import type { editor as Monaco } from "monaco-editor/editor/editor.api.js";
import type { Engine } from "../../shared/types";
import { CHART_PALETTES } from "../../shared/chart-appearance";
import { useAppearance } from "../appearance";
import { useSavedColors } from "../colors/saved-colors";
import { useSqlRelationColors } from "../sql-editor-preferences";
import { sqlRelationHighlights } from "../sql-relations";

const defaults = CHART_PALETTES.flatMap((palette) => palette.colors);

export default function SqlRelationColors({
  editor,
  engine,
}: {
  editor: Monaco.IStandaloneCodeEditor | null;
  engine?: Engine;
}) {
  const enabled = useSqlRelationColors();
  const light = useAppearance() === "material-light";
  const { colors } = useSavedColors();
  const palette = useMemo(
    () => [
      ...new Set([
        ...colors.map((entry) => entry.color.toLowerCase()),
        ...defaults,
      ]),
    ],
    [colors],
  );
  useEffect(() => {
    if (!enabled || !editor) return;
    const decorations = editor.createDecorationsCollection();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const render = () => {
      const model = editor.getModel();
      if (!model) return;
      const ranges = sqlRelationHighlights(model.getValue(), engine);
      decorations.set(
        ranges.map(({ start, end, relationIndex }) => {
          const from = model.getPositionAt(start);
          const to = model.getPositionAt(end);
          return {
            range: {
              startLineNumber: from.lineNumber,
              startColumn: from.column,
              endLineNumber: to.lineNumber,
              endColumn: to.column,
            },
            options: {
              inlineClassName: `sql-relation-${relationIndex % palette.length}`,
            },
          };
        }),
      );
    };
    const content = editor.onDidChangeModelContent(() => {
      clearTimeout(timer);
      timer = setTimeout(render, 90);
    });
    const model = editor.onDidChangeModel(() => {
      clearTimeout(timer);
      render();
    });
    render();
    return () => {
      clearTimeout(timer);
      content.dispose();
      model.dispose();
      decorations.clear();
    };
  }, [editor, enabled, engine, palette.length]);
  if (!enabled) return null;
  return (
    <style>
      {palette
        .map(
          (color, index) => {
            // Light swatches are still recognisable on paper when their hue is preserved.
            const ink = light ? `oklch(from ${color} min(l, 0.50) c h)` : color;
            return `.editor-area .view-line .sql-relation-${index}{color:${ink}}`;
          },
        )
        .join("\n")}
    </style>
  );
}
