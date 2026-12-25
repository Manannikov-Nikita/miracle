import { z } from "zod";
import { presentationGridSchema } from "../shared/board-schema.js";
import {
  DEFAULT_PRESENTATION_GRID,
  PRESENTATION_HEIGHT,
  PRESENTATION_WIDTH,
} from "../shared/presentation.js";
import { PRESENTATION_LAYOUTS } from "../shared/presentation-layouts.js";
import { fontGuide } from "./font-guide.js";

export const presentationGuide = {
  canvas: {
    width: PRESENTATION_WIDTH,
    height: PRESENTATION_HEIGHT,
    grid: DEFAULT_PRESENTATION_GRID,
    gridSource:
      "The grid shown here is the factory configuration. The workspace may have a different default. Omit slide.grid when adding a slide to inherit the workspace setting.",
  },
  workflow: [
    "Establish who will read the deck and what decision or idea they should take away. For a live talk, make each slide legible in a glance. A reading deck can carry supporting detail beside the evidence.",
    "Outline one conclusion per slide. Choose the composition from its content: a statement for an opening, two aligned groups for a comparison, a large number with a unit and a short explanation for a result. Put the strongest evidence closest to the conclusion.",
    "Work from the supplied data and the requested audience. Ask for a missing figure or mark it as pending. Put supporting narration in slide.speakerNotes, and mark appendix slides skipped:true when they should stay editable but out of the show.",
    "Use the same outer margins, base text sizes and accent color across related slides. Keep a distinct title/body hierarchy. Align the edges of related objects. Leave space between unrelated groups.",
    "List slides with read_board_scene({id}), then request read_board_scene({id,revision,slideId}) for each slide's geometry. Claim the slide or nodes to change. Use read_board_items with slideIds to read exact speakerNotes, grid and background. Batch related changes in one board_patch. Reread the saved revision before further geometry edits.",
  ],
  research: {
    evidence:
      "Keep one claim per slide. Select the most decision-relevant comparisons from the analyst board. Quote the measured value, denominator, time period and a meaningful baseline. Distinguish an association from a causal statement. Put caveats, methods and follow-up checks in speakerNotes.",
    reuse:
      "Use copy_board_items to transfer selected cards directly, keeping original resultSetId/source, formulas, filters and chart bindings. Read both scenes first. Provide destination id, baseRevision, fresh UUID mutationId, sourceBoardId, sourceRevision, destination slideId and items. Include all children of a frame. Attached edges are optional. The copy is independent. Check the saved geometry and preview_board_table. Do not reconstruct values from rounded labels.",
    items: [
      {
        nodeId: "revenue-by-region",
        newId: "regional-evidence",
        x: 96,
        y: 220,
        width: 1056,
        height: 620,
      },
    ],
    trace:
      "Use get_object_link({target,label}) with a target like those below and a nonempty label. Insert the returned markdown verbatim in a kind:'markdown' card's data.text. On a board, link the saved query or executed notebook cell beside the finding. On a slide, link the specific evidence node on the analyst board. Add human-readable source names and dates for offline exports.",
    exampleTargets: [
      { kind: "query", id: "<saved query UUID>" },
      {
        kind: "notebook",
        connectionId: "<connection UUID>",
        path: "research.ipynb",
        cellId: "<cell ID>",
      },
      { kind: "board", id: "<board UUID>", nodeId: "<evidence node ID>" },
    ],
  },
  cards: {
    general:
      "Add nodes as {id,type:'artifact',position:{x,y},width,height,data:{kind,title,...}}. Presentations also require slideId on each node and edge. Omit slideId on ordinary boards. Batch related operations. Preserve a clear reading order and avoid placing unrelated objects over evidence.",
    text: "For short annotations choose kind:'note', text and optional color. Use kind:'markdown' with text for longer methods, lists and source links. For title hierarchy use kind:'text' and textStyle. A slide title is metadata, add a visible title node.",
    images:
      "Call add_board_image with {id,baseRevision,mutationId,nodeId,path,x,y,width,height} and slideId for a presentation. Use a project-relative PNG, JPEG, GIF or WebP path (maximum 5 MiB). Optional fields include alt and fit ('contain' or 'cover'). To reuse an existing image, copy the saved image node with copy_board_items. Never paste base64 into the document.",
    link: {
      type: "add_edge",
      edge: {
        id: "evidence-link",
        source: "evidence",
        target: "finding",
        sourceHandle: "right",
        targetHandle: "left",
        label: "Supports",
        appearance: { path: "smoothstep", endArrow: true },
      },
    },
  },
  layouts: {
    available: PRESENTATION_LAYOUTS,
    operation: {
      type: "add_slide",
      layout: "comparison",
      slide: {
        id: "comparison-page",
        title: "Сопоставление вариантов",
        background: "#ffffff",
      },
    },
    customize:
      "The optional layout creates editable frames and text nodes. Read their generated IDs with read_board_scene({id,slideId:slide.id}) at the new revision. Set text using update_node.patch.data.text. Keep the existing frame and font settings when revising copy. Omit layout for a blank slide.",
  },
  grid: {
    schema: z.toJSONSchema(presentationGridSchema),
    settings:
      "Read the current slide grid before changing it. For an intentional override, send the complete object in update_slide.patch.grid. marginX and marginY are symmetric outer margins in slide pixels. gutter separates columns; rowStep spaces horizontal guides starting at marginY. visible controls the editor overlay. snap enables snapping while dragging and resizing. Neither changes existing geometry. The minimum column width is 8.",
    positioning:
      "Use board_spatial({id,baseRevision,mutationId,operations:[operation]}) with the current revision and a fresh UUID. Replace the sample IDs with distinct nodes on one slide. snap_to_grid snaps the group even if interactive snapping is disabled. Relative positions are preserved. For exact placement use {type:'place',id,x,y} with the node ID and the top-left corner of its painted bounds.",
    operation: { type: "snap_to_grid", nodeIds: ["heading-id", "detail-id"] },
  },
  typography: {
    fonts: fontGuide,
    settings:
      "Colors below assume a light slide. Use get_color_palette to match savedColors by name and apply their HEX in textStyle or textRuns. Omit textColor for automatic contrast. For editable copy use a text node with data.text and data.textStyle. Use display (Roboto Condensed) for a compact large title, humanist (PT Sans) for longer Cyrillic copy, or sans (Inter), serif (Georgia) and mono (JetBrains Mono). For short accents use caveat or marck (handwritten), pressStart or rubikPixels (pixel). Pick one family for running text. Set fontSize in slide pixels. Override textColor, fontSize, fontFamily, bold, italic or underline for selected words with data.textRuns. Use strikethrough only on these ranges.",
    example: {
      fontFamily: "display",
      fontSize: 64,
      bold: true,
      textColor: "#182535",
      textAlign: "left",
    },
  },
  surfaces: {
    background:
      "Use #RRGGBB for slide.background and frame backgrounds. Set backgroundGradient to {endColor:'#27354a',angle:135} for a two-stop gradient; set it to null to restore a solid fill. Check text contrast at both ends.",
    charts:
      "Use data.chart.surface on native charts. Omitting it or choosing mode:'transparent' inherits the frame or slide. Use mode:'auto' for a contrast-aware light or dark fill, or mode:'solid' with color:'#RRGGBB' for a fixed background. Verify labels and individual marks, especially on gradients. Read the current chart with read_board_items and merge the surface into the complete chart before update_node. See chart_guide controls for units, numeric axes and KPI, and research for complete chart examples.",
    chartSurface: { mode: "solid", color: "#172033", padding: 16, radius: 12 },
    padding: "Use one number or all four sides, e.g. {top:8,right:12,bottom:16,left:20}, in textStyle.padding, chart.surface.padding, slideTable.surface.padding (0–64 px), or frame.padding (0–500 px).",
    slideTable:
      "For slide tables, surface mode defaults to auto. Use board_table_patch with slideTable:{surface:{mode:'solid',color:'#172033'},offset:0,limit:6} or mode:'transparent'. This replaces the entire slideTable object. A range selects displayed rows after filtering and sorting. Use consecutive ranges on additional slides for long tables. Default header and row sizes are 22 and 20 px. See table_guide section edit.",
    tables:
      "On boards and slides, style a table through data.table.appearance. Read the current table layout before patching it. Set headerFontFamily/rowFontFamily (see typography.fonts), headerFontSize/rowFontSize (8–48 px) and headerAlign/rowAlign (left, center, right) independently. Explicit column alignment overrides rowAlign. Use headerBackground/headerColor for column headings and rowBackground/rowColor for body cells. Set striped:true to tint alternating rows automatically, or add alternateBackground for a specific stripe color. Use #RRGGBB from get_color_palette. Set verticalLines and horizontalLines independently. Omit a color to inherit the theme. Set data.tableFillHeight:true to distribute extra node height across data rows, or false to fit short tables to their content.",
    frame:
      "An artifact node with data.kind='frame' and data.frame groups objects on the same slide. Child IDs are ordered and each child has one parent. Use layout:'free' for manually placed objects, 'row' for a horizontal sequence and 'column' for a vertical one. A nested frame can group a second level. Set cornerRadius (0–200 slide pixels) to round a frame. Use an empty frame or a shape as an editable backplate.",
    example: {
      layout: "column",
      background: "#edf1f4",
      padding: 32,
      gap: 20,
      childIds: ["heading-id", "detail-id"],
    },
    edit: "Change membership/order via update_node.patch.data.frame, sending the complete settings. Coordinates stay in slide space. Moving a frame carries its children. Removing the frame keeps the children; removing a child releases its place in the row or column.",
  },
  review: [
    "Read every slide with read_board_scene at the saved revision. Check the outermost painted bounds against the canvas and the safe area. Inspect frame padding and child order; distinguish intentional backgrounds and overlaps from accidental collisions.",
    "Check the deck in presentation mode at the intended viewing size. Look for clipped text, low contrast, awkward wraps, missing units and repeated slide titles that say nothing about the evidence. A geometry read cannot verify line wrapping or actual rendered contrast.",
    "If the slide overflows, shorten copy, enlarge the text region or split the idea across slides. Preserve the body type size across the deck. Verify that charts and tables remain editable and their labels are readable.",
  ],
};
