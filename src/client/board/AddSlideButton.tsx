import { useEffect, useRef, useState } from "react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { EyeSlash, MagnifyingGlass, Plus, Rectangle } from "@phosphor-icons/react";
import type { BoardDocument, BoardSummary } from "../../shared/types";
import { Select } from "../components/Select";
import { readPresentationTemplate } from "./create-canvas-document";

type Insert = (template: BoardDocument, slideId: string) => void;

function TemplateSlides({ id, onInsert }: { id: string; onInsert: Insert }) {
  const [document, setDocument] = useState<BoardDocument>();
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const results = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void readPresentationTemplate(id, signal)
      .then(board => {
        if (!signal.aborted) setDocument(board.document);
      })
      .catch((failure: Error) => {
        if (!signal.aborted) setError(failure.message);
      });
    return () => controller.abort();
  }, [id]);

  const term = query.trim().toLocaleLowerCase();
  const matches = document?.slides
    ?.map((slide, index) => ({ slide, number: index + 1 }))
    .filter(({ slide }) => slide.title.toLocaleLowerCase().includes(term));

  return (
    <>
      <label className="slide-picker-search search-field">
        <MagnifyingGlass size={14} aria-hidden="true" />
        <input
          placeholder="Поиск по названию слайда"
          aria-label="Поиск по названию слайда"
          value={query}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape" || event.key === "Tab") return;
            event.stopPropagation();
            if (event.nativeEvent.isComposing) return;
            const first = results.current?.querySelector<HTMLElement>('[role="menuitem"]');
            if (event.key === "ArrowDown") first?.focus();
            if (event.key === "ArrowUp") {
              const menu = event.currentTarget.closest('[role="menu"]');
              menu?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
            }
            if (event.key === "Enter" && term) first?.click();
          }}
        />
      </label>
      <div role="group" aria-label="Слайды шаблона" className="slide-picker-results" ref={results}>
        {error ? <p role="alert">{error}</p>
          : !matches ? <p role="status">Загрузка слайдов…</p>
          : !matches.length ? <p role="status">Слайды не найдены</p>
          : matches.map(({ slide, number }) => (
            <Menu.Item
              key={slide.id}
              textValue={slide.title}
              title={slide.title}
              onSelect={() => onInsert(document!, slide.id)}
            >
              <small>{number}</small>
              <div>{slide.title}</div>
              {slide.skipped && <EyeSlash size={14} aria-label="Пропущен при показе" />}
            </Menu.Item>
          ))}
      </div>
    </>
  );
}

export default function AddSlideButton({
  disabled, onAdd, templates = [], onInsert, onOpenChange,
}: {
  disabled: boolean;
  onAdd(): void;
  templates?: BoardSummary[];
  onInsert?: Insert;
  onOpenChange?(open: boolean): void;
}) {
  const [chosen, setChosen] = useState("");
  const template = templates.find(item => item.id === chosen) ?? templates[0];
  const button = (
    <button
      className="presentation-slide-add"
      type="button"
      aria-label="Добавить слайд"
      data-shortcut="Mod+M"
      disabled={disabled}
      onClick={template && onInsert ? undefined : () => onAdd()}
    >
      <Plus size={18} aria-hidden="true" />
    </button>
  );
  if (!template || !onInsert || disabled) return button;
  return (
    <Menu.Root onOpenChange={onOpenChange}>
      <Menu.Trigger asChild>{button}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="dropdown-menu slide-picker"
          aria-label="Добавить слайд"
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          onFocus={event => {
            if (event.target !== event.currentTarget) return;
            event.preventDefault();
            event.currentTarget.querySelector("input")?.focus({ preventScroll: true });
          }}
          onKeyDown={event => event.stopPropagation()}
        >
          <Menu.Item onSelect={() => onAdd()}>
            <Rectangle size={16} aria-hidden="true" /> Пустой слайд
          </Menu.Item>
          <Menu.Separator />
          <div role="presentation" className="slide-picker-template">
            Из шаблона
            {templates.length === 1 ? (
              <strong title={template.name}>{template.name}</strong>
            ) : (
              <Select
                aria-label="Шаблон"
                value={template.id}
                onValueChange={setChosen}
                options={templates.map(item => ({ value: item.id, label: item.name }))}
              />
            )}
          </div>
          <TemplateSlides key={template.id} id={template.id} onInsert={onInsert} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
