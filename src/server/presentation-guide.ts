import { z } from "zod";
import { boardFrameSchema } from "../shared/board-frames.js";
import { boardImageSchema } from "../shared/board-images.js";
import { drawingSchema } from "../shared/drawing.js";
import { presentationGridSchema } from "../shared/board-schema.js";
import {
  DEFAULT_PRESENTATION_GRID,
  DEFAULT_PRESENTATION_SIZE,
  PRESENTATION_HEIGHT,
  PRESENTATION_MAX_SIZE,
  PRESENTATION_MIN_SIZE,
  PRESENTATION_WIDTH,
} from "../shared/presentation.js";
import { PRESENTATION_LAYOUTS } from "../shared/presentation-layouts.js";
import { shapeSpecSchema } from "../shared/shapes.js";
import { BOARD_TEXT_LIMIT, textStyleRunSchema, textStyleSchema } from "../shared/text-style.js";
import { fontGuide } from "./font-guide.js";

export const presentationGuide = {
  positioning: {
    read:
      "Use read_board_scene({id}) for the full board or slide list. For a slide add slideId. For nearby objects add nodeIds (only a subset of neighbors). Continue with nextOffset as offset and the same revision. read_board_items returns stored position/size unless dataFields is set.",
    coordinates:
      "Board and slide coordinates are document pixels, +x right, +y down. Ignore browser zoom, scroll and CSS pixels. Frame children use absolute coordinates. Each slide starts at (0,0). Use scene.frame for slide limits, design.grid for margins. Negative positions are fine on a board. Check outsideSlide on slides.",
    measure:
      "bounds = {x,y,right,bottom} of the painted object including rotation and arrowheads. For a 24 px gap to the right of A, place B at x=A.bounds.right+24, y=A.bounds.y. A neighbor's relations describe it relative to nodeId. Positive overlapX AND overlapY indicates intersecting bounding boxes. Check intentional overlap separately.",
    write:
      "Claim affected objects, reread, then board_spatial({id,baseRevision,mutationId,operations}). Each operation acts on one canvas. Use place for an absolute painted top-left, move for deltas, resize for unrotated dimensions around a painted anchor. align leaves anchorId fixed. distribute needs at least 3 nodes and keeps the outer two fixed. See grid for snap_to_grid.",
    operations: [
      { type: "resize", id: "detail", width: 360, anchor: "top-left" },
      { type: "place", id: "detail", x: 744, y: 80 },
      { type: "align", nodeIds: ["detail"], anchorId: "heading", action: "top" },
    ],
    contents:
      "memberCount counts explicit children only. Moving a frame carries them. Resize a free frame alone by default. frame.lockAspectRatio controls interactive proportions. To include enclosed items use move/place/resize withContents:true (resize only for free frames). Preview with nodeIds and includeContents:true and check included items across pages. Groups of explicit children expand recursively. Free frames also include fully enclosed blocks and groups, skipping partial groups without explicit members. scale takes a factor and absolute anchor {x,y}. Check saved sizes and connections.",
    stacking:
      "Use group/ungroup for groupId membership, frame.childIds for layout. layer starts at 1 at the back, separately for regular blocks, each frameDepth and connectors. Use {type:'layer',nodeIds:['card'],direction:'up'} for one step forward, 'down' for back. Use edge_layer with edgeId for connectors. Include swapped neighbors in the work scope.",
    check:
      "Reread the scene at the returned revision. Geometry cannot prove text fits. For visible blocks use inspect_board_view and check overflow. For tables also check preview_board_table. Otherwise report that only saved geometry was verified.",
  },
  templates: {
    find:
      "Use list_boards({kind:'presentation',offset:0}), follow nextOffset and select isTemplate:true for a template. Read its slides with read_board_scene and speakerNotes with read_board_items({id,slideIds}).",
    use:
      "Call presentation_template with sourceBoardId, current sourceRevision, fresh UUID mutationId and one action below. Copies have new IDs and keep notes, images and saved snapshots. Only insert changes an existing deck. Reserve its board ID first, then read the current revision and destination slide ID.",
    actions: [
      { action: "save", name: "Quarterly template" },
      { action: "create", name: "Quarterly report" },
      { action: "insert", slideId: "<source slide>", id: "<destination deck>", baseRevision: 3, afterSlideId: "<destination slide>" },
    ],
    verify: "Read the returned id and revision with read_board_scene. Insert returns the new slideId. Keep the template separate from the report.",
  },
  canvas: {
    ...DEFAULT_PRESENTATION_SIZE,
    legacy: { width: PRESENTATION_WIDTH, height: PRESENTATION_HEIGHT },
    dimensions:
      `New decks start at ${DEFAULT_PRESENTATION_SIZE.width} × ${DEFAULT_PRESENTATION_SIZE.height} px. Read the actual width and height of each slide with read_board_scene. A saved slide without dimensions uses the legacy size. add_slide inherits the preceding slide's width, height and lockAspectRatio unless supplied. Use update_slide.patch with width and height in document pixels (${PRESENTATION_MIN_SIZE}–${PRESENTATION_MAX_SIZE}, fractions allowed) and optional lockAspectRatio for interactive resizing. Check outsideSlide after resizing. Other slides and existing node geometry are preserved.`,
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
        y: 152,
        width: 1056,
        height: 480,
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
    text: "See text for headings, inline styles and Markdown, sticky for notes, shapes for labels and lines, typography for presets. A slide title is metadata. Add a visible title node.",
    images:
      "Call add_board_image with {id,baseRevision,mutationId,nodeId,path,x,y,width,height} and slideId for a presentation. Use a project-relative PNG, JPEG, GIF or WebP path (maximum 5 MiB). Optional fields include alt, fit ('contain' or 'cover') and rotation (0–360 degrees clockwise around the block center). To rotate a saved image, use update_node.patch.data.rotation. To reuse it, use copy_board_items. Never paste base64 into the document.",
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
      "Read the current slide grid before changing it. For an intentional override, send the complete object in update_slide.patch.grid. marginX and marginY are symmetric outer margins in slide pixels. gutter separates columns. rowStep spaces horizontal guides starting at marginY. visible controls both the overlay and interactive grid snapping. Set the legacy snap field to match visible. Slide center guides work independently. Changing the grid preserves existing geometry. On small slides the editor reduces margins and gutters to fit the grid.",
    positioning:
      "Use board_spatial({id,baseRevision,mutationId,operations:[operation]}) with the current revision and a fresh UUID. Replace the sample IDs with distinct nodes on one slide. snap_to_grid snaps the group even if interactive snapping is disabled. Relative positions are preserved. For exact placement use {type:'place',id,x,y} with the node ID and the top-left corner of its painted bounds.",
    operation: { type: "snap_to_grid", nodeIds: ["heading-id", "detail-id"] },
  },
  typography: {
    fonts: fontGuide,
    settings:
      "Read get_text_styles with kind 'board' or 'presentation'. Match the requested name in styles. Copy fontSize and any explicit fontFamily and textColor into data.textStyle for text/notes, data.shape for labels or data.textRuns for a selection. Never store the preset name. New text and shape labels use styles[1] for body copy with defaults.text or defaults.shape as the fallback family. For a size-only edit preserve the current font and color.",
    color:
      "The example assumes a light slide. Match savedColors by name in get_color_palette and use the exact HEX. Omit textColor on theme-dependent boards unless requested, matched or supplied by the preset.",
    example: {
      fontFamily: "display",
      fontSize: 64,
      bold: true,
      textColor: "#182535",
      textAlign: "left",
    },
  },
  text: {
    usage:
      `Use board_patch with the operation below. On slides add node.slideId. The visible copy is data.text (plain multiline, up to ${BOARD_TEXT_LIMIT} UTF-16 units). title is metadata. MCP does not measure text. Set width and height explicitly. During interactive edits, sizing 'auto' fits both dimensions, 'height' preserves width and 'fixed' preserves both. Check textOverflow via inspect_board_view when visible.`,
    edit:
      "Read the node with read_board_items, dataFields ['kind','text','rotation','textStyle','textRuns','shape','color']. update_node.patch.data merges top-level fields only. Merge changes into the complete textStyle or shape. For one plain edit send text alone to shift existing runs automatically. For a rewrite send the new text and final textRuns together.",
    rotation:
      "For kind 'text' or 'image' set data.rotation to 0–360 degrees clockwise around the block center. Default 0. For shapes use data.shape.rotation. Check painted bounds in read_board_scene.",
    ranges:
      "textRuns work on text, notes and non-line shapes. Use sorted, nonempty, non-overlapping [start,end) UTF-16 ranges within text. Never split a surrogate pair. Each run overrides at least one property. Omit to inherit, use false to disable a flag. strikethrough is run-only. Sending textRuns replaces all ranges. Preserve unrelated overrides, remove overridden sizes when uniformly resizing and use [] to clear all.",
    markdown:
      "For lists and source links use kind 'markdown' with Markdown in text. On boards style the block with textStyle.fontFamily, fontSize, textAlign, textColor, background and padding. Use Markdown markup for emphasis instead of textRuns.",
    operation: {
      type: "add_node",
      node: {
        id: "headline", type: "artifact", position: { x: 80, y: 60 }, width: 640, height: 100,
        data: {
          kind: "text", title: "Заголовок", text: "📈 Рост 18%",
          textStyle: { fontFamily: "onest", fontSize: 36, padding: 8, sizing: "height" },
          textRuns: [{ start: 8, end: 11, bold: true, fontSize: 48 }],
        },
      },
    },
    schema: z.toJSONSchema(textStyleSchema),
    textRun: z.toJSONSchema(textStyleRunSchema),
  },
  sticky: {
    usage:
      "Use kind 'note' on boards or slides. Add node.slideId on slides. Set the paper with data.color (#RRGGBB). Omit it on creation for yellow paper on a board or the slide surface on a slide. To restore this default use update_node with color set to null.",
    sizing:
      "Use data.textStyle for typography and alignment, textRuns for inline emphasis (section text). Notes center and shrink text to fit. fontSize caps the automatic size. For Auto resend textStyle without fontSize and remove only fontSize from runs, dropping empty runs. For a selected word change only its runs. To erase all text formatting while keeping the fill send textStyle {} and textRuns []. The reset below restores both Auto size and fill for this example.",
    operation: {
      type: "add_node",
      node: {
        id: "reminder", type: "artifact", position: { x: 80, y: 220 }, width: 240, height: 220,
        data: {
          kind: "note", title: "Напоминание", text: "Проверить срок", color: "#DDF3E4",
          textStyle: { italic: true, fontSize: 24 },
          textRuns: [{ start: 10, end: 14, underline: true }],
        },
      },
    },
    reset: {
      type: "update_node", id: "reminder",
      patch: { data: { color: null, textStyle: { italic: true } } },
    },
  },
  shapes: {
    usage:
      "Use board_patch. On slides add node.slideId. Store plain text in data.text, label typography and alignment in data.shape, and inline emphasis in data.textRuns (section text). Read and merge the complete shape before update_node. Reserve room for the label. Interactive edits can grow the shape. MCP does not measure labels. Check textOverflow in inspect_board_view and saved bounds in read_board_scene.",
    geometry:
      "Use a transparent fill and omit stroke for theme contrast unless a color was requested. Set fillOpacity and strokeOpacity independently from 0 (transparent) to 1 (opaque). Each defaults to legacy opacity or 1. Labels stay opaque. Rotation is clockwise about the center. For rectangles cornerRadius is a percentage of the shorter side, either one number or all four corners. For circles set equal width and height. A line is an independent shape without fill, text or handles. Use add_edge for connected nodes.",
    operation: {
      type: "add_node",
      node: {
        id: "deadline", type: "artifact", position: { x: 360, y: 220 }, width: 360, height: 160,
        data: {
          kind: "shape", title: "Срок", text: "Срок 5 дней",
          shape: {
            type: "rectangle", fill: "transparent", strokeStyle: "dashed", strokeWidth: 3,
            cornerRadius: { topLeft: 12, topRight: 0, bottomLeft: 0, bottomRight: 12 },
            fontSize: 24, textAlign: "center", verticalAlign: "middle",
          },
          textRuns: [{ start: 5, end: 6, bold: true }],
        },
      },
    },
    schema: z.toJSONSchema(shapeSpecSchema),
  },
  frame: z.toJSONSchema(boardFrameSchema),
  images: {
    import:
      "Use add_board_image with a project-relative path, nodeId, x, y, width, height and slideId on slides. See cards for file limits. Pass crop, cornerRadius, borderWidth, borderColor and rotation directly when importing.",
    edit:
      "Read dataFields:['image','rotation']. For update_node replace data.image in full, preserving id, name, mimeType, size, alt, fit and unrelated fields. Set clockwise rotation (0–360 degrees) separately in data.rotation. Use copy_board_items to reuse an image.",
    crop:
      "Crop fractions refer to the unrotated original. x + width and y + height must each be at most 1. Omit crop to show the full image. Use pixel cornerRadius or {percent:0..50} of the shorter visible side. 50% inscribes a circle. Set borderWidth to 0 to hide the border.",
    appearance: {
      crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 },
      cornerRadius: { percent: 50 }, borderWidth: 2, borderColor: "#518DF2",
    },
    schema: z.toJSONSchema(boardImageSchema),
  },
  drawing: {
    usage:
      "One freehand stroke per artifact. Points are [x,y,pressure] in the original local drawing rectangle, inclusive of its edges. Pressure is 0–1. Size is 1, 2 or 3. Set node.slideId on slides. Move or resize the artifact while keeping the samples and drawing.width/height unchanged. Use remove_node to erase a stroke.",
    operation: {
      type: "add_node",
      node: {
        id: "underline", type: "artifact", position: { x: 80, y: 100 }, width: 160, height: 24,
        data: {
          kind: "drawing", title: "Underline",
          drawing: {
            brush: "marker", size: 2, color: "#518DF2", width: 160, height: 24,
            points: [[6, 14, 0.5], [72, 10, 0.8], [154, 12, 0.5]],
          },
        },
      },
    },
    schema: z.toJSONSchema(drawingSchema),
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
