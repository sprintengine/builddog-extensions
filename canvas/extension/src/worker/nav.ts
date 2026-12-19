// The door's list in BuildDog's sidebar, which the worker sets
// (`studio.setDoorNav`), so that a client lists the boards of every machine
// that has Canvas without loading any machine's page.
//
// BuildDog holds each call that the worker makes to the call that set the work
// off, and refuses one that is made after that call has answered. So the list
// that a door's method or an agent's tool changed is sent before that call
// answers: main.ts awaits `settle` at the end of each of them. The timer that
// keeps the times beside the rows fresh is the worker's own work, which it
// sets going when it starts.

import type { ExtensionDoorNav } from '@builddog/extension-sdk'

import { boardNav } from '../shared/nav'
import type { CanvasBoardSummary } from '../shared/types'

/** The door whose list this is, as extension.json names it. */
export const CANVAS_DOOR = 'canvas'
/** How often the worker works the list out again, so that "5m" becomes "6m". */
export const NAV_REFRESH_MS = 60_000

export type DoorNavDeps = {
  setDoorNav: (door: string, nav: ExtensionDoorNav) => Promise<void>
  listBoards: () => Promise<CanvasBoardSummary[]>
  now: () => number
}

export type DoorNavPublisher = ReturnType<typeof createDoorNavPublisher>

export function createDoorNavPublisher(deps: DoorNavDeps) {
  /** Whether a board was made, renamed, deleted or drawn on since the list was last worked out. */
  let dirty = false
  /** The text of the last list that BuildDog took, so that the same list is not sent twice. */
  let sent: string | null = null
  let queue: Promise<void> = Promise.resolve()

  async function send(): Promise<void> {
    try {
      const nav = boardNav(await deps.listBoards(), null, deps.now())
      const text = JSON.stringify(nav)
      if (text === sent) return
      await deps.setDoorNav(CANVAS_DOOR, nav)
      sent = text
    } catch (error) {
      console.warn('[canvas] The sidebar did not take the list of boards.', error)
    }
  }

  /** Work the list out now, and send it when its text changed. Never rejects. */
  function publish(): Promise<void> {
    dirty = false
    // One at a time, so that an older list never lands after a newer one.
    queue = queue.then(send)
    return queue
  }

  return {
    publish,
    /** A board was made, renamed, deleted or drawn on. */
    changed(): void {
      dirty = true
    },
    /** Send the list when something changed it, before the call that changed it answers. */
    settle(): Promise<void> {
      return dirty ? publish() : Promise.resolve()
    },
  }
}
