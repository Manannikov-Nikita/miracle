import type { ReactElement } from "react";
import * as ContextMenu from "@radix-ui/react-context-menu";
import {
  FilePlus,
  Columns,
  FolderPlus,
  ArrowRight,
  PencilSimple,
  Trash,
  Copy,
  CopySimple,
  ClipboardText,
  Scissors,
  Path,
  Tabs,
  FolderOpen,
} from "@phosphor-icons/react";
import type { ProjectTreeEntry } from "../../shared/project-files";
import type { AgentEntityWork } from "../../shared/agent-work";
import { AgentFileLock, workTitle } from "../agents/AgentWorkIndicator";

export type ProjectFileAction = "rename" | "move" | "delete";
export type ProjectMenuAction =
  | ProjectFileAction
  | "new-file"
  | "new-directory"
  | "open-beside"
  | "open-tab"
  | "copy"
  | "cut"
  | "paste"
  | "copy-path"
  | "duplicate"
  | "reveal";

export default function ProjectFileContextMenu({
  children,
  entry,
  count,
  busy,
  work,
  canMove,
  canDelete,
  canCreate,
  canOpenBeside,
  canCopy,
  canPaste,
  search,
  onAction,
  onCloseAutoFocus,
}: {
  children: ReactElement;
  entry: ProjectTreeEntry | null;
  count: number;
  busy: boolean;
  work?: AgentEntityWork;
  canMove: boolean;
  canDelete: boolean;
  canCreate: boolean;
  canOpenBeside: boolean;
  canCopy: boolean;
  canPaste?: boolean;
  search: boolean;
  onAction: (action: ProjectMenuAction) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const locked = !!work;
  const multiple = count > 1;
  const folder = !entry || entry.kind === "directory";
  const mac = /Mac/.test(navigator.platform);
  const mod = mac ? "⌘" : "Ctrl+";
  function item(
    action: ProjectMenuAction,
    Icon: typeof Copy,
    text: string,
    key?: string,
    disabled = false,
  ) {
    return (
      <ContextMenu.Item
        className={action === "delete" ? "project-menu-delete" : undefined}
        disabled={disabled || busy}
        onSelect={() => onAction(action)}
      >
        <Icon size={16} />
        {text}
        {key && <span className="project-menu-shortcut">{key}</span>}
      </ContextMenu.Item>
    );
  }
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          className="dropdown-menu project-context-menu"
          collisionPadding={8}
          aria-label="Действия с файлами"
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <ContextMenu.Label className="project-menu-label">
            {multiple
              ? `Выбрано объектов: ${count}`
              : entry?.name || "Корень проекта"}
          </ContextMenu.Label>
          {!multiple && !folder && (
            <>
              {item(
                "open-tab",
                Tabs,
                "Открыть в новой вкладке",
                mac ? "⌥↵" : "Alt+↵",
              )}
              {canOpenBeside &&
                item("open-beside", Columns, "Открыть в соседней колонке")}
              {search && item("reveal", FolderOpen, "Показать в папке")}
              <ContextMenu.Separator className="project-menu-separator" />
            </>
          )}
          {!multiple && folder && canCreate && (
            <>
              {item("new-file", FilePlus, "Новый файл")}
              {item("new-directory", FolderPlus, "Новая папка")}
              {entry && (
                <ContextMenu.Separator className="project-menu-separator" />
              )}
            </>
          )}
          {entry &&
            canMove &&
            item("cut", Scissors, "Вырезать", mod + "X", locked)}
          {entry &&
            canCopy &&
            item("copy", Copy, "Копировать", mod + "C", locked)}
          {!multiple &&
            canPaste !== undefined &&
            item("paste", ClipboardText, "Вставить", mod + "V", !canPaste)}
          {entry && (
            <>
              {canCopy &&
                item("duplicate", CopySimple, "Дублировать", mod + "D", locked)}
              {item(
                "copy-path",
                Path,
                multiple ? "Копировать пути" : "Копировать путь",
                mod + (mac ? "⇧C" : "Shift+C"),
              )}
              {canMove && (
                <>
                  <ContextMenu.Separator className="project-menu-separator" />
                  {!multiple &&
                    item("rename", PencilSimple, "Переименовать", "F2", locked)}
                  {item("move", ArrowRight, "Переместить…", undefined, locked)}
                </>
              )}
              {canDelete && (
                <>
                  <ContextMenu.Separator className="project-menu-separator" />
                  {item(
                    "delete",
                    Trash,
                    "Удалить…",
                    mac ? "⌘⌫" : "Del",
                    locked,
                  )}
                </>
              )}
            </>
          )}
          {work && (
            <ContextMenu.Label className="project-menu-hint" title={workTitle(work)}>
              <AgentFileLock work={work} />
              <span>{work.chatTitle?.trim() || "Агент работает"}</span>
            </ContextMenu.Label>
          )}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
