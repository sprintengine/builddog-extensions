// The door's words, and the short forms of a time that cards and notes show.

import type { Lane } from '../model'

export const words = {
  allProjects: 'All projects',
  newFeature: 'New feature',
  featureName: 'Name the feature',
  addFeature: 'Add the feature',
  addTask: 'Add a task to Triage',
  projectFor: 'The project that the task goes in',
  noProjects: 'Open a project in BuildDog to add tasks to it.',
  noBoardAgent: 'Choose the board’s agent so that agents can pick up tasks.',
  boardAgent: 'The board’s agent',
  noAgent: 'No agent',
  defaultModel: 'Its default model',
  pickUp: (max: number) => `Agents pick up Ready tasks, ${max} at a time`,
  archived: 'Archived tasks',
  close: 'Close',
  cancel: 'Cancel',
  save: 'Save',
  edit: 'Edit',
  archive: 'Archive',
  restore: 'Restore',
  delete: 'Delete…',
  deleteTitle: 'Delete this task?',
  deleteWords: (title: string) => `“${title}” goes for good, with its notes and links.`,
  deleteConfirm: 'Delete',
  keep: 'Keep it',
  done: 'Done',
  sendBack: 'Send back',
  sendBackPlaceholder: 'Tell the agent what to change, then send it back',
  writeReplyFirst: 'Write what the agent should change first.',
  bodyCut: 'The rest of the description is not shown here.',
  taskAgent: 'The agent for this task',
  useBoardAgent: 'Use the board’s agent',
  addLink: 'Add a link',
  writeNote: 'Write a note',
  addNote: 'Add the note',
  titleRequired: 'A task needs a title.',
  moveTo: 'Lane',
  startAt: 'Start at',
  working: 'An agent is working on it now',
  mockup: 'Mock-up',
  loading: 'Loading the board…',
  unreachable: 'The board could not be read.',
}

/** What a lane says when it is empty. */
export const EMPTY_LANE: Record<Lane, string> = {
  triage: 'Nothing is waiting to be sorted.',
  ready: 'Nothing is ready to start.',
  in_progress: 'No agent is working.',
  in_review: 'Nothing is waiting on you.',
  done: 'Nothing is finished yet.',
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** How long ago, in a few characters: "now", "5m", "3h", "2d". */
export function shortSince(at: number, now: number): string {
  const ago = Math.max(0, now - at)
  if (ago < MINUTE) return 'now'
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`
  return `${Math.floor(ago / DAY)}d`
}

/** A day, such as "12 Dec", or with its year when it is not this year's. */
export function shortDay(at: number, now: number, locale = 'en-GB'): string {
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }).format(at)
}

/** A card's time in its lane: how long for a task at work, and the day for a task in Done. */
export function sinceWords(at: number, format: 'duration' | 'short', now: number): string {
  return format === 'short' ? shortDay(at, now) : shortSince(at, now)
}

/** The value of a local date and time field for a moment. */
export function localInput(at: number): string {
  const date = new Date(at)
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** The moment that a local date and time field holds, or null when it holds none. */
export function fromLocalInput(value: string): number | null {
  if (!value) return null
  const at = new Date(value).getTime()
  return Number.isFinite(at) ? at : null
}
