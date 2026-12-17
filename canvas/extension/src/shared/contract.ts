// The methods between the door and the worker, and the signals that the
// worker sends every open door. Shared by both, so it uses nothing that only
// Node or only a browser has.

import type { TransferTicket, Transferred } from './transfer'
import type { CanvasBoardSummary, CanvasElement, CanvasPresence } from './types'

/** A board as the door opens it. */
export type BoardScene = {
  board: CanvasBoardSummary
  revision: number
  elements: CanvasElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

/** What changed on a board since a revision the door holds. */
export type BoardChanges = {
  revision: number
  /** Every element that changed after `since`, tombstones included. */
  elements: CanvasElement[]
  /** The files that the board holds and the door said it does not. */
  files: Record<string, unknown>
  /** The board's background and grid, which are small enough to send every time. */
  appState: Record<string, unknown>
}

/** The door's commit: only what changed since it last heard from the worker. */
export type BoardCommit = {
  id: string
  door: string
  baseRevision: number
  elements: CanvasElement[]
  appState: Record<string, unknown>
  files: Record<string, unknown>
}

/**
 * The answer to a commit. `elements` is null when the board is now exactly what
 * the door holds; otherwise it is every element that the door does not hold as
 * the board does, which the door reconciles as it would a push.
 */
export type BoardCommitReply = { revision: number; elements: CanvasElement[] | null }

export type CanvasMethods = {
  'boards.list': { access: 'read'; params: Record<string, never>; result: { boards: CanvasBoardSummary[] } }
  'boards.create': { access: 'operate'; params: { name?: string }; result: { board: CanvasBoardSummary } }
  'boards.rename': {
    access: 'operate'
    params: { id: string; name: string }
    result: { board: CanvasBoardSummary }
  }
  'boards.delete': { access: 'operate'; params: { id: string }; result: { deleted: true } }
  'board.open': { access: 'read'; params: { id: string; door: string }; result: Transferred<BoardScene> }
  'board.changes': {
    access: 'read'
    params: { id: string; since: number; knownFiles: string[] }
    result: Transferred<BoardChanges>
  }
  'board.commit': {
    access: 'operate'
    params: BoardCommit | TransferTicket
    result: Transferred<BoardCommitReply>
  }
  'board.close': { access: 'read'; params: { id: string; door: string }; result: { closed: true } }
  'board.touch': { access: 'read'; params: { id: string; door: string }; result: { noted: true } }
  'transfer.put': {
    access: 'operate'
    params: { transfer: string; index: number; pieces: number; data: string }
    result: { received: number }
  }
  'transfer.get': { access: 'read'; params: { transfer: string; index: number }; result: { data: string } }
}

/** The signals that the worker sends every open door (`studio.emit`). Each is small: the door reads what it needs. */
export type CanvasSignals = {
  /** A board's scene moved. `door` is the door whose commit moved it, which already has it. */
  'board.changed': { id: string; revision: number; door?: string }
  /** The list of boards changed: one was made, renamed or deleted. */
  'boards.changed': { selected?: string }
  /** An agent asked for this board to be shown. */
  'board.show': { id: string }
  /** Who holds the pen, for the next `lingerMs` unless a newer signal says otherwise. */
  'board.presence': CanvasPresence & { id: string; lingerMs: number }
}

export type CanvasSignal = keyof CanvasSignals
