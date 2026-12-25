import {
  parseSharedSettings,
  type SharedSettings,
} from "../shared/shared-settings";
import {
  parseSavedColors,
  SAVED_COLORS_STORAGE_KEY,
} from "./colors/saved-colors";
import {
  parseSavedPalettes,
  SAVED_PALETTES_STORAGE_KEY,
} from "./colors/saved-palettes";
import {
  FONTS_STORAGE_KEY,
  isDefaultFonts,
  readFonts,
} from "./font-preferences";
import { getProjectSettings } from "./project-settings";
import {
  readSqlFormatLayers,
  sqlFormatEngines,
  sqlFormatStorageKey,
} from "./sql-format-preferences";

export {
  getProjectSettings,
  setProjectSettings,
  useProjectSettings,
} from "./project-settings";

function readLocal(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    throw new Error(
      "Не удалось прочитать личные настройки. Проверьте доступ к хранилищу браузера.",
    );
  }
}

export type SettingsSelection = Record<
  Exclude<keyof SharedSettings, "version" | "colorRoles">,
  boolean
>;
export const allSettings: SettingsSelection = {
  sqlFormat: true,
  palettes: true,
  fonts: true,
};

export function readLibrary() {
  const colors = parseSavedColors(readLocal(SAVED_COLORS_STORAGE_KEY));
  const sets = parseSavedPalettes(
    readLocal(SAVED_PALETTES_STORAGE_KEY),
  ).snapshot;
  if (colors.error || sets.error) throw new Error(colors.error ?? sets.error!);
  return { colors: colors.colors, sets: sets.palettes };
}

export function exportSharedSettings(
  selected = allSettings,
  destination: "file" | "project" = "file",
): SharedSettings {
  const project = getProjectSettings().settings;
  const settings: SharedSettings = { version: 1 };
  if (selected.sqlFormat) settings.sqlFormat = readSqlFormatLayers();
  if (selected.fonts) settings.fonts = readFonts();
  if (selected.palettes) {
    settings.palettes = project?.palettes ?? readLibrary();
    // Existing .mir sections are preserved by the server on partial writes.
    if (destination === "file" && project?.colorRoles)
      settings.colorRoles = project.colorRoles;
  }
  return structuredClone(settings);
}

function writeLocal(key: string, value: string | null) {
  if (value === null) window.localStorage.removeItem(key);
  else window.localStorage.setItem(key, value);
}

export function importSharedSettings(settings: SharedSettings): void {
  const { sqlFormat, palettes, fonts, colorRoles } = parseSharedSettings(
    JSON.stringify(settings),
  );
  if (colorRoles && !sqlFormat && !palettes && !fonts)
    throw new Error("Роли цветов задаются в .mir в корне проекта.");
  const project = getProjectSettings().settings;
  if (sqlFormat && project?.sqlFormat)
    throw new Error(
      "Форматирование SQL задано проектом. Импорт этого раздела недоступен.",
    );
  if (palettes && project?.palettes)
    throw new Error(
      "Палитры заданы проектом. Импорт этого раздела недоступен.",
    );
  if (fonts && project?.fonts)
    throw new Error("Шрифты заданы проектом. Импорт этого раздела недоступен.");

  // Read every affected key before the first write. A missing dialect in an
  // imported SQL section clears its previous overrides.
  const changes: {
    key: string;
    oldValue: string | null;
    newValue: string | null;
  }[] = [];
  function prepare(key: string, newValue: string | null) {
    const oldValue = readLocal(key);
    if (key === SAVED_PALETTES_STORAGE_KEY) {
      const library = parseSavedPalettes(oldValue);
      if (!library.writable) throw new Error(library.snapshot.error!);
    }
    if (oldValue !== newValue) changes.push({ key, oldValue, newValue });
  }
  if (sqlFormat) {
    for (const engine of [undefined, ...sqlFormatEngines]) {
      const layer = sqlFormat[engine ?? "general"];
      prepare(
        sqlFormatStorageKey(engine),
        layer && Object.keys(layer).length ? JSON.stringify(layer) : null,
      );
    }
  }
  if (fonts)
    prepare(
      FONTS_STORAGE_KEY,
      isDefaultFonts(fonts) ? null : JSON.stringify(fonts),
    );
  if (palettes) {
    prepare(
      SAVED_COLORS_STORAGE_KEY,
      JSON.stringify({ version: 1, colors: palettes.colors }),
    );
    prepare(
      SAVED_PALETTES_STORAGE_KEY,
      JSON.stringify({ version: 1, palettes: palettes.sets }),
    );
  }

  let written = 0;
  try {
    for (const change of changes) {
      writeLocal(change.key, change.newValue);
      written++;
    }
  } catch {
    let restored = true;
    while (written > 0) {
      const change = changes[--written];
      try {
        writeLocal(change.key, change.oldValue);
      } catch {
        restored = false;
      }
    }
    if (!restored)
      throw new Error(
        "Браузер заблокировал восстановление части данных. Проверьте личные настройки.",
      );
    throw new Error(
      "Не удалось импортировать настройки. Проверьте доступ к хранилищу браузера и свободное место.",
    );
  }

  // Browsers send storage events only to other tabs. Update this tab once
  // all values are in place, using the same listeners as external edits.
  for (const change of changes)
    window.dispatchEvent(new StorageEvent("storage", change));
}
