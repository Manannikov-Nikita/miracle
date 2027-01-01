import {
  CHART_POINT_LIMIT,
  isCalendarHeatmap,
} from "../../shared/chart-appearance.js";
import { calendarDayReader } from "../../shared/chart-calendar.js";
import { decimal } from "../../shared/tableModel.js";
import type { TableViewData } from "../../shared/tableTypes.js";
import type { Cell, ChartSpec } from "../../shared/types.js";
import { projectChart } from "../chart-data-routes.js";

interface ChartCheck {
  warnings: string[];
  /** Coverage of the stored table, independent of SQL snapshot completeness. */
  complete: boolean;
  plottedRows?: number;
  categories?: number;
  xValues?: Cell[];
  groupCount?: number;
  groups?: Cell[];
}

// Never imply that a prefix of a long label or a list is the complete set.
function values(set: Set<Cell>) {
  if (set.size > 8) return;
  const list = [...set];
  if (Buffer.byteLength(JSON.stringify(list)) <= 192) return list;
}

/** Validate the same projection as /api/chart-data, without exposing raw
 * metric values or reading the snapshot again for each linked chart. */
export function checkChartProjection(
  table: TableViewData,
  spec: ChartSpec,
  complete: boolean,
  warnings: string[],
): ChartCheck {
  const check: ChartCheck = { warnings, complete };
  if (warnings.length) return check;
  const invalid = (message: string) => {
    warnings.push(message);
    return check;
  };
  const calendar = isCalendarHeatmap(spec) ? calendarDayReader() : undefined;
  if (calendar && (spec.series || (!spec.countRows && spec.y.length !== 1)))
    return invalid(
      "Calendar charts need one metric or countRows, with no series.",
    );
  let projection: TableViewData;
  try {
    projection = projectChart(table, spec);
  } catch {
    return invalid("Cannot aggregate chart values. Check the metric data.");
  }
  if ("message" in projection && typeof projection.message === "string")
    return invalid(projection.message);
  const rows = projection.rows;
  check.plottedRows = rows.length;
  // projectChart checks Gantt dates and progress after filtering and drops
  // incomplete intervals. A sampled prefix alone cannot prove all are empty.
  const gantt = spec.kind === "gantt";
  if (gantt && complete && !rows.length && projection.filteredRowCount)
    return invalid("No Gantt intervals with both start and end dates.");
  if (!rows.length)
    return complete ? invalid("No rows remain after filtering.") : check;

  const index = (id: string) =>
    projection.indexes!.findIndex((i) => projection.columns[i].id === id);
  const x = index(spec.x);
  const series = spec.series ? index(spec.series) : -1;
  const histogram = spec.kind === "histogram";
  const count = spec.countRows && spec.kind !== "scatter";
  const metrics = histogram || count || gantt ? [] : spec.y.map(index);
  const numeric =
    histogram || spec.kind === "scatter" ? [x, ...metrics] : metrics;
  for (const i of numeric) {
    let present = false;
    for (const row of rows) {
      if (row[i] === null) continue;
      if (!decimal(row[i]) || !Number.isFinite(Number(row[i])))
        return invalid("A numeric axis contains an invalid value.");
      present = true;
    }
    if (complete && !present)
      return invalid("A numeric axis has no non-null values.");
  }

  const categories = new Set<Cell>();
  const groups = new Set<Cell>();
  // Stacked bars sum repeated keys. Stacked lines and heatmaps cannot.
  const unique =
    spec.kind === "heatmap" ||
    (spec.series &&
      spec.stacked &&
      (spec.kind === "line" || spec.kind === "area"));
  const seen = new Set<string>();
  for (const row of rows) {
    let category = row[x];
    const group = series < 0 ? null : row[series];
    if (
      (category !== null && typeof category === "object") ||
      (group !== null && typeof group === "object")
    )
      return invalid("Choose scalar category and series columns.");
    if (calendar) {
      try {
        category = calendar(category);
      } catch {
        return invalid(
          "Calendar dates must be valid and span at most 5,000 days.",
        );
      }
    }
    if (unique) {
      const key = JSON.stringify([category, group]);
      if (seen.has(key))
        return invalid("Aggregate duplicate X and series pairs.");
      seen.add(key);
    }
    categories.add(category);
    if (series >= 0) groups.add(group);
  }
  if (
    unique &&
    categories.size * Math.max(1, groups.size) * Math.max(1, metrics.length) >
      CHART_POINT_LIMIT
  )
    return invalid(
      "Too many marks including gaps. Aggregate or filter the data.",
    );
  if (!histogram && spec.kind !== "scatter") {
    check.categories = categories.size;
    check.xValues = values(categories);
  }
  if (series >= 0) {
    check.groupCount = groups.size;
    check.groups = values(groups);
  }
  return check;
}
