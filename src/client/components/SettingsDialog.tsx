import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Palette,
  Plus,
  Trash,
} from "@phosphor-icons/react";
import { ErrorBox, IconButton, Modal, Spinner } from "./UI";
import { Select } from "./Select";
import ChartPaletteSettings from "../colors/ChartPaletteSettings";
import ColorPicker from "../colors/ColorPicker";
import { ColorEditContext, useColorDraft, useLocalColorHistory } from "../colors/color-edit";
import ProjectFolderSettings from "./ProjectFolderSettings";
import StorageSettings from "./StorageSettings";
import ResourceSettings from "./ResourceSettings";
import DateAliasSetting from "./DateAliasSetting";
import SqlFormatSettings from "./SqlFormatSettings";
import AppearanceSettings from "./AppearanceSettings";
import FontSettings from "./FontSettings";
import AutosaveSettings from "./AutosaveSettings";
import { PresentationGridForm } from "../board/PresentationGrid";
import type { PresentationGrid } from "../../shared/types";
import {
  loadDefaultPresentationGrid,
  saveDefaultPresentationGrid,
} from "../presentation-grid-preferences";
import {
  MAX_SAVED_COLORS,
  useSavedColors,
  type SavedColor,
} from "../colors/saved-colors";
import {
  saveSqlCommentStyle,
  saveSqlRelationColors,
  useSqlCommentStyle,
  useSqlRelationColors,
} from "../sql-editor-preferences";
import { version } from "../../../package.json";
import "./settings-layout.css";
import "../colors/color-settings.css";

const sections = [
  { id: "appearance", label: "Оформление" },
  { id: "fonts", label: "Шрифты" },
  { id: "colors", label: "Палитра" },
  { id: "sql", label: "SQL-редактор" },
  { id: "sql-format", label: "Форматирование SQL" },
  { id: "project", label: "Проект" },
  { id: "storage", label: "Хранилище" },
  { id: "resources", label: "Ресурсы" },
  { id: "autosave", label: "Автосохранение" },
  { id: "presentation", label: "Презентации" },
] as const;

type PaletteActions = ReturnType<typeof useSavedColors>;
type SavedColorValue = Pick<SavedColor, "id" | "color">;

function DefaultPresentationGridSettings() {
  const [grid, setGrid] = useState<PresentationGrid>();
  const [loadError, setLoadError] = useState<unknown>();
  const [retry, setRetry] = useState(0);
  const [saveError, setSaveError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const mounted = useRef(false);
  const pending = useRef(false);
  useEffect(() => {
    let active = true;
    mounted.current = true;
    void loadDefaultPresentationGrid().then(
      (value) => { if (active) setGrid(value); },
      (error: unknown) => { if (active) setLoadError(error); },
    );
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [retry]);
  function clearSaveStatus() {
    setSaved(false);
    setSaveError(undefined);
  }
  async function save(next: PresentationGrid) {
    if (pending.current) return;
    pending.current = true;
    clearSaveStatus();
    setSaving(true);
    try {
      const value = await saveDefaultPresentationGrid(next);
      if (mounted.current) {
        setGrid(value);
        setSaved(true);
      }
    } catch (error) {
      if (mounted.current) setSaveError(error);
    } finally {
      pending.current = false;
      if (mounted.current) setSaving(false);
    }
  }
  return (
    <div className="presentation-grid-preferences">
      <h3>Сетка новых слайдов</h3>
      <p className="color-settings-note">
        Применяется к новым слайдам в этой рабочей области. Размеры задаются в пикселях слайда.
      </p>
      {grid ? (
        <PresentationGridForm
          key={JSON.stringify(grid)}
          grid={grid}
          disabled={saving}
          onChange={save}
          onDraftChange={clearSaveStatus}
        />
      ) : loadError !== undefined ? (
        <ErrorBox title="Не удалось загрузить параметры сетки." error={loadError} actions={
          <button type="button" className="button small" onClick={() => {
            setLoadError(undefined);
            setRetry((previous) => previous + 1);
          }}>Повторить</button>
        } />
      ) : (
        <p className="presentation-grid-preferences-status" role="status"><Spinner /> Загружаем настройки…</p>
      )}
      {saving && <p role="status">Сохраняем настройки…</p>}
      {saved && <p role="status">Настройки сетки сохранены.</p>}
      {saveError !== undefined && (
        <ErrorBox title="Не удалось сохранить параметры сетки." error={saveError} />
      )}
    </div>
  );
}

function SavedColorRow({
  entry,
  index,
  count,
  record,
  update,
  remove,
  move,
}: {
  entry: SavedColor;
  index: number;
  count: number;
  record: (before: SavedColorValue, after: SavedColorValue) => void;
} & Pick<PaletteActions, "update" | "remove" | "move">) {
  const [name, setName] = useState(entry.name);
  const nameDirty = useRef(false);
  useEffect(() => {
    if (!nameDirty.current) setName(entry.name);
  }, [entry.name]);

  function editName(value: string) {
    nameDirty.current = true;
    setName(value);
  }

  function saveName() {
    if (name.trim() === entry.name) {
      nameDirty.current = false;
      setName(entry.name);
    } else if (update(entry.id, { name })) {
      nameDirty.current = false;
      setName(name.trim() || entry.color);
    }
  }

  return (
    <li className="saved-color-row">
      <ColorPicker
        value={entry.color}
        paletteEditor={{
          name: { value: name, change: editName, save: saveName },
        }}
        onChange={(color) => {
          const { id } = entry;
          if (!update(id, { color }, entry.color)) return false;
          record({ id, color: entry.color }, { id, color: color.toUpperCase() });
          return true;
        }}
        label={`Изменить цвет · ${entry.name}`}
        compact
      />
      <div className="saved-color-fields">
        <input
          aria-label={`Название цвета · ${entry.name}`}
          value={name}
          maxLength={80}
          spellCheck={false}
          onChange={(event) => editName(event.target.value)}
          onBlur={saveName}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              saveName();
            }
          }}
        />
        <code>{entry.color}</code>
      </div>
      <div className="saved-color-actions">
        <IconButton
          label={`Переместить выше · ${entry.name}`}
          disabled={index === 0}
          onClick={() => move(entry.id, -1)}
        >
          <ArrowUp size={15} />
        </IconButton>
        <IconButton
          label={`Переместить ниже · ${entry.name}`}
          disabled={index === count - 1}
          onClick={() => move(entry.id, 1)}
        >
          <ArrowDown size={15} />
        </IconButton>
        <IconButton
          label={`Удалить цвет · ${entry.name}`}
          onClick={() => remove(entry.id)}
        >
          <Trash size={15} />
        </IconButton>
      </div>
    </li>
  );
}

type SettingsDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

export default function SettingsDialog(props: SettingsDialogProps) {
  const colorEdit = useRef<object | null>(null);
  return (
    <ColorEditContext.Provider value={colorEdit}>
      <SettingsContent {...props} />
    </ColorEditContext.Provider>
  );
}

function SettingsContent({ open, onOpenChange }: SettingsDialogProps) {
  const palette = useSavedColors();
  const [newColor, setNewColor] = useState("#83F3C0");
  const [newName, setNewName] = useState("");
  const id = useId();
  const [section, setSection] =
    useState<(typeof sections)[number]["id"]>("colors");
  const colorsOpen = open && section === "colors";
  const draftHistory = useColorDraft(newColor, setNewColor, colorsOpen);
  const savedHistory = useLocalColorHistory<SavedColorValue>(
    colorsOpen,
    (value, expected) => palette.update(value.id, { color: value.color }, expected.color),
  );
  const relationColors = useSqlRelationColors();
  const commentStyle = useSqlCommentStyle();
  const [saveFailed, setSaveFailed] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open && !wasOpen.current)
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    wasOpen.current = open;
  }, [open]);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Настройки"
      description={`Miracle ${version}`}
      className="settings-layout color-settings"
      onCloseAutoFocus={(event) => {
        if (opener.current?.isConnected) {
          event.preventDefault();
          opener.current.focus();
        }
      }}
    >
      <div
        className="settings-tabs"
        role="tablist"
        aria-orientation="vertical"
        aria-label="Разделы настроек"
      >
        {sections.map((tab, index) => (
          <button
            key={tab.id}
            type="button"
            id={`${id}-tab-${tab.id}`}
            role="tab"
            aria-controls={`${id}-panel-${tab.id}`}
            aria-selected={section === tab.id}
            tabIndex={section === tab.id ? 0 : -1}
            onClick={() => setSection(tab.id)}
            onKeyDown={(event) => {
              const next = {
                ArrowDown: (index + 1) % sections.length,
                ArrowUp: (index + sections.length - 1) % sections.length,
                ArrowRight: (index + 1) % sections.length,
                ArrowLeft: (index + sections.length - 1) % sections.length,
                Home: 0,
                End: sections.length - 1,
              }[event.key];
              if (
                next === undefined ||
                event.altKey ||
                event.metaKey ||
                event.ctrlKey
              )
                return;
              event.preventDefault();
              const nextId = sections[next].id;
              setSection(nextId);
              document.getElementById(`${id}-tab-${nextId}`)?.focus();
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-appearance`}
        aria-labelledby={`${id}-tab-appearance`}
        hidden={section !== "appearance"}
      >
        {open && section === "appearance" && <AppearanceSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-fonts`}
        aria-labelledby={`${id}-tab-fonts`}
        hidden={section !== "fonts"}
      >
        {open && section === "fonts" && <FontSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-project`}
        aria-labelledby={`${id}-tab-project`}
        hidden={section !== "project"}
      >
        {open && section === "project" && <ProjectFolderSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-storage`}
        aria-labelledby={`${id}-tab-storage`}
        hidden={section !== "storage"}
      >
        {open && section === "storage" && <StorageSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-resources`}
        aria-labelledby={`${id}-tab-resources`}
        hidden={section !== "resources"}
      >
        {open && section === "resources" && <ResourceSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-colors`}
        aria-labelledby={`${id}-tab-colors`}
        hidden={section !== "colors"}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {open && section === "colors" && <ChartPaletteSettings />}
        <div className="color-settings-heading">
          <div>
            <h3>Сохранённые цвета</h3>
            <p>Цвета сохраняются для этого адреса Miracle в браузере.</p>
          </div>
          <span
            className="color-settings-count"
            aria-label={`Сохранено цветов: ${palette.colors.length} из ${MAX_SAVED_COLORS}`}
          >
            {palette.colors.length} / {MAX_SAVED_COLORS}
          </span>
        </div>

        {palette.error && (
          <p className="color-settings-error" role="alert">
            {palette.error}
          </p>
        )}

        <form
          className="color-settings-add"
          onKeyDownCapture={draftHistory.onKeyDownCapture}
          onSubmit={(event) => {
            event.preventDefault();
            if (palette.add(newColor, newName)) setNewName("");
          }}
        >
          <ColorPicker
            value={newColor}
            paletteEditor={{ name: { value: newName, change: setNewName } }}
            onChange={(color) => draftHistory.onChange(color.toUpperCase())}
            label="Новый цвет"
            compact
          />
          <div className="saved-color-fields">
            <input
              aria-label="Название нового цвета"
              placeholder="Название цвета"
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              maxLength={80}
            />
            <code>{newColor}</code>
          </div>
          <button
            type="submit"
            className="button small color-settings-add-button"
            disabled={palette.colors.length >= MAX_SAVED_COLORS}
          >
            <Plus size={15} aria-hidden="true" />
            Добавить цвет
          </button>
        </form>

        {palette.colors.length === 0 ? (
          <div className="color-settings-empty">
            <Palette size={26} aria-hidden="true" />
            <strong>Добавьте первый цвет</strong>
            <p>
              Выберите оттенок выше или нажмите «+» в любом колор-пикере. Цвет
              появится во всей вашей палитре.
            </p>
          </div>
        ) : (
          <ul
            className="saved-color-list"
            aria-label="Палитра"
            onKeyDownCapture={savedHistory.onKeyDownCapture}
          >
            {palette.colors.map((entry, index) => (
              <SavedColorRow
                key={entry.id}
                entry={entry}
                index={index}
                count={palette.colors.length}
                update={palette.update}
                record={savedHistory.record}
                remove={palette.remove}
                move={palette.move}
              />
            ))}
          </ul>
        )}
        <p className="color-settings-note">
          Изменения сохраняются сразу. Редактирование образца не меняет цвета
          уже оформленных объектов.
        </p>
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-sql`}
        aria-labelledby={`${id}-tab-sql`}
        hidden={section !== "sql"}
      >
        {open && section === "sql" && <DateAliasSetting />}
        <div className="sql-comment-setting">
          <label htmlFor={`${id}-sql-comment`}>Комментарий по умолчанию</label>
          <Select
            id={`${id}-sql-comment`}
            value={commentStyle}
            options={[
              { value: "block", label: "Многострочный  /* … */" },
              { value: "line", label: "Построчный  --" },
            ]}
            onValueChange={(value) =>
              setSaveFailed(!saveSqlCommentStyle(value === "line" ? "line" : "block"))
            }
          />
          <p className="color-settings-note">
            <kbd>⌘?</kbd> или <kbd>Ctrl+/</kbd> — добавить или снять комментарий.{" "}
            <kbd>⌥⌘/</kbd> или <kbd>Ctrl+Alt+/</kbd> — другой тип.
          </p>
        </div>
        <div className="sql-relation-color-setting">
          <label htmlFor={`${id}-relation-colors`}>
            Цвета таблиц и алиасов
          </label>
          <input
            id={`${id}-relation-colors`}
            aria-describedby={`${id}-relation-colors-description`}
            type="checkbox"
            checked={relationColors}
            onChange={(event) =>
              setSaveFailed(!saveSqlRelationColors(event.target.checked))
            }
          />
          <p
            className="color-settings-note"
            id={`${id}-relation-colors-description`}
          >
            Таблица и её алиас выделяются одним цветом из отдельной палитры SQL.
          </p>
        </div>
        {saveFailed && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить настройку. Разрешите хранение данных в браузере
            и повторите попытку.
          </p>
        )}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-sql-format`}
        aria-labelledby={`${id}-tab-sql-format`}
        hidden={section !== "sql-format"}
      >
        {open && section === "sql-format" && <SqlFormatSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-autosave`}
        aria-labelledby={`${id}-tab-autosave`}
        hidden={section !== "autosave"}
      >
        {open && section === "autosave" && <AutosaveSettings />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-presentation`}
        aria-labelledby={`${id}-tab-presentation`}
        hidden={section !== "presentation"}
      >
        {open && section === "presentation" && <DefaultPresentationGridSettings />}
      </section>
    </Modal>
  );
}
