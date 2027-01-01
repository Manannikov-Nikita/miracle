import { describe, expect, it } from "vitest";
import {
  evaluateVisualTable,
  evaluateVisualTableSnapshot,
} from "../src/server/visual-table";
import {
  createEmptyVisualTable,
  setVisualTableCell,
  type VisualTableColumn,
  type VisualTableScalar,
} from "../src/shared/visual-table";
import {
  visualFormulaCatalog,
  visualFormulaOperators,
} from "../src/shared/visual-formula-catalog";

function example(formula: string, type: VisualTableColumn["type"] = "number") {
  const table = createEmptyVisualTable();
  table.columns = [
    { id: "name", name: "BMW", type: "text" },
    { id: "qty", name: "Количество", type: "number" },
    { id: "out", name: "Итог", type, formula },
  ];
  table.rows = [
    { id: "one", values: { name: "Я КОЗЕЛ", qty: 1 } },
    { id: "two", values: { name: "козел тут", qty: 2 } },
    { id: "three", values: { name: null, qty: null } },
    { id: "four", values: { name: "козел", qty: 0 } },
  ];
  return table;
}

describe("DuckDB formula help examples", () => {
  const expected: Record<string, VisualTableScalar> = {
    abs: 42,
    round: 12.35,
    ceil: 5,
    floor: 4,
    sqrt: 9,
    power: 8,
    coalesce: 0,
    nullif: null,
    lower: "москва",
    upper: "МОСКВА",
    length: 6,
    trim: "Москва",
    concat: "Москва, Россия",
    contains: true,
    starts_with: true,
    ends_with: true,
    substring: "Мос",
    left: "Мос",
    right: "ва",
    replace: "Москва",
    if: "Есть",
    greatest: 5,
    least: 1,
    sum: 400,
    avg: 100,
    min: 100,
    max: 100,
    count: 4,
    like: true,
    ilike: true,
    "not like": false,
    "not ilike": false,
    "is null": true,
    "is not null": false,
    and: true,
    or: true,
    in: true,
    "not in": false,
    between: true,
    "not between": false,
    "||": "Москва",
    not: true,
    case: "Есть",
  };
  const examples = [
    ...Array.from(visualFormulaCatalog, ([id, entry]) => ({
      id,
      formula: entry.example,
    })),
    ...visualFormulaOperators.map(({ id, example: formula }) => ({
      id,
      formula,
    })),
  ];
  it.each(examples)("executes $formula", async ({ id, formula }) => {
    const value = expected[id];
    expect(value).toBeDefined();
    const type =
      typeof value === "string"
        ? "text"
        : typeof value === "boolean"
          ? "boolean"
          : "number";
    const table = example(formula, type);
    const { rows } = await evaluateVisualTable({ table, validateAll: true });
    const actual = rows[0].values.out;
    expect(
      typeof value === "number" && actual !== null ? Number(actual) : actual,
    ).toBe(value);
  });
});

describe("DuckDB visual formula dialect", () => {
  it("binds the Cyrillic ILIKE pattern and matches suffixes case-insensitively", async () => {
    const table = example(`if("BMW" ilike '%козел', 'yes', 'no')`, "text");
    const result = await evaluateVisualTable({ table, validateAll: true });
    expect(result.rows.map((row) => row.values.out)).toEqual([
      "yes",
      "no",
      "no",
      "yes",
    ]);
    expect(result.sql).not.toContain("%козел");
    expect(result.parameters).toContain("%козел");
  });

  it("applies CASE, SQL null logic and logical operator precedence", async () => {
    const table = example(
      `CASE WHEN "BMW" IS NULL THEN 'empty'
        WHEN "BMW" NOT ILIKE '%КОЗЕЛ' AND Количество NOT IN (0,1) THEN 'other'
        WHEN Количество BETWEEN 1 AND 2 OR Количество IS NOT NULL AND NOT (Количество = 0)
        THEN 'one' ELSE 'zero' END`,
      "text",
    );
    table.columns.push({
      id: "flag",
      name: "Флаг",
      type: "boolean",
      formula: "Количество NOT BETWEEN 1 AND 2 OR Количество IN (1, 3)",
    });
    const result = await evaluateVisualTable({ table, validateAll: true });
    expect(result.rows.map(({ values }) => [values.out, values.flag])).toEqual([
      ["one", true],
      ["other", false],
      ["empty", null],
      ["zero", true],
    ]);
  });

  it("accepts integer expressions in LEFT, RIGHT, SUBSTRING and rejects rounding", async () => {
    const table = example(
      `left('абв', Количество) || substring('где', 2, Количество) || right('жзи', Количество)`,
      "text",
    );
    const page = await evaluateVisualTable({ table });
    expect(page.rows.map((row) => row.values.out)).toEqual([
      "ади",
      "абдези",
      null,
      "",
    ]);
    table.rows![0].values.qty = "1.5";
    await expect(evaluateVisualTable({ table })).rejects.toThrow(/целое число/);
  });

  it("normalizes numeric and string 0/1 in cells, edits and filters", async () => {
    let table = example("NOT Флаг", "boolean");
    table.columns.push({ id: "flag", name: "Флаг", type: "boolean" });
    [0, "0", 1, "1"].forEach((value, i) => {
      table.rows![i].values.flag = value;
    });
    const original = await evaluateVisualTable({ table });
    expect(original.rows.map((row) => row.values.out)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    table = setVisualTableCell(table, "one", "flag", "1");
    table.filters = [{ columnId: "flag", op: "eq", value: "1" }];
    const filtered = await evaluateVisualTable({ table });
    expect(filtered.rows.map(({ id }) => id)).toEqual(["one", "three", "four"]);
  });
});

describe("Visual table validation and previews", () => {
  it.each([
    ["if(true, 1, 9007199254740993 / 2)", "if(false, 1, 9007199254740993 / 2)"],
    [
      "coalesce(1, 9007199254740993 / 2)",
      "coalesce(NULL, 9007199254740993 / 2)",
    ],
    [
      "if(true, 1 / 1, 0.1234567890123456789)",
      "if(false, 1 / 1, 0.1234567890123456789)",
    ],
  ])(
    "checks precision only in selected branches of %s",
    async (safe, unsafe) => {
      const table = example(safe);
      const result = await evaluateVisualTable({ table, validateAll: true });
      expect(Number(result.rows[0].values.out)).toBe(1);
      table.columns[2].formula = unsafe;
      await expect(evaluateVisualTable({ table })).rejects.toThrow(/точност/);
    },
  );

  it("keeps all-NULL formulas and their typed overrides valid for every type", async () => {
    let table = example("IF(Количество > 1, NULL, NULL)", "text");
    table.columns.push(
      {
        id: "flag",
        name: "Флаг",
        type: "boolean",
        formula: "coalesce(Итог, NULL)",
      },
      { id: "num", name: "Число", type: "number", formula: "NULL" },
    );
    const original = await evaluateVisualTable({ table, validateAll: true });
    expect(original.rows[0].values).toMatchObject({
      out: null,
      flag: null,
      num: null,
    });
    table.columns[3].formula = "COALESCE(NULL, NULL)";
    table = setVisualTableCell(table, "one", "out", "текст");
    table = setVisualTableCell(table, "one", "flag", true);
    table = setVisualTableCell(table, "one", "num", "1");
    const edited = await evaluateVisualTable({ table, validateAll: true });
    expect(edited.rows[0].values).toMatchObject({
      out: "текст",
      flag: true,
      num: "1",
    });
    expect(edited.rows[1].values).toMatchObject({
      out: null,
      flag: null,
      num: null,
    });
  });

  it("detects an incompatible formula even with overrides and no visible rows", async () => {
    let table = example("Количество > 0");
    table = setVisualTableCell(table, "one", "out", "1");
    table.filters = [{ columnId: "qty", op: "gt", value: "20" }];
    await expect(
      evaluateVisualTable({ table, validateAll: true }),
    ).rejects.toThrow(/тип/i);
  });

  it.each(["1 / 0", "0 / 0", "-1 / 0"])(
    "rejects %s before JSON conversion",
    async (formula) => {
      const table = example(formula);
      await expect(evaluateVisualTable({ table })).rejects.toThrow(/NULLIF/);
      await expect(evaluateVisualTableSnapshot({ table })).rejects.toThrow(
        /NULLIF/,
      );
    },
  );

  it("does not give a division hint for unsafe integers", async () => {
    const table = example("power(2, 60)");
    await expect(
      evaluateVisualTable({ table, validateAll: true }),
    ).rejects.toThrow(/потери точности\.$/);
  });

  it("validates hidden rows before filters and pagination, including UTF-16 length", async () => {
    const table = example("1 / Количество");
    table.filters = [{ columnId: "qty", op: "gt", value: "0" }];
    const page = await evaluateVisualTable({ table, limit: 1 });
    expect(page.rows[0].values.out).toBe(1);
    await expect(
      evaluateVisualTable({ table, limit: 1, validateAll: true }),
    ).rejects.toThrow(/строка 4.*NULLIF/);
    await expect(
      evaluateVisualTableSnapshot({ table, validateAll: true }),
    ).rejects.toThrow(/строка 4.*NULLIF/);
    table.columns[2].type = "text";
    table.columns[2].formula = `"BMW" || "BMW"`;
    table.rows![3].values.name = "😀".repeat(2501);
    await expect(
      evaluateVisualTable({ table, limit: 1, validateAll: true }),
    ).rejects.toThrow(/строка 4.*10 000/);
    await expect(
      evaluateVisualTableSnapshot({ table, validateAll: true }),
    ).rejects.toThrow(/строка 4.*10 000/);
  });

  it.each(["range", "summary", "avg"])(
    "rejects non-finite off-page %s values",
    async (mode) => {
      const table = example("1 / Количество");
      if (mode === "summary") table.columns[2].summary = "sum";
      if (mode === "avg") table.columns[2].summary = "avg";
      const rangeColumns = mode === "range" ? ["out"] : [];
      await expect(
        evaluateVisualTable({ table, limit: 1, rangeColumns }),
      ).rejects.toThrow(/NULLIF/);
    },
  );

  it("aborts queued and active evaluations without reserving a slot", async () => {
    const table = example("Количество + 1");
    const controller = new AbortController();
    const pending = Array.from({ length: 3 }, () =>
      evaluateVisualTable({ table, signal: controller.signal }),
    );
    controller.abort();
    await Promise.all(
      pending.map((request) =>
        expect(request).rejects.toMatchObject({ name: "AbortError" }),
      ),
    );
    expect((await evaluateVisualTable({ table })).rows).toHaveLength(4);
  });

  it("signals when a chart needs to fall back to bounded pages", async () => {
    const table = example(`'${"文".repeat(1000)}'`, "text");
    table.columns.push({
      id: "big",
      name: "Большой",
      type: "text",
      formula: `CONCAT(${Array(7).fill("Итог").join(", ")})`,
    });
    table.rows = Array.from({ length: 900 }, (_, i) => ({
      id: String(i),
      values: {},
    }));
    await expect(evaluateVisualTableSnapshot({ table })).rejects.toMatchObject({
      code: "VISUAL_TABLE_SNAPSHOT_TOO_LARGE",
    });
    expect((await evaluateVisualTable({ table, limit: 1 })).rows).toHaveLength(
      1,
    );
  });

  it("previews the original formula with final ordering and streams lossless edited rows", async () => {
    let table = example("Количество * 2");
    table.columns.push(
      { id: "extra", name: "Другой", type: "number", formula: "Итог * 10" },
      {
        id: "big",
        name: "Точное",
        type: "number",
        formula: "12345678901234567890.012345",
      },
      { id: "count", name: "Всего", type: "number", formula: "COUNT()" },
      { id: "test", name: "Проверка", type: "boolean", formula: "Итог > 10" },
    );
    table = setVisualTableCell(table, "one", "out", "15");
    table.filters = [{ columnId: "out", op: "gt", value: "1" }];
    table.sort = { columnId: "out", direction: "desc" };
    const result = await evaluateVisualTable({
      table,
      previewColumnId: "out",
      validateAll: true,
    });
    expect(result.rows.map(({ id }) => id)).toEqual(["one", "two"]);
    expect(result.rows[0]).toMatchObject({
      formulaValue: "2",
      values: {
        out: "15",
        extra: "150",
        big: "12345678901234567890.012345",
        count: "4",
        test: true,
      },
    });
    expect(await evaluateVisualTableSnapshot({ table })).toEqual({
      rows: result.rows.map(({ values }) =>
        table.columns.map((column) => values[column.id]),
      ),
    });
  });
});
