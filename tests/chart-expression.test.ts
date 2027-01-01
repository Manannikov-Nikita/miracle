import { describe, expect, it } from "vitest";
import {
  CHART_EXPRESSION_LIMIT,
  chartExpressionColumn,
  compileChartExpression,
} from "../src/shared/chart-expression";
import { decimal } from "../src/shared/tableModel";
import type { Cell, Column } from "../src/shared/types";

const columns: Column[] = [
  { id: "sales", name: "Выручка", type: "Decimal(38, 6)" },
  { id: "orders", name: "Заказы", type: "UInt64" },
  { id: "clients", name: "Имя клиента", type: "String" },
];
const rows: Cell[][] = [
  ["12.1", 1, null],
  ["17.9", 5, "Анна"],
  [null, 0, "Иван"],
];
const compile = (expression: string) => compileChartExpression(expression, columns);

describe("aggregate expressions for chart groups", () => {
  it("divides group totals, recalculating independently for each set of rows", () => {
    const value = compile("sum(выручка) / SUM(Заказы)");
    expect(value(rows)).toBe("5");
    expect(value(rows.slice(0, 1))).toBe("12.1");
    expect(value([["15.25", 0, "Анна"]])).toBeNull();
    expect(value([])).toBeNull();
  });

  it("uses SQL null rules, including the distinction between counting values and rows", () => {
    expect(compile("count(*)")(rows)).toBe("3");
    expect(compile("count(Имя клиента)")(rows)).toBe("2");
    expect(compile("count(*)")([])).toBe("0");
    expect(compile("-(sum(Выручка) + 1) * 0")(rows.slice(2))).toBeNull();
    expect(compile("1 + sum(Выручка) / (count(*) - 3)")(rows)).toBeNull();
  });

  it("supports all numeric aggregates and arithmetic precedence", () => {
    expect(compile("avg([Выручка]) + min(Заказы) - max(Заказы)")(rows)).toBe("10");
    expect(compile("median(Выручка) - 2 * median(Заказы)")(rows)).toBe("13");
    expect(compile("−(sum(Выручка) / +2) + 3,5 * .5")(rows)).toBe("-13.25");
    expect(compile("sum(Выручка) / 5 / 2 - 1 - 2")(rows)).toBe("0");
  });

  it("quotes punctuation and resolves stable IDs even across display renames", () => {
    const sales = { ...columns[0], name: "Итого (₽) [нетто]" };
    const escaped = chartExpressionColumn(sales);
    expect(escaped).toBe("[Итого (₽) [нетто]]]");
    expect(compileChartExpression(`sum(${escaped})`, [sales])(rows)).toBe("30");
    const duplicate = { ...columns[1], id: "pivot:orders]", name: sales.name };
    const ambiguous = [sales, duplicate];
    expect(() => compileChartExpression(`sum(${escaped})`, ambiguous)).toThrow(/несколько/i);
    const stable = chartExpressionColumn(duplicate, ambiguous);
    expect(stable).toBe("@[pivot:orders]]]");
    const renamed = [sales, { ...duplicate, name: "Количество" }];
    expect(compileChartExpression(`sum(${stable})`, renamed)(rows)).toBe("6");
    expect(compile("sum(@[sales]) - sum(Выручка)")(rows)).toBe("0");
  });

  it("preserves decimal precision through intermediate calculations and bounds the wire result", () => {
    expect(compile("sum(Выручка) - 9007199254740993")([["9007199254740993.1"]])).toBe("0.1");
    expect(compile("sum(Выручка) - .3")([["0.1"], ["0.2"]])).toBe("0");
    const third = compile("1 / count(*)")(rows);
    expect(third).toBe("0." + "3".repeat(38));
    const power = compile("1e1000 * min(Заказы)")(rows.slice(0, 1));
    expect(power).toBe("1e+1000");
    expect(decimal(power)?.e).toBe(1000);
    expect(() => compile("1 / (1e1000 * count(*))")(rows)).toThrow(/диапазон/);
    expect(() => compile("1e-1000 / count(*)")(rows)).toThrow(/диапазон/);
  });

  it.each([
    "", "sum()", "sum(*)", "min(Имя клиента)", "avg(нет поля)", "max(@[Нет])",
    "sum(Выручка) +", "sum(max(Выручка))", "count([не закрыт)", "sum(Заказы",
    "sum(Заказы) * (1 + 2", "sum(Выручка) + 1e1001", "sum(Заказы) || 0",
    "globalThis.run()", "count(*);foo()", "constructor(Выручка)", "sum(Выручка)^2",
    "-".repeat(65) + "count(*)", "1".repeat(CHART_EXPRESSION_LIMIT + 1),
  ])("rejects invalid formulas at compile time: %s", expression => {
    expect(() => compile(expression)).toThrow(/[а-яё]/i);
  });

  it("bounds aggregate cost and reuses the same aggregate within a group", () => {
    const fields = Array.from({ length: 13 }, (_, i) => ({ id: String(i), name: "c" + i, type: "Int32" }));
    const formula = fields.map(c => `sum(${c.name})`).join("+");
    expect(() => compileChartExpression(formula, fields)).toThrow(/агрегат/);
    expect(compile(Array(13).fill("sum(Выручка)").join("+"))(rows)).toBe("390");
  });
});
