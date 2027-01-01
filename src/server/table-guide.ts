import { tableSpecSchema } from "../shared/table-schema.js";
import { tableFormatLimit } from "../shared/visual-table-format.js";
import {
  VISUAL_TABLE_LIMITS,
  visualTableSpecSchema,
} from "../shared/visual-table.js";
import {
  visualFormulaCatalog,
  visualFormulaOperators,
  visualTableAggregateFunctions,
  visualTablePatternOperators,
  visualTableScalarFunctions,
} from "../shared/visual-formula-catalog.js";
import { tableSourceSchema } from "../shared/tableModel.js";
import { BOARD_CARD_HEADING_SIZES } from "../shared/board-card-heading.js";
import { toolInputSchema } from "./agents/tool-schema.js";
import { fontGuide } from "./font-guide.js";

const columns = [
  { id: "region", name: "Region", type: "String" },
  { id: "orders", name: "Orders", type: "Decimal" },
  { id: "visits", name: "Visits", type: "Decimal" },
  { id: "rate", name: "Conversion", type: "Decimal" },
];
const example = {
  id: "conversion",
  type: "artifact",
  position: { x: 80, y: 120 },
  width: 640,
  height: 180,
  data: {
    kind: "table",
    title: "",
    view: "table",
    tableFillHeight: true,
    visualTable: {
      version: 1,
      columns: [
        { id: "region", name: "Region", type: "text" },
        { id: "orders", name: "Orders", type: "number", summary: "sum" },
        { id: "visits", name: "Visits", type: "number" },
        {
          id: "rate",
          name: "Conversion",
          type: "number",
          formula: '"Orders" / nullif("Visits", 0)',
        },
      ],
      edits: [],
      rows: [
        { id: "r1", values: { region: "North", orders: 120, visits: 1000 } },
        { id: "r2", values: { region: "South", orders: 50, visits: 500 } },
      ],
    },
    table: {
      version: 1,
      sourceSchema: tableSourceSchema(columns),
      columns: { rate: { format: "percent", decimals: 1, display: "bar" } },
      appearance: { headerAlign: "left", striped: true, verticalLines: false },
    },
  },
};

export const tableGuide = {
  workflow: [
    "Locate with read_board_scene. Claim the target, then preview_board_table({id,nodeId}) for result.columns, result.rowIds, rows, total, result.partial (SQL) and result.bindingWarnings (native charts). Use display for text or styles for overrides.",
    "Pin result.revision as revision across pages. Follow nextColumnOffset for each row page, then nextOffset with columnOffset:0. Check truncatedCells and truncatedColumns. For missing result.sourceSchema concatenate top-level sourceSchema fragments using format:'schema' and offset:nextOffset.",
    "Use board_table_patch for data and layout (edit), board_table_format for cell styles and row moves (formatting). Both preserve unrelated settings. Pass baseRevision and a new UUID mutationId. Preview the saved revision. board_patch replaces nested objects, so read them first.",
  ],
  edit: {
    contract:
      "board_table_patch takes {id,nodeId,baseRevision,mutationId,...changes}. Use the latest board revision and a new UUID. It applies the supplied changes together on one table or chart. Retry an identical operation with its original mutationId. On revision conflict, read again. Use preview_board_table to check values.",
    changes:
      "appearance merges by field, null resets it. columns merges options by stable ID, including IDs in newColumns. Use label to rename. Set width, align, decimals or nullText to null to restore defaults. Inspect saved settings and expressions with read_board_items and dataFields:['table','visualTable'].",
    types:
      "Use newColumns:[{id,name,type}] for an empty column. Add formula for a computed column. Use columns:[{id,type,formula}] to change a manual or computed column. Omit unchanged fields. Set formula:null to remove it. type is text, number or boolean and must match stored values, overrides and formula results. Keep SQL source types intact. Add a computed column for conversions.",
    cells:
      "Use appendRows for manual rows. Use result.rowIds from preview_board_table. Reduce limit if omitted. Pivot and melt rows have no source IDs. For SQL use resultSetId:originalZeroBasedIndex. Pass value:true or false for checkboxes, null for blanks and reset:true to remove an override. Converting to boolean accepts numeric and text 0/1. Apply cell styles and row moves with board_table_format (section formatting). Edit the source of a linked card.",
    layout:
      "Set filters:[{column,op,value}], sort:{column,direction,thenBy?:[{column,direction}]}, order:[ids], pivot, reshape or nesting. order moves listed IDs to the front, preserving the rest. filters and nesting replace previous values. Use [] to clear filters, null to clear sort, pivot, reshape or nesting. Sorting discards manual row order. See nesting for hierarchies.",
    slides:
      "On slides only, slideTable replaces data.slideTable. Read dataFields:['slideTable'] first to preserve existing settings. Example: {slideTable:{surface:{mode:'solid',color:'#172033',padding:12},offset:6,limit:6}} shows rows 7–12 after filtering, reshaping and sorting. The underlying data and preview_board_table remain complete. Omit limit to include the rest. Set slideTable:null to reset the range and surface. Automatic defaults are mode:'auto', 22 px headers and 20 px rows. Set surface.padding to 0–64 whole pixels (default 0) for auto or solid. Use mode:'transparent' for no backplate or padding.",
    exampleChanges: {
      newColumns: [
        {
          id: "share",
          name: "Share",
          type: "number",
          formula: '"Orders" / nullif(sum("Orders"), 0)',
        },
      ],
      columns: [{ id: "share", format: "percent", decimals: 1 }],
      appearance: { striped: true, verticalLines: false },
      sort: { column: "orders", direction: "desc" },
    },
  },
  formatting: {
    contract:
      "Call board_table_format with {id,nodeId,baseRevision,mutationId,...changes}. Claim the source card first. Use preview_board_table result.rowIds and result.columns[].id, never displayed positions. Reduce limit if IDs are omitted. SQL IDs use resultSetId:originalZeroBasedIndex. Styles belong to the editable source grid. Pivot, melt, nested and chart views do not paint these overrides.",
    targets:
      "Each formatting entry merges style into one target. Use kind:'table' for defaults across all pages and headings, 'header', 'headerCell' with columnId, 'row' with rowId, 'column' with columnId, 'cell' with both IDs or 'range' for every rowIds × columnIds pair. For each property a cell wins over the latest row/header or column write, which wins over the table default. style:null resets that target. A null property restores inheritance. false explicitly disables a mark.",
    style:
      `Use saved HEX (#RRGGBB) for background/textColor, fontFamily (appearance fonts), fontSize 8–144, bold, italic, underline, textAlign left/center/right, verticalAlign top/middle/bottom. Prefer whole axes for large sets. Each range cell uses a rule (max ${tableFormatLimit} rules and 1 MiB per grid).`,
    placement:
      "order lists column IDs first, leaving others in relative order. moveRows uses stable IDs across filters and pages. Sorting resets manual row order and prevents moves unless you send sort:null. resetRowOrder:true restores original order before moves. Manual tables wrap by default and can grow to the slide bottom. SQL defaults to compact rows. tableFillHeight:true spreads extra height. Reserve room and inspect_board_view after text, size or width changes.",
    verify:
      "preview_board_table({id,nodeId,revision,format:'styles'}) returns header[] and rows[][] of merged overrides in result.columns order. {} inherits table defaults. Pivot, melt, nested and snapshot-only tables use output styles from data.table.formatting. For truncatedCells (header row -1), reduce limit or read_board_items with dataFields:['table','visualTable']. Use format:'display' for formatted values.",
    exampleChanges: {
      formatting: [
        {
          target: { kind: "range", rowIds: ["r1", "r2"], columnIds: ["orders", "visits"] },
          style: { background: "#F1F6FA", bold: true, textAlign: "right" },
        },
        { target: { kind: "headerCell", columnId: "rate" }, style: { italic: true } },
      ],
      moveRows: [{ rowId: "r2", anchorId: "r1", side: "before" }],
      wrap: true,
    },
  },
  sources: {
    sql: "For board_patch add_node use type:'artifact', data:{kind:'result',title:'',view:'table',resultSetId}. For a new snapshot without visualTable omit source and table.sourceSchema to bind them by resultSetId. For new calculations on SQL, set visualTableEnabled:true and visualTable:{version:1,sourceResultSetId:resultSetId,sourceSchema,columns,edits:[]}. Copy all source columns with id, sourceColumnId (same ID), unique name and type number, boolean or text. Match native column types. New formula columns have no sourceColumnId. Do not copy SQL rows into visualTable.rows.",
    manual:
      "Use kind:'table' and visualTable:{version:1,columns,rows,edits:[]}. Each row has a stable id and values keyed by column ID. Supports text, number, boolean and null. Use exact decimal strings for large numbers. In format:'rows', numeric cells can be decimal strings. Read the column type before calculating. Omit sourceResultSetId and sourceSchema inside a manual visualTable. An editable table pinned from a notebook uses the same fields.",
    schema:
      "Use data.table.version:1 and a string sourceSchema. For new SQL snapshot cards add_node fills either field when omitted. Copy preview result.sourceSchema, or JSON.stringify the source columns as [[id,name,type],...] in original order before projection. For manual and computed columns the corresponding types are String, Decimal, Bool. SQL columns retain their native types. data.visualTable.sourceSchema covers only the original SQL columns. Do not substitute displayed aliases or pivot labels.",
    chart:
      "Both saved SQL and manual sheets support view:'chart'. Use previewed column IDs and chart_guide. Preserve the sheet and layout to keep formulas, filters and reshaping in the chart. Custom charts require kind:'result'.",
  },
  example: { type: "add_node", node: example },
  formulas: {
    syntax:
      'Use double quotes for column names, e.g. "Orders" / nullif("Visits", 0). Escape a double quote by doubling it. Single quotes delimit text. A leading equals sign is optional. Arbitrary SQL and cyclic references are unsupported.',
    scalar: [...visualTableScalarFunctions],
    aggregate: [...visualTableAggregateFunctions],
    signatures: [...visualFormulaCatalog.values()].map(
      (item) => item.signature,
    ),
    operators: visualFormulaOperators.map((item) => item.label),
    conditions:
      "Use CASE WHEN condition THEN value [WHEN ...] [ELSE value] END. Use IS NULL for missing values. Both bounds of BETWEEN are inclusive. Match the result type to the column. ROUND accepts a literal integer precision from -38 to 38.",
    patternOperators: [...visualTablePatternOperators],
    patterns: `Use "Region" ILIKE '%north%' for a case-insensitive substring match (boolean). LIKE is case-sensitive. % matches zero or more characters, _ matches one. For a text result use IF("Region" ILIKE '%north%', 'Yes', 'No').`,
    order:
      'Base edits apply before formulas. Aggregates use the full unfiltered sheet and cannot be nested. COUNT() and COUNT(*) count rows. COUNT("Orders") skips NULL. Local overrides apply after each formula and feed dependent columns. Filters and sorting follow. Use column.summary for the filtered footer.',
    cells:
      "Manual rows use row.id and values[columnId]. Each local override is {rowId,columnId,value} in visualTable.edits. For a SQL row, rowId is resultSetId + ':' + its original zero-based snapshot index. Never use a sorted or filtered position. Remove the edit to restore the calculated value.",
  },
  appearance: {
    fonts: fontGuide,
    board:
      "Use board_spatial resize to change card width. Spare room is distributed proportionally across visible columns, including fixed and frozen columns. Use board_table_patch scrollable:false to fit all rows, true for internal scrolling, null for automatic behavior. Keep large results scrollable unless asked. For a pivot this changes the output only. Check overflow with inspect_board_view. Keep custom colors, authored widths and padding intact.",
    heading:
      `Set title:'' by default. Optional data.subtitle, titleFontSize and subtitleFontSize (${BOARD_CARD_HEADING_SIZES.min}–${BOARD_CARD_HEADING_SIZES.max} px), titleColor and subtitleColor (#RRGGBB, match savedColors by name in get_color_palette). For board tables set data.tablePadding to 0–64 px or {top:8,right:12,bottom:8,left:16}. Slide tables support the same values in slideTable.surface.padding. Set tableFillHeight:true to distribute surplus height across rows.`,
    controls:
      "Set data.table.appearance. Use header and row prefixes independently for Background/Color (#RRGGBB), FontFamily (see fonts), FontSize (8–48 px), Align (left, center, right). Explicit column alignment overrides row alignment. To reset omit the field from the copied appearance. Prefer striped:true without a hardcoded alternateBackground for theme-aware banding. Auto ink follows custom fills. verticalLines and horizontalLines are independent. Compare totalColumns to the intended set. For visible tables check inspect_board_view for overflow before claiming visual success.",
    example: {
      headerBackground: "#183349",
      headerColor: "#FFFFFF",
      headerFontFamily: "humanist",
      headerFontSize: 16,
      headerAlign: "left",
      rowBackground: "#FFFFFF",
      rowColor: "#182535",
      rowFontFamily: "sans",
      rowFontSize: 14,
      rowAlign: "right",
      striped: true,
      alternateBackground: "#F1F6FA",
      verticalLines: false,
      horizontalLines: false,
    },
  },
  columns: {
    output:
      "After pivot or reshape, preview the current revision. Pass an exact generated result.columns[].id to board_table_patch in columns. Use nextColumnOffset for more fields. Never guess an ID from its heading or use a truncated ID. Type and formula changes belong on the editable input.",
    colorScale:
      "Set display:'color-scale' on a numeric column and colorScale:{min:'#E54D4D',max:'#16AE78'} to tint cells at both extremes of the filtered range. The midpoint, NULLs and constant columns stay neutral. Reverse the colors when lower is better.",
    layout:
      "data.table.columns is keyed by stable column ID. Set hidden, label, align, width, summary and formatting. Set density, wrap and frozenColumns on table. On visual sheets set names, widths, summary and order directly on visualTable.columns. Keep formatting on table.columns.",
    formats:
      "Use dataType:'date' for date semantics on an existing field. Use percent for fractions, percent100 for values already in percent. Set currency to RUB, USD or EUR for currency. decimals is 0–12. Mapping values are strings or null. A mapping takes precedence over formatting and thresholds.",
    thresholds:
      "Use display:'color-text' or 'color-background'. Each threshold takes a decimal string value, color (#RRGGBB or a named mapping color) and optional op (gt, lt, eq, gte, lte, neq). Default gte. Only numbers match. Equality wins, then the tightest matching lower and upper bounds, then neq. The later rule wins ties and overlaps between the two bounds. Use thresholds:[] to clear.",
    display:
      "Editable sheets show empty cells for null by default and checkboxes for booleans. preview_board_table with format:'display' returns text (Да/Нет for plain booleans), with format:'rows' returns raw booleans and null. Use nullText or mappings for explicit labels. Omit width for automatic sizing by heading and cell content.",
    example: {
      rate: {
        format: "percent",
        decimals: 1,
        display: "color-background",
        thresholds: [{ op: "gte", value: "0.1", color: "#16AE78" }],
        mappings: [{ value: null, text: "No visits" }],
      },
    },
  },
  transforms: {
    filters:
      "Combine up to 20 filters with AND. Plain SQL uses table.filters [{column,op,value}] and table.sort {column,direction,thenBy?:[{column,direction}]}. Use distinct keys in priority order. An editable visual sheet uses visualTable.filters and visualTable.sort with columnId instead of column. After pivot or melt, place output sort/order on table. Filter values are raw strings, omitted for isNull/notNull.",
    pivot:
      "Use table.pivot:{row,column,value,aggregate} to aggregate repeated keys by sum, avg, min, max or count. For unique coordinates use table.reshape:{kind:'pivot',rows:['date'],column:'platform',value:'dau',includeValueName:true} with actual column IDs. This yields one row per date with headings like 'dau iOS'. Omit includeValueName for bare platform headings. For long form use {kind:'melt',columns:[...],keyName,valueName}. Never set both pivot and reshape. Preview again after reshaping to learn generated IDs.",
  },
  layoutSchema: toolInputSchema(tableSpecSchema, { compact: true }),
  nesting:
    "Set nesting:{multilevel:true,groupBy:['date','country'],column:'platform',root:'total'} in board_table_patch or data.table. Use distinct source IDs in hierarchy order, ending with column. A shared raw marker identifies subtotals by trailing fields. Use root:null for SQL NULL or an exact string. Rows nest under the nearest unique subtotal with the same prefix. For one level omit multilevel and group by the exact groupBy tuple ([] for one group). Nesting adds no aggregates and pauses during pivot or melt. preview_board_table keeps flat rows with result.parentOffsets per row (zero-based global row offset after filtering and sorting, null for top level). Send nesting:null to disable.",
  visualSchema: toolInputSchema(visualTableSpecSchema),
  limits: VISUAL_TABLE_LIMITS,
};
