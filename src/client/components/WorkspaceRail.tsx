import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import type { ReactNode } from "react";
import {
  ArrowsLeftRight,
  SquaresFour,
  Layout,
  ChatCircle,
  Check,
  ClockCounterClockwise,
  Database,
  FolderSimple,
  GearSix,
  MagnifyingGlass,
  PlugsConnected,
  Question,
  Robot,
} from "@phosphor-icons/react";
import type { ExplorerKind } from "./Explorer";
import { Brand, IconButton } from "./UI";
import { PANES_BY_MODE, type PaneMode } from "../workspace-panes";
export type RailSection = ExplorerKind | "agents";

export default function WorkspaceRail({
  mode,
  viewMode,
  explorer,
  connectionCount,
  gitControl,
  onSelectMode,
  onGrid,
  onToggleExplorer,
  onResetLayout,
  onSwapColumns,
  onOpenChat,
  onConnections,
  onHelp,
  onSettings,
  onSearch,
}: {
  mode: PaneMode;
  viewMode?: PaneMode | "";
  explorer: RailSection | null;
  connectionCount: number;
  gitControl?: ReactNode;
  onSelectMode: (mode: PaneMode) => void;
  onGrid?: (count: 3 | 4) => void;
  onToggleExplorer: (kind: RailSection) => void;
  onResetLayout: () => void;
  onSwapColumns?: () => void;
  onOpenChat?: () => void;
  onConnections: () => void;
  onHelp: () => void;
  onSettings: () => void;
  onSearch?: () => void;
}) {
  return (
    <nav className="activity-bar" aria-label="Рабочая область">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <IconButton className="activity-brand" label="Вид и раскладка">
            <Brand />
          </IconButton>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            className="dropdown-menu workspace-menu"
            side="right"
            align="start"
            sideOffset={8}
            collisionPadding={8}
          >
            <DropdownMenu.Label className="workspace-menu-heading">
              <Brand />
              <span>Рабочая область</span>
            </DropdownMenu.Label>
            <DropdownMenu.Separator />
            <DropdownMenu.RadioGroup
              value={viewMode ?? mode}
              onValueChange={(value) => onSelectMode(value as PaneMode)}
              aria-label="Вид рабочей области"
            >
              {(
                [
                  ["split", "Редактор и доска"],
                  ["editors", "Два редактора"],
                  ["sql-presentation", "Редактор и презентация"],
                  ["board-presentation", "Доска и презентация"],
                  ["sql", "Только редактор"],
                  ["board", "Только доска"],
                  ["presentation", "Только презентация"],
                  ["none", "Скрыть все панели"],
                ] as const
              ).map(([value, label]) => (
                <DropdownMenu.RadioItem
                  key={value}
                  value={value}
                  className="workspace-menu-radio"
                >
                  {label}
                  <DropdownMenu.ItemIndicator className="workspace-menu-item-indicator">
                    <Check size={14} />
                  </DropdownMenu.ItemIndicator>
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            {onGrid && (
              <>
                <DropdownMenu.Separator />
                <DropdownMenu.Item onSelect={() => onGrid(3)}>
                  <Layout size={16} /> Три окна
                </DropdownMenu.Item>
                <DropdownMenu.Item onSelect={() => onGrid(4)}>
                  <SquaresFour size={16} /> Четыре окна
                </DropdownMenu.Item>
              </>
            )}
            <DropdownMenu.Separator />
            {onSwapColumns && (
              <DropdownMenu.Item
                disabled={mode !== "grid" && PANES_BY_MODE[mode].length < 2}
                onSelect={onSwapColumns}
              >
                <ArrowsLeftRight size={16} />
                Поменять колонки местами
              </DropdownMenu.Item>
            )}
            {onOpenChat && (
              <DropdownMenu.Item
                onSelect={onOpenChat}
              >
                <ChatCircle size={16} />
                Открыть чат в колонке
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item
              onSelect={() => onToggleExplorer(explorer || "sources")}
            >
              {explorer ? "Скрыть обозреватель" : "Показать обозреватель"}
            </DropdownMenu.Item>
            <DropdownMenu.Item onSelect={onResetLayout}>
              Восстановить раскладку
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>

      {onSearch && (
        <IconButton
          label="Поиск по проекту"
          data-shortcut="Mod+K"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={onSearch}
        >
          <MagnifyingGlass size={21} />
        </IconButton>
      )}

      <div className="activity-group" role="group" aria-label="Обозреватель">
        {(
          [
            {
              kind: "sources",
              icon: <Database size={21} />,
              label: "Источники данных",
            },
            {
              kind: "queries",
              icon: <FolderSimple size={21} />,
              label: "Проводник проекта",
            },
            {
              kind: "history",
              icon: <ClockCounterClockwise size={21} />,
              label: "История запросов",
            },
            {
              kind: "agents",
              icon: <Robot size={21} />,
              label: "История чатов",
            },
          ] as const
        ).map((item) => (
          <IconButton
            key={item.kind}
            label={item.label}
            className={explorer === item.kind ? "active" : ""}
            aria-pressed={explorer === item.kind}
            onClick={() => onToggleExplorer(item.kind)}
          >
            {item.icon}
          </IconButton>
        ))}
        {gitControl}
      </div>

      <div className="activity-spacer" />

      <div
        className="activity-group"
        role="group"
        aria-label="Управление рабочей областью"
      >
        <IconButton
          label="Подключения"
          title={`Подключения · ${connectionCount}`}
          onClick={onConnections}
        >
          <PlugsConnected size={20} />
        </IconButton>
        <IconButton label="Настройки" onClick={onSettings}>
          <GearSix size={20} />
        </IconButton>
        <IconButton label="Сочетания клавиш" onClick={onHelp}>
          <Question size={20} />
        </IconButton>
      </div>
    </nav>
  );
}
