// What a pressed item shows beside the timeline: the agent's full words, then
// each call it made, and the input and output of the one that is open. It goes
// in the viewer's own data, which has 32 KiB, so it is cut to fit and says so.

import type { ActivityCall, ActivityStepDetail, ActivityStepItems } from '@builddog/extension-sdk'

import { editDiff } from './diff'
import { refOf, STOPPED, wordsOf } from './items'
import { quoteOf } from './quote'
import { measure } from './size'
import { cut, lineCounts, plain, plural, shortPath } from './text'

/** The room for a detail in a view, which holds a little more than the detail. */
export const DETAIL_MAX = 30 * 1024
const WORDS_MAX = 8_000
/** The most room that the calls take, which leaves the rest for the one that is open. */
const CALLS_MAX = 12 * 1024
const CALLS_COUNT = 60
const FILES_SHOWN = 8
/** The least that an open call's input and output have together. */
const IO_ROOM = 9_000

export type CallRow = { id: string; title: string; line: string; files: { id: string; text: string }[]; hasFiles: boolean; open: boolean }

/** The open call's input and output, or the sentence that stands in for them. */
export type OpenCall = {
  note: string
  hasNote: boolean
  input: string
  inputLanguage: string
  hasInput: boolean
  output: string
  hasOutput: boolean
  isCut: boolean
}

export type Detail = {
  /** The id that the chat knows the item by. */
  item: string
  title: string
  quote: string
  hasQuote: boolean
  words: string
  hasWords: boolean
  wordsCut: boolean
  problem: string
  hasProblem: boolean
  calls: CallRow[]
  hasCalls: boolean
  more: string
  hasMore: boolean
  io: OpenCall
}

export const NOTHING_OPEN: OpenCall = {
  note: '',
  hasNote: false,
  input: '',
  inputLanguage: 'text',
  hasInput: false,
  output: '',
  hasOutput: false,
  isCut: false,
}

export const noted = (note: string): OpenCall => ({ ...NOTHING_OPEN, note, hasNote: true })

/** The detail of nothing, which a view starts with, since a closed drawer is checked too. */
export const NO_DETAIL: Detail = {
  item: '',
  title: 'Step',
  quote: '',
  hasQuote: false,
  words: '',
  hasWords: false,
  wordsCut: false,
  problem: '',
  hasProblem: false,
  calls: [],
  hasCalls: false,
  more: '',
  hasMore: false,
  io: NOTHING_OPEN,
}

const STATUS: Record<ActivityCall['status'], string> = {
  running: 'running',
  ok: '',
  error: 'failed',
  declined: 'declined',
  stopped: 'stopped',
}

function callRow(call: ActivityCall, open: boolean): CallRow {
  const named = call.files.length === 1 && call.summary.includes(call.files[0]?.path.split(/[\\/]/u).at(-1) ?? '\n')
  const files = call.files
    .slice(0, FILES_SHOWN)
    .map((file) => [shortPath(file.path), call.files.length > 1 ? lineCounts(file.added, file.removed) : ''].filter(Boolean).join(' '))
  if (call.files.length > FILES_SHOWN) files.push(`and ${plural(call.files.length - FILES_SHOWN, 'more file', 'more files')}`)
  return {
    id: call.id,
    title: cut(call.summary || call.name || 'Call', 160),
    line: [STATUS[call.status] || (call.failed ? 'failed' : ''), lineCounts(call.added, call.removed)].filter(Boolean).join(', '),
    // One file that the summary names already is not named twice.
    files: named ? [] : files.map((text, index) => ({ id: String(index), text })),
    hasFiles: !named && files.length > 0,
    open,
  }
}

function withWords(detail: Detail, words: string | undefined, wasCut: boolean): Detail {
  const text = (words ?? '').trim()
  return { ...detail, words: cut(text, WORDS_MAX), hasWords: text !== '', wordsCut: text !== '' && (wasCut || text.length > WORDS_MAX) }
}

const withQuote = (detail: Detail, quote: string): Detail => ({ ...detail, quote, hasQuote: quote !== '' })

const withProblem = (detail: Detail, problem: string | undefined): Detail =>
  problem ? { ...detail, problem: cut(problem, 2_000), hasProblem: true } : detail

/** The detail of the item with `key`; null when the chat no longer holds it. `open` is the call that is open. */
export function detailOf(held: ActivityStepItems, key: string, open: string | null = null, io = NOTHING_OPEN): Detail | null {
  const ref = refOf(key)
  if (!ref) return null
  const none = { ...NO_DETAIL, item: ref.id }
  if (ref.type === 'message') {
    const message = held.messages.find((each) => each.id === ref.id)
    if (!message) return null
    const text = message.text || (message.images ? plural(message.images, 'picture') : '')
    return withQuote(withWords({ ...none, title: 'Your message' }, text, message.textCut === true), quoteOf(message.text.trim()))
  }
  if (ref.type === 'turn') {
    const turn = held.turns.find((each) => each.id === ref.id)
    if (!turn) return null
    const running = turn.state === 'running'
    const title =
      turn.state === 'failed' ? 'The agent could not finish' : turn.state === 'interrupted' && !turn.steered ? STOPPED : running ? 'Now' : 'Reply'
    const words = turn.reply ?? (running ? turn.thought : undefined)
    return withProblem(
      withQuote(withWords({ ...none, title }, words, turn.reply === undefined ? turn.thoughtCut === true : turn.replyCut === true), quoteOf((words ?? '').trim())),
      turn.state === 'failed' ? turn.error : undefined,
    )
  }
  if (ref.type === 'lane') {
    const lane = held.lanes.find((each) => each.id === ref.id)
    if (!lane) return null
    const title = plain(lane.name ?? '') || plain(lane.kind ?? '') || 'Sub-agent'
    const silent = lane.state === 'running' ? 'It has not reported back yet.' : 'It ended without a reply.'
    return withProblem(
      withQuote(withWords({ ...none, title }, lane.reply ?? (lane.error ? undefined : silent), lane.replyCut === true), quoteOf((lane.reply ?? '').trim())),
      lane.error,
    )
  }

  const step = held.steps.find((each) => each.id === ref.id)
  if (!step) return null
  const cutWords = step.said === undefined ? step.thoughtCut === true : step.saidCut === true
  const words = wordsOf(step)
  const title = plain(step.summary) || 'Worked'
  const detail = withQuote(withWords({ ...none, title }, words, cutWords), quoteOf((words ?? '').trim(), title))
  // The open call is always among the ones that are listed.
  const rows: CallRow[] = []
  const room = Math.min(CALLS_MAX, DETAIL_MAX - IO_ROOM - measure(detail))
  let size = 0
  for (const call of step.calls) {
    const row = callRow(call, call.id === open)
    size += measure(row)
    if (rows.length >= CALLS_COUNT || size > room) break
    rows.push(row)
  }
  const left = step.calls.length - rows.length
  const more = left > 0 ? `${plural(left, 'more call is', 'more calls are')} not shown here.` : ''
  const listed = { ...detail, calls: rows, hasCalls: rows.length > 0, more, hasMore: left > 0 }
  // The open call was cut to the room that was left when it was read, and the step may have gained calls since.
  return { ...listed, io: rows.some((row) => row.open) ? cutCall(io, ioRoom(listed)) : NOTHING_OPEN }
}

/** The room that an open call's input and output have, in what the rest of the detail leaves. */
export const ioRoom = (detail: Omit<Detail, 'io'>): number =>
  Math.max(IO_ROOM, DETAIL_MAX - measure({ ...detail, io: NOTHING_OPEN }) - 256)

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The fields that are the whole point of a call that has one, and how each reads. */
const MAIN_FIELDS = [
  ['command', 'shell'],
  ['cmd', 'shell'],
  ['query', 'text'],
  ['pattern', 'text'],
  ['url', 'text'],
  ['prompt', 'text'],
] as const

function inputOf(input: unknown): { text: string; language: string } {
  if (input === null || input === undefined) return { text: '', language: 'text' }
  if (typeof input === 'string') return { text: input, language: 'text' }
  if (isObject(input)) {
    for (const [field, language] of MAIN_FIELDS) {
      const value = input[field]
      if (typeof value === 'string' && value) return { text: value, language }
      if (Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === 'string'))
        return { text: value.join(' '), language }
    }
    // A sub-agent hands its report back as the only field of a call, and JSON would put all its lines in one.
    const [only, ...others] = Object.values(input)
    if (typeof only === 'string' && others.length === 0) return { text: only, language: 'text' }
  }
  return Object.keys(input as object).length === 0 ? { text: '', language: 'text' } : { text: JSON.stringify(input, null, 2), language: 'json' }
}

function outputOf(output: unknown): string {
  if (output === null || output === undefined) return ''
  if (typeof output === 'string') return output
  // A tool server answers with a list of parts, whose texts are what it said.
  const parts = isObject(output) && Array.isArray(output.content) ? output.content : output
  if (Array.isArray(parts) && parts.length > 0 && parts.every((part) => isObject(part) && typeof part.text === 'string'))
    return parts.map((part) => (part as { text: string }).text).join('\n')
  return JSON.stringify(output, null, 2)
}

/** The start and the end of a long text, since a command says what went wrong at its end. */
function ends(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.4)
  return `${text.slice(0, head).trimEnd()}\n…\n${text.slice(text.length - (max - head - 3)).trimStart()}`
}

/** One call's input and output, in `room`. An edit is its diff, and its output only when it did not go through. */
export function openCall(call: ActivityCall, detail: ActivityStepDetail, room: number): OpenCall {
  const isEdit = call.kind === 'file_edit' || call.kind === 'file_write'
  const diff = isEdit ? editDiff(detail.input) : null
  const input = diff === null ? inputOf(detail.input) : { text: diff, language: 'diff' }
  const output = diff !== null && detail.status === 'ok' ? '' : outputOf(detail.output).trimEnd()
  if (!input.text && !output) return noted('This call has nothing to show.')
  const whole = { input: input.text, inputLanguage: input.language, hasInput: input.text !== '', output, hasOutput: output !== '' }
  return cutCall({ ...NOTHING_OPEN, ...whole, isCut: detail.cut }, room)
}

/** An open call's input and output, cut to `room` when they do not fit in it. */
function cutCall(io: OpenCall, room: number): OpenCall {
  // The names of the fields take some of the room.
  const free = room - 256
  if (io.input.length + io.output.length <= free) return io
  const forInput = Math.max(free - io.output.length, Math.floor(free / 2))
  const input = io.input.length > forInput ? `${io.input.slice(0, forInput - 2).trimEnd()}\n…` : io.input
  return { ...io, input, output: ends(io.output, free - input.length), isCut: true }
}
