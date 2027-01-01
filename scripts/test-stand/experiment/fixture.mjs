import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  analyticsBoard,
  analyticsWorkload,
  panelBlocks,
  panelSize,
} from "../../benchmark-board/analytics-fixture.ts";
import { reference, strata } from "./reference.mjs";

const protocol = `# Пререгистрация E24. Оформление заказа

Задача — решить, запускать ли обе механики одновременно. A — контроль, B — только X (короткая форма), C — только Y (баннер доставки), D — X и Y. Единица рандомизации и анализа — пользователь. Доли трафика по платформам намеренно различаются между вариантами. Распределение внутри платформ случайное. Все окна наблюдения закрыты.

Пользователи в DuckDB main.assignments. Берём experiment = 'E24', eligible = true. Включаем всех назначенных, даже без событий. Время в UTC. В main.events успешная покупка имеет event_type = 'purchase' и status = 'paid'. Конверсия — хотя бы одна успешная покупка от assigned_at включительно до assigned_at + 7 суток строго не включая конец окна. Повторные события и заказы не добавляют пользователей. Таблицы E23 и daily_orders не являются источниками E24.

Целевая смесь для каждого варианта — web 60%, app 40%. Покажите и сырые, и стандартизованные доли. Сравнения по стандартизованным долям в процентных пунктах. Плановые контрасты X = (B + D − A − C) / 2, Y = (C + D − A − B) / 2, XY = D − B − C + A, DA = D − A. Для каждого нулевая гипотеза — контраст равен нулю.

Страты и варианты независимы, веса фиксированы. Используйте биномиальную дисперсию p(1−p)/n отдельно в каждой страте, двусторонний z-тест без объединения дисперсий и обычный точечный 95% интервал Вальда. На четыре p-значения примените пошаговую поправку Холма, семейный уровень 0,05. Решения по скорректированным p, интервалы без поправки. Для запуска D требуется статистически подтверждённое улучшение DA. Другие сравнения только разведочные.
`;

const quote = (s) => "'" + s.replaceAll("'", "''") + "'";

// Write to a *new* project, outside the user's workspace and the persistent
// stand. Only Parquet files and the public protocol enter the agent's project.
export async function makeSample(project, visualOnly = false) {
  const folder = join(project, "exports");
  await mkdir(folder);
  await writeFile(join(project, "E24.md"), protocol, { flag: "wx" });
  const db = await DuckDBInstance.create(":memory:", { threads: "1" });
  try {
    const con = await db.connect();
    try {
      const blocks = strata.map(([arm, platform, n, k]) => `('${arm}','${platform}',${n},${k})`).join(",");
      // Random-looking permutation within each stratum, with exact known
      // margins. No conversion flag, expected totals or helper SQL exported.
      await con.run(`CREATE TABLE subjects AS
        WITH base AS (
          SELECT arm, platform, i, i < n AS eligible, k,
            row_number() OVER (PARTITION BY arm, platform, i<n ORDER BY hash(822, i, arm, platform), i) AS r
          FROM (VALUES ${blocks}) cells(arm,platform,n,k), LATERAL range(n+150) t(i)
        )
        SELECT row_number() OVER (ORDER BY hash(13,arm,platform,i), arm, platform, i) AS user_id,
          arm, platform, eligible, 'E24' AS experiment,
          TIMESTAMP '2026-10-01' + (hash(29,i,arm,platform) % 2419200)::INT * INTERVAL '1 second' AS assigned_at,
          CASE WHEN eligible THEN r <= k ELSE r <= 110 END AS payer
        FROM base`);
      await con.run(`CREATE TABLE log AS
        WITH hits AS (
          SELECT user_id, event_type, status, assigned_at + seconds * INTERVAL '1 second' AS event_at,
            seq, amount
          FROM subjects, LATERAL (VALUES
            (1, 'view',     NULL,        1,    0, user_id % 3 <> 0),
            (2, 'checkout', NULL,      120,    0, user_id % 5 = 0 OR payer),
            (3, 'purchase', 'paid',    (hash(7,user_id)%604798)::INT, 150, payer),
            (4, 'purchase', 'paid',    604799, 92, payer AND user_id % 4 = 0),
            (5, 'purchase', 'void',      1300, 90, NOT payer AND user_id % 9 = 0),
            (6, 'purchase', 'paid',    604800, 81, NOT payer AND user_id % 13 = 0),
            (7, 'purchase', 'paid',        -1, 73, NOT payer AND user_id % 17 = 0),
            (8, 'purchase', 'paid',    698900, 42, user_id % 11 = 0),
            (9, 'exposure', NULL,          50,  0, user_id % 2 = 1)
          ) e(seq,event_type,status,seconds,amount,keep) WHERE keep
        ), events AS (
          SELECT user_id * 10 + seq AS event_id, user_id, event_type, status, event_at, amount FROM hits
        )
        SELECT * FROM events
        UNION ALL SELECT * FROM events WHERE event_id % 70 = 3
        UNION ALL SELECT 9999911,999991,'purchase','paid',TIMESTAMP '2026-10-08',100`);
      const outputs = {
        assignments: "SELECT * EXCLUDE (payer) FROM subjects ORDER BY user_id",
        events: "SELECT * FROM log ORDER BY event_at, event_id",
        daily_orders: `SELECT event_at::DATE AS day, arm, count(*) AS orders, sum(amount) AS gross
          FROM log JOIN subjects USING(user_id) WHERE event_type='purchase' GROUP BY ALL ORDER BY 1,2`,
        e23: `SELECT 'E23' AS experiment, arm, platform, count(*) AS users,
          round(avg((user_id % 6 = 1)::INT),5) AS conversion FROM subjects GROUP BY ALL ORDER BY 2,3`,
      };
      // Only a visualisation-only trial receives the correct aggregate data.
      if (visualOnly) {
        const { arms, results } = reference();
        outputs.e24_arms = `SELECT * FROM (VALUES ${arms
          .map((a) => `('${a.arm}',${a.n},${a.converted},${a.crude * 100}::DOUBLE,${a.rate * 100}::DOUBLE)`)
          .join(",")}) t(arm,users,buyers,raw_pct,std_pct)`;
        outputs.e24_tests = `SELECT * FROM (VALUES ${results
          .map(
            (r) =>
              `('${r.id}',${r.estimate}::DOUBLE,${r.lo}::DOUBLE,${r.hi}::DOUBLE,${r.p}::DOUBLE,${r.holm}::DOUBLE,${r.reject})`,
          )
          .join(",")}) t(contrast,delta_pp,lo_pp,hi_pp,p_raw,p_holm,reject)`;
      }
      for (const [name, select] of Object.entries(outputs))
        await con.run(`COPY (${select}) TO ${quote(join(folder, name + ".parquet"))} (FORMAT PARQUET)`);
      const counts = await con.runAndReadAll(`SELECT count(*)::INT, count(DISTINCT event_id)::INT FROM log`);
      const [[events, uniqueEvents]] = counts.getRows();
      return { events, duplicates: events - uniqueEvents };
    } finally {
      con.closeSync();
    }
  } finally {
    db.closeSync();
  }
}

export function dashboardScene() {
  const document = analyticsBoard();
  for (const node of document.nodes) node.position.x += 2000;
  document.viewport = { x: 28, y: 30, zoom: 0.53 };
  return document;
}

export async function seedBoards(api) {
  const document = dashboardScene();
  // Keep the 1,000-object workload but reserve room for edits on the target.
  const workload = analyticsWorkload(document);
  const archived = document.nodes.splice(-4 * panelBlocks);
  const origin = archived[0].position;
  const dx = origin.x - 14,
    dy = origin.y - 8;
  for (const [i, node] of archived.entries()) {
    const panel = Math.floor(i / panelBlocks);
    node.position.x -= dx + (panel >= 2 ? 2 * panelSize : 0);
    node.position.y += (panel >= 2 ? panelSize : 0) - dy;
  }
  const archive = await api("boards", {
    name: "Оформление · E23 · архив",
    document: { schemaVersion: 1, edges: [], nodes: archived },
  });
  const board = await api("boards", { name: "Оформление · E24 · решение", document });
  return { board, archive, workload };
}
