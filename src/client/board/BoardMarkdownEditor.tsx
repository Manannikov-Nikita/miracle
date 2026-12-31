import { useMemo, useState } from "react";
import { keymap, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import {
  CaretDown, Check, Code, LinkSimple, ListBullets, ListChecks, ListNumbers,
  Quotes, TextB, TextHOne, TextHThree, TextHTwo, TextItalic,
  TextStrikethrough, TextT,
} from "@phosphor-icons/react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { NodeToolbar, Position, useStore } from "@xyflow/react";
import MarkdownEditor, { type MarkdownEditorProps } from "./MarkdownEditor";
import {
  activeMarkdownFormats,
  applyMarkdownFormat,
  type MarkdownFormat,
} from "./markdown-format";

const paragraphs = [
  ["paragraph", "Обычный текст", TextT],
  ["h1", "Заголовок 1", TextHOne],
  ["h2", "Заголовок 2", TextHTwo],
  ["h3", "Заголовок 3", TextHThree],
] as const;
const formats = [
  ["bold", "Жирный", TextB, "Mod+B"],
  ["italic", "Курсив", TextItalic, "Mod+I"],
  ["strike", "Зачёркнутый", TextStrikethrough, "Mod+Shift+X"],
  ["code", "Код", Code],
  ["link", "Ссылка", LinkSimple],
  ["bullet", "Маркированный список", ListBullets],
  ["number", "Нумерованный список", ListNumbers],
  ["task", "Список задач", ListChecks],
  ["quote", "Цитата", Quotes],
] as const;

function shortcut(key: string, format: MarkdownFormat) {
  return {
    key,
    run(view: EditorView) {
      if (view.state.readOnly) return false;
      applyMarkdownFormat(view, format);
      return true;
    },
  };
}

function MarkdownToolbar({ id, view }: { id: string; view: EditorView }) {
  const state = view.state;
  const active = useMemo(() => activeMarkdownFormats(state), [state]);
  const [, label, Heading] = paragraphs.find(([kind]) => active.has(kind)) ?? paragraphs[0];
  const below = useStore((state) => {
    const node = state.nodeLookup.get(id);
    return !!node && node.internals.positionAbsolute.y * state.transform[2] + state.transform[1] < 58;
  });
  // NodeToolbar centers on the card. Clamp by the actual width of the toolbar,
  // including when the canvas occupies only one pane of the workspace.
  const translate = useStore((state) => {
    const node = state.nodeLookup.get(id);
    if (!node) return;
    const [x, , zoom] = state.transform;
    const width = node.measured.width ?? node.width ?? 0;
    const center = x + (node.internals.positionAbsolute.x + width / 2) * zoom;
    return `clamp(50% - ${center - 12}px, 0px, ${state.width - center - 12}px - 50%)`;
  });
  return (
    <NodeToolbar
      position={below ? Position.Bottom : Position.Top}
      style={{ translate }}
      offset={12}
      className="board-markdown-tools nodrag nopan nowheel nokey"
      role="toolbar"
      aria-label="Форматирование Markdown"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <Menu.Root modal={false}>
        <Menu.Trigger asChild>
          <button type="button" aria-label="Стиль абзаца" title={label}>
            <Heading size={18} aria-hidden="true" />
            <CaretDown size={11} aria-hidden="true" />
          </button>
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            className="dropdown-menu board-markdown-heading-menu nokey"
            sideOffset={8}
            align="start"
            collisionPadding={8}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            {paragraphs.map(([kind, name, Icon]) => (
              <Menu.Item
                key={kind}
                onSelect={() => applyMarkdownFormat(view, kind)}
              >
                <Icon size={17} aria-hidden="true" />
                {name}
                {active.has(kind) && <Check size={14} aria-hidden="true" />}
              </Menu.Item>
            ))}
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
      {formats.map(([kind, name, Icon, keys]) => (
        <button
          key={kind}
          type="button"
          data-shortcut={keys}
          aria-label={name}
          aria-pressed={active.has(kind)}
          className={kind === "link" ? "board-markdown-last-inline" : undefined}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => applyMarkdownFormat(view, kind)}
        >
          <Icon size={17} aria-hidden="true" />
        </button>
      ))}
    </NodeToolbar>
  );
}

export default function BoardMarkdownEditor({
  id,
  selected,
  ...props
}: MarkdownEditorProps & { id: string; selected: boolean }) {
  // Keep the editor and its undo history alive when selection moves between cards.
  const [editor, setEditor] = useState<{ view: EditorView }>();
  const extensions = useMemo(() => [
    keymap.of([
      shortcut("Mod-b", "bold"),
      shortcut("Mod-i", "italic"),
      shortcut("Mod-Shift-x", "strike"),
    ]),
    ViewPlugin.define((view) => {
      setEditor({ view });
      return {
        update(update: ViewUpdate) {
          if (update.selectionSet || update.docChanged) setEditor({ view });
        },
        destroy() {
          setEditor(undefined);
        },
      };
    }),
  ], []);
  return (
    <>
      <MarkdownEditor {...props} extensions={extensions} />
      {selected && !props.readOnly && editor && (
        <MarkdownToolbar id={id} view={editor.view} />
      )}
    </>
  );
}
