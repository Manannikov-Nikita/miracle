import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  appearanceSchema,
  colorRoleNames,
  resolveColorRoles,
  resolveRoleColor,
  roleColorSchema,
  type ColorRole,
} from "../src/shared/color-roles";
import { chartSurfaceColors } from "../src/shared/surface-colors";

const tokens = {
  text: "--text",
  muted: "--muted",
  background: "--bg",
  card: "--surface",
  border: "--border",
  accent: "--accent",
  positive: "--mint",
  negative: "--danger",
  warning: "--warning",
} satisfies Record<ColorRole, string>;

it.each(appearanceSchema.options)("matches %s colors in CSS without a browser", (theme) => {
  const file = theme === "miracle" ? "styles.css" : "appearance.css";
  const css = readFileSync("src/client/" + file, "utf8");
  const selector = theme === "miracle" ? ":root {" : `[data-appearance="${theme}"] {`;
  const declarations = css.split(selector)[1].split("}")[0];
  const colors = resolveColorRoles(theme);
  expect(Object.keys(colors).sort()).toEqual(Object.keys(colorRoleNames).sort());
  for (const [role, variable] of Object.entries(tokens)) {
    const color = colors[role as ColorRole];
    expect(declarations).toContain(`${variable}: ${color};`);
    const reference = roleColorSchema.parse("role:" + role);
    expect(resolveRoleColor(reference, colors)).toBe(color);
  }
});

it("keeps literal HEX colors and only resolves supported references", () => {
  const colors = resolveColorRoles("miracle");
  expect(resolveRoleColor(roleColorSchema.parse("#aA1122"), colors)).toBe("#aA1122");
  for (const value of ["accent", "role:", "role:constructor", "role:magic", "role:text ", "#fff"]) {
    expect(resolveRoleColor(value, colors)).toBe(value);
    expect(roleColorSchema.safeParse(value).success).toBe(false);
  }
});

it("resolves shared defaults, theme changes and canvas contrast without mutating defaults", () => {
  const project = {
    accent: "#EE0000",
    themes: { "material-light": { accent: "#BB0000", background: "#111111" } },
  };
  const dark = resolveColorRoles("miracle", project, "#ffffff");
  expect(dark).toMatchObject({
    accent: "#EE0000",
    background: "#ffffff",
    text: chartSurfaceColors("#ffffff").text,
    muted: chartSurfaceColors("#ffffff").muted,
  });
  const light = resolveColorRoles("material-light", project, "#ffffff");
  expect(light).toMatchObject({
    accent: "#BB0000",
    background: "#111111",
    text: chartSurfaceColors("#111111").text,
    card: "#f3edf7",
  });
  expect(light).not.toHaveProperty("themes");
  const explicit = resolveColorRoles("material-light", { ...project, text: "#BBCDEE" });
  expect(explicit.text).toBe("#BBCDEE");
  expect(resolveColorRoles("material-light").accent).toBe("#6750a4");
});
