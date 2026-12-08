import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DatabaseSync } from "node:sqlite";

const usage = `Usage: node scripts/generate-test-project.mjs [--project DIR] [--rows 240..20000] [--seed 0..4294967295] [--by-district]
--by-district also produces a board, presentation and executable notebook for each of the six districts.
Defaults: .local/test-stand/project, 4800 rows, seed 42. A matching existing project is reused with all edits.`;

function integer(text, min, max, name) {
  const value = Number(text);
  if (
    !/^\d+$/.test(text) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return value;
}

async function reusable(project, config) {
  const stat = await lstat(project).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory())
    throw new Error(`Expected a project directory: ${project}`);
  const entries = await readdir(project);
  if (!entries.length) return false;
  const sqlite = join(project, "data", "apartments.sqlite");
  if (
    (
      await lstat(sqlite).catch((error) => {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      })
    )?.isFile()
  ) {
    const db = new DatabaseSync(sqlite, { readOnly: true });
    try {
      if (
        db
          .prepare(
            "SELECT 1 FROM sqlite_schema WHERE name='miracle_fixture' AND type='table'",
          )
          .get()
      ) {
        const saved = db.prepare("SELECT * FROM miracle_fixture").get();
        if (
          saved?.version === config.version &&
          saved.rows === config.rows &&
          saved.seed === config.seed &&
          Boolean(saved.by_district) === config.byDistrict
        )
          return true;
      }
    } finally {
      db.close();
    }
  }
  throw new Error(
    `Directory already contains a different project. Choose a new --project path: ${project}`,
  );
}

async function buildParquet(stage) {
  const { DuckDBInstance } = await import("@duckdb/node-api");
  const cwd = process.cwd();
  process.chdir(stage);
  try {
    const db = await DuckDBInstance.create(":memory:", { threads: "1" });
    try {
      const connection = await db.connect();
      try {
        await connection.run(`COPY (SELECT * FROM read_csv('data/apartments.csv', header = true, columns = {
          'sale_id':'VARCHAR', 'month':'VARCHAR', 'district':'VARCHAR', 'market':'VARCHAR', 'rooms':'INTEGER',
          'area_m2':'DOUBLE', 'walk_minutes':'INTEGER', 'ask_rub':'BIGINT', 'sale_rub':'BIGINT', 'days_on_market':'INTEGER'
        })) TO 'exports/apartments.parquet' (FORMAT PARQUET)`);
      } finally {
        connection.closeSync();
      }
    } finally {
      db.closeSync();
    }
  } finally {
    process.chdir(cwd);
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      project: { type: "string", default: ".local/test-stand/project" },
      rows: { type: "string", default: "4800" },
      seed: { type: "string", default: "42" },
      "by-district": { type: "boolean", default: false },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(usage);
  const project = resolve(values.project);
  const config = {
    version: 1,
    rows: integer(values.rows, 240, 20000, "--rows"),
    seed: integer(values.seed, 0, 0xffffffff, "--seed"),
    byDistrict: values["by-district"],
  };
  if (await reusable(project, config)) return console.log(`Reused ${project}`);
  await mkdir(dirname(project), { recursive: true });
  const stage = await mkdtemp(join(dirname(project), `.${basename(project)}-`));
  try {
    execFileSync(
      "python3",
      [
        "-B",
        join(import.meta.dirname, "test-project/build.py"),
        String(config.rows),
        String(config.seed),
        String(config.version),
        config.byDistrict ? "1" : "0",
      ],
      {
        cwd: stage,
        stdio: ["ignore", "inherit", "inherit"],
      },
    );
    await buildParquet(stage);
    try {
      await rename(stage, project);
    } catch (error) {
      // Another launch can finish the same immutable seed while this one is preparing it.
      if (
        !["EEXIST", "ENOTEMPTY"].includes(error.code) ||
        !(await reusable(project, config))
      )
        throw error;
      return console.log(`Reused ${project}`);
    }
    const inventory = config.byDistrict
      ? "8 boards · 7 decks / 43 slides · 7 notebooks"
      : "2 boards · 1 deck / 7 slides · 1 notebook";
    console.log(
      `Created ${project} · ${config.rows} sales · ${inventory} · 5 SQL queries`,
    );
  } finally {
    // stage is a private mkdtemp sibling; it ceases to exist once published.
    await rm(stage, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
