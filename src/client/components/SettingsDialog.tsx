import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowDown,
  ArrowUp,
  MagnifyingGlass,
  X,
  Palette,
  Plus,
  Trash,
} from "@phosphor-icons/react";
import { ErrorBox, IconButton, Modal, Spinner } from "./UI";
import { formatShortcut } from "../shortcuts";
import { Select } from "./Select";
import { useSavedPalettes } from "../colors/saved-palettes";
import { sqlEditorItems } from "./settings-items";
import { searchSettings, type SettingsSection, type SettingsFilter } from "./settings-search";
import ChartPaletteSettings from "../colors/ChartPaletteSettings";
import ColorPicker from "../colors/ColorPicker";
import { ColorEditContext, useColorDraft, useLocalColorHistory } from "../colors/color-edit";
import ProjectFolderSettings from "./ProjectFolderSettings";
import StorageSettings from "./StorageSettings";
import ResourceSettings from "./ResourceSettings";
import DateAliasSetting from "./DateAliasSetting";
import SqlFormatSettings from "./SqlFormatSettings";
import SharedSettingsPanel, { ProjectPalettes, ProjectSettingsNotice } from "./SharedSettingsPanel";
import { useProjectSettings } from "../project-settings";
import AppearanceSettings from "./AppearanceSettings";
import FontSettings from "./FontSettings";
import AutosaveSettings from "./AutosaveSettings";
import { PresentationGridForm } from "../board/PresentationGrid";
import type { PresentationGrid } from "../../shared/types";
import {
  loadDefaultPresentationGrid,
  saveDefaultPresentationGrid,
} from "../presentation-grid-preferences";
import { MAX_SAVED_COLORS, useSavedColors, type SavedColor } from "../colors/saved-colors";
import {
  saveSqlCommentStyle,
  saveSqlRelationColors,
  useSqlCommentStyle,
  useSqlRelationColors,
} from "../sql-editor-preferences";
import { version } from "../../../package.json";
import "./settings-layout.css";
import "../colors/color-settings.css";

type PaletteActions = ReturnType<typeof useSavedColors>;
type SavedColorValue = Pick<SavedColor, "id" | "color">;

function DefaultPresentationGridSettings({ matches }: { matches?: SettingsFilter }) {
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
      (value) => {
        if (active) setGrid(value);
      },
      (error: unknown) => {
        if (active) setLoadError(error);
      },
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
          matches={matches}
          disabled={saving}
          onChange={save}
          onDraftChange={clearSaveStatus}
        />
      ) : loadError !== undefined ? (
        <ErrorBox
          title="Не удалось загрузить параметры сетки."
          error={loadError}
          actions={
            <button
              type="button"
              className="button small"
              onClick={() => {
                setLoadError(undefined);
                setRetry((previous) => previous + 1);
              }}
            >
              Повторить
            </button>
          }
        />
      ) : (
        <p className="presentation-grid-preferences-status" role="status">
          <Spinner /> Загружаем настройки…
        </p>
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
        <IconButton label={`Удалить цвет · ${entry.name}`} onClick={() => remove(entry.id)}>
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

// Filtering can briefly hide a form as the user types. Only keep edited
// forms mounted, so opening search never loads data for unseen sections.
function SettingsDraft({ visible, children }: { visible: boolean; children: ReactNode }) {
  const [edited, setEdited] = useState(false);
  if (!visible && !edited) return null;
  return (
    <div className="settings-draft" hidden={!visible} onChangeCapture={() => setEdited(true)}>
      {children}
    </div>
  );
}

export default function SettingsDialog(props: SettingsDialogProps) {
  const colorEdit = useRef<object | null>(null);
  return (
    <ColorEditContext.Provider value={colorEdit}>
      <SettingsContent {...props} />
    </ColorEditContext.Provider>
  );
}

function SettingsContent({ open, onOpenChange }: SettingsDialogProps) {
  const project = useProjectSettings();
  const id = useId();
  const palette = useSavedColors();
  const library = useSavedPalettes();
  const [selected, setSection] = useState<SettingsSection>("colors");
  const [search, setSearch] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const sections = useMemo(
    () => searchSettings(search, palette.colors, library.palettes),
    [search, palette.colors, library.palettes],
  );
  const current = sections.find(({ id }) => id === selected) ?? sections[0];
  const section = current?.id;
  const matches = current?.matches;
  const colorsOpen = open && section === "colors" && !project.settings?.palettes;
  const visible = (key: string) => !matches || matches(key);
  function changeSearch(value: string) {
    if (section) setSection(section);
    setSearch(value);
  }
  function focusTab(next: SettingsSection) {
    setSection(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  }
  function clearSearch() {
    changeSearch("");
    input.current?.focus();
  }
  const [newColor, setNewColor] = useState("#83F3C0");
  const [newName, setNewName] = useState("");
  const draftHistory = useColorDraft(newColor, setNewColor, colorsOpen);
  const savedHistory = useLocalColorHistory<SavedColorValue>(colorsOpen, (value, expected) =>
    palette.update(value.id, { color: value.color }, expected.color),
  );
  const relationColors = useSqlRelationColors();
  const commentStyle = useSqlCommentStyle();
  const [saveFailed, setSaveFailed] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open && !wasOpen.current)
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!open) setSearch("");
    wasOpen.current = open;
  }, [open]);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Настройки"
      description={`Miracle ${version}`}
      className="settings-layout color-settings"
      headerContent={
        <div
          className="settings-search search-field"
          data-escape-scope={search ? true : undefined}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && search) {
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            } else if (
              event.target === input.current &&
              section &&
              (event.key === "Enter" || event.key === "ArrowDown")
            ) {
              event.preventDefault();
              focusTab(section);
            }
          }}
        >
          <MagnifyingGlass size={17} aria-hidden data-tooltip="Поиск настроек" />
          <input
            ref={input}
            aria-label="Поиск настроек"
            role="searchbox"
            placeholder="Поиск настроек"
            autoComplete="off"
            spellCheck={false}
            value={search}
            onChange={(event) => changeSearch(event.target.value)}
          />
          {search && (
            <IconButton label="Очистить поиск настроек" data-shortcut="Escape" type="button" onClick={clearSearch}>
              <X size={14} />
            </IconButton>
          )}
        </div>
      }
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
              if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
              event.preventDefault();
              focusTab(sections[next].id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {!current && (
        <div className="settings-no-results" role="status">
          <MagnifyingGlass size={26} aria-hidden />
          <strong>Ничего не найдено</strong>
          <span>Попробуйте другое название настройки.</span>
        </div>
      )}
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-appearance`}
        aria-labelledby={`${id}-tab-appearance`}
        hidden={section !== "appearance"}
      >
        {open && section === "appearance" && <AppearanceSettings matches={matches} />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-fonts`}
        aria-labelledby={`${id}-tab-fonts`}
        hidden={section !== "fonts"}
      >
        {open && section === "fonts" && <FontSettings matches={matches} />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-project`}
        aria-labelledby={`${id}-tab-project`}
        hidden={section !== "project"}
      >
        {open && (
          <SettingsDraft visible={section === "project"}>
            <ProjectFolderSettings matches={matches} />
          </SettingsDraft>
        )}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-storage`}
        aria-labelledby={`${id}-tab-storage`}
        hidden={section !== "storage"}
      >
        {open && section === "storage" && <StorageSettings matches={matches} />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-resources`}
        aria-labelledby={`${id}-tab-resources`}
        hidden={section !== "resources"}
      >
        {open && section === "resources" && <ResourceSettings matches={matches} />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-colors`}
        aria-labelledby={`${id}-tab-colors`}
        hidden={section !== "colors"}
        onKeyDown={(event) => event.stopPropagation()}
      >
        {open && section === "colors" && <ProjectSettingsNotice section="palettes" />}
        {project.settings?.palettes ? (
          open && section === "colors" && <ProjectPalettes palettes={project.settings.palettes} />
        ) : (
          <>
            {open && (
              <SettingsDraft visible={colorsOpen && visible("sets")}>
                <ChartPaletteSettings />
              </SettingsDraft>
            )}
            {colorsOpen && visible("colors") && (
              <>
                <div className="color-settings-heading">
                  <div>
                    <h3>Сохранённые цвета</h3>
                    <p>Агент учитывает название цвета. Например, «Основной текст» или «Фон карточки».</p>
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
                      Выберите оттенок выше или нажмите «+» в любом колор-пикере. Цвет появится во
                      всей вашей палитре.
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
                  Цвета сохраняются в браузере для этого адреса Miracle. Редактирование образца не меняет цвета уже
                  оформленных объектов.
                </p>
              </>
            )}
          </>
        )}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-sql`}
        aria-labelledby={`${id}-tab-sql`}
        hidden={section !== "sql"}
      >
        {open && (
          <SettingsDraft visible={section === "sql" && visible("alias")}>
            <DateAliasSetting />
          </SettingsDraft>
        )}
        <div className="sql-comment-setting" hidden={section === "sql" && !visible("comments")}>
          <label htmlFor={`${id}-sql-comment`}>{sqlEditorItems.comments}</label>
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
            <kbd>{formatShortcut("Mod+/")}</kbd> — добавить или снять комментарий.{" "}
            <kbd>{formatShortcut("Mod+Alt+/")}</kbd> — другой тип.
          </p>
        </div>
        <div
          className="sql-relation-color-setting"
          hidden={section === "sql" && !visible("colors")}
        >
          <label htmlFor={`${id}-relation-colors`}>{sqlEditorItems.colors}</label>
          <input
            id={`${id}-relation-colors`}
            aria-describedby={`${id}-relation-colors-description`}
            type="checkbox"
            checked={relationColors}
            onChange={(event) => setSaveFailed(!saveSqlRelationColors(event.target.checked))}
          />
          <p className="color-settings-note" id={`${id}-relation-colors-description`}>
            Таблица и её алиас выделяются одним цветом из отдельной палитры SQL.
          </p>
        </div>
        {saveFailed && (
          <p className="color-settings-error" role="alert">
            Не удалось сохранить настройку. Разрешите хранение данных в браузере и повторите
            попытку.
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
        {open && section === "sql-format" && (
          <SqlFormatSettings
            search={current.ruleSearch ?? ""}
            searchEngine={current.engine}
            onClearSearch={() => changeSearch("")}
          />
        )}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-sharing`}
        aria-labelledby={`${id}-tab-sharing`}
        hidden={section !== "sharing"}
      >
        {open && (
          <SettingsDraft visible={section === "sharing"}>
            <SharedSettingsPanel matches={matches} />
          </SettingsDraft>
        )}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-autosave`}
        aria-labelledby={`${id}-tab-autosave`}
        hidden={section !== "autosave"}
      >
        {open && section === "autosave" && <AutosaveSettings matches={matches} />}
      </section>
      <section
        className="color-settings-section"
        role="tabpanel"
        id={`${id}-panel-presentation`}
        aria-labelledby={`${id}-tab-presentation`}
        hidden={section !== "presentation"}
      >
        {open && (
          <SettingsDraft visible={section === "presentation"}>
            <DefaultPresentationGridSettings matches={matches} />
          </SettingsDraft>
        )}
      </section>
    </Modal>
  );
}
