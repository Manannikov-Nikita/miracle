import { DeleteUndo, type PendingDelete } from "./DeleteUndo";
import { useEffect, useRef, useState, type ReactElement } from "react";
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
import { formatShortcut, isMacPlatform } from "../shortcuts";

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
  pendingDelete,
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
  pendingDelete?: PendingDelete;
  canCreate: boolean;
  canOpenBeside: boolean;
  canCopy: boolean;
  canPaste?: boolean;
  search: boolean;
  onAction: (action: ProjectMenuAction) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const [open, setOpen] = useState(false);
  const deleting = useRef(false);
  useEffect(() => {
    if (deleting.current && !pendingDelete) setOpen(false);
    deleting.current = !!pendingDelete && open;
  }, [open, pendingDelete]);
  const locked = !!work;
  const multiple = count > 1;
  const folder = !entry || entry.kind === "directory";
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
        disabled={action === "delete" && pendingDelete ? false : disabled || busy}
        onSelect={event => {
          if (action === "delete") {
            event.preventDefault();
            if (pendingDelete) return pendingDelete.cancel();
          }
          onAction(action);
        }}
      >
        {action === "delete" && pendingDelete ? <DeleteUndo task={pendingDelete} /> : <>
          <Icon size={16} />
          {text}
          {key && <span className="project-menu-shortcut">{formatShortcut(key)}</span>}
        </>}
      </ContextMenu.Item>
    );
  }
  return (
    <ContextMenu.Root open={open} onOpenChange={setOpen} modal={false}>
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
                "Alt+Enter",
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
            item("cut", Scissors, "Вырезать", "Mod+X", locked)}
          {entry &&
            canCopy &&
            item("copy", Copy, "Копировать", "Mod+C", locked)}
          {!multiple &&
            canPaste !== undefined &&
            item("paste", ClipboardText, "Вставить", "Mod+V", !canPaste)}
          {entry && (
            <>
              {canCopy &&
                item("duplicate", CopySimple, "Дублировать", "Mod+D", locked)}
              {item(
                "copy-path",
                Path,
                multiple ? "Копировать пути" : "Копировать путь",
                "Mod+Shift+C",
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
                    "Удалить",
                    isMacPlatform() ? "Mod+Backspace" : "Delete",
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
