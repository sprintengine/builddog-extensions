// The board as the door shows it: the lanes and cards of one filter, the rows
// of the door's sidebar, one task's detail and the archive. Nothing here
// touches BuildDog, so the tests call it directly.
//
// The board holds the tasks of every project on this machine, and the door
// chooses what it shows: every project, one project, or one feature of a
// project. That choice is the door's filter, a key such as `*`,
// `p:<project>` or `f:<feature>`.
//
// A frame's message is at most 64 KiB, so each answer is cut to fit one. A
// lane draws the first 50 tasks of a filter in the owner's order, and Done
// draws the 20 that entered it last. Each lane states its real count, so a
// lane that is cut says how many it holds. A board whose cards are long draws
// fewer of them, until it fits.

import { createHash } from 'node:crypto'

import { ARCHIVED_SHOWN, cardTitle, DONE_SHOWN, footerOf, hiddenArchivedWords, LANE_SHOWN, type Progress, progressOf, supportingLine } from './cards'
import {
  type ArchivedRow,
  type BoardSettingsView,
  type DetailView,
  type DoorBoard,
  type DoorCard,
  type DoorFilter,
  EVERY,
  type StartChoice,
} from './contract'
import { bodyToDraw, hiddenLinkWords, hiddenNoteWords, linksOf, notesOf, REVIEW_MAX } from './detail'
import { type BoardSettings, type FeatureRow, LANES, type Lane, oneLine, type TaskRow, textMark } from './model'
import type { TaskDetail } from './owner'

export { EVERY }

/** A short key for a project, which the door carries instead of its folder. */
export function projectKey(project: string): string {
  return createHash('sha256').update(project).digest('hex').slice(0, 12)
}

export const projectFilter = (project: string): string => `p:${projectKey(project)}`
export const featureFilter = (featureId: string): string => `f:${featureId}`

/** The name of a project's folder, which the board shows for it. */
export function folderName(project: string): string {
  return project.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || project
}

/** What the board is built from: the board's rows, as the engine keeps them, and what the worker knows besides. */
export type BoardState = {
  rows: TaskRow[]
  features: FeatureRow[]
  /** Every project that the board knows: those with tasks or features, and those open in BuildDog. */
  projects: string[]
  settings: BoardSettings
  working: ReadonlySet<string>
  now: number
}

const isLive = (row: TaskRow) => !row.archived

/** Whether a filter draws a row. */
export function filterHolds(filter: string, row: TaskRow): boolean {
  if (filter === EVERY) return true
  if (filter.startsWith('p:')) return projectKey(row.project) === filter.slice(2)
  if (filter.startsWith('f:')) return row.featureId === filter.slice(2)
  return false
}

/** A lane's rows in the order that it draws them: the owner's order, and Done's newest first. */
function laneRows(rows: readonly TaskRow[], lane: Lane): TaskRow[] {
  const own = rows.filter((row) => row.lane === lane && isLive(row))
  if (lane === 'done') return own.sort((a, b) => (b.laneSince ?? b.updatedAt) - (a.laneSince ?? a.updatedAt))
  return own.sort((a, b) => a.order - b.order)
}

/** How many tasks each lane holds for a filter. */
export function countsFor(rows: readonly TaskRow[], filter: string): Record<Lane, number> {
  const counts = { triage: 0, ready: 0, in_progress: 0, in_review: 0, done: 0 }
  for (const row of rows) if (isLive(row) && filterHolds(filter, row)) counts[row.lane] += 1
  return counts
}

function wordsOf(progress: Progress): string {
  return progress.total === 0 ? 'No tasks yet' : `${progress.done} of ${progress.total} done`
}

/** Each project's name on the board: its folder's name, and its parent's too when two folders share a name. */
export function projectNames(state: Pick<BoardState, 'rows' | 'projects'>): Map<string, string> {
  const all = [...new Set([...state.projects, ...state.rows.map((row) => row.project)])]
  const counts = new Map<string, number>()
  for (const project of all) counts.set(folderName(project), (counts.get(folderName(project)) ?? 0) + 1)
  return new Map(
    all.map((project) => {
      const name = folderName(project)
      if ((counts.get(name) ?? 0) < 2) return [project, oneLine(name, 80)]
      return [project, oneLine(`${name} (${folderName(project.slice(0, project.length - name.length))})`, 80)]
    }),
  )
}

/** The rows of the door's sidebar: every project, then each project by name, each followed by its features. */
export function filterRows(state: Pick<BoardState, 'rows' | 'features' | 'projects'>): DoorFilter[] {
  const live = state.rows.filter(isLive)
  const projects = [...projectNames(state)]
    .map(([project, name]) => ({ project, name }))
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(({ project, name }): DoorFilter[] => {
      const own = live.filter((row) => row.project === project)
      const key = projectKey(project)
      const features = state.features
        .filter((feature) => feature.project === project && !feature.archived)
        .map((feature) => ({
          key: featureFilter(feature.id),
          project: key,
          name: oneLine(feature.name, 60) || feature.id,
          words: wordsOf(progressOf(own.filter((row) => row.featureId === feature.id))),
          feature: true,
        }))
      return [{ key: `p:${key}`, project: key, name, words: wordsOf(progressOf(own)), feature: false }, ...features]
    })
  return [{ key: EVERY, project: '', name: 'All projects', words: wordsOf(progressOf(live)), feature: false }, ...projects]
}

/** The folder of a project by its key, or null when the board does not know it. */
export function projectOfKey(key: string, state: Pick<BoardState, 'rows' | 'features' | 'projects'>): string | null {
  const all = [...state.projects, ...state.rows.map((row) => row.project), ...state.features.map((feature) => feature.project)]
  return all.find((project) => projectKey(project) === key) ?? null
}

/** The folder of the project that a filter shows, or of a feature's project; null for every project, or one that is gone. */
export function projectOfFilter(filter: string, state: Pick<BoardState, 'rows' | 'features' | 'projects'>): string | null {
  if (filter.startsWith('p:')) return projectOfKey(filter.slice(2), state)
  if (filter.startsWith('f:')) return state.features.find((feature) => feature.id === filter.slice(2))?.project ?? null
  return null
}

/** Whether a filter still shows something that the board knows. */
export function filterKnown(filter: string, state: Pick<BoardState, 'rows' | 'features' | 'projects'>): boolean {
  if (filter === EVERY) return true
  if (filter.startsWith('f:')) return state.features.some((feature) => feature.id === filter.slice(2) && !feature.archived)
  return filter.startsWith('p:') && projectOfFilter(filter, state) !== null
}

function cardOf(
  row: TaskRow,
  filter: string,
  state: BoardState,
  featureNames: ReadonlyMap<string, string>,
  projectName: string | undefined,
  locale: string,
): DoorCard {
  const card: DoorCard = { id: row.id, title: cardTitle(row), working: false, mockup: false }
  const line = supportingLine(row)
  if (line) card.line = line
  if (filter === EVERY) card.project = projectName ?? folderName(row.project)
  const parts = footerOf(row, {
    settings: state.settings,
    working: state.working,
    featureNames,
    // A Triage card names its feature while the door shows more than one feature.
    everyFeature: !filter.startsWith('f:'),
    now: state.now,
    locale,
  })
  for (const part of parts) {
    if (part.kind === 'agent') card.agent = { cli: part.cli, ...(part.model ? { model: part.model } : {}) }
    else if (part.kind === 'working') card.working = true
    else if (part.kind === 'pull-request') card.pullRequest = { merged: part.merged, label: part.label }
    else if (part.kind === 'text' && card.text === undefined) card.text = part.text
    else if (part.kind === 'mockup') card.mockup = true
    else if (part.kind === 'since') {
      card.since = part.at
      card.sinceFormat = part.format
    }
  }
  return card
}

/**
 * The first `cap` of a filter's tasks in a lane, with the tasks that the door
 * keeps among them in place of the last of the others. A task that the door
 * has just added to a full lane is drawn rather than cut, and the lane still
 * holds no more than its cap.
 */
function drawnWithin(rows: readonly TaskRow[], cap: number, kept: ReadonlySet<string>): TaskRow[] {
  if (rows.length <= cap || kept.size === 0) return rows.slice(0, cap)
  const mine = rows.filter((row) => kept.has(row.id)).slice(0, cap)
  const chosen = new Set([...rows.filter((row) => !kept.has(row.id)).slice(0, cap - mine.length), ...mine])
  return rows.filter((row) => chosen.has(row)).slice(0, cap)
}

/** Whether the board picks up Ready tasks: only with a default CLI to start them on. */
export const picksUp = (settings: BoardSettings): boolean => Boolean(settings.cli) && settings.pickUpReady

/** The board's own CLI and model, and whether agents pick up Ready tasks. */
export function settingsView(settings: BoardSettings): BoardSettingsView {
  return {
    ...(settings.cli ? { cli: settings.cli } : {}),
    ...(settings.cli && settings.model ? { model: settings.model } : {}),
    pickUp: picksUp(settings),
    maxAgents: settings.maxAgents,
  }
}

/** How many cards each lane draws. Halved, the board fits even when its cards are all long. */
export type Caps = { lane: number; done: number }
export const FULL_CAPS: Caps = { lane: LANE_SHOWN, done: DONE_SHOWN }

/** The size of a value as JSON, in bytes. */
export const sizeOf = (value: unknown): number => Buffer.byteLength(JSON.stringify(value))

/** What one answer to the door may take, below a frame's message of 64 KiB. */
export const ANSWER_BUDGET = 56 * 1024

/** The board for one filter, with the lanes' cards for it. */
export function boardFor(state: BoardState, filter: string, keep: ReadonlySet<string> = new Set(), caps: Caps = FULL_CAPS, locale = 'en'): DoorBoard {
  const featureNames = new Map(state.features.map((feature) => [feature.id, feature.name]))
  const names = projectNames(state)
  return {
    filter,
    filters: filterRows(state),
    lanes: LANES.map((lane) => {
      const held = laneRows(state.rows, lane).filter((row) => filterHolds(filter, row))
      const cards = drawnWithin(held, lane === 'done' ? caps.done : caps.lane, keep).map((row) =>
        cardOf(row, filter, state, featureNames, names.get(row.project), locale),
      )
      return { id: lane, count: held.length, cards }
    }),
    settings: settingsView(state.settings),
  }
}

/** The board for one filter, its lanes cut until it fits in one answer. */
export function fittedBoard(state: BoardState, filter: string, keep: ReadonlySet<string> = new Set(), budget = ANSWER_BUDGET): DoorBoard {
  let caps = FULL_CAPS
  let board = boardFor(state, filter, keep, caps)
  while (sizeOf(board) > budget && caps.lane > 1) {
    caps = { lane: Math.max(1, Math.floor(caps.lane / 2)), done: Math.max(1, Math.floor(caps.done / 2)) }
    board = boardFor(state, filter, keep, caps)
  }
  return board
}

// --- The archive ----------------------------------------------------------------

/** What the archive's list may take in one answer. */
export const ARCHIVE_BUDGET = 40 * 1024

/** What the archive says when the filter shows no archived task. */
function noneArchivedWords(filter: string): string {
  if (filter.startsWith('p:')) return 'No task of this project is archived.'
  if (filter.startsWith('f:')) return 'No task of this feature is archived.'
  return 'No task is archived.'
}

/** The archived tasks that a filter shows, the most recently changed first, cut to fit an answer, and a sentence for the rest. */
export function archivedView(state: Pick<BoardState, 'rows' | 'projects'>, filter: string): { rows: ArchivedRow[]; more: string } {
  const names = projectNames(state)
  const all = state.rows.filter((row) => row.archived && filterHolds(filter, row)).sort((a, b) => b.updatedAt - a.updatedAt)
  let shown = Math.min(all.length, ARCHIVED_SHOWN)
  const rowsOf = (count: number) =>
    all.slice(0, count).map((row) => ({ id: row.id, title: cardTitle(row), project: names.get(row.project) ?? folderName(row.project) }))
  let rows = rowsOf(shown)
  while (shown > 1 && sizeOf(rows) > ARCHIVE_BUDGET) {
    shown = Math.floor(shown / 2)
    rows = rowsOf(shown)
  }
  const hidden = all.length - rows.length
  return { rows, more: hidden > 0 ? hiddenArchivedWords(hidden) : all.length === 0 ? noneArchivedWords(filter) : '' }
}

// --- A task's detail ------------------------------------------------------------

/** The characters of the body that the drawer shows. */
export const VIEW_BODY_MAX = 20_000
/** What a task's detail may take in one answer. */
export const DETAIL_BUDGET = 48 * 1024
/** What an edit's title and body may take, so that the edit goes back in one message: a longer body is edited by an agent, not on the board. */
export const EDIT_BUDGET = 48 * 1024

/** The three starts that a task can have, each said as a plain sentence. */
export const START_WORDS: Record<Exclude<StartChoice, 'none'>, string> = {
  now: 'Start it as soon as an agent is free',
  at: 'Start it at a set time',
  reset: 'Start it when its plan limit resets',
}

/**
 * A task without a start of its own, as a plain sentence that is true for the
 * lane that it is in and for the board's switch: a task in Triage never
 * starts by itself, and one in Ready starts only when the board picks up tasks.
 */
export function noStartWords(lane: Lane, pickUpReady: boolean): string {
  if (lane === 'triage') return 'Leave it in Triage'
  return pickUpReady ? 'Start it when the board picks it up' : 'Wait until the board picks up tasks'
}

/** A task's detail as the drawer shows it, cut to fit one answer: the body first, then the oldest notes shown. */
export function detailView(
  detail: TaskDetail,
  state: Pick<BoardState, 'settings' | 'now' | 'rows' | 'projects'>,
  limitClis: readonly string[],
  budget = DETAIL_BUDGET,
): DetailView {
  const { task } = detail
  const { settings, now } = state
  const live = !task.archived
  const own = task.cli ? { cli: task.cli, ...(task.model ? { model: task.model } : {}) } : null
  const board = settings.cli ? { cli: settings.cli, ...(settings.model ? { model: settings.model } : {}) } : null
  const shownAgent = own ?? board
  const rule = task.start
  const start: StartChoice = !rule ? 'none' : rule.kind === 'reset' ? 'reset' : rule.at <= now ? 'now' : 'at'
  const resetKnown = shownAgent !== null && limitClis.includes(shownAgent.cli)
  const { links, hidden: hiddenLinks } = linksOf(detail)
  const project = projectNames(state).get(task.project) ?? folderName(task.project)
  const make = (bodyMax: number, notesMax: number, linksMax: number): DetailView => {
    const shownLinks = links.slice(0, linksMax)
    const hiddenLinkCount = hiddenLinks + links.length - shownLinks.length
    const body = bodyToDraw(task.body.slice(0, bodyMax + 1))
    const cut = body.cut || task.body.length > bodyMax
    const { notes, hidden } = notesOf(task.log, task.logDropped)
    const shownNotes = notes.slice(0, notesMax)
    const hiddenNotes = hidden + notes.length - shownNotes.length
    const text = body.text.slice(0, bodyMax)
    return {
      id: task.id,
      title: oneLine(task.title, 200) || task.id,
      lane: task.lane,
      project,
      archived: task.archived,
      live,
      inReview: live && task.lane === 'in_review',
      hasReview: live && task.lane === 'in_review' && Boolean(task.review),
      review: oneLine(task.review ?? '', REVIEW_MAX),
      hasBody: text.trim().length > 0,
      body: text,
      bodyCut: cut,
      links: shownLinks.map((part) => ({
        key: part.key,
        text: part.text,
        ...(part.target.kind === 'href' ? { href: part.target.href } : {}),
        ...(part.target.kind === 'chat' ? { chat: part.target.chat } : {}),
        ...(part.mark.kind === 'agent' ? { agent: { cli: part.mark.cli, ...(part.mark.model ? { model: part.mark.model } : {}) } } : {}),
        icon: part.mark.kind === 'icon' ? part.mark.name : 'chat',
        label: part.mark.kind === 'icon' ? part.mark.label : 'Chat',
      })),
      hiddenLinks: hiddenLinkCount > 0 ? hiddenLinkWords(hiddenLinkCount) : '',
      notes: shownNotes.map((note) => ({
        key: note.key,
        at: note.at,
        ...(note.who.kind === 'agent' ? { agent: note.who.cli } : {}),
        who: note.who.kind === 'words' ? note.who.text : 'An agent',
        text: note.text,
      })),
      hiddenNotes: hiddenNotes > 0 ? hiddenNoteWords(hiddenNotes) : '',
      showStart: live && (task.lane === 'triage' || task.lane === 'ready'),
      hasOwnAgent: own !== null,
      agent: shownAgent ?? {},
      start,
      startOptions: [
        { value: 'none' as const, label: noStartWords(task.lane, settings.pickUpReady) },
        ...(['now', 'at', 'reset'] as const).map((choice) => ({
          value: choice,
          label: START_WORDS[choice],
          ...(choice === 'reset' && !resetKnown ? { disabled: true } : {}),
        })),
      ],
      ...(rule?.kind === 'at' && rule.at > now ? { startAt: rule.at } : {}),
      startMin: Math.ceil(now / 60_000) * 60_000,
    }
  }
  // A long task gives up the end of its body first, then its older notes, then
  // its last links, until it fits. The last step holds only what is short.
  let view = make(VIEW_BODY_MAX, 30, 10)
  for (const [bodyMax, notesMax, linksMax] of [
    [10_000, 30, 10],
    [6_000, 15, 10],
    [2_000, 10, 10],
    [1_000, 5, 5],
    [0, 3, 3],
    [0, 0, 0],
  ] as const) {
    if (sizeOf(view) <= budget) break
    view = make(bodyMax, notesMax, linksMax)
  }
  return view
}

/** What an edit starts from: the title and body, and what they were, to tell later whether they changed. */
export function editOf(detail: TaskDetail): { title: string; body: string; titleWas: string; bodyMark: string } | null {
  const { task } = detail
  if (sizeOf({ title: task.title, body: task.body }) > EDIT_BUDGET) return null
  return { title: task.title, body: task.body, titleWas: task.title, bodyMark: textMark(task.body) }
}
