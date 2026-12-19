// The door's rows in BuildDog's sidebar: the boards, newest first, each with
// when it last changed and a menu with Rename and Delete, under a row that
// makes a new board. The worker sets them (`studio.setDoorNav`), and the door
// uses the same words for its own menu and dialogs.

import type { ExtensionDoorNav } from '@builddog/extension-sdk'

import type { CanvasBoardSummary } from './types'

/** The words on the rows, which the door's menu and dialogs use too. */
export const navWords = {
  newBoard: 'New board',
  rename: 'Rename',
  delete: 'Delete',
}

/** The most rows that the sidebar takes. */
const NAV_MAX_ROWS = 1000

/** The menu actions on each row, as `nav.menu` names them. */
export type BoardAction = 'rename' | 'delete'

export function boardNav(boards: readonly CanvasBoardSummary[], selected: string | null, now: number): ExtensionDoorNav {
  return {
    items: boards.slice(0, NAV_MAX_ROWS).map((board) => ({
      id: board.id,
      label: board.name,
      detail: shortTime(board.modifiedAt, now),
      menu: [
        { id: 'rename', label: navWords.rename },
        { id: 'delete', label: navWords.delete, danger: true },
      ],
    })),
    selected,
    create: { label: navWords.newBoard },
  }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** When a board last changed, as short as the sidebar wants it: "now", "5m", "3h", "2d", or a date. */
export function shortTime(at: number, now: number): string {
  const ago = Math.max(0, now - at)
  if (ago < MINUTE) return 'now'
  if (ago < HOUR) return `${Math.floor(ago / MINUTE)}m`
  if (ago < DAY) return `${Math.floor(ago / HOUR)}h`
  if (ago < 7 * DAY) return `${Math.floor(ago / DAY)}d`
  const date = new Date(at)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en', sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short' })
}
