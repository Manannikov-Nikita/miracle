import { useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import {
  ArrowSquareOut,
  MarkdownLogo,
  Presentation,
  SquaresFour,
} from "@phosphor-icons/react";
import type { BoardKind, ResultSet } from "../../shared/types";
import { useCanvasWorkspace } from "../canvas-workspace";
import { IconButton } from "./UI";

export type ResultDestination = {
  kind: BoardKind | "markdown";
  id: string;
  name: string;
  path?: string;
  disabled?: boolean;
};
export default function ResultCanvasActions({
  result,
  disabled,
  targets = [],
  onMarkdown,
  onNotify,
}: {
  result: ResultSet;
  disabled: boolean;
  targets?: ResultDestination[];
  onMarkdown?: (id: string, result: ResultSet) => Promise<void>;
  onNotify(message: string, tone?: "error" | "success" | "info"): void;
}) {
  const registry = useCanvasWorkspace();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  async function transfer(target: ResultDestination) {
    if (pending.current || disabled || target.disabled) return;
    pending.current = true;
    setBusy(true);
    try {
      if (target.kind === "markdown" && onMarkdown)
        await onMarkdown(target.id, result);
      else if (target.kind !== "markdown" && registry)
        await registry.addResult(target.kind, result, target.id);
      else throw new Error("Выбранная вкладка недоступна.");
    } catch (error) {
      onNotify((error as Error).message, "error");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <Menu.Root>
      <Menu.Trigger asChild>
        <IconButton
          label="Перенести результат"
          className="add-to-board"
          disabled={disabled || busy}
          draggable={!disabled && !busy}
          title={
            disabled
              ? "Дождитесь завершения серии, чтобы закрепить снимок"
              : "Перенести результат в открытую вкладку"
          }
          onDragStart={(event) => {
            if (disabled || busy) {
              event.preventDefault();
              return;
            }
            event.dataTransfer.setData(
              "application/x-miracle-result",
              JSON.stringify(result),
            );
            event.dataTransfer.effectAllowed = "copy";
          }}
        >
          <ArrowSquareOut size={17} />
        </IconButton>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="dropdown-menu result-destinations"
          align="end"
          sideOffset={6}
          collisionPadding={8}
        >
          {!targets.length && (
            <Menu.Label>
              Откройте доску, презентацию или Markdown-файл
            </Menu.Label>
          )}
          {targets.map((target) => {
            const Icon =
              target.kind === "board"
                ? SquaresFour
                : target.kind === "presentation"
                  ? Presentation
                  : MarkdownLogo;
            return (
              <Menu.Item
                key={target.kind + ":" + target.id}
                disabled={target.disabled}
                onSelect={() => void transfer(target)}
                title={target.path ?? target.name}
              >
                <Icon size={16} aria-hidden="true" />
                <span>{target.path ?? target.name}</span>
              </Menu.Item>
            );
          })}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
