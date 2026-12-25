import { lstatSync, watch } from "node:fs";
import { join } from "node:path";
import type { ProjectContext } from "../shared/agents.js";
import {
  MAX_SHARED_SETTINGS_BYTES,
  SHARED_SETTINGS_PATH,
  parseSharedSettings,
  stringifySharedSettings,
  type SharedSettings,
  type SharedSettingsState,
} from "../shared/shared-settings.js";
import { readProjectFile } from "./project-files.js";
import { problem } from "./project-store.js";

type SettingsContext = Pick<ProjectContext, "projectRoot" | "dataDir">;

export function readProjectSettings(
  context: SettingsContext,
): SharedSettingsState {
  const source = SHARED_SETTINGS_PATH;
  let text: string;
  try {
    // The common case is a project without shared settings. Avoid opening
    // the explorer and computing a revision when there is no file.
    const entry = lstatSync(join(context.projectRoot, source), {
      throwIfNoEntry: false,
    });
    if (!entry) return {};
    if (!entry.isFile())
      return {
        source,
        error: "Нужен обычный файл настроек без символических ссылок.",
      };
    if (entry.size > MAX_SHARED_SETTINGS_BYTES)
      return { source, error: "Размер файла настроек превышает 1 МБ." };
    text = readProjectFile(context, source).content;
  } catch {
    return {
      source,
      error:
        "Не удалось прочитать файл настроек. Проверьте права доступа и кодировку UTF-8.",
    };
  }
  try {
    return { source, settings: parseSharedSettings(text) };
  } catch (error) {
    return {
      source,
      error:
        error instanceof Error ? error.message : "Неверный формат настроек.",
    };
  }
}

/** Derive both the contents and the revision from the same file snapshot. */
export function prepareProjectSettingsWrite(
  context: ProjectContext,
  input: unknown,
) {
  let additions: SharedSettings;
  let content: string;
  try {
    additions = parseSharedSettings(JSON.stringify(input) ?? "");
    content = stringifySharedSettings(additions);
  } catch (error) {
    throw problem(
      400,
      error instanceof Error ? error.message : "Проверьте настройки проекта.",
    );
  }
  let current;
  try {
    current = readProjectFile(context, SHARED_SETTINGS_PATH);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "FILE_NOT_FOUND")
      return { content, baseRevision: null, settings: additions };
    throw error;
  }
  let existing: SharedSettings;
  try {
    existing = parseSharedSettings(current.content);
  } catch {
    throw problem(
      409,
      "Не удалось прочитать .mir. Исправьте файл перед добавлением настроек.",
    );
  }
  for (const section of Object.keys(additions)) {
    if (section !== "version" && Object.hasOwn(existing, section))
      throw problem(
        409,
        `Раздел ${section} уже есть в .mir. Обновите настройки проекта.`,
      );
  }
  // Keep hand-written sections sparse, especially fonts with implicit defaults.
  const original = JSON.parse(current.content.replace(/^\uFEFF/, ""));
  content = JSON.stringify({ ...original, ...additions }, null, 2) + "\n";
  if (Buffer.byteLength(content) > MAX_SHARED_SETTINGS_BYTES)
    throw problem(413, "После добавления настроек размер .mir превысит 1 МБ.");
  return {
    content,
    baseRevision: current.revision,
    settings: { ...existing, ...additions },
  };
}

/** Watch the parent so atomic saves, branch switches and removals are visible.
 * The event log contains a notification only, never the settings themselves. */
export function watchProjectSettings(
  context: SettingsContext,
  changed: () => void,
) {
  let previous = JSON.stringify(readProjectSettings(context));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const watcher = watch(
      context.projectRoot,
      { persistent: false },
      (_, file) => {
        if (file && file !== SHARED_SETTINGS_PATH) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const next = JSON.stringify(readProjectSettings(context));
          if (previous !== next) {
            previous = next;
            changed();
          }
        }, 150);
      },
    );
    watcher.on("error", () => watcher.close());
    return () => {
      clearTimeout(timer);
      watcher.close();
    };
  } catch {
    // On filesystems without notifications the client also refreshes on focus.
    return () => {};
  }
}
