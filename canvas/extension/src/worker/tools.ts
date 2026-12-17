// The canvas_* tools: an agent's hands on the same boards that the person
// draws on in the Canvas door. Ported from the app's canvas tools, with the
// projects taken out: a board belongs to the machine and is named by its id
// or its name, whatever chat asks.
//
// Every tool takes an optional `board`. Omitted, it is the most recently
// changed board; a tool that changes a board makes one when there is none.

import type { McpConnectionContext, McpToolResult } from '@builddog/extension-sdk'

import { describeScene, type CanvasDescribeDetail } from '../shared/describe'
import { findElements, type CanvasFindQuery } from '../shared/find'
import { lintScene } from '../shared/lint'
import { isRecord } from '../shared/records'
import { CANVAS_SKELETON_TYPES, toSkeleton } from '../shared/skeleton'
import type {
  CanvasBoardState,
  CanvasEditRequest,
  CanvasError,
  CanvasLayoutRequest,
  CanvasLintReport,
} from '../shared/types'
import { copy } from '../shared/words'
import { CANVAS_LIST_MAX_BOARDS, type CanvasActor, type CanvasService } from './service'
import type { BoardRecord } from './store'

/** One tool as the worker registers it. */
export type CanvasTool = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  handler: (args: Record<string, unknown>, context?: McpConnectionContext) => Promise<McpToolResult>
}

/** Enough matches to work with; more than this and the agent wants a narrower filter. */
const MAX_FIND_RESULTS = 200

/**
 * A tool result is serialised twice, once as the text block and once as
 * `structuredContent`, so every list here is bounded. The skeleton is the
 * only part that grows with the board.
 */
const MAX_SKELETON_JSON_BYTES = 150_000
const DESCRIBE_LINT_ISSUES = 10
const EDIT_LINT_ISSUES = 20
const DESCRIBE_ACTIONS = 10

function success(structured: Record<string, unknown>, image?: { data: string; mimeType: string }): McpToolResult {
  return {
    content: [
      { type: 'text', text: JSON.stringify(structured, null, 2) },
      ...(image ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }] : []),
    ],
    structuredContent: structured,
  }
}

function failure(code: string, message: string): McpToolResult {
  const structured = { error: { code, message } }
  return {
    content: [{ type: 'text', text: JSON.stringify(structured, null, 2) }],
    structuredContent: structured,
    isError: true,
  }
}

function canvasFailure(error: CanvasError): McpToolResult {
  return failure(error.code, error.message)
}

function str(args: Record<string, unknown>, key: string): string | null {
  const value = args[key]
  return typeof value === 'string' && value.trim() ? value : null
}

function num(args: Record<string, unknown>, key: string): number | null {
  const value = args[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function boolOrNull(args: Record<string, unknown>, key: string): boolean | null {
  const value = args[key]
  return typeof value === 'boolean' ? value : null
}

function idList(args: Record<string, unknown>, key: string): string[] | null {
  const value = args[key]
  if (!Array.isArray(value)) return null
  return value.every((entry) => typeof entry === 'string') ? (value as string[]) : null
}

function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8')
}

/** The matches that fit in one answer: capped by count and by size. */
function boundedMatches(matches: ReturnType<typeof findElements>): {
  elements: ReturnType<typeof findElements>
  omitted: number
  budgeted: boolean
} {
  const capped = matches.slice(0, MAX_FIND_RESULTS)
  const elements: typeof capped = []
  let bytes = 2
  for (const skeleton of capped) {
    const size = jsonBytes(skeleton) + 1
    if (elements.length > 0 && bytes + size > MAX_SKELETON_JSON_BYTES) break
    bytes += size
    elements.push(skeleton)
  }
  return { elements, omitted: matches.length - elements.length, budgeted: elements.length < capped.length }
}

/** The lint an agent is shown: the same score, the worst issues, and the count it did not see. */
function boundedLint(report: CanvasLintReport, max: number): CanvasLintReport {
  if (report.issues.length <= max) return report
  return { ...report, issues: report.issues.slice(0, max), omitted: report.omitted + (report.issues.length - max) }
}

function lintLines(report: CanvasLintReport): string[] {
  const total = report.issues.length + report.omitted
  const lines = [copy.main.automation.canvasTools.lintScore(report.score, report.truncated, total)]
  for (const issue of report.issues) lines.push(`- ${issue.severity} ${issue.type}: ${issue.detail}`)
  if (report.omitted > 0) lines.push(copy.main.automation.canvasTools.andMoreIssues(report.truncated, report.omitted))
  for (const note of report.notes ?? []) lines.push(`- ${note}`)
  return lines
}

const BOARD_PROPERTY = {
  type: 'string',
  description:
    'The board to act on, by its name (such as "architecture") or its id from canvas_list. Boards belong to this machine, not to a project, so every chat reaches the same boards. A tool that changes a board makes a new one when no board has this name. Omitted, the most recently changed board.',
} as const

const POINT_SCHEMA = {
  type: 'array',
  minItems: 2,
  maxItems: 2,
  items: { type: 'number', description: 'A coordinate in scene pixels.' },
  description: 'One [x, y] point in scene pixels.',
} as const

// Hand-written and complete: this schema is the only documentation an agent has
// for the skeleton format, and every wrong guess it makes here (an unattached
// arrow, a label on a zone, a box too small for its own text) shows up as a
// broken drawing rather than as an error.
const SKELETON_PROPERTIES = {
  tempId: {
    type: 'string',
    description:
      'A handle for this new element, e.g. "api". Other creates in the SAME request point at it with startElementId/endElementId, and the result maps it to the id the element was given.',
  },
  type: {
    type: 'string',
    enum: [...CANVAS_SKELETON_TYPES],
    description:
      'The kind of element: rectangle, ellipse or diamond for a node, text for free text, arrow or line for a connector, frame to enclose a section.',
  },
  x: {
    type: 'number',
    description:
      'Left edge in scene pixels. The origin is top-left and y grows DOWNWARD, so a lower row has a larger y.',
  },
  y: { type: 'number', description: 'Top edge in scene pixels, growing downward.' },
  width: {
    type: 'number',
    description:
      'Width in scene pixels. A labelled shape needs room for its text: roughly 10 px per character at the default font size plus padding, and at least 120. Omit on text elements, which size themselves.',
  },
  height: {
    type: 'number',
    description:
      'Height in scene pixels. At least 60 for a labelled shape, more for two lines of label. Omit on text elements.',
  },
  text: {
    type: 'string',
    description:
      'On a shape or an arrow, a label drawn CENTRED on it — keep it to a few words. On a text element, the content itself. A title for a region belongs on its own text element above the region, not as the label of a large rectangle, where it would sit on top of everything inside.',
  },
  startElementId: {
    type: 'string',
    description:
      'Arrows and lines: the element the tail attaches to, named by an existing id or by a tempId from this same request. This is the ONLY way to attach an arrow — geometry that merely touches a shape is not attached, and the arrow comes loose as soon as anything moves.',
  },
  endElementId: {
    type: 'string',
    description: 'Arrows and lines: the element the head attaches to, by existing id or by a tempId from this request.',
  },
  points: {
    type: 'array',
    items: POINT_SCHEMA,
    description:
      'Absolute [x, y] points for a multi-segment connector or one that deliberately attaches to nothing. Leave it out for an ordinary arrow between two shapes: the ends are computed from the bindings and stay correct when the shapes move.',
  },
  elbowed: {
    type: 'boolean',
    description: 'Arrows: route in right angles instead of a straight line. Reads well in a dense orthogonal diagram.',
  },
  startArrowhead: {
    type: ['string', 'null'],
    description:
      'Arrowhead at the tail: "arrow", "triangle", "dot", "bar", or null for none. Null is the usual choice.',
  },
  endArrowhead: {
    type: ['string', 'null'],
    description: 'Arrowhead at the head: "arrow" (the default), "triangle", "dot", "bar", or null for a plain line.',
  },
  strokeColor: { type: 'string', description: 'Outline and text colour as a hex string, e.g. "#1e1e1e".' },
  backgroundColor: {
    type: 'string',
    description: 'Fill colour as a hex string, or "transparent". Pale fills paired with a darker stroke read best.',
  },
  fillStyle: {
    type: 'string',
    enum: ['solid', 'hachure', 'cross-hatch'],
    description: 'How the fill is drawn. "solid" for a flat colour; the others are sketched hatching.',
  },
  strokeStyle: {
    type: 'string',
    enum: ['solid', 'dashed', 'dotted'],
    description: 'Line style. Use dashed for something optional, asynchronous or planned, and keep solid as the norm.',
  },
  strokeWidth: { type: 'number', description: 'Line thickness in pixels; 1 thin, 2 the default, 4 bold.' },
  roughness: { type: 'number', description: 'How hand-drawn the strokes look: 0 precise, 1 the default, 2 sketchy.' },
  opacity: { type: 'number', description: 'Opacity from 0 to 100; 100 is the default.' },
  fontSize: { type: 'number', description: 'Text size in pixels: 16 small, 20 the default, 28 large, 36 for a title.' },
  fontFamily: {
    type: 'string',
    enum: ['hand', 'normal', 'code'],
    description: 'The voice of the text: "hand" (the board default), "normal" for a plain face, "code" for monospace.',
  },
  textAlign: {
    type: 'string',
    enum: ['left', 'center', 'right'],
    description: 'Horizontal alignment of the text. A label on a shape is centred; free text is usually left aligned.',
  },
  rounded: { type: 'boolean', description: 'Rounded corners on a rectangle or diamond.' },
  locked: { type: 'boolean', description: 'Lock the element so a stray drag cannot move it. Use sparingly.' },
  children: {
    type: 'array',
    items: { type: 'string', description: 'The id, or a tempId from this request, of an element the frame holds.' },
    description: 'Frames only: the elements this frame encloses.',
  },
  name: { type: 'string', description: 'Frames only: the title drawn above the frame.' },
  groupId: {
    type: 'string',
    description: 'Put this element in a group with every other element of this request carrying the same groupId.',
  },
} as const

const CREATE_SCHEMA = {
  type: 'object',
  properties: SKELETON_PROPERTIES,
  required: ['type', 'x', 'y'],
  additionalProperties: false,
  description: 'One element to create.',
} as const

// An update may set any field but the two that fix an element's identity and kind.
const PATCH_PROPERTIES: Record<string, unknown> = Object.fromEntries(
  Object.entries(SKELETON_PROPERTIES).filter(([key]) => key !== 'tempId' && key !== 'type'),
)

const UPDATE_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'The id of the element to change, from canvas_describe or canvas_find.' },
    set: {
      type: 'object',
      properties: PATCH_PROPERTIES,
      additionalProperties: false,
      description: "The fields to change. An element's id and kind are fixed for its life and cannot be set here.",
    },
  },
  required: ['id', 'set'],
  additionalProperties: false,
  description: 'One element to change.',
} as const

const BBOX_SCHEMA = {
  type: 'object',
  properties: {
    x: { type: 'number', description: 'Left edge of the rectangle in scene pixels.' },
    y: { type: 'number', description: 'Top edge of the rectangle in scene pixels.' },
    width: { type: 'number', description: 'Width of the rectangle in scene pixels.' },
    height: { type: 'number', description: 'Height of the rectangle in scene pixels.' },
  },
  required: ['x', 'y', 'width', 'height'],
  additionalProperties: false,
  description: 'A rectangle in scene coordinates. Anything that touches it matches; it need not be contained.',
} as const

const LAYOUT_OPS: ReadonlyArray<CanvasLayoutRequest['op']> = [
  'align',
  'distribute',
  'stack',
  'group',
  'ungroup',
  'lock',
  'unlock',
]

/** The tools' declarations: what agents are told, which extension.json carries word for word. */
export const CANVAS_TOOL_DECLARATIONS = [
  {
    name: 'canvas_list',
    description:
      'List the Canvas boards on this machine with their id, name, element count and when each last changed, most recently changed first. Boards belong to the machine, not to a project: every chat sees the same boards, and the person draws on them in the Canvas door. Capped at 200, with a note when the cap was reached. Read-only.',
    access: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'canvas_open',
    description:
      'Create the board if it does not exist and show it in the Canvas door, so the person can watch you draw. `revealed: false` is not a failure: it means the Canvas door is not open in a window right now, and the board stays fully usable through the other canvas tools. Tell the person the board\'s name; they open it from the Canvas glyph on the app rail.',
    access: 'operate',
    inputSchema: { type: 'object', properties: { board: BOARD_PROPERTY }, additionalProperties: false },
  },
  {
    name: 'canvas_describe',
    description:
      "The board in text: counts and bounds, one line per element with its id, position and label, and the connections between them — plus the lint score, what the person changed since you last looked, and the board's recent actions. Start every canvas task here; never assume a board is empty. `detail: full` also returns the editable skeleton of every element. Read-only.",
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        detail: {
          type: 'string',
          enum: ['summary', 'outline', 'full'],
          description:
            'How much to read: "summary" counts and bounds only, "outline" (the default) one line per element, "full" adds styles and the editable skeleton of every element.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'canvas_find',
    description:
      'Find elements by label text, kind, region or id and get their skeletons back — the same shape canvas_edit takes, ready to be passed to an update. Give at least one filter. Use it to read a large board in pieces. The answer is capped by count AND by size; `omitted` and its note say when a narrower filter is needed. Read-only.',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        query: {
          type: 'string',
          description:
            'Substring of a label, a frame name or an id. Case and separators are ignored, so "auth flow" finds "Auth Flow" and "auth-flow".',
        },
        type: {
          type: 'string',
          enum: [...CANVAS_SKELETON_TYPES],
          description: 'Keep only elements of this kind. Freehand strokes, images and embeds are never returned.',
        },
        bbox: BBOX_SCHEMA,
        ids: {
          type: 'array',
          items: { type: 'string', description: 'An element id from canvas_describe or an earlier canvas_find.' },
          description: 'Keep only these elements, by id.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'canvas_edit',
    description:
      "Draw: create, change and delete elements on the board, applied in the order delete, then update, then create. Returns the ids your creates were given (`tempIds`), any warnings, and the board's lint report. Read the lint — a low score means the LAYOUT is wrong, and the fix is to redesign that part of the board, not to nudge single coordinates. The loop is canvas_describe, canvas_edit, read the lint, then canvas_screenshot.",
    access: 'operate',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        delete: {
          type: 'array',
          items: { type: 'string', description: 'The id of an element on this board.' },
          description: 'Ids to remove. Only delete what you drew, or what the person asked you to remove.',
        },
        update: {
          type: 'array',
          items: UPDATE_SCHEMA,
          description: 'Changes to existing elements, each naming an id and the fields to set.',
        },
        create: {
          type: 'array',
          items: CREATE_SCHEMA,
          description:
            'New elements. Create a whole section in one request so arrows can attach to shapes made in the same call by tempId.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'canvas_layout',
    description:
      'Arrange elements that already exist: align them on an edge or a centre line, distribute them evenly, stack them in a row or a column with a fixed gap, group or ungroup them, lock or unlock them. Straighter and cheaper than recomputing coordinates by hand. Read `warnings`: an element this format cannot re-describe — a freehand stroke, an image — is named there and was NOT moved.',
    access: 'operate',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        op: {
          type: 'string',
          enum: [...LAYOUT_OPS],
          description:
            'What to do: align (to an edge or centre line), distribute (equal space between), stack (lay out in order with a fixed gap), group, ungroup, lock, unlock.',
        },
        elementIds: {
          type: 'array',
          items: { type: 'string', description: 'An element id from canvas_describe or canvas_find.' },
          description: 'The elements to arrange, in the order they should be stacked or distributed.',
        },
        to: {
          type: 'string',
          enum: ['left', 'right', 'top', 'bottom', 'center-x', 'center-y'],
          description: 'align only: the edge or centre line to align on.',
        },
        direction: {
          type: 'string',
          enum: ['horizontal', 'vertical'],
          description: 'distribute and stack: the axis to lay the elements out along.',
        },
        gap: {
          type: 'number',
          description: 'stack only: the space between neighbours in pixels; 80-120 reads well.',
        },
      },
      required: ['op', 'elementIds'],
      additionalProperties: false,
    },
  },
  {
    name: 'canvas_import',
    description:
      'Bring a diagram onto a board. `mermaid` turns flowchart, sequence, class, entity-relationship and state diagrams into editable shapes you can then tidy up; any other kind arrives as a single image element you cannot edit. `scene` takes the whole JSON of an .excalidraw file: name a new board to bring the file in as a board of its own. That is how to bring in a board that BuildDog kept before Canvas became an extension: those are .excalidraw files in the canvas folder of BuildDog\'s user data, one folder for each project, and each becomes a board named after its file. `mode: merge` (the default) adds to what is there; `mode: replace` CLEARS the board first and destroys whatever the person had drawn on it, so use it only when they asked for exactly that. Give one of `mermaid` or `scene`, not both.',
    access: 'operate',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        mermaid: {
          type: 'string',
          description:
            'Mermaid source. flowchart, sequenceDiagram, classDiagram, erDiagram and stateDiagram become editable shapes; anything else becomes one image element.',
        },
        scene: {
          type: 'object',
          description: 'A scene JSON document (the whole contents of an .excalidraw file) to bring in.',
          additionalProperties: true,
        },
        mode: {
          type: 'string',
          enum: ['merge', 'replace'],
          description:
            '"merge" (the default) adds the diagram to the board; "replace" empties the board first, which is destructive and needs the person to have asked for it.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'canvas_screenshot',
    description:
      'A picture of the board, or of `elementIds` alone, as an image block with a one-line caption. The lint report canvas_edit already returns is the cheap check: take a screenshot after a substantial change, or when you need to judge the drawing the way a person sees it, not after every edit. Read-only.',
    access: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        board: BOARD_PROPERTY,
        elementIds: {
          type: 'array',
          items: { type: 'string', description: 'An element id from canvas_describe or canvas_find.' },
          description:
            'Capture only these elements instead of the whole board. The way to photograph one region of a big board.',
        },
        maxEdge: {
          type: 'number',
          description:
            'Longest edge of the image in pixels. Lower it when a capture comes back too large; the default already fits the wire.',
        },
        background: { type: 'boolean', description: 'Draw the board background behind the elements. Default true.' },
        dark: {
          type: 'boolean',
          description: 'Render in the dark theme, as a person using dark mode sees the board.',
        },
      },
      additionalProperties: false,
    },
  },
] as const

type ToolName = (typeof CANVAS_TOOL_DECLARATIONS)[number]['name']

/** The key that "what changed since you last looked" is kept under for one agent. */
export function canvasReaderKey(context?: McpConnectionContext): string {
  const metadata = context?.metadata
  return `${metadata?.workspaceId ?? ''}\u0000${metadata?.agentId || 'anonymous'}`
}

function actorOf(context?: McpConnectionContext): CanvasActor {
  return {
    kind: 'agent',
    readerKey: canvasReaderKey(context),
    ...(context?.metadata.agentName ? { agentName: context.metadata.agentName } : {}),
  }
}

function boardInfo(record: Pick<BoardRecord, 'id' | 'name'>, state: CanvasBoardState): Record<string, unknown> {
  return {
    id: record.id,
    name: state.name,
    revision: state.revision,
    elementCount: liveElements(state).length,
  }
}

function liveElements(state: CanvasBoardState): CanvasBoardState['elements'] {
  return state.elements.filter((element) => element.isDeleted !== true)
}

export function createCanvasTools(service: CanvasService): CanvasTool[] {
  /** The board a call names, read; or the failure to answer with. */
  async function boardFor(
    args: Record<string, unknown>,
    options: { create?: boolean } = {},
  ): Promise<{ record: BoardRecord; state: CanvasBoardState } | McpToolResult> {
    const resolved = await service.resolveBoard(str(args, 'board'), options)
    if (!resolved.ok) return canvasFailure(resolved.error)
    const state = await service.readBoard(resolved.value.id)
    if (!state.ok) return canvasFailure(state.error)
    return { record: resolved.value, state: state.value }
  }

  const handlers: Record<ToolName, CanvasTool['handler']> = {
    canvas_list: async () => {
      const boards = await service.listBoards()
      const shown = boards.slice(0, CANVAS_LIST_MAX_BOARDS)
      return success({
        boards: shown.map((board) => ({
          id: board.id,
          name: board.name,
          elementCount: board.elementCount,
          modifiedAt: new Date(board.modifiedAt).toISOString(),
        })),
        ...(boards.length > shown.length
          ? { note: copy.main.automation.canvasTools.theseAreTheMostRecently(shown.length, boards.length) }
          : {}),
      })
    },

    canvas_open: async (args) => {
      const board = await boardFor(args, { create: true })
      if ('content' in board) return board
      const revealed = service.shown()
      if (revealed) service.show(board.record.id)
      return success({
        board: boardInfo(board.record, board.state),
        revealed,
        ...(revealed
          ? {}
          : {
              note: `The Canvas door is not open in a window, so the board could not be shown. It is ready, and every other canvas tool works on it. Tell the person to open "${board.state.name}" from the Canvas glyph on the app rail.`,
            }),
      })
    },

    canvas_describe: async (args, context) => {
      const board = await boardFor(args)
      if ('content' in board) return board
      const { record, state } = board
      const requested = str(args, 'detail')
      const detail: CanvasDescribeDetail =
        requested === 'summary' || requested === 'full' || requested === 'outline' ? requested : 'outline'

      // `full` carries the whole skeleton, which is the one part of this
      // result that grows with the board. Past the budget it is dropped for
      // the outline and a pointer at the tool that reads a board in pieces.
      let elements: ReturnType<typeof toSkeleton> | null = null
      let skeletonNote: string | null = null
      let rendered: CanvasDescribeDetail = detail
      if (detail === 'full') {
        const skeletons = toSkeleton(state.elements)
        if (jsonBytes(skeletons) > MAX_SKELETON_JSON_BYTES) {
          rendered = 'outline'
          skeletonNote = copy.main.automation.canvasTools.thisBoardIsTooLarge
        } else {
          elements = skeletons
        }
      }

      const lint = boundedLint(lintScene(state.elements), DESCRIBE_LINT_ISSUES)
      const changes = service.changesSinceLastRead(record.id, canvasReaderKey(context))
      const actions = service.actions(record.id).slice(-DESCRIBE_ACTIONS)

      const sections = [describeScene(state.elements, rendered), '', ...lintLines(lint)]
      if (changes.length > 0) {
        sections.push(
          '',
          copy.main.automation.canvasTools.changedSinceYouLastLooked,
          ...changes.map((line) => `- ${line}`),
        )
      }
      if (actions.length > 0) {
        sections.push('', copy.main.automation.canvasTools.recentActions)
        for (const entry of actions) {
          sections.push(
            copy.main.automation.canvasTools.recentActionBy(
              entry.action,
              entry.actor === 'human',
              entry.agentName,
              entry.summary,
              entry.status,
            ),
          )
        }
      }
      if (skeletonNote) sections.push('', skeletonNote)

      return success({
        board: boardInfo(record, state),
        detail: rendered,
        description: sections.join('\n'),
        lint,
        changesSinceLastRead: changes,
        actions,
        ...(elements ? { elements } : {}),
        ...(skeletonNote ? { elementsOmitted: true } : {}),
      })
    },

    canvas_find: async (args) => {
      const query: CanvasFindQuery = {}
      const text = str(args, 'query')
      if (text) query.query = text
      const type = str(args, 'type')
      if (type) query.type = type
      const ids = idList(args, 'ids')
      if (ids && ids.length > 0) query.ids = ids
      if (isRecord(args.bbox)) {
        const box = args.bbox
        const numbers = ['x', 'y', 'width', 'height'].map((key) => box[key])
        if (!numbers.every((value) => typeof value === 'number' && Number.isFinite(value))) {
          return failure('invalid', copy.main.automation.canvasTools.bboxMustBeAnObject)
        }
        const [x, y, width, height] = numbers as number[]
        query.bbox = { x, y, width, height }
      }
      if (Object.keys(query).length === 0) {
        return failure('invalid', copy.main.automation.canvasTools.giveAtLeastOneOf)
      }
      const board = await boardFor(args)
      if ('content' in board) return board
      const matches = findElements(board.state.elements, query)
      const { elements, omitted, budgeted } = boundedMatches(matches)
      return success({
        board: boardInfo(board.record, board.state),
        matched: matches.length,
        elements,
        ...(omitted > 0
          ? {
              omitted,
              note: budgeted
                ? copy.main.automation.canvasTools.furtherMatchEsDidNot(omitted)
                : copy.main.automation.canvasTools.furtherMatchEsWereNot(omitted),
            }
          : {}),
      })
    },

    canvas_edit: async (args, context) => {
      if (args.delete === undefined && args.update === undefined && args.create === undefined) {
        return failure('invalid_edit', copy.main.automation.canvasTools.anEditMustNameAt)
      }
      const request: CanvasEditRequest = {}
      if (args.delete !== undefined) request.delete = args.delete as CanvasEditRequest['delete']
      if (args.update !== undefined) request.update = args.update as CanvasEditRequest['update']
      if (args.create !== undefined) request.create = args.create as CanvasEditRequest['create']
      const board = await boardFor(args, { create: true })
      if ('content' in board) return board
      const edited = await service.edit(board.record.id, request, actorOf(context))
      if (!edited.ok) return canvasFailure(edited.error)
      const { state, result } = edited.value
      return success({
        board: boardInfo(board.record, state),
        created: result.created,
        updated: result.updated,
        deleted: result.deleted,
        tempIds: result.tempIds,
        warnings: result.warnings,
        lint: boundedLint(result.lint ?? lintScene(state.elements), EDIT_LINT_ISSUES),
      })
    },

    canvas_layout: async (args, context) => {
      const op = str(args, 'op') as CanvasLayoutRequest['op'] | null
      const elementIds = idList(args, 'elementIds')
      if (!op || !LAYOUT_OPS.includes(op)) {
        return failure('invalid', copy.main.automation.canvasTools.opMustBeOneOf(LAYOUT_OPS.join(', ')))
      }
      if (!elementIds) return failure('invalid', copy.main.automation.canvasTools.elementIdsMustBeAnArray)
      const request: CanvasLayoutRequest = { op, elementIds }
      const to = str(args, 'to')
      if (to) request.to = to as CanvasLayoutRequest['to']
      const direction = str(args, 'direction')
      if (direction) request.direction = direction as CanvasLayoutRequest['direction']
      const gap = num(args, 'gap')
      if (gap !== null) request.gap = gap
      const board = await boardFor(args)
      if ('content' in board) return board
      const laid = await service.layout(board.record.id, request, actorOf(context))
      if (!laid.ok) return canvasFailure(laid.error)
      const { state, warnings } = laid.value
      return success({
        board: boardInfo(board.record, state),
        op,
        elementIds,
        warnings,
        lint: boundedLint(lintScene(state.elements), EDIT_LINT_ISSUES),
      })
    },

    canvas_import: async (args, context) => {
      const mermaid = str(args, 'mermaid')
      const scene = args.scene
      const hasScene = scene !== undefined && scene !== null
      if (Boolean(mermaid) === hasScene) {
        return failure('invalid', copy.main.automation.canvasTools.giveExactlyOneOfMermaid)
      }
      const mode = str(args, 'mode') === 'replace' ? 'replace' : 'merge'
      const board = await boardFor(args, { create: true })
      if ('content' in board) return board
      const imported = await service.importContent(
        board.record.id,
        mermaid ? { mermaid, mode } : { scene, mode },
        actorOf(context),
      )
      if (!imported.ok) return canvasFailure(imported.error)
      const { state, result } = imported.value
      return success({
        board: boardInfo(board.record, state),
        mode,
        source: mermaid ? 'mermaid' : 'scene',
        created: result.created,
        deleted: result.deleted,
        tempIds: result.tempIds,
        warnings: result.warnings,
        lint: boundedLint(result.lint ?? lintScene(state.elements), EDIT_LINT_ISSUES),
      })
    },

    canvas_screenshot: async (args) => {
      const board = await boardFor(args)
      if ('content' in board) return board
      const elementIds = idList(args, 'elementIds')
      const maxEdge = num(args, 'maxEdge')
      const background = boolOrNull(args, 'background')
      const dark = boolOrNull(args, 'dark')
      const shot = await service.screenshot(board.record.id, {
        ...(elementIds && elementIds.length > 0 ? { elementIds } : {}),
        ...(maxEdge !== null ? { maxEdge } : {}),
        ...(background !== null ? { background } : {}),
        ...(dark !== null ? { dark } : {}),
      })
      if (!shot.ok) return canvasFailure(shot.error)
      const captured = elementIds && elementIds.length > 0 ? elementIds.length : liveElements(board.state).length
      // The image rides in the content block only: repeating the base64 in
      // `structuredContent` would double an already large answer.
      return success(
        {
          board: boardInfo(board.record, board.state),
          width: shot.value.width,
          height: shot.value.height,
          mimeType: shot.value.mimeType,
          capturedElements: captured,
          caption: copy.main.automation.canvasTools.xElementS(
            board.state.name,
            shot.value.width,
            shot.value.height,
            shot.value.mimeType,
            captured,
          ),
        },
        { data: shot.value.data, mimeType: shot.value.mimeType },
      )
    },
  }

  return CANVAS_TOOL_DECLARATIONS.map((declaration) => ({
    name: declaration.name,
    description: declaration.description,
    inputSchema: declaration.inputSchema as unknown as Record<string, unknown>,
    handler: handlers[declaration.name],
  }))
}
