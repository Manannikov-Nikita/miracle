import type { ContextType } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import { SelectionBackground, SelectionForeground } from "@phosphor-icons/react";
import type { BoardActions } from "./board-actions";

const commands = [
  ["up", "На слой вперёд", SelectionForeground],
  ["down", "На слой назад", SelectionBackground],
] as const;

export default function LayerMenuItems({ actions, kind, id, onMove }: {
  actions: ContextType<typeof BoardActions>;
  kind: "node" | "edge";
  id: string;
  onMove?: () => void;
}) {
  if (!actions.editable || (kind === "node" && actions.canEditNode?.(id) === false)) return null;
  return commands.map(([direction, label, Icon]) => {
    const move = actions.layerMove?.(kind, id, direction);
    if (!move) return null;
    return (
      <ContextMenu.Item
        key={direction}
        onSelect={() => {
          onMove?.();
          move();
        }}
      >
        <Icon size={16} aria-hidden="true" />
        {label}
      </ContextMenu.Item>
    );
  });
}
