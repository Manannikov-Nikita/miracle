import type { ProjectFolderKind } from "../../shared/project-files";
import type { AutosaveKind } from "../autosave-preferences";

export const appearanceItems = {
  theme: "Тема интерфейса",
  performance: "Производительность",
  animations: "Анимации интерфейса и графиков",
  boards: "Доски",
  background: "Фон доски",
  explorer: "Проводник",
  modified: "Показывать дату изменения файлов и папок",
};

export const fontExamples = {
  interface: ["Интерфейс", "Новый чат · Открыть файл"],
  code: ["Код в SQL и Jupyter", "SELECT 'Привет', 42"],
  text: ["Текст", "Итоги квартала"],
  shape: ["Надписи в фигурах", "Проверка данных"],
  table: ["Таблицы", "Выручка   147 200 ₽"],
};

export const folderFields: [ProjectFolderKind, string][] = [
  ["query", "Сохранённые SQL-запросы"],
  ["notebook", "Jupyter"],
  ["board", "Доски"],
  ["presentation", "Презентации"],
];

export const autosaveFields: [AutosaveKind, string][] = [
  ["boards", "Доски и презентации"],
  ["files", "Файлы проекта и Jupyter"],
  ["notebooks", "Ноутбуки Jupyter"],
];

export const sqlEditorItems = {
  alias: "Алиас даты в SQL",
  comments: "Комментарий по умолчанию",
  colors: "Цвета таблиц и алиасов",
};

export const transferSections = [
  { key: "sqlFormat", label: "Форматирование SQL" },
  { key: "palettes", label: "Палитры и цвета" },
  { key: "fonts", label: "Шрифты" },
] as const;
