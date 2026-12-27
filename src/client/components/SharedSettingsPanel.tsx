import {
  DownloadSimple,
  FilePlus,
  LockSimple,
  UploadSimple,
} from "@phosphor-icons/react";
import { useRef, useState } from "react";
import {
  MAX_SHARED_SETTINGS_BYTES,
  SHARED_SETTINGS_PATH,
  parseSharedSettings,
  stringifySharedSettings,
  type SharedSettings,
  type SharedSettingsState,
} from "../../shared/shared-settings";
import { api } from "../api";
import { useSavedColors } from "../colors/saved-colors";
import { useSavedPalettes } from "../colors/saved-palettes";
import { fontLabel } from "../board/text-fonts";
import { fontOptions, useFonts } from "../font-preferences";
import {
  allSettings,
  exportSharedSettings,
  importSharedSettings,
  setProjectSettings,
  useProjectSettings,
} from "../shared-settings";
import "./shared-settings.css";

import { transferSections as sections } from "./settings-items";
import type { SettingsFilter } from "./settings-search";
type Section = (typeof sections)[number]["key"];

function ProjectLock() {
  return (
    <span className="settings-project-lock">
      <LockSimple size={15} aria-hidden />
      Только чтение · {SHARED_SETTINGS_PATH}
    </span>
  );
}

export function ProjectSettingsNotice({ section }: { section: Section }) {
  const { settings, error } = useProjectSettings();
  if (!error && !settings?.[section]) return null;
  return (
    <div className="settings-project-notice">
      {settings?.[section] && <ProjectLock />}
      {error && (
        <p className="color-settings-error" role="alert">
          {SHARED_SETTINGS_PATH} · {error}
        </p>
      )}
    </div>
  );
}

export function ProjectPalettes({
  palettes,
}: {
  palettes: NonNullable<SharedSettings["palettes"]>;
}) {
  return (
    <>
      <div className="color-settings-heading">
        <h3>Палитры графиков</h3>
      </div>
      {palettes.sets.length === 0 && (
        <p className="color-settings-note">В проекте нет палитр.</p>
      )}
      {palettes.sets.map(({ id, name, colors }) => (
        <div className="settings-project-palette" key={id}>
          <span>{name}</span>
          <div className="settings-project-swatches">
            {colors.map((color, index) => (
              <span
                key={index}
                style={{ backgroundColor: color }}
                title={color}
              />
            ))}
            {!colors.length && (
              <span className="color-settings-note">Нет цветов</span>
            )}
          </div>
        </div>
      ))}
      <div className="color-settings-heading">
        <h3>Сохранённые цвета</h3>
      </div>
      {palettes.colors.length === 0 && (
        <p className="color-settings-note">В проекте нет сохранённых цветов.</p>
      )}
      {palettes.colors.map(({ id, color, name }) => (
        <div className="settings-project-color" key={id}>
          <span style={{ backgroundColor: color }} />
          {name}
          <code>{color}</code>
        </div>
      ))}
    </>
  );
}

function download(settings: SharedSettings) {
  const blob = new Blob([stringifySharedSettings(settings)], {
    type: "application/json",
  });
  const link = document.createElement("a");
  link.download = "miracle-settings.json";
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
}

export default function SharedSettingsPanel({ matches }: { matches?: SettingsFilter }) {
  const { settings, error: projectError } = useProjectSettings();
  const colors = useSavedColors();
  const library = useSavedPalettes();
  const activeFonts = useFonts();
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<{
    file: string;
    settings: SharedSettings;
  }>();
  const [selected, setSelected] = useState(allSettings);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState<"personal" | "project" | "">("");

  const available = sections.filter(
    ({ key }) => !preview || preview.settings[key],
  );
  const checked = (key: Section) =>
    selected[key] && !(preview && settings?.[key]);
  const canApply = available.some(({ key }) => checked(key));
  const allLocked = sections.every(({ key }) => settings?.[key]);
  const canSave = sections.some(({ key }) => selected[key] && !settings?.[key]);
  const palettes = preview?.settings.palettes ?? {
    colors: colors.colors,
    sets: library.palettes,
  };
  const fonts = preview?.settings.fonts ?? activeFonts;
  const code = fontOptions.code.find(
    ({ value }) => value === fonts.code,
  )?.label;
  const details = {
    sqlFormat: "Общие параметры и настройки диалектов",
    palettes: `Палитр графиков — ${palettes.sets.length}, сохранённых цветов — ${palettes.colors.length}`,
    fonts: [
      `Интерфейс — ${fontLabel(fonts.interface)}`,
      `Код — ${code}`,
      `Текст — ${fontLabel(fonts.text)}`,
      `Фигуры — ${fontLabel(fonts.shape)}`,
      `Таблицы — ${fontLabel(fonts.table)}`,
      fonts.textStyles?.board && `Стили доски — ${fonts.textStyles.board.map(style => style.fontSize).join(", ")} px`,
      fonts.textStyles?.presentation && `Стили презентации — ${fonts.textStyles.presentation.map(style => style.fontSize).join(", ")} px`,
    ].filter(Boolean).join(" · "),
  };

  async function openFile(file: File) {
    setError("");
    setSuccess("");
    setReading(true);
    try {
      if (file.size > MAX_SHARED_SETTINGS_BYTES)
        throw new Error("Размер файла настроек не должен превышать 1 МБ.");
      const text = await file.text().catch(() => {
        throw new Error("Не удалось прочитать файл настроек.");
      });
      const imported = parseSharedSettings(text);
      if (!sections.some(({ key }) => imported[key]))
        throw new Error("Роли цветов задаются в .mir в корне проекта.");
      setPreview({ file: file.name, settings: imported });
      setSelected(allSettings);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Не удалось открыть файл настроек.",
      );
    } finally {
      setReading(false);
    }
  }

  function apply() {
    setError("");
    setSuccess("");
    try {
      if (preview) {
        const subset = { ...preview.settings };
        for (const { key } of sections) if (!checked(key)) delete subset[key];
        importSharedSettings(subset);
        setPreview(undefined);
        setSelected(allSettings);
        setSuccess("personal");
      } else {
        download(exportSharedSettings(selected));
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Не удалось перенести настройки.",
      );
    }
  }

  async function saveToProject() {
    if (saving || !canSave || projectError) return;
    setError("");
    setSuccess("");
    setSaving(true);
    try {
      const personal = { ...selected };
      for (const { key } of sections)
        if (settings?.[key]) personal[key] = false;
      const result = await api<SharedSettingsState>("/api/settings/shared", {
        method: "POST",
        body: stringifySharedSettings(exportSharedSettings(personal, "project")),
      });
      setProjectSettings(result);
      setSuccess("project");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Не удалось записать .mir.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-transfer">
      <div className="color-settings-heading">
        <div>
          <h3>
            {preview ? (
              <>Импорт из файла «{preview.file}»</>
            ) : (
              "Обмен настройками"
            )}
          </h3>
          <p>
            {preview
              ? "Выбранные разделы заменят личные настройки целиком. Остальные настройки сохранятся."
              : allLocked
                ? "Выберите разделы проекта для экспорта в JSON."
                : "Выберите разделы для сохранения в проект или экспорта в JSON."}
          </p>
          {preview?.settings.colorRoles && (
            <p>Роли цветов задаются в .mir в корне проекта. Импорт изменит только выбранные личные настройки.</p>
          )}
        </div>
      </div>
      {projectError && (
        <p className="color-settings-error" role="alert">
          {SHARED_SETTINGS_PATH} · {projectError}
        </p>
      )}
      <div>
        {available.map(({ key, label }) => (
          <label className="settings-transfer-row" key={key} data-settings-match={matches?.(key)}>
            <input
              type="checkbox"
              aria-label={label}
              checked={checked(key)}
              disabled={
                saving || reading || Boolean(preview && settings?.[key])
              }
              onChange={(event) => {
                setSelected({ ...selected, [key]: event.target.checked });
                setSuccess("");
                setError("");
              }}
            />
            <span>
              {label}
              <small>{details[key]}</small>
            </span>
            {settings?.[key] && <ProjectLock />}
          </label>
        ))}
      </div>
      <input
        ref={fileInput}
        type="file"
        aria-label="Файл настроек"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void openFile(file);
        }}
      />
      <div className="settings-transfer-actions">
        <button
          type="button"
          className={preview ? "button primary" : "button"}
          onClick={apply}
          disabled={!canApply || reading || saving}
        >
          {!preview && <DownloadSimple size={17} aria-hidden />}
          {preview ? "Применить" : "Экспортировать"}
        </button>
        {preview ? (
          <button
            type="button"
            className="button"
            onClick={() => {
              setPreview(undefined);
              setSelected(allSettings);
              setError("");
            }}
          >
            Отмена
          </button>
        ) : (
          <button
            type="button"
            className="button"
            disabled={saving || reading || allLocked}
            onClick={() => fileInput.current?.click()}
          >
            <UploadSimple size={17} aria-hidden />
            {reading ? "Чтение файла…" : "Импортировать"}
          </button>
        )}
      </div>
      {!preview && (
        <div className="color-settings-heading settings-transfer-help">
          <div>
            <h3>Общие настройки проекта</h3>
            <p>
              {allLocked
                ? "Все разделы заданы в .mir. Для изменения общих настроек отредактируйте файл в корне проекта."
                : settings
                  ? "В .mir добавятся выбранные личные настройки. Уже заданные разделы сохранятся."
                  : "Miracle создаст .mir в корне проекта. Добавьте файл в коммит, чтобы поделиться настройками с командой."}
            </p>
            {!allLocked && (
              <p>
                Разделы из файла станут доступны только для чтения. Личные
                настройки сохранятся.
              </p>
            )}
          </div>
          {!allLocked && (
            <button
              type="button"
              className="button primary"
              disabled={!canSave || Boolean(projectError) || reading || saving}
              onClick={saveToProject}
            >
              <FilePlus size={17} aria-hidden />
              {saving
                ? "Сохраняем…"
                : settings
                  ? "Добавить в .mir"
                  : "Сохранить в .mir"}
            </button>
          )}
        </div>
      )}
      {success === "personal" && <p role="status">Личные настройки обновлены.</p>}
      {success === "project" && settings && !projectError && (
        <p role="status">
          Настройки сохранены в .mir в корне проекта. Файл можно добавить в коммит.
        </p>
      )}
      {error && (
        <p className="color-settings-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
