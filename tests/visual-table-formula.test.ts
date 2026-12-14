import { describe, expect, it } from "vitest";
import {
  inferVisualFormulaType,
  visualFormulaCatalog,
  visualFormulaOperators,
} from "../src/shared/visual-formula-catalog";
import {
  parseVisualTableFormula,
  rebindVisualFormulaReferences,
  visualFormulaColumnReferences,
  visualFormulaDependencies,
} from "../src/shared/visual-table-formula";
import type { VisualTableColumn } from "../src/shared/visual-table";

const columns: VisualTableColumn[] = [
  { id: "brand", name: "BMW", type: "text" },
  { id: "amount", name: "Сумма", type: "number" },
  { id: "flag", name: "Активен", type: "boolean" },
];
const parse = (expression: string) =>
  parseVisualTableFormula(expression, columns);

describe("visual table formula parser", () => {
  it("parses a case-insensitive IF predicate and keeps the wildcard pattern literal", () => {
    const node = parse(`IF("BMW" ilike '%козел', 'yes', 'no')`);
    expect(node).toEqual({
      kind: "call",
      name: "if",
      window: false,
      args: [
        {
          kind: "binary",
          op: "ILIKE",
          left: { kind: "column", id: "brand" },
          right: { kind: "literal", value: "%козел" },
        },
        { kind: "literal", value: "yes" },
        { kind: "literal", value: "no" },
      ],
    });
    expect(visualFormulaDependencies(node)).toEqual(["brand"]);
    expect(inferVisualFormulaType(node, columns)).toBe("text");
  });

  it("keeps escaped text, NOT predicates, comparisons and logical operators in order", () => {
    const node = parse(
      `"BMW" NOT LIKE 'О''Нил' OR Сумма BETWEEN 1 AND 2 AND Активен IS NOT NULL`,
    );
    expect(node).toMatchObject({
      op: "OR",
      left: { op: "NOT", value: { op: "LIKE", right: { value: "О'Нил" } } },
      right: {
        op: "AND",
        left: { kind: "between", low: { value: "1" }, high: { value: "2" } },
        right: { op: "NOT", value: { op: "IS NULL" } },
      },
    });
    expect(visualFormulaDependencies(node)).toEqual([
      "brand",
      "amount",
      "flag",
    ]);
  });

  it("rebinds bare columns named like SQL keywords while retaining operators and strings", () => {
    const before: VisualTableColumn[] = ["ILIKE", "AND", "NOT"].map((name) => ({
      id: name.toLowerCase(),
      name,
      type: "text",
    }));
    const after = before.map((column) => ({
      ...column,
      name: "Поле " + column.name,
    }));
    const expression = `IF(ILIKE ILIKE '%AND' AND NOT IS NULL, AND, NOT)`;
    const ids = ["ilike", "not", "and", "not"];
    expect(
      visualFormulaDependencies(parseVisualTableFormula(expression, before)),
    ).toEqual(ids);
    expect(
      visualFormulaColumnReferences(expression, before).map(
        ({ columnId }) => columnId,
      ),
    ).toEqual(ids);
    const rewritten = rebindVisualFormulaReferences(expression, before, after);
    expect(rewritten).toBe(
      `IF("Поле ILIKE" ILIKE '%AND' AND "Поле NOT" IS NULL, "Поле AND", "Поле NOT")`,
    );
    expect(
      visualFormulaDependencies(parseVisualTableFormula(rewritten, after)),
    ).toEqual(ids);
  });

  it("validates every catalog example and keeps aggregate metadata in sync", () => {
    for (const [name, definition] of visualFormulaCatalog) {
      const call = parse(definition.example);
      expect(call).toMatchObject({
        kind: "call",
        name,
        window: Boolean(definition.aggregate),
      });
      if (definition.resultType)
        expect(inferVisualFormulaType(call, columns)).toBe(
          definition.resultType,
        );
      if (definition.template)
        expect(() =>
          parse(`${name}(${definition.template.join(", ")})`),
        ).not.toThrow();
    }
    for (const operator of visualFormulaOperators)
      expect(() => parse(operator.example)).not.toThrow();
  });

  it("normalizes all-row counts and permits sibling aggregates and conditional sums", () => {
    expect(parse("COUNT(*)")).toEqual(parse("COUNT()"));
    expect(parse("COUNT(*)")).toEqual(parse("COUNT(1)"));
    expect(parse("SUM(Активен) + AVG(Сумма)")).toMatchObject({
      op: "+",
      left: { name: "sum", window: true },
      right: { name: "avg", window: true },
    });
    expect(parse("SUM(NULL)")).toMatchObject({ name: "sum", window: true });
    expect(parse("SUM(CASE WHEN Активен THEN Сумма ELSE 0 END)")).toMatchObject(
      {
        args: [{ name: "if", window: false }],
      },
    );
  });

  it.each([
    [`ILIKE("BMW", '%кот')`, /между текстом и шаблоном/],
    [
      `IF("BMW" ilike "%кот", 1, 0)`,
      /«ilike» \(позиция 10\).*одинарные кавычки/,
    ],
    [`"BMW" ILIKE '%кот`, /Закройте текст.*позиции 13/],
    [`"BMW" LIKE 42`, /текстовый шаблон.*одинарных кавычках/],
    [`Сумма ILIKE '%кот'`, /нужен текст.*Сумма.*Число/],
    ["IF(TRUE, 1, )", /IF.*аргумент №3/],
    ["IF(TRUE, 1)", /IF принимает 3 аргумента, указано 2/],
    ['SUM("BMW")', /SUM ожидает число.*BMW.*Текст/],
    ["AVG(Активен)", /AVG ожидает число.*Активен.*Да \/ нет/],
    ["SUM(ABS(MAX(Сумма)))", /Нельзя вкладывать агрегатные функции/],
    ["ROUND(Сумма, 1.000000000000000001)", /Точность ROUND.*целым числом/],
    ["ROUND(Сумма, -39)", /от −38 до 38/],
    ["LEFT(BMW, 1.5)", /Аргумент №2 в LEFT.*целым числом/],
    [
      "SUBSTRING(BMW, 2, Активен)",
      /SUBSTRING ожидает целое число в аргументе №3/,
    ],
    ["Сумма BETWEEN 1", /Укажите AND между границами BETWEEN/],
    ["CASE WHEN Активен THEN Сумма", /Завершите CASE словом END/],
    ["Сумма IN ()", /хотя бы одно значение/],
    ["Сумма IS 42", /После IS или IS NOT укажите NULL/],
  ])("diagnoses %s", (source, message) => {
    expect(() => parse(source)).toThrow(message);
  });
});
