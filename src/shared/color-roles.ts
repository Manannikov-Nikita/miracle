import { z } from "zod";
import { chartSurfaceColors } from "./surface-colors.js";

export const appearances = {
  miracle: "Miracle",
  blueprint: "Чертёж",
  "material-dark": "Material Dark",
  "material-light": "Material Light",
} as const;
export type Appearance = keyof typeof appearances;
export const appearanceSchema = z.enum(Object.keys(appearances) as Appearance[]);

export const colorRoleNames = {
  text: "Основной текст",
  muted: "Вторичный текст",
  background: "Фон доски",
  card: "Карточка",
  border: "Обводка",
  accent: "Акцент",
  positive: "Позитивный",
  negative: "Негативный",
  warning: "Предупреждение",
} as const;
export type ColorRole = keyof typeof colorRoleNames;
export type RoleColors = Record<ColorRole, string>;

// Keep MCP and the canvas in sync even when the server has no browser.
// The CSS correspondence is checked for every role in color-roles.test.ts.
export const themeRoleColors: Record<Appearance, RoleColors> = {
  miracle: {
    text: "#eeeff0",
    muted: "#a9adb1",
    background: "#202225",
    card: "#27292d",
    border: "#3b3e43",
    accent: "#a4c3b2",
    positive: "#a4c3b2",
    negative: "#e6a0a5",
    warning: "#e6c28d",
  },
  blueprint: {
    text: "#f4f8ff",
    muted: "#bbcee3",
    background: "#172033",
    card: "#1d2b42",
    border: "#475f7d",
    accent: "#9edfff",
    positive: "#85decf",
    negative: "#ffa9a3",
    warning: "#ffce82",
  },
  "material-dark": {
    text: "#e6e1e9",
    muted: "#cac4d0",
    background: "#141218",
    card: "#211f26",
    border: "#514d59",
    accent: "#d0bcff",
    positive: "#96d5b3",
    negative: "#ffb4ab",
    warning: "#edc178",
  },
  "material-light": {
    text: "#1d1b20",
    muted: "#49454f",
    background: "#fdf7ff",
    card: "#f3edf7",
    border: "#c9c3cf",
    accent: "#6750a4",
    positive: "#24674a",
    negative: "#a92c26",
    warning: "#785600",
  },
};

// The field-specific automatic and transparent options are not fixed colors.
const BASE_COLORS: Record<Appearance, string[]> = {
  miracle: [
    "#dbeafe", "#dcfce7", "#fef3c7", "#fee2e2", "#ede9fe", "#ffffff",
    "#172033", "#3b82f6", "#22c55e", "#f59e0b", "#ef4444", "#a78bfa", "#000000",
  ],
  blueprint: [
    "#cceeff", "#c3f5ec", "#ffe4b2", "#ffd2d4", "#dfd9ff", "#ffffff",
    "#475f7d", "#55b8ff", "#38c9b0", "#ffb454", "#ff7874", "#a398ff", "#000000",
  ],
  "material-dark": [
    "#c2e7ff", "#b8efd0", "#ffdea6", "#ffdad6", "#eaddff", "#ffffff",
    "#514d59", "#8dcaf2", "#74c59a", "#edb657", "#f28b82", "#d0bcff", "#000000",
  ],
  "material-light": [
    "#185e85", "#24674a", "#925500", "#b3261e", "#6750a4", "#000000",
    "#c9c3cf", "#c2e7ff", "#b8efd0", "#ffdea6", "#ffdad6", "#eaddff", "#ffffff",
  ],
};

const lightSwatches = ["Светло-голубой", "Мятный", "Песочный", "Светло-розовый", "Лавандовый", "Белый"];
const darkSwatches = ["Синий", "Зелёный", "Янтарный", "Красный", "Фиолетовый", "Чёрный"];

export function themeBaseColors(theme: Appearance) {
  const names = theme === "material-light"
    ? [...darkSwatches, "Серый", ...lightSwatches]
    : [...lightSwatches, "Серо-синий", ...darkSwatches];
  return BASE_COLORS[theme].map((color, i) => ({ name: names[i], color }));
}

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const roles = Object.keys(colorRoleNames) as ColorRole[];

// Only document style fields may reference a role. Project overrides must
// resolve directly to concrete colors, without alias chains or cycles.
// A single pattern keeps the repeated fields in MCP tool schemas compact.
export const roleColorSchema = z.string().regex(
  /^(#[0-9a-fA-F]{6}|role:(text|muted|background|card|border|accent|positive|negative|warning))$/,
);

function overrides<K extends string, S extends z.ZodType>(keys: K[], schema: S) {
  const fields = Object.fromEntries(keys.map((key) => [key, schema])) as Record<K, S>;
  return z.strictObject(fields).partial();
}

const themeOverrides = overrides(roles, hexColor);
export const colorRoleOverridesSchema = z.strictObject({
  ...themeOverrides.shape,
  themes: overrides(appearanceSchema.options, themeOverrides).optional(),
});
export type ColorRoleOverrides = z.output<typeof colorRoleOverridesSchema>;

export function projectRoles(theme: Appearance, overrides?: ColorRoleOverrides): Partial<RoleColors> {
  const { themes, ...common } = overrides ?? {};
  return { ...common, ...themes?.[theme] };
}

export function resolveColorRoles(
  theme: Appearance,
  overrides?: ColorRoleOverrides,
  boardBackground?: string,
): RoleColors {
  const project = projectRoles(theme, overrides);
  const colors = { ...themeRoleColors[theme] };
  const background = project.background ?? boardBackground;
  if (background) {
    const { text, muted } = chartSurfaceColors(background);
    Object.assign(colors, { background, text, muted });
  }
  return { ...colors, ...project };
}

export function resolveRoleColor(value: string, colors: RoleColors): string {
  if (!value.startsWith("role:")) return value;
  const role = value.slice(5);
  return Object.hasOwn(colorRoleNames, role) ? colors[role as ColorRole] : value;
}
