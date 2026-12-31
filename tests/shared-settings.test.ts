import { describe, expect, it } from "vitest";
import {
  MAX_SHARED_SETTINGS_BYTES,
  SHARED_SETTINGS_PATH,
  parseSharedSettings,
  stringifySharedSettings,
  type SharedSettings,
  type SharedSettingsState,
} from "../src/shared/shared-settings";
import {
  MAX_PALETTE_COLORS,
  MAX_PALETTE_NAME_LENGTH,
} from "../src/shared/chart-appearance";
import { defaultSqlFormat } from "../src/shared/sql-format/preferences";
import {
  defaultFonts,
  defaultTextStyles,
  fontPreferencesSchema,
} from "../src/shared/font-preferences";

const color = { id: "c", name: "Мята", color: "#AABBCC" };
const chart = { id: "p", name: "График", colors: ["#123abc"] };
const palettes = { colors: [color], sets: [chart] };

function expectInvalid(input: unknown, reason: RegExp) {
  expect(() => parseSharedSettings(JSON.stringify(input))).toThrow(reason);
  expect(() => stringifySharedSettings(input as SharedSettings)).toThrow(
    reason,
  );
}

describe("shared settings files", () => {
  it("round-trips role-only overrides and rejects invalid colors and unknown keys", () => {
    const colorRoles = {
      positive: "#23Bbaa",
      themes: { blueprint: { text: "#111111" } },
    };
    const settings = { version: 1, colorRoles } as const;
    expect(parseSharedSettings(stringifySharedSettings(settings))).toStrictEqual(settings);
    for (const invalid of [
      { positive: "role:accent" },
      { text: "123456" },
      { text: "#abcd" },
      { other: "#222222" },
      { themes: { miracle: { unknown: "#000000" } } },
      { themes: { "private-value": {} } },
      { themes: { ["__proto__"]: {} } },
    ]) {
      const input = { version: 1, palettes, colorRoles: invalid };
      expectInvalid(input, /colorRoles/);
      expect(() => parseSharedSettings(JSON.stringify(input))).not.toThrow(/private-value/);
    }
  });

  it("uses .mir at the project root and an empty state without a file", () => {
    const empty: SharedSettingsState = {};
    const loaded: SharedSettingsState = {
      source: SHARED_SETTINGS_PATH,
      settings: parseSharedSettings('{"version":1,"sqlFormat":{}}'),
    };
    expect(empty.source).toBeUndefined();
    expect(loaded.source).toBe(".mir");
  });

  it("round-trips sparse SQL layers without adding defaults or dropping false and zero", () => {
    const settings: SharedSettings = {
      version: 1,
      sqlFormat: {
        general: { indent: "tab", alignAliases: true, maxLineLength: 80 },
        duckdb: { alignAliases: false, maxLineLength: 0 },
        clickhouse: { inListWrap: 8, functionCase: "lower" },
        trino: { linesBetweenQueries: 0 },
        jdbc: {},
      },
    };
    const text = stringifySharedSettings(settings);
    expect(text).toContain('\n  "sqlFormat": {');
    expect(JSON.parse(text)).toStrictEqual(settings);
    expect(parseSharedSettings("\uFEFF" + text)).toStrictEqual(settings);
  });

  it("accepts every SQL option, all three sections together and explicit empty sections", () => {
    for (const settings of [
      {
        version: 1,
        sqlFormat: { general: defaultSqlFormat },
        palettes,
        fonts: { ...defaultFonts, code: "fira", table: "local:Моя гарнитура" },
      },
      { version: 1, sqlFormat: {} },
      { version: 1, palettes: { colors: [], sets: [] } },
    ] satisfies SharedSettings[]) {
      expect(
        parseSharedSettings(stringifySharedSettings(settings)),
      ).toStrictEqual(settings);
    }
  });

  it("expands missing roles only in an explicitly supplied fonts section", () => {
    expect(
      parseSharedSettings('{"version":1,"sqlFormat":{}}'),
    ).not.toHaveProperty("fonts");
    const empty = parseSharedSettings('{"version":1,"fonts":{}}');
    expect(empty.fonts).toStrictEqual({
      interface: "sans",
      code: "mono",
      text: "sans",
      shape: "sans",
      table: "sans",
    });
    const partial = {
      code: "robotoMono",
      interface: "local:Пример Sans",
      shape: "caveat",
    };
    const settings = parseSharedSettings(
      JSON.stringify({ version: 1, fonts: partial }),
    );
    expect(settings).toStrictEqual({
      version: 1,
      fonts: { ...defaultFonts, ...partial },
    });
    expect(JSON.parse(stringifySharedSettings(settings))).toStrictEqual(
      settings,
    );
    expect(fontPreferencesSchema.shape.interface.parse("onest")).toBe("onest");
    expect(fontPreferencesSchema.shape.text.parse("local:Text 2")).toBe(
      "local:Text 2",
    );
  });

  it("round-trips separate board and presentation text styles in the fonts section", () => {
    const board = defaultTextStyles.map((style, index) =>
      index === 1
        ? { name: "Подпись", fontSize: 18, fontFamily: "local:PT Sans" as const, textColor: "#Ab12cD" }
        : style,
    );
    const presentation = defaultTextStyles.map((style, index) =>
      index === 1 ? { ...style, textColor: "role:accent" } : style,
    );
    for (const textStyles of [{ board }, { presentation }, { board, presentation }]) {
      const settings: SharedSettings = { version: 1, fonts: { ...defaultFonts, textStyles } };
      expect(parseSharedSettings(stringifySharedSettings(settings))).toStrictEqual(settings);
    }
  });

  it("rejects malformed, ambiguous or incomplete text scales without importing other sections", () => {
    const replaceBody = (patch: Record<string, unknown>) => defaultTextStyles.map((style, index) =>
      index === 1 ? { ...style, ...patch } : style,
    );
    for (const board of [
      defaultTextStyles.slice(1),
      [...defaultTextStyles, { name: "Extra", fontSize: 120 }],
      replaceBody({ name: " " }),
      replaceBody({ name: "A".repeat(33) }),
      replaceBody({ name: "Две\nстроки" }),
      replaceBody({ name: " SMALL " }),
      replaceBody({ fontSize: 14 }),
      replaceBody({ fontSize: 7 }),
      replaceBody({ fontSize: 145 }),
      replaceBody({ fontFamily: "unknown" }),
      replaceBody({ textColor: "role:unknown" }),
      replaceBody({ textColor: "transparent" }),
      replaceBody({ textColor: "#123" }),
      replaceBody({ unrelated: true }),
    ]) {
      expectInvalid({ version: 1, palettes, fonts: { textStyles: { board } } }, /fonts/);
    }
    expectInvalid({ version: 1, fonts: { textStyles: { other: defaultTextStyles } } }, /fonts/);
  });

  it.each([
    null,
    [],
    { editor: "mono" },
    { interface: "caveat" },
    { code: "local:Code" },
    { code: "serif" },
    { shape: "fira" },
    { text: 'local:Name", cursive' },
    { table: "local:Bad\u200BFont" },
    { interface: "local:" + "A".repeat(129) },
    { shape: "local:  " },
  ])(
    "rejects unknown font roles and fonts inappropriate for the role %#",
    (fonts) => {
      expectInvalid({ version: 1, palettes, fonts }, /fonts/);
    },
  );

  it("preserves palette order, empty chart palettes and repeated chart colors", () => {
    const settings = parseSharedSettings(
      JSON.stringify({
        version: 1,
        palettes: {
          colors: [
            { ...color, color: " #abC " },
            { id: "c2", name: "", color: "#000" },
          ],
          sets: [
            {
              ...chart,
              name: "  График  ",
              colors: ["#123ABC", "abc", "#123abc"],
            },
            { id: "empty", name: "Новая", colors: [] },
          ],
        },
      }),
    );
    expect(settings).toStrictEqual({
      version: 1,
      palettes: {
        colors: [color, { id: "c2", name: "#000000", color: "#000000" }],
        sets: [
          { ...chart, colors: ["#123abc", "#aabbcc", "#123abc"] },
          { id: "empty", name: "Новая", colors: [] },
        ],
      },
    });
  });

  it("requires a supported version, a section and an exact file structure", () => {
    expectInvalid({ palettes }, /version/);
    expectInvalid({ version: 2, palettes }, /version/);
    expectInvalid({ version: 1 }, /хотя бы один/);
    expectInvalid({ version: 1, palettes, other: 1 }, /только поля/);
    for (const invalid of [
      { colors: [] },
      { sets: [] },
      { ...palettes, extra: true },
      null,
    ])
      expectInvalid({ version: 1, palettes: invalid }, /palettes/);
  });

  it.each([
    null,
    [],
    { postgres: {} },
    { general: false },
    { clickhouse: { indent: 9 } },
    { trino: { unknown: true } },
    { duckdb: { maxLineLength: 19 } },
    { jdbc: { keywordCase: "camel" } },
    { general: { disabled: "false" } },
    { general: { alignSelect: true, alignAliases: null } },
    { general: { ["__proto__"]: true } },
  ])(
    "rejects malformed or unsupported SQL overrides %# without partial imports",
    (sqlFormat) => {
      expectInvalid({ version: 1, sqlFormat, palettes }, /sqlFormat/);
    },
  );

  it("rejects incomplete or duplicate saved colors, including normalized duplicates", () => {
    for (const colors of [
      [{ ...color, extra: true }],
      [{ ...color, id: "" }],
      [{ ...color, name: "я".repeat(MAX_PALETTE_NAME_LENGTH + 1) }],
      [{ ...color, color: "transparent" }],
      [color, { ...color, color: "#000" }],
      [color, { ...color, id: "c2", color: "#abc" }],
      Array.from({ length: MAX_PALETTE_COLORS + 1 }, (_, i) => ({
        ...color,
        id: String(i),
        color: "#" + String(i).padStart(6, "0"),
      })),
    ])
      expectInvalid(
        { version: 1, palettes: { ...palettes, colors } },
        /палитр|colors/,
      );
  });

  it("rejects invalid chart palette IDs, names, entries and sizes", () => {
    for (const sets of [
      [{ ...chart, id: " " }],
      [{ ...chart, id: "x".repeat(201) }],
      [{ ...chart, name: " " }],
      [{ ...chart, name: "я".repeat(MAX_PALETTE_NAME_LENGTH + 1) }],
      [{ ...chart, extra: 1 }],
      [{ ...chart, colors: ["#12345678"] }],
      [{ ...chart, colors: Array(MAX_PALETTE_COLORS + 1).fill("#123456") }],
      [chart, chart],
    ])
      expectInvalid(
        { version: 1, palettes: { ...palettes, sets } },
        /палитр|sets/,
      );
  });

  it("never includes file contents in parse or validation errors", () => {
    for (const text of [
      "private-value",
      '{"version":1,"private-value":true}',
      '{"version":1,"fonts":{"code":"private-value"}}',
      '{"version":1,"sqlFormat":{"general":{"indent":"private-value"}}}',
    ]) {
      expect(() => parseSharedSettings(text)).toThrow(/[а-я]/i);
      expect(() => parseSharedSettings(text)).not.toThrow(/private-value/);
    }
  });

  it("limits both directions by UTF-8 bytes, including whitespace", () => {
    const json = JSON.stringify({ version: 1, palettes });
    const bytes = new TextEncoder().encode(json).length;
    const text = json + " ".repeat(MAX_SHARED_SETTINGS_BYTES - bytes);
    expect(parseSharedSettings(text).palettes).toEqual(palettes);
    expect(() => parseSharedSettings(text + " ")).toThrow(/1 МБ/);
    const colors = [
      { ...color, id: "я".repeat(MAX_SHARED_SETTINGS_BYTES / 2) },
    ];
    expect(() =>
      stringifySharedSettings({
        version: 1,
        palettes: { ...palettes, colors },
      }),
    ).toThrow(/1 МБ/);
  });
});
