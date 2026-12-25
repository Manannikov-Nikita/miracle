import { z } from "zod";
import {
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "./chart-appearance.js";
import {
  colorRoleOverridesSchema,
  type ColorRoleOverrides,
} from "./color-roles.js";
import {
  fontPreferencesSchema,
  type FontPreferences,
} from "./font-preferences.js";
import {
  strictSqlFormatLayersSchema,
  type SqlFormatLayers,
} from "./sql-format/preferences.js";
import type { CustomChartPalette } from "./types.js";

export const SHARED_SETTINGS_PATH = ".mir" as const;
export const MAX_SHARED_SETTINGS_BYTES = 1024 * 1024;

export type SharedSettings = {
  version: 1;
  sqlFormat?: SqlFormatLayers;
  fonts?: FontPreferences;
  colorRoles?: ColorRoleOverrides;
  palettes?: {
    colors: Array<{ id: string; name: string; color: string }>;
    sets: CustomChartPalette[];
  };
};

export type SharedSettingsState = {
  source?: typeof SHARED_SETTINGS_PATH;
  settings?: SharedSettings;
  error?: string;
};

function expandHex(input: string) {
  const hex = input.replace(/^#/, "");
  return "#" + (hex.length === 3 ? hex.replace(/./g, "$&$&") : hex);
}

// Preserve the two libraries' storage conventions. Only individual saved
// colors are unique by value; chart palettes can repeat any color in order.
const savedColor = z
  .strictObject({
    id: z.string().regex(/\S/),
    name: z.string().max(MAX_PALETTE_NAME_LENGTH),
    color: z
      .string()
      .trim()
      .regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i),
  })
  .transform(({ id, name, color }) => {
    const hex = expandHex(color).toUpperCase();
    return { id, name: name.trim() || hex, color: hex };
  });

const chartPalette = z.strictObject({
  id: z.string().max(200).regex(/\S/),
  name: z.string().trim().min(1).max(MAX_PALETTE_NAME_LENGTH),
  colors: z
    .array(
      z
        .string()
        .trim()
        .regex(/^#?(?:[\da-f]{3}|[\da-f]{6})$/i)
        .transform((value) => expandHex(value).toLowerCase()),
    )
    .max(MAX_PALETTE_COLORS),
});

function uniqueIds(entries: { id: string }[]) {
  return new Set(entries.map(({ id }) => id)).size === entries.length;
}

export const palettesSchema = z.strictObject({
  colors: z
    .array(savedColor)
    .max(MAX_PALETTE_COLORS)
    .refine(uniqueIds)
    .refine(
      (entries) =>
        new Set(entries.map((c) => c.color)).size === entries.length,
    ),
  sets: z.array(chartPalette).refine(uniqueIds),
});

const settingsSchema = z.strictObject({
  version: z.literal(1),
  sqlFormat: strictSqlFormatLayersSchema.optional(),
  fonts: fontPreferencesSchema.optional(),
  colorRoles: colorRoleOverridesSchema.optional(),
  palettes: palettesSchema.optional(),
});

function validate(input: unknown): SharedSettings {
  const result = settingsSchema.safeParse(input);
  if (!result.success) {
    // Neither JSON nor Zod diagnostics should echo project file contents.
    const issue = result.error.issues[0];
    const [section, group] = issue.path;
    // Theme names in a rejected record may come from the file.
    if (section === "colorRoles")
      throw new Error(
        "Проверьте названия ролей и тем в colorRoles. Укажите цвета в формате #RRGGBB.",
      );
    // Strict objects only put declared field names and array offsets in path.
    const path = issue.path.join(".");
    if (section === "version")
      throw new Error("В файле настроек укажите версию 1 в поле version.");
    if (section === "sqlFormat") {
      if (issue.code === "unrecognized_keys")
        throw new Error(
          group
            ? `В разделе ${path} есть неизвестный параметр форматирования SQL.`
            : "В разделе sqlFormat есть неизвестный диалект SQL.",
        );
      throw new Error(`Проверьте значение параметра ${path} в настройках SQL.`);
    }
    if (section === "fonts") {
      if (issue.code === "unrecognized_keys")
        throw new Error("В разделе fonts есть неизвестная настройка шрифта.");
      throw new Error(`Проверьте значение ${path} в настройках шрифтов.`);
    }
    if (section === "palettes") {
      if (issue.code === "custom")
        throw new Error(
          "В палитрах повторяются идентификаторы или сохранённые цвета.",
        );
      if (issue.code === "too_big")
        throw new Error(
          `Превышен лимит для ${path}. Максимум ${issue.maximum} ${issue.origin === "array" ? "цветов" : "символов"}.`,
        );
      if (group) throw new Error(`Проверьте поле ${path} в настройках палитр.`);
      throw new Error(
        "Раздел palettes должен содержать два списка colors и sets.",
      );
    }
    throw new Error(
      "Файл настроек должен содержать только поля version, sqlFormat, fonts, palettes и colorRoles.",
    );
  }
  if (!result.data.sqlFormat && !result.data.palettes && !result.data.fonts && !result.data.colorRoles)
    throw new Error(
      "Добавьте хотя бы один из разделов sqlFormat, fonts, palettes или colorRoles.",
    );
  return result.data;
}

function checkSize(text: string) {
  if (
    text.length > MAX_SHARED_SETTINGS_BYTES ||
    new TextEncoder().encode(text).length > MAX_SHARED_SETTINGS_BYTES
  )
    throw new Error("Размер файла настроек не должен превышать 1 МБ.");
}

export function parseSharedSettings(text: string): SharedSettings {
  checkSize(text);
  let input: unknown;
  try {
    input = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(
      "Не удалось прочитать файл настроек. Проверьте синтаксис JSON.",
    );
  }
  return validate(input);
}

export function stringifySharedSettings(settings: SharedSettings): string {
  const text = JSON.stringify(validate(settings), null, 2) + "\n";
  checkSize(text);
  return text;
}
