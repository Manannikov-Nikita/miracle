import type { CustomChartPalette, Engine } from "../../shared/types";
import { appearances } from "../appearance";
import { autosaveIntervals } from "../autosave-preferences";
import { presentationGridFields } from "../board/PresentationGrid";
import type { SavedColor } from "../colors/saved-colors";
import { fontOptions, readFonts, textStylesFor } from "../font-preferences";
import {
  appearanceItems as appearance,
  autosaveFields,
  folderFields,
  fontExamples,
  sqlEditorItems,
  transferSections,
} from "./settings-items";
import { normalizeSettingsText, settingsTerms } from "./settings-search-text";
import { searchSqlFormatGroups, sqlFormatScopes } from "./sql-format-search";
import { resourceSettingsItems, storageSettingsItems } from "./system-settings-search";

const fontRows = (Object.keys(fontExamples) as (keyof typeof fontExamples)[]).map((key) => {
  const group = ["text", "shape", "table"].includes(key) ? "Доски и слайды" : "";
  const names = fontOptions[key].map(({ label }) => label);
  return [key, [group, fontExamples[key][0], ...names].join(" ")] as const;
});
const intervals = autosaveIntervals.map(({ label }) => label).join(" ");
const styleTerms = "Стили текста стиль надписи название размер шрифта цвет текста типографика px";

// Index labels independently of the mounted panel: browsing the menu must not
// fetch storage statistics, start monitoring, or open any of the edit forms.
export const settingsSections = [
  {
    id: "appearance",
    label: "Оформление",
    items: {
      theme: [appearance.theme, ...Object.values(appearances), "тёмная светлая"].join(" "),
      animations: [appearance.performance, appearance.animations, "анимация"].join(" "),
      background: [appearance.boards, appearance.background, "цвет фона"].join(" "),
      modified: [appearance.explorer, appearance.modified, "дата изменения"].join(" "),
    },
  },
  {
    id: "fonts",
    label: "Шрифты",
    items: {
      ...Object.fromEntries(fontRows),
      boardStyles: styleTerms + " Доска доски доске досок",
      presentationStyles: styleTerms + " Презентация презентации презентаций слайды слайдов",
      system: "Показать системные шрифты на компьютере обновить список",
      reset: "Сбросить всё",
    },
  },
  {
    id: "colors",
    label: "Палитра",
    items: {
      sets: "Палитры графиков новая палитра название создать переименовать удалить палитру",
      colors:
        "Сохранённые цвета добавить цвет новый цвет название цвета свой цвет HEX RGB HSL удалить",
    },
  },
  {
    id: "sql",
    label: "SQL-редактор",
    items: {
      alias: sqlEditorItems.alias + " диапазон дат",
      comments: sqlEditorItems.comments + " многострочный построчный комментарии",
      colors: sqlEditorItems.colors + " подсветка таблиц",
    },
  },
  { id: "sql-format", label: "Форматирование SQL", items: {} },
  {
    id: "sharing",
    label: "Импорт и экспорт",
    items: {
      project: "Общие настройки проекта .mir сохранить в .mir добавить в .mir коммит репозиторий",
      transfer: "Обмен настройками экспортировать импортировать файл JSON",
      ...Object.fromEntries(transferSections.map(({ key, label }) => [key, label])),
    },
  },
  {
    id: "project",
    label: "Проект",
    items: Object.fromEntries(
      folderFields.map(([key, label]) => [key, label + " пути папки папка"]),
    ),
  },
  { id: "storage", label: "Хранилище", items: storageSettingsItems },
  { id: "resources", label: "Ресурсы", items: resourceSettingsItems },
  {
    id: "autosave",
    label: "Автосохранение",
    items: Object.fromEntries(
      autosaveFields.map(([key, label]) => [key, label + " интервал " + intervals]),
    ),
  },
  {
    id: "presentation",
    label: "Презентации",
    items: {
      ...Object.fromEntries(presentationGridFields),
      visible: "Показывать направляющие",
      snap: "Привязывать блоки к сетке привязка",
    },
  },
] as const;

export type SettingsSection = (typeof settingsSections)[number]["id"];
export type SettingsFilter = (key: string) => boolean;
export interface SettingsResult {
  id: SettingsSection;
  label: string;
  matches?: SettingsFilter;
  ruleSearch?: string;
  engine?: Engine | null;
}

const index = settingsSections.map(({ id, label, items }) => ({
  id,
  label,
  title: normalizeSettingsText(
    id === "presentation" ? label + " Сетка новых слайдов слайда" : label,
  ),
  rows: Object.entries<string>(items).map(([key, text]) => ({
    key,
    text: normalizeSettingsText(text),
  })),
}));

export function searchSettings(
  query: string,
  colors: readonly SavedColor[],
  palettes: readonly CustomChartPalette[],
): SettingsResult[] {
  const terms = settingsTerms(query);
  if (!terms.length) return settingsSections.map(({ id, label }) => ({ id, label }));
  const results: SettingsResult[] = [];
  for (const { id, label, title, rows } of index) {
    // Words in the section title can qualify a more specific item, e.g.
    // "SQL длина строки". Other words must all match the same item.
    const words = terms.filter((word) => !title.includes(word));
    if (!words.length) {
      results.push({ id, label });
      continue;
    }
    if (id === "sql-format") {
      // Typing the first "c" of CASE must not switch to ClickHouse.
      const exact = sqlFormatScopes.find(({ label }) =>
        words.includes(normalizeSettingsText(label)),
      );
      if (!exact && searchSqlFormatGroups(words).length) {
        results.push({ id, label, ruleSearch: words.join(" ") });
        continue;
      }
      const dialect =
        exact ??
        sqlFormatScopes.find(({ label }) =>
          words.some((word) => normalizeSettingsText(label).startsWith(word)),
        );
      if (!dialect) continue;
      const scope = normalizeSettingsText(dialect.label);
      const rules = words.filter((word) => (exact ? word !== scope : !scope.startsWith(word)));
      if (!rules.length || searchSqlFormatGroups(rules).length) {
        results.push({ id, label, ruleSearch: rules.join(" "), engine: dialect.engine ?? null });
      }
      continue;
    }
    const match = (text: string) => words.every((word) => text.includes(word));
    const hits = new Set(rows.filter(({ key, text }) => {
      if (id === "fonts" && (key === "boardStyles" || key === "presentationStyles")) {
        return textStylesFor(readFonts(), key === "presentationStyles").some(({ name, fontSize, textColor }) =>
          match(`${text} ${normalizeSettingsText(name)} ${fontSize} ${normalizeSettingsText(textColor ?? "")}`));
      }
      return match(text);
    }).map(({ key }) => key));
    if (id === "colors") {
      if (colors.some(({ name, color }) => match(normalizeSettingsText(name + " " + color))))
        hits.add("colors");
      if (palettes.some(({ name }) => match(normalizeSettingsText(name)))) hits.add("sets");
    }
    if (hits.size) results.push({ id, label, matches: (key) => hits.has(key) });
  }
  return results;
}
