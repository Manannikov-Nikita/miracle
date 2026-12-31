import { useEffect } from "react";
import type { editor as Monaco } from "monaco-editor/editor/editor.api.js";
import type { Engine } from "../../shared/types";
import { colorScheme, useAppearance } from "../appearance";
import type { MetadataStore } from "../metadata-store";
import { useSqlRelationColors } from "../sql-editor-preferences";
import { sqlRelationHighlights } from "../sql-relations";

// The same relation keeps its hue across themes and chart palette edits.
const relationColors = {
  dark: [
    "#8CC7F7",
    "#E6AE78",
    "#97D7BC",
    "#C9AFF1",
    "#F1A7C6",
    "#80D4DE",
    "#D9CD81",
    "#AAAFF8",
    "#B0D885",
    "#EBA99C",
    "#92B9CF",
    "#E0ACEA",
  ],
  light: [
    "#155C96",
    "#874614",
    "#1B6C51",
    "#714AA0",
    "#9D3262",
    "#086775",
    "#766013",
    "#4751A3",
    "#456818",
    "#A03F32",
    "#3B607A",
    "#843D8F",
  ],
};

export default function SqlRelationColors({
  editor,
  engine,
  database,
  connectionId,
  metadata,
}: {
  editor: Monaco.IStandaloneCodeEditor | null;
  engine?: Engine;
  database?: string;
  connectionId?: string;
  metadata?: Pick<MetadataStore, "getTables" | "subscribe">;
}) {
  const enabled = useSqlRelationColors();
  const palette = relationColors[colorScheme(useAppearance())];
  useEffect(() => {
    if (!enabled || !editor) return;
    const decorations = editor.createDecorationsCollection();
    const source = engine === "clickhouse" && connectionId && metadata;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const render = () => {
      const model = editor.getModel();
      if (!model) return;
      const ranges = sqlRelationHighlights(
        model.getValue(),
        engine,
        source
          ? { tables: source.getTables(connectionId), database }
          : undefined,
      );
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
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(render, 90);
    };
    const content = editor.onDidChangeModelContent(schedule);
    const unsubscribe = source
      ? source.subscribe(connectionId, schedule)
      : undefined;
    const model = editor.onDidChangeModel(() => {
      clearTimeout(timer);
      render();
    });
    render();
    return () => {
      clearTimeout(timer);
      unsubscribe?.();
      content.dispose();
      model.dispose();
      decorations.clear();
    };
  }, [
    editor,
    enabled,
    engine,
    palette.length,
    database,
    connectionId,
    metadata,
  ]);
  if (!enabled) return null;
  return (
    <style>
      {palette
        .map(
          (color, index) =>
            `.editor-area .view-line .sql-relation-${index}{color:${color}}`,
        )
        .join("\n")}
    </style>
  );
}
