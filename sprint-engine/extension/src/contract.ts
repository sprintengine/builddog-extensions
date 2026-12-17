// The methods between the door and the worker, and what they carry. The door
// runs in a frame and the worker in Node, so this file holds only types and
// uses nothing that only one of them has.
//
// The board holds the tasks of every project. The door shows one filter at a
// time: every project (`*`), one project (`p:<key>`) or one feature of a
// project (`f:<id>`). A project travels by a short key rather than by its
// folder, and the worker finds the folder again from the key.

import type { Lane } from './model'

/** The filter that shows every project. */
export const EVERY = '*'

/** One card on the board, as the door draws it. */
export type DoorCard = {
  id: string
  title: string
  /** The review request, why it did not start, or the latest note. */
  line?: string
  /** The name of the task's project, which a card says while every project is shown. */
  project?: string
  /** The agent that works the task, by its runtime id. */
  agent?: { cli: string; model?: string }
  /** One of the board's chats is working on it now. */
  working: boolean
  pullRequest?: { merged: boolean; label: string }
  /** When the task starts, why it waits, the pull request's number or the feature's name. */
  text?: string
  mockup: boolean
  /** When the task entered its lane. */
  since?: number
  sinceFormat?: 'duration' | 'short'
}

/** A lane with the cards that it draws, and how many tasks it holds in all. */
export type DoorLane = { id: Lane; count: number; cards: DoorCard[] }

/** A row of the door's sidebar: every project, a project, or a feature of one. */
export type DoorFilter = {
  /** The filter that choosing the row shows. */
  key: string
  /** The key of the project, empty for every project. */
  project: string
  name: string
  /** The project's or the feature's progress, such as "3 of 8 done". */
  words: string
  feature: boolean
}

export type BoardSettingsView = {
  cli?: string
  model?: string
  /** Whether agents pick up Ready tasks: only with a board's agent to start them on. */
  pickUp: boolean
  maxAgents: number
}

/** The board as the door draws it for one filter. */
export type DoorBoard = {
  /** The filter that this board shows, which is the one asked for while it still exists. */
  filter: string
  /** Every project first, then each project by name, each followed by its features. */
  filters: DoorFilter[]
  lanes: DoorLane[]
  settings: BoardSettingsView
}

export type StartChoice = 'none' | 'now' | 'at' | 'reset'

/** One task, as the door's drawer shows it. */
export type DetailView = {
  id: string
  title: string
  lane: Lane
  /** The name of the task's project. */
  project: string
  archived: boolean
  live: boolean
  inReview: boolean
  hasReview: boolean
  review: string
  hasBody: boolean
  body: string
  bodyCut: boolean
  links: Array<{
    key: string
    text: string
    /** A web address, which the door shows to be copied. */
    href?: string
    /** A chat in BuildDog, which pressing the link brings forward. */
    chat?: { workspaceId: string; agentId: string }
    agent?: { cli: string; model?: string }
    /** What the link is: a pull request in some state, a mock-up, a chat or another link. */
    icon: string
    label: string
  }>
  hiddenLinks: string
  notes: Array<{ key: string; at: number; agent?: string; who: string; text: string }>
  hiddenNotes: string
  showStart: boolean
  hasOwnAgent: boolean
  agent: { cli?: string; model?: string }
  start: StartChoice
  startOptions: Array<{ value: StartChoice; label: string; disabled?: boolean }>
  startAt?: number
  startMin: number
}

export type ArchivedRow = { id: string; title: string; project: string }

/** An agent runtime that the board can start chats on. */
export type AgentOption = { id: string; label: string; models: Array<{ id: string; label: string }> }

export type SprintMethods = {
  /** The board for a filter; without one, for the filter that the door chose last. `keep` names tasks that the door just added or moved, which a cut lane draws. */
  'board.get': { access: 'read'; params: { filter?: string; keep?: string[] }; result: DoorBoard }
  /** Remembers the filter that the door shows, so that it opens on it next time. */
  'board.remember': { access: 'operate'; params: { filter: string }; result: { filter: string } }
  'task.get': { access: 'read'; params: { id: string }; result: DetailView }
  /** What an edit starts from, or a refusal for a description too long to edit here. */
  'task.edit-start': {
    access: 'read'
    params: { id: string }
    result: { title: string; body: string; titleWas: string; bodyMark: string }
  }
  'archive.list': { access: 'read'; params: { filter: string }; result: { rows: ArchivedRow[]; more: string } }
  'agents.list': { access: 'read'; params: Record<string, never>; result: { agents: AgentOption[] } }
  /** A new task in Triage, in a project by its key, and in a feature of it when one is named. */
  'task.add': { access: 'operate'; params: { title: string; project: string; feature?: string }; result: { id: string } }
  'task.move': {
    access: 'operate'
    params: { id: string; lane: Lane; before?: string; after?: string; from?: Lane }
    result: { id: string }
  }
  'task.archive': { access: 'operate'; params: { id: string; archived: boolean }; result: { id: string } }
  'task.delete': { access: 'operate'; params: { id: string }; result: { id: string } }
  'task.send-back': { access: 'operate'; params: { id: string; note: string }; result: { delivered: boolean; reason?: string } }
  'task.note': { access: 'operate'; params: { id: string; text: string }; result: { id: string } }
  'task.link': { access: 'operate'; params: { id: string; url: string }; result: { id: string } }
  'task.start': { access: 'operate'; params: { id: string; choice: StartChoice; at?: number }; result: { id: string } }
  /** The task's own agent, or the board's when `cli` is left out. */
  'task.agent': { access: 'operate'; params: { id: string; cli?: string; model?: string }; result: { id: string } }
  'task.edit': {
    access: 'operate'
    params: { id: string; title: string; body: string; titleWas: string; bodyMark: string }
    result: { id: string }
  }
  'feature.add': { access: 'operate'; params: { project: string; name: string }; result: { id: string; filter: string } }
  /** The board's agent (null clears it) and whether agents pick up Ready tasks. */
  'settings.set': {
    access: 'operate'
    params: { cli?: string | null; model?: string | null; pickUpReady?: boolean }
    result: BoardSettingsView
  }
}

/** The signal that the worker sends every open door when anything on the board changed. The door reads what it shows again. */
export const BOARD_CHANGED = 'board.changed'
