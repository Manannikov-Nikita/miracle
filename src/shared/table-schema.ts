import { z } from "zod";
import { roleColorSchema } from "./color-roles.js";
import {
  tableColumnWidths, tableComparisonOps, tableFontSize, tableHexColorPattern, tablePalette, type TableColor,
} from "./tableTypes.js";
import { textStyleSchema } from "./text-style.js";
import { uniqueSortColumns } from "./table-sort.js";
import { outputFormatRuleSchema, tableFormatLimit } from "./visual-table-format.js";

const field = z.string().min(1).max(10000);
const sortKey = z.object({ column: field, direction: z.enum(["asc", "desc"]) });
const color = z.enum(Object.keys(tablePalette) as TableColor[]);
const hexColor = z.string().regex(tableHexColorPattern);
const fontSize = z
  .number()
  .min(tableFontSize.min)
  .max(tableFontSize.max)
  .optional();
const appearance = z
  .object({
    headerBackground: roleColorSchema.optional(),
    headerColor: roleColorSchema.optional(),
    headerFontFamily: textStyleSchema.shape.fontFamily,
    headerFontSize: fontSize,
    headerAlign: textStyleSchema.shape.textAlign,
    rowBackground: roleColorSchema.optional(),
    rowColor: roleColorSchema.optional(),
    rowFontFamily: textStyleSchema.shape.fontFamily,
    rowFontSize: fontSize,
    rowAlign: textStyleSchema.shape.textAlign,
    striped: z.boolean().optional(),
    alternateBackground: roleColorSchema.optional(),
    verticalLines: z.boolean().optional(),
    horizontalLines: z.boolean().optional(),
  })
  .strict();
const aggregate = z.enum(["sum", "avg", "min", "max", "count"]);
const uniqueFields = z
  .array(field)
  .max(2000)
  .refine(
    (value) => new Set(value).size === value.length,
    "Столбцы не должны повторяться",
  );
const reshape = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("melt"),
      columns: uniqueFields.refine(
        (value) => value.length > 0,
        "Выберите столбцы значений",
      ),
      keyName: z.string().trim().min(1).max(200).optional(),
      valueName: z.string().trim().min(1).max(200).optional(),
    })
    .strict()
    .refine(
      (value) => (value.keyName ?? "Ключ") !== (value.valueName ?? "Значение"),
      "Имена ключа и значения должны различаться",
    ),
  z
    .object({
      kind: z.literal("pivot"),
      rows: uniqueFields,
      column: field,
      value: field,
      includeValueName: z.boolean().optional(),
    })
    .strict()
    .refine(
      (value) =>
        new Set([...value.rows, value.column, value.value]).size ===
        value.rows.length + 2,
      "Ключи строк, столбец и значение должны различаться",
    ),
]);
const numeric = z
  .string()
  .max(1100)
  .regex(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,4})?$/i)
  .refine(
    (value) => Math.abs(Number(value.split(/[eE]/)[1] ?? 0)) <= 1000,
    "Слишком большой порядок числа",
  );
const column = z.object({
  label: z.string().max(200).optional(),
  hidden: z.boolean().optional(),
  width: z
    .number()
    .int()
    .min(tableColumnWidths.snapshot.min)
    .max(tableColumnWidths.snapshot.max)
    .optional(),
  align: textStyleSchema.shape.textAlign,
  dataType: z.enum(["auto", "date"]).optional(),
  format: z
    .enum([
      "auto",
      "number",
      "compact",
      "percent",
      "percent100",
      "currency",
      "date",
      "datetime",
      "duration",
      "text",
    ])
    .optional(),
  decimals: z.number().int().min(0).max(12).optional(),
  currency: z.enum(["RUB", "USD", "EUR"]).optional(),
  prefix: z.string().max(100).optional(),
  suffix: z.string().max(100).optional(),
  nullText: z.string().max(200).optional(),
  display: z
    .enum(["auto", "color-text", "color-background", "color-scale", "bar"])
    .optional(),
  colorScale: z.strictObject({ min: hexColor, max: hexColor }).optional(),
  thresholds: z
    .array(z.object({
      op: z.enum(tableComparisonOps).optional(),
      value: numeric,
      color: z.union([color, hexColor]),
    }))
    .max(12)
    .optional(),
  mappings: z
    .array(
      z.object({
        value: z.string().max(2000).nullable(),
        text: z.string().max(200),
        color: color.optional(),
      }),
    )
    .max(20)
    .optional(),
  summary: z.enum(["none", "sum", "avg", "min", "max", "count"]).optional(),
});
export const tableSpecSchema = z
  .object({
    version: z.literal(1),
    sourceSchema: z.string().max(1000000),
    formatting: z.array(outputFormatRuleSchema).max(tableFormatLimit).optional(),
    scrollable: z.boolean().optional(),
    nesting: z.strictObject({
      groupBy: uniqueFields,
      column: field,
      root: z.string().max(2000).nullable(),
      multilevel: z.boolean().optional(),
    }).refine((value) => !value.groupBy.includes(value.column),
      "Столбец корневой строки не должен входить в ключ группы").optional(),
    appearance: appearance.optional(),
    columns: z
      .record(field, column)
      .refine(
        (value) => Object.keys(value).length <= 2000,
        "Слишком много столбцов",
      )
      .optional(),
    order: z.array(field).max(2000).optional(),
    filters: z
      .array(
        z.object({
          column: field,
          op: z.enum(["contains", ...tableComparisonOps, "isNull", "notNull"]),
          value: z.string().max(2000).optional(),
        }),
      )
      .max(20)
      .optional(),
    sort: sortKey
      .extend({ thenBy: z.array(sortKey.strict()).min(1).max(1999).optional() })
      .refine(uniqueSortColumns, "Столбцы сортировки не должны повторяться.")
      .optional(),
    pivot: z
      .object({ row: field, column: field, value: field, aggregate })
      .optional(),
    reshape: reshape.optional(),
    density: z.enum(["compact", "comfortable"]).optional(),
    frozenColumns: z.number().int().min(0).max(3).optional(),
    wrap: z.boolean().optional(),
  })
  .refine(
    (value) => !value.pivot || !value.reshape,
    "Нельзя одновременно использовать сводную таблицу и изменение формы",
  );
