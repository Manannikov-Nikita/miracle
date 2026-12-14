import { z } from "zod";
import { JDBC_MAX_JARS, jdbcDriverClassError } from "../shared/jdbc.js";
import { clickhouseOptionsSchema } from "./clickhouseOptions.js";
import { trinoOptionsSchema } from "./trinoOptions.js";
export {
  dateRangeSchema,
  sourceSchema,
  boardEdgeAppearanceSchema,
  boardEdgePointSchema,
  boardDocumentSchema,
  boardKindSchema,
  presentationSlideSchema,
} from "../shared/board-schema.js";
export const jdbcOptionsSchema = z
  .object({
    jars: z
      .array(
        z
          .object({
            name: z
              .string()
              .min(5)
              .max(255)
              .regex(/^[^/\\\u0000-\u001f]+\.jar$/i),
            sha256: z.string().regex(/^[a-f0-9]{64}$/),
          })
          .strict(),
      )
      .min(1)
      .max(JDBC_MAX_JARS)
      .refine(
        (jars) => new Set(jars.map((jar) => jar.sha256)).size === jars.length,
      ),
    driverClass: z
      .string()
      .trim()
      .refine((value) => !jdbcDriverClassError(value))
      .optional(),
  })
  .strict();
export const connectionSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    engine: z.enum(["clickhouse", "trino", "jdbc"]),
    url: z.string().max(2000),
    username: z.string().max(200),
    password: z.string().max(10000).optional(),
    database: z.string().max(200).optional(),
    catalog: z.string().max(200).optional(),
    schema: z.string().max(200).optional(),
    clickhouse: clickhouseOptionsSchema.optional(),
    trino: trinoOptionsSchema.optional(),
    jdbc: jdbcOptionsSchema.optional(),
  })
  .strict();
